import { randomUUID } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import { ALERT_CHANGE_TYPES, type AlertChangeType, type AlertSettings } from '../../shared/alerts.js';
import { FOLLOW_TOPICS, type Follow } from '../../shared/follows.js';
import { CURATED_NAMES } from '../api-v1/lib/sources.js';
import { plainText } from '../api-v1/lib/text.js';
import { listFollows } from '../follows.js';
import { getAlertSettings } from './alert-settings.js';
import type { MessageItem, NotificationMessage } from './channels.js';
import { queueAlert } from './service.js';

// The alert engine (WHA-82). Each run takes everything recorded since the last run (CVE changes, KEV
// additions, curated news), matches it to what people follow and to their watchlist keywords, and
// queues one message per channel. processDueRetries() in service.ts then sends the queue.
//
// Matching, the "already sent" records, the queued messages and the new watermark are committed
// together, so a run that fails changes nothing, and running again sends nothing twice.

interface Executor { execute(query: SQL): Promise<{ rows: any[] }> }
interface Database extends Executor { transaction<T>(work: (tx: any) => Promise<T>): Promise<T> }

// Rows written in the last two minutes may belong to a sync that is still running.
export const SETTLE_SECONDS = 120;
// After a long outage, start from here rather than sending weeks of old alerts.
export const MAX_LOOKBACK_DAYS = 7;
/** Most entries listed in one message. The rest are only counted. */
export const MAX_ITEMS = 20;
// Older than any event that can come back: the watermark only moves forward.
const SENT_RETENTION_DAYS = 90;

export interface AlertRun {
  /** True on the very first run, which only sets the starting point. */
  initialised: boolean;
  events: number;
  messages: number;
  alerts: number;
}

export interface CveFacts { cveId: string; published: number | null; score: number | null; epss: number | null; isKev: boolean; ransomware: boolean; name: string | null; productIds: number[]; vendors: string[] }
export interface CveEvent extends CveFacts { key: string; at: number; changes: AlertChangeType[] }
interface NewsItem { key: string; at: number; title: string; url: string; source: string; text: string; industries: string[]; actors: string[]; keywordIds: string[] }
interface Events { changes: CveEvent[]; kevs: CveEvent[]; news: NewsItem[] }

/** One line of an alert: a CVE with everything that happened to it, or a story. */
export interface Alert {
  id: string;
  type: 'cve' | 'news';
  keys: string[];
  reasons: string[];
  changes: AlertChangeType[];
  cve?: CveFacts;
  news?: NewsItem;
}

const list = (values: unknown[]) => sql.join(values.map(value => sql`${value}`), sql`, `);

export const CVE_FACTS = sql`
  extract(epoch FROM v.published_date) * 1000 AS published_ms,
  coalesce(v.cvss_v3_score::numeric, sc.cvss3_score, sc.cvss4_score, v.cvss_v2_score::numeric) AS score, v.epss_score, v.vendors, cp.product_ids,
  k.cve_id IS NOT NULL AS is_kev, k.known_ransomware_campaign_use = 'Known' AS ransomware, k.vulnerability_name`;

export const facts = (row: any): CveFacts => ({
  cveId: row.cve_id,
  published: row.published_ms == null ? null : Number(row.published_ms),
  score: row.score == null ? null : Number(row.score),
  epss: row.epss_score == null ? null : Number(row.epss_score),
  isKev: row.is_kev === true,
  ransomware: row.ransomware === true,
  name: row.vulnerability_name ?? null,
  productIds: row.product_ids ?? [],
  vendors: Array.isArray(row.vendors) ? row.vendors : [],
});

/** CVE changes and KEV additions recorded in the window, with the facts about each CVE. Shared with automations (WHA-95). */
export async function loadCveEvents(db: Executor, from: string, until: string): Promise<{ changes: CveEvent[]; kevs: CveEvent[] }> {
  const changes = await db.execute(sql`
    SELECT e.id, e.cve_id, e.change_types, extract(epoch FROM e.recorded_at) * 1000 AS at, ${CVE_FACTS}
    FROM cve_change_events e
    LEFT JOIN vulnerabilities v ON v.id = e.cve_id
    LEFT JOIN cve_scores sc ON sc.cve_id = e.cve_id
    LEFT JOIN cve_products cp ON cp.cve_id = e.cve_id
    LEFT JOIN known_exploited_vulnerabilities k ON k.cve_id = e.cve_id
    WHERE e.recorded_at > ${from}::timestamptz AND e.recorded_at <= ${until}::timestamptz
    ORDER BY e.recorded_at, e.id`);
  // created_at is when we first stored the row (UTC, without a zone); the nightly sync keeps it.
  const kevs = await db.execute(sql`
    SELECT k.cve_id, extract(epoch FROM k.created_at AT TIME ZONE 'UTC') * 1000 AS at, ${CVE_FACTS}
    FROM known_exploited_vulnerabilities k
    LEFT JOIN vulnerabilities v ON v.id = k.cve_id
    LEFT JOIN cve_scores sc ON sc.cve_id = k.cve_id
    LEFT JOIN cve_products cp ON cp.cve_id = k.cve_id
    WHERE k.created_at AT TIME ZONE 'UTC' > ${from}::timestamptz AND k.created_at AT TIME ZONE 'UTC' <= ${until}::timestamptz
    ORDER BY k.created_at, k.cve_id`);
  return {
    // NVD reports a KEV addition too, often a day after CISA. Both get the same key, so it alerts once.
    changes: changes.rows.map(row => ({
      ...facts(row), at: Number(row.at), changes: row.change_types ?? [],
      key: (row.change_types ?? []).includes('kev_added') ? `kev:${row.cve_id}` : `change:${row.id}`,
    })),
    kevs: kevs.rows.map(row => ({ ...facts(row), at: Number(row.at), key: `kev:${row.cve_id}`, changes: ['kev_added'] as AlertChangeType[] })),
  };
}

