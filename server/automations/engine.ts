import { randomUUID } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import {
  MAX_DUE_DAYS, PREVIEW_DAYS, TRIGGERS, EXECUTION_RETENTION_DAYS,
  type AutomationDefinition, type Condition, type Preview, type Trigger, type TriggerType,
} from '../../shared/automations.js';
import type { Follow } from '../../shared/follows.js';
import { CURATED_NAMES } from '../api-v1/lib/sources.js';
import { plainText } from '../api-v1/lib/text.js';
import { listFollows } from '../follows.js';
import { CVE_FACTS, MAX_ITEMS, MAX_LOOKBACK_DAYS, SETTLE_SECONDS, facts, loadCveEvents, type CveFacts } from '../notifications/alerts.js';
import type { NotificationMessage } from '../notifications/channels.js';
import { queueAlert } from '../notifications/service.js';

// The automation engine (WHA-95): WHEN something happens to a CVE that affects a project, IF it meets
// the conditions, THEN act. It runs after each CVE sync, next to the alert engine, with the same
// watermark and "never twice" design: every match is recorded in automation_executions under a unique
// key, in the same transaction that queues the messages and moves the watermark, so a run that fails
// changes nothing and running again acts once.
//
// Loops cannot happen: the only action is a message, and nothing here writes the tables that triggers
// read (cve_change_events, KEV, news). Actions that change data (assign, status, tags) must not be
// added without making them not trigger further automations.

interface Executor { execute(query: SQL): Promise<{ rows: any[] }> }
interface Database extends Executor { transaction<T>(work: (tx: any) => Promise<T>): Promise<T> }

/** Something that happened, in a form every trigger can be tested against. */
export interface AutoEvent {
  key: string;
  at: number;
  triggers: TriggerType[];
  facts: CveFacts;
  /** kev_due_soon: days until CISA's due date, and the date. */
  due?: { days: number; date: string };
  /** news_coverage: the story. */
  story?: { title: string; url: string; source: string };
}

const list = (values: unknown[]) => sql.join(values.map(value => sql`${value}`), sql`, `);
const DAY = 86_400_000;

/** Everything the automations can react to: CVE changes, KEV additions and news in the window, and KEV due dates now. */
export async function gatherEvents(db: Executor, from: string, until: string, now: Date): Promise<AutoEvent[]> {
  const { changes, kevs } = await loadCveEvents(db, from, until);
  const events: AutoEvent[] = [];
  for (const event of [...kevs, ...changes]) {
    events.push({ key: event.key, at: event.at, triggers: event.changes.filter(change => Object.hasOwn(TRIGGERS, change)) as TriggerType[], facts: event });
  }
  const joins = sql`
    LEFT JOIN vulnerabilities v ON v.id = x.cve_id
    LEFT JOIN cve_scores sc ON sc.cve_id = x.cve_id
    LEFT JOIN cve_products cp ON cp.cve_id = x.cve_id
    LEFT JOIN known_exploited_vulnerabilities k ON k.cve_id = x.cve_id`;
  // Same rules as news alerts: curated sources only, and a newly added feed's old stories are not news.
  const news = await db.execute(sql`
    SELECT x.cve_id, x.article_url, x.title AS story_title, x.source, extract(epoch FROM x.created_at AT TIME ZONE 'UTC') * 1000 AS at, ${CVE_FACTS}
    FROM article_cves x ${joins}
    WHERE x.created_at AT TIME ZONE 'UTC' > ${from}::timestamptz AND x.created_at AT TIME ZONE 'UTC' <= ${until}::timestamptz
      AND x.published_at AT TIME ZONE 'UTC' > ${from}::timestamptz - make_interval(days => ${MAX_LOOKBACK_DAYS})
      AND x.source IN (${list(CURATED_NAMES)})
    ORDER BY x.created_at, x.cve_id`);
  for (const row of news.rows) {
    events.push({
      key: `news:${row.article_url}:${row.cve_id}`, at: Number(row.at), triggers: ['news_coverage'], facts: facts(row),
      story: { title: plainText(row.story_title), url: row.article_url, source: row.source },
    });
  }
  // Due dates are a state, not an event: every run sees the entries due soon, and the unique key lets each act once.
  const due = await db.execute(sql`
    SELECT x.cve_id, x.due_date::date::text AS due, (x.due_date::date - (${now.toISOString()}::timestamptz AT TIME ZONE 'UTC')::date) AS days_left, ${CVE_FACTS}
    FROM known_exploited_vulnerabilities x ${joins}
    WHERE x.due_date::date BETWEEN (${now.toISOString()}::timestamptz AT TIME ZONE 'UTC')::date
      AND (${now.toISOString()}::timestamptz AT TIME ZONE 'UTC')::date + ${MAX_DUE_DAYS}::int
    ORDER BY x.due_date, x.cve_id`);
  for (const row of due.rows) {
    events.push({ key: `due:${row.cve_id}:${row.due}`, at: now.getTime(), triggers: ['kev_due_soon'], facts: facts(row), due: { days: Number(row.days_left), date: row.due } });
  }
  return events;
}

