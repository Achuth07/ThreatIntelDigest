import { describe, expect, it } from 'vitest';
import { useTestDb } from '../helpers/db.js';
import { ADMIN, ARTICLE_2, ARTICLE_ID, OTHER_USER, PRIVATE_ARTICLE } from '../helpers/seed.js';
import { getDb } from '../../server/db.js';
import { FollowError, addFollow, combineFeeds, followFeed, listFollows, removeFollow } from '../../server/follows.js';
import { MAX_FOLLOWS } from '../../shared/follows.js';

// Follows (WHA-80), against the in-process Postgres with the shared seed: Test Panda is linked to a
// curated article (ARTICLE_ID) and to one from a feed someone added (PRIVATE_ARTICLE).

const testDb = useTestDb();
const db = () => getDb() as any;

describe('follows', () => {
  it('adds, lists and removes follows, with labels', async () => {
    const actor = await addFollow(db(), ADMIN.id, 'actor', 'test-panda');
    expect(actor.created).toBe(true);
    expect(actor.follow).toMatchObject({ type: 'actor', target: 'test-panda', label: 'Test Panda' });
    await addFollow(db(), ADMIN.id, 'kev', 'ransomware');
    await addFollow(db(), ADMIN.id, 'topic', 'ransomware');

    const follows = await listFollows(db(), ADMIN.id);
    expect(follows.map(f => [f.type, f.target, f.label])).toEqual([
      ['actor', 'test-panda', 'Test Panda'],
      ['kev', 'ransomware', 'Ransomware-linked KEV entries'],
      ['topic', 'Ransomware', 'Ransomware'],
    ]);

    expect(await removeFollow(db(), ADMIN.id, actor.follow.id)).toBe(true);
    expect((await listFollows(db(), ADMIN.id)).map(f => f.type)).toEqual(['kev', 'topic']);
  });

  it('returns the existing follow when following twice', async () => {
    const first = await addFollow(db(), ADMIN.id, 'industry', 'energy');
    const again = await addFollow(db(), ADMIN.id, 'industry', 'Energy');
    expect(again.created).toBe(false);
    expect(again.follow.id).toBe(first.follow.id);
    expect(await listFollows(db(), ADMIN.id)).toHaveLength(1);
  });

  it('rejects unknown actors and invalid targets', async () => {
    await expect(addFollow(db(), ADMIN.id, 'actor', 'no-such-actor')).rejects.toMatchObject({ status: 404 });
    await expect(addFollow(db(), ADMIN.id, 'kev', 'everything')).rejects.toBeInstanceOf(FollowError);
    await expect(addFollow(db(), ADMIN.id, 'vendor', 'apache')).rejects.toMatchObject({ status: 400 });
    expect(await listFollows(db(), ADMIN.id)).toEqual([]);
  });

  it('keeps each user to their own follows', async () => {
    const mine = await addFollow(db(), ADMIN.id, 'actor', 'apt29');
    expect(await listFollows(db(), OTHER_USER.id)).toEqual([]);
    expect(await removeFollow(db(), OTHER_USER.id, mine.follow.id)).toBe(false);
    expect(await removeFollow(db(), OTHER_USER.id, 'not-a-uuid')).toBe(false);
    expect(await listFollows(db(), ADMIN.id)).toHaveLength(1);
  });

  it(`stops at ${MAX_FOLLOWS} follows`, async () => {
    await testDb.pg.exec(`INSERT INTO subscriptions (user_id, target_type, target_id)
      SELECT ${ADMIN.id}, 'vendor', 'vendor-' || n FROM generate_series(1, ${MAX_FOLLOWS}) n`);
    await expect(addFollow(db(), ADMIN.id, 'kev', 'all')).rejects.toMatchObject({ status: 409 });
  });
});

describe('follow feed', () => {
  it("shows a followed actor's articles, never ones from feeds people added", async () => {
    await addFollow(db(), ADMIN.id, 'actor', 'test-panda');
    const feed = await followFeed(db(), await listFollows(db(), ADMIN.id));
    expect(feed.articles.map(a => a.id)).toEqual([ARTICLE_ID]);
    expect(feed.articles[0].matchedBy).toEqual(['Test Panda']);
    expect(feed.articles.map(a => a.id)).not.toContain(PRIVATE_ARTICLE);
    expect(feed.kevs).toEqual([]);
  });

  it('matches industries and whole-word topic terms', async () => {
    await addFollow(db(), ADMIN.id, 'industry', 'Government');
    await addFollow(db(), ADMIN.id, 'topic', 'Threat Intelligence');
    const feed = await followFeed(db(), await listFollows(db(), ADMIN.id));
    expect(feed.articles.map(a => [a.id, a.matchedBy])).toEqual([[ARTICLE_ID, ['Industry: Government']]]);

    await testDb.pg.exec(`UPDATE articles SET summary = 'The group adapted its tooling.' WHERE id = '${ARTICLE_2}'`);
    const unrelated = await followFeed(db(), [{ id: 'x', type: 'topic', target: 'Threat Intelligence', label: '', createdAt: '' }]);
    // "APT" must not match inside "adapted".
    expect(unrelated.articles).toEqual([]);
  });

  it('lists all KEV entries or only ransomware-linked ones', async () => {
    await addFollow(db(), ADMIN.id, 'kev', 'ransomware');
    let feed = await followFeed(db(), await listFollows(db(), ADMIN.id));
    expect(feed.kevs.map(k => [k.cveID, k.matchedBy])).toEqual([['CVE-2024-0001', ['Ransomware-linked KEV']]]);

    await addFollow(db(), ADMIN.id, 'kev', 'all');
    feed = await followFeed(db(), await listFollows(db(), ADMIN.id));
    expect(feed.kevs.map(k => [k.cveID, k.matchedBy])).toEqual([
      ['CVE-2025-9999', ['KEV catalog']],
      ['CVE-2024-0001', ['Ransomware-linked KEV']],
    ]);
  });

  it('merges follow matches into the keyword feed, keeping every reason', () => {
    const followed = {
      articles: [{ id: 'a1', publishedAt: '2024-03-04T08:00:00.000Z', matchedBy: ['Test Panda'] } as any],
      kevs: [{ cveID: 'CVE-1', dateAdded: '2024-01-01T00:00:00.000Z', matchedBy: ['KEV catalog'] } as any],
    };
    const combined = combineFeeds({
      articles: [{ id: 'a1', publishedAt: new Date('2024-03-04T08:00:00Z') }, { id: 'a2', publishedAt: new Date('2024-03-10T08:00:00Z') }],
      kevs: [],
    }, followed);
    expect(combined.articles.map(a => [a.id, a.matchedBy])).toEqual([['a2', ['Keyword']], ['a1', ['Keyword', 'Test Panda']]]);
    expect(combined.kevs.map(k => k.cveID)).toEqual(['CVE-1']);
  });
});