export async function loadEvents(db: Executor, from: string, until: string, userIds: number[]): Promise<Events> {
  const { changes, kevs } = await loadCveEvents(db, from, until);
  // Keywords use the same full-text search as the watchlist page, so an alert is never about a story
  // the page would not show. A newly added feed can bring old stories; those are not news.
  const news = await db.execute(sql`
    SELECT a.id, a.title, a.summary, a.url, a.source, a.tags, a.targeted_industries, extract(epoch FROM a.created_at AT TIME ZONE 'UTC') * 1000 AS at,
      ARRAY(SELECT t.slug FROM article_threat_groups g JOIN threat_groups t ON t.id = g.threat_group_id WHERE g.article_id = a.id AND t.slug IS NOT NULL) AS actors,
      ARRAY(SELECT w.id::text FROM watchlist_items w WHERE w.user_id IN (${list(userIds)})
            AND to_tsvector('english', a.title || ' ' || coalesce(a.summary, '')) @@ websearch_to_tsquery('english', w.keyword)) AS keyword_ids
    FROM articles a
    WHERE a.created_at AT TIME ZONE 'UTC' > ${from}::timestamptz AND a.created_at AT TIME ZONE 'UTC' <= ${until}::timestamptz
      AND a.published_at AT TIME ZONE 'UTC' > ${from}::timestamptz - make_interval(days => ${MAX_LOOKBACK_DAYS})
      AND a.source IN (${list(CURATED_NAMES)})
    ORDER BY a.published_at DESC, a.id`);

  return {
    changes, kevs,
    news: news.rows.map(row => ({
      key: `article:${row.id}`, at: Number(row.at), title: plainText(row.title), url: row.url, source: row.source,
      text: `${row.title} ${row.summary ?? ''} ${(row.tags ?? []).join(' ')}`,
      industries: Array.isArray(row.targeted_industries) ? row.targeted_industries : [],
      actors: row.actors ?? [], keywordIds: row.keyword_ids ?? [],
    })),
  };
}

/** A regular expression for any of the terms as whole words, like termsPattern() in Postgres. */
function wholeWords(terms: string[]): RegExp {
  const escaped = terms.map(term => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`(?<![\\p{L}\\p{N}_])(?:${escaped.join('|')})(?![\\p{L}\\p{N}_])`, 'iu');
}
const TOPIC_PATTERNS = new Map(Object.entries(FOLLOW_TOPICS).map(([topic, terms]) => [topic, wholeWords(terms)]));

/**
 * The user's filters, for CVEs in followed technology. A CVE being added to KEV passes the score
 * minimums: it is being exploited, whatever its score. An unscored CVE does not pass a minimum
 * CVSS; the alert comes when it gets a score ("CVSS score changed").
 */
export function passesFilters(event: Pick<CveEvent, 'changes' | 'isKev' | 'score' | 'epss'>, s: AlertSettings): boolean {
  const wanted = event.changes.filter(change => s.changeTypes.includes(change));
  if (!wanted.length) return false;
  if (wanted.includes('kev_added')) return true;
  if (s.kevOnly && !event.isKev) return false;
  if (s.minCvss !== null && (event.score === null || event.score < s.minCvss)) return false;
  if (s.minEpss !== null && (event.epss === null || event.epss < s.minEpss)) return false;
  return true;
}

export interface Keyword { id: string; keyword: string; createdAt: number }