export function triggerMatches(trigger: Trigger, event: AutoEvent): boolean {
  if (trigger.type === 'kev_due_soon') return !!event.due && event.due.days <= (trigger.days ?? 0);
  return event.triggers.includes(trigger.type);
}

function conditionHolds(c: Condition, f: CveFacts, now: number): boolean {
  switch (c.field) {
    case 'cvss': return f.score !== null && (c.op === 'gte' ? f.score >= c.value : f.score <= c.value);
    case 'epss': return f.epss !== null && (c.op === 'gte' ? f.epss >= c.value : f.epss <= c.value);
    case 'age_days': {
      if (f.published === null) return false;
      const age = Math.floor((now - f.published) / DAY);
      return c.op === 'gte' ? age >= c.value : age <= c.value;
    }
    case 'kev': return f.isKev === c.value;
    case 'ransomware': return f.ransomware === c.value;
    case 'vendor': return f.vendors.some(vendor => c.value.includes(vendor));
    case 'product': return f.productIds.some(id => c.value.includes(id));
  }
}

/** A CVE passes when every condition of at least one group is true. No groups: always. */
export function conditionsMatch(groups: Condition[][], f: CveFacts, now: number): boolean {
  return groups.length === 0 || groups.some(group => group.every(c => conditionHolds(c, f, now)));
}

/** "Affects the project": the CVE is in a vendor or product the project follows (since it followed it). */
export function affectsProject(follows: Follow[], event: AutoEvent): boolean {
  return follows.some(f => event.at >= Date.parse(f.createdAt) && (
    (f.type === 'product' && event.facts.productIds.includes(Number(f.target))) ||
    (f.type === 'vendor' && !!f.vendor && event.facts.vendors.includes(f.vendor))));
}

export function matchEvents(definition: AutomationDefinition, follows: Follow[], events: AutoEvent[], now: number, since = 0): AutoEvent[] {
  const seen = new Set<string>();
  const matched: AutoEvent[] = [];
  for (const event of events) {
    if (event.at < since || seen.has(event.key)) continue;
    if (!triggerMatches(definition.trigger, event) || !affectsProject(follows, event) || !conditionsMatch(definition.conditions, event.facts, now)) continue;
    seen.add(event.key);
    matched.push(event);
  }
  return matched;
}

const title = (event: AutoEvent) => event.facts.name ? `${event.facts.cveId}: ${event.facts.name}` : event.facts.cveId;