/** Everything in this run that one user should hear about. Pure, so it is easy to test. */
export function matchUser(events: Events, follows: Follow[], keywords: Keyword[], settings: AlertSettings): Alert[] {
  const alerts = new Map<string, Alert>();
  const add = (id: string, type: Alert['type'], key: string, reasons: string[], changes: AlertChangeType[], source: Pick<Alert, 'cve' | 'news'>) => {
    const alert = alerts.get(id) ?? { id, type, keys: [], reasons: [], changes: [], ...source };
    for (const [into, values] of [[alert.keys, [key]], [alert.reasons, reasons], [alert.changes, changes]] as [string[], string[]][]) {
      for (const value of values) if (!into.includes(value)) into.push(value);
    }
    alerts.set(id, alert);
  };
  // Following something does not alert about what happened before.
  const since = (follow: Follow, at: number) => at >= Date.parse(follow.createdAt);
  const labels = (at: number, test: (follow: Follow) => boolean) => follows.filter(f => since(f, at) && test(f)).map(f => f.label);

  for (const event of [...events.kevs, ...events.changes]) {
    const reasons = labels(event.at, f =>
      (f.type === 'product' && event.productIds.includes(Number(f.target))) || (f.type === 'vendor' && !!f.vendor && event.vendors.includes(f.vendor)));
    if (reasons.length && passesFilters(event, settings)) {
      add(event.cveId, 'cve', event.key, reasons, event.changes.filter(change => settings.changeTypes.includes(change)), { cve: event });
    }
  }
  for (const event of events.kevs) {
    const reasons = labels(event.at, f => f.type === 'kev' && (f.target === 'all' || event.ransomware));
    if (reasons.length) add(event.cveId, 'cve', event.key, reasons, ['kev_added'], { cve: event });
  }
  for (const story of events.news) {
    const reasons = [
      ...labels(story.at, f => (f.type === 'actor' && story.actors.includes(f.target))
        || (f.type === 'topic' && !!TOPIC_PATTERNS.get(f.target)?.test(story.text))
        || (f.type === 'industry' && story.industries.includes(f.target))),
      ...keywords.filter(k => story.at >= k.createdAt && story.keywordIds.includes(k.id)).map(k => `"${k.keyword}"`),
    ];
    if (reasons.length) add(story.key, 'news', story.key, reasons, [], { news: story });
  }
  return [...alerts.values()].sort((a, b) => rank(b) - rank(a));
}

// Most urgent first, since only the first MAX_ITEMS are listed: KEV additions, then CVEs by score, then news.
const rank = (alert: Alert) => (alert.type === 'news' ? -1 : (alert.changes.includes('kev_added') ? 100 : 0) + (alert.cve?.isKev ? 20 : 0) + (alert.cve?.score ?? 0));

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