function detail(event: AutoEvent, trigger: TriggerType): string {
  const f = event.facts;
  return [
    event.story ? `${event.story.source}: ${event.story.title}` : event.due ? `CISA due date ${event.due.date} (${event.due.days === 0 ? 'today' : `in ${event.due.days} days`})` : TRIGGERS[trigger],
    f.score === null ? 'Not scored yet' : `CVSS ${f.score.toFixed(1)}`,
    ...(f.epss === null ? [] : [`EPSS ${(f.epss * 100).toFixed(1)}%`]),
    ...(f.isKev && trigger !== 'kev_added' ? ['In CISA KEV'] : []),
    ...(f.ransomware ? ['Used in ransomware'] : []),
  ].join(' · ');
}

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

export function automationMessage(
  automation: { id: string; name: string; trigger: TriggerType }, projectId: string, events: AutoEvent[], siteUrl: string,
): NotificationMessage {
  const shown = events.slice(0, MAX_ITEMS);
  const items = shown.map(event => ({ title: title(event), url: `${siteUrl}/cve/${event.facts.cveId}`, detail: detail(event, automation.trigger) }));
  return {
    event: 'automation.triggered',
    title: events.length === 1 ? items[0].title : `${automation.name}: ${plural(events.length, 'CVE', 'CVEs')}`,
    text: `Automation "${automation.name}" ran: ${TRIGGERS[automation.trigger].toLowerCase()}, and ${plural(events.length, 'CVE', 'CVEs')} matched its conditions.${events.length > shown.length ? ` ${plural(events.length - shown.length, 'more is', 'more are')} not listed; the history has all of them.` : ''}`,
    url: `${siteUrl}/projects/${projectId}/automations`,
    items,
    data: {
      automation_id: automation.id, automation: automation.name, trigger: automation.trigger, total: events.length,
      matches: shown.map((event, i) => ({ cve_id: event.facts.cveId, title: items[i].title, url: items[i].url, cvss: event.facts.score, epss: event.facts.epss, kev: event.facts.isKev, ransomware: event.facts.ransomware })),
    },
  };
}

export interface AutomationRun { initialised: boolean; events: number; automations: number; matches: number; messages: number }