function toItem(alert: Alert, siteUrl: string): MessageItem {
  const because = `Follows: ${alert.reasons.slice(0, 4).join(', ')}${alert.reasons.length > 4 ? ` and ${alert.reasons.length - 4} more` : ''}`;
  if (alert.news) return { title: alert.news.title, url: /^https?:\/\//i.test(alert.news.url) ? alert.news.url : `${siteUrl}/watchlist`, detail: `${alert.news.source} · ${because}` };
  const cve = alert.cve!;
  return {
    title: cve.name ? `${cve.cveId}: ${cve.name}` : cve.cveId,
    url: `${siteUrl}/cve/${cve.cveId}`,
    detail: [
      alert.changes.map(change => ALERT_CHANGE_TYPES[change]).join(', '),
      cve.score === null ? 'Not scored yet' : `CVSS ${cve.score.toFixed(1)}`,
      ...(cve.epss === null ? [] : [`EPSS ${(cve.epss * 100).toFixed(1)}%`]),
      ...(cve.isKev && !alert.changes.includes('kev_added') ? ['In CISA KEV'] : []),
      ...(cve.ransomware ? ['Used in ransomware'] : []),
      because,
    ].join(' · '),
  };
}

export function buildMessage(alerts: Alert[], siteUrl: string): NotificationMessage {
  const shown = alerts.slice(0, MAX_ITEMS);
  const items = shown.map(alert => toItem(alert, siteUrl));
  const cves = alerts.filter(a => a.type === 'cve').length;
  const stories = alerts.length - cves;
  const kev = alerts.filter(a => a.changes.includes('kev_added')).length;
  const counts = [...(cves ? [plural(cves, 'CVE', 'CVEs')] : []), ...(stories ? [plural(stories, 'news story', 'news stories')] : [])].join(' and ');
  const only = alerts.length === 1 ? items[0].title : null;
  return {
    event: 'alert.digest',
    title: only ?? `WhatCyber alert: ${counts}`,
    text: `${counts} matched what you follow.${kev ? ` ${plural(kev, 'CVE was', 'CVEs were')} added to CISA KEV.` : ''}${alerts.length > shown.length ? ` The ${shown.length} most urgent are listed here; ${plural(alerts.length - shown.length, 'more is', 'more are')} not listed. Your watchlist shows the latest.` : ''}`,
    url: `${siteUrl}/watchlist`,
    items,
    data: {
      total: alerts.length,
      alerts: shown.map((alert, i) => ({
        type: alert.type, title: items[i].title, url: items[i].url, matched: alert.reasons,
        ...(alert.cve ? { cve_id: alert.cve.cveId, change_types: alert.changes, cvss: alert.cve.score, epss: alert.cve.epss, kev: alert.cve.isKev, ransomware: alert.cve.ransomware } : { source: alert.news!.source }),
      })),
    },
  };
}

/** Records these events as sent to the channel, and returns the ones that had not been. */
async function claim(db: Executor, channelId: string, deliveryId: string, keys: string[]): Promise<Set<string>> {
  const fresh = new Set<string>();
  for (let i = 0; i < keys.length; i += 5000) {
    const { rows } = await db.execute(sql`
      INSERT INTO alert_sent (channel_id, event_key, delivery_id)
      SELECT ${channelId}::uuid, key, ${deliveryId}::uuid FROM jsonb_array_elements_text(${JSON.stringify(keys.slice(i, i + 5000))}::jsonb) AS key
      ON CONFLICT DO NOTHING RETURNING event_key`);
    for (const row of rows) fresh.add(row.event_key);
  }
  return fresh;
}

/** Matches everything new and queues the messages. Call processDueRetries() afterwards to send them. */
export async function queueAlerts(database: Database, siteUrl: string): Promise<AlertRun> {
  return database.transaction(async (db: Executor) => {
    const run: AlertRun = { initialised: false, events: 0, messages: 0, alerts: 0 };
    await db.execute(sql`INSERT INTO alert_state (id) VALUES (1) ON CONFLICT DO NOTHING`);
    // The lock makes a second run wait, then find nothing left. Times stay text to keep microseconds.
    const { rows: [state] } = await db.execute(sql`SELECT watermark FROM alert_state WHERE id = 1 FOR UPDATE`);
    const { rows: [window] } = await db.execute(sql`
      SELECT greatest(watermark, clock_timestamp() - make_interval(days => ${MAX_LOOKBACK_DAYS}))::text AS "from",
             greatest(watermark, clock_timestamp() - make_interval(secs => ${SETTLE_SECONDS}))::text AS until
      FROM alert_state WHERE id = 1`);
    await db.execute(sql`UPDATE alert_state SET watermark = ${window.until}::timestamptz, updated_at = now() WHERE id = 1`);
    if (!state.watermark) return { ...run, initialised: true };

    // Each channel gets the alerts of its own project (WHA-83). Paused projects get none.
    const { rows: channels } = await db.execute(sql`
      SELECT c.id, c.user_id, c.project_id FROM notification_channels c JOIN projects p ON p.id = c.project_id
      WHERE c.enabled AND c.confirmed_at IS NOT NULL AND p.active ORDER BY c.user_id, c.created_at`);
    if (!channels.length) return run;

    const userIds: number[] = [...new Set(channels.map(c => c.user_id as number))];
    const events = await loadEvents(db, window.from, window.until, userIds);
    run.events = events.changes.length + events.kevs.length + events.news.length;
    if (!run.events) return run;
    const { rows: keywords } = await db.execute(sql`
      SELECT id, user_id, keyword, extract(epoch FROM created_at AT TIME ZONE 'UTC') * 1000 AS at FROM watchlist_items WHERE user_id IN (${list(userIds)})`);

    for (const userId of userIds) {
      // Keywords are the user's own and count in every project; follows belong to one project.
      const mine = keywords.filter(k => k.user_id === userId).map(k => ({ id: k.id, keyword: k.keyword, createdAt: Number(k.at ?? 0) }));
      const settings = await getAlertSettings(db, userId);
      const userChannels = channels.filter(c => c.user_id === userId);
      for (const projectId of [...new Set(userChannels.map(c => c.project_id as string))]) {
        const follows = await listFollows(db, projectId);
        if (!follows.length && !mine.length) continue;
        const matched = matchUser(events, follows, mine, settings);
        if (!matched.length) continue;
        for (const channel of userChannels.filter(c => c.project_id === projectId)) {
          const deliveryId = randomUUID();
          const fresh = await claim(db, channel.id, deliveryId, matched.flatMap(alert => alert.keys));
          const alerts = matched.filter(alert => alert.keys.some(key => fresh.has(key)));
          if (!alerts.length) continue;
          await queueAlert(db, { id: channel.id, user_id: userId }, deliveryId, buildMessage(alerts, siteUrl));
          run.messages++;
          run.alerts += alerts.length;
        }
      }
    }
    await db.execute(sql`DELETE FROM alert_sent WHERE created_at < now() - make_interval(days => ${SENT_RETENTION_DAYS})`);
    return run;
  });
}