/** Evaluates every enabled automation on what is new, records what it did and queues the messages. Call processDueRetries() afterwards. */
export async function runAutomations(database: Database, siteUrl: string, now = new Date()): Promise<AutomationRun> {
  return database.transaction(async (db: Executor) => {
    const run: AutomationRun = { initialised: false, events: 0, automations: 0, matches: 0, messages: 0 };
    await db.execute(sql`INSERT INTO automation_state (id) VALUES (1) ON CONFLICT DO NOTHING`);
    // The lock makes a second run wait, then find nothing left. Times stay text to keep microseconds.
    const { rows: [state] } = await db.execute(sql`SELECT watermark FROM automation_state WHERE id = 1 FOR UPDATE`);
    const { rows: [window] } = await db.execute(sql`
      SELECT greatest(watermark, clock_timestamp() - make_interval(days => ${MAX_LOOKBACK_DAYS}))::text AS "from",
             greatest(watermark, clock_timestamp() - make_interval(secs => ${SETTLE_SECONDS}))::text AS until
      FROM automation_state WHERE id = 1`);
    await db.execute(sql`UPDATE automation_state SET watermark = ${window.until}::timestamptz, updated_at = now() WHERE id = 1`);
    if (!state.watermark) return { ...run, initialised: true };

    const { rows: automations } = await db.execute(sql`
      SELECT a.id, a.project_id, a.name, a.definition, extract(epoch FROM a.active_since) * 1000 AS since
      FROM automations a JOIN projects p ON p.id = a.project_id WHERE a.enabled AND p.active ORDER BY a.project_id, a.created_at`);
    const active = automations;
    run.automations = active.length;
    if (!active.length) return run;

    const events = await gatherEvents(db, window.from, window.until, now);
    run.events = events.length;
    if (!events.length) return run;

    const followsOf = new Map<string, Follow[]>();
    for (const automation of active) {
      const definition = automation.definition as AutomationDefinition;
      if (!followsOf.has(automation.project_id)) followsOf.set(automation.project_id, await listFollows(db, automation.project_id));
      const matched = matchEvents(definition, followsOf.get(automation.project_id)!, events, now.getTime(), Number(automation.since));
      if (!matched.length) continue;

      // Recording the match is what makes it happen once: only the rows this run inserted act.
      const fresh: { id: string; event: AutoEvent }[] = [];
      const byKey = new Map(matched.map(event => [event.key, event]));
      for (let i = 0; i < matched.length; i += 500) {
        const batch = matched.slice(i, i + 500).map(event => ({ key: event.key, trigger: definition.trigger.type, cve: event.facts.cveId, title: title(event).slice(0, 300) }));
        const { rows } = await db.execute(sql`
          INSERT INTO automation_executions (automation_id, project_id, event_key, trigger_type, cve_id, title)
          SELECT ${automation.id}::uuid, ${automation.project_id}::uuid, r.key, r.trigger, r.cve, r.title
          FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) AS r(key text, trigger text, cve text, title text)
          ON CONFLICT (automation_id, event_key) DO NOTHING RETURNING id, event_key`);
        for (const row of rows) fresh.push({ id: row.id, event: byKey.get(row.event_key)! });
      }
      if (!fresh.length) continue;
      run.matches += fresh.length;

      const message = automationMessage({ id: automation.id, name: automation.name, trigger: definition.trigger.type }, automation.project_id, fresh.map(f => f.event), siteUrl);
      const results: { execution_id: string; action_type: string; status: string; detail: string; delivery_id: string | null }[] = [];
      for (const action of definition.actions) {
        const { rows: [channel] } = await db.execute(sql`
          SELECT id, user_id, name FROM notification_channels
          WHERE id = ${action.channelId}::uuid AND project_id = ${automation.project_id}::uuid AND enabled AND confirmed_at IS NOT NULL`);
        if (!channel) {
          for (const { id } of fresh) results.push({ execution_id: id, action_type: 'notify', status: 'skipped', detail: 'The channel was removed, paused or is not confirmed.', delivery_id: null });
          continue;
        }
        const deliveryId = randomUUID();
        await queueAlert(db, channel, deliveryId, message);
        run.messages++;
        for (const { id } of fresh) results.push({ execution_id: id, action_type: 'notify', status: 'queued', detail: `Sent to ${channel.name}`, delivery_id: deliveryId });
      }
      for (let i = 0; i < results.length; i += 1000) {
        await db.execute(sql`
          INSERT INTO automation_results (execution_id, action_type, status, detail, delivery_id)
          SELECT r.execution_id, r.action_type, r.status, r.detail, r.delivery_id
          FROM jsonb_to_recordset(${JSON.stringify(results.slice(i, i + 1000))}::jsonb) AS r(execution_id uuid, action_type text, status text, detail text, delivery_id uuid)`);
      }
      await db.execute(sql`UPDATE automations SET last_triggered_at = now() WHERE id = ${automation.id}::uuid`);
    }
    await db.execute(sql`DELETE FROM automation_executions WHERE created_at < now() - make_interval(days => ${EXECUTION_RETENTION_DAYS})`);
    return run;
  });
}

/** The dry-run: what the definition would have matched in the last week, without recording or sending anything. */
export async function previewAutomation(db: Executor, projectId: string, definition: AutomationDefinition, now = new Date()): Promise<Preview> {
  const since = new Date(now.getTime() - PREVIEW_DAYS * DAY).toISOString();
  const [events, follows] = await Promise.all([gatherEvents(db, since, now.toISOString(), now), listFollows(db, projectId)]);
  const matched = matchEvents(definition, follows, events, now.getTime()).sort((a, b) => b.at - a.at);
  return {
    total: matched.length,
    since,
    matches: matched.slice(0, 25).map(event => ({
      cveId: event.facts.cveId, title: title(event), trigger: definition.trigger.type, at: new Date(event.at).toISOString(), cvss: event.facts.score, kev: event.facts.isKev,
    })),
  };
}
