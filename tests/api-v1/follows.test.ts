import { describe, expect, it } from 'vitest';
import { useTestDb } from '../helpers/db.js';
import { ADMIN, ARTICLE_2, ARTICLE_ID, OTHER_USER, PRIVATE_ARTICLE } from '../helpers/seed.js';
import { getDb } from '../../server/db.js';
import { FollowError, addFollow, combineFeeds, convertKeyword, followFeed, keywordVendorMatches, listFollows, removeFollow, searchCatalog } from '../../server/follows.js';
import { FOLLOW_PLANS, MAX_FOLLOWS } from '../../shared/follows.js';
import { ensureDefaultProject } from '../../server/projects.js';

// Follows (WHA-80), against the in-process Postgres with the shared seed: Test Panda is linked to a
// curated article (ARTICLE_ID) and to one from a feed someone added (PRIVATE_ARTICLE).

const testDb = useTestDb();
const db = () => getDb() as any;
// Follows belong to a project (WHA-83); these tests use each user's default project.
const project = async (userId: number) => (await ensureDefaultProject(db(), userId)).id;

describe('follows', () => {
  it('adds, lists and removes follows, with labels', async () => {
    const actor = await addFollow(db(), ADMIN.id, await project(ADMIN.id), { type: 'actor', target: 'test-panda' });
    expect(actor.created).toBe(true);
    expect(actor.follow).toMatchObject({ type: 'actor', target: 'test-panda', label: 'Test Panda' });
    await addFollow(db(), ADMIN.id, await project(ADMIN.id), { type: 'kev', target: 'ransomware' });
    await addFollow(db(), ADMIN.id, await project(ADMIN.id), { type: 'topic', target: 'ransomware' });

    const follows = await listFollows(db(), ADMIN.id, await project(ADMIN.id));
    expect(follows.map(f => [f.type, f.target, f.label])).toEqual([
      ['actor', 'test-panda', 'Test Panda'],
      ['kev', 'ransomware', 'Ransomware-linked KEV entries'],
      ['topic', 'Ransomware', 'Ransomware'],
    ]);

    expect(await removeFollow(db(), ADMIN.id, actor.follow.id)).toBe(true);
    expect((await listFollows(db(), ADMIN.id, await project(ADMIN.id))).map(f => f.type)).toEqual(['kev', 'topic']);
  });

  it('returns the existing follow when following twice', async () => {
    const first = await addFollow(db(), ADMIN.id, await project(ADMIN.id), { type: 'industry', target: 'energy' });
    const again = await addFollow(db(), ADMIN.id, await project(ADMIN.id), { type: 'industry', target: 'Energy' });
    expect(again.created).toBe(false);
    expect(again.follow.id).toBe(first.follow.id);
    expect(await listFollows(db(), ADMIN.id, await project(ADMIN.id))).toHaveLength(1);
  });

  it('rejects unknown actors and invalid targets', async () => {
    await expect(addFollow(db(), ADMIN.id, await project(ADMIN.id), { type: 'actor', target: 'no-such-actor' })).rejects.toMatchObject({ status: 404 });
    await expect(addFollow(db(), ADMIN.id, await project(ADMIN.id), { type: 'kev', target: 'everything' })).rejects.toBeInstanceOf(FollowError);
    await expect(addFollow(db(), ADMIN.id, await project(ADMIN.id), { type: 'vendor', target: 'apache' })).rejects.toMatchObject({ status: 400 });
    await expect(addFollow(db(), ADMIN.id, await project(ADMIN.id), { type: 'vendor', vendor: 'no-such-vendor' })).rejects.toMatchObject({ status: 404 });
    await expect(addFollow(db(), ADMIN.id, await project(ADMIN.id), { type: 'product', target: '999' })).rejects.toMatchObject({ status: 404 });
    expect(await listFollows(db(), ADMIN.id, await project(ADMIN.id))).toEqual([]);
  });

  it('keeps each user to their own follows', async () => {
    const mine = await addFollow(db(), ADMIN.id, await project(ADMIN.id), { type: 'actor', target: 'apt29' });
    expect(await listFollows(db(), OTHER_USER.id, await project(OTHER_USER.id))).toEqual([]);
    expect(await removeFollow(db(), OTHER_USER.id, mine.follow.id)).toBe(false);
    expect(await removeFollow(db(), OTHER_USER.id, 'not-a-uuid')).toBe(false);
    expect(await listFollows(db(), ADMIN.id, await project(ADMIN.id))).toHaveLength(1);
  });

  it(`stops at ${MAX_FOLLOWS} follows`, async () => {
    const projectId = await project(ADMIN.id);
    await testDb.pg.exec(`INSERT INTO subscriptions (user_id, project_id, target_type, target_id)
      SELECT ${ADMIN.id}, '${projectId}', 'vendor', 'vendor-' || n FROM generate_series(1, ${MAX_FOLLOWS}) n`);
    await expect(addFollow(db(), ADMIN.id, await project(ADMIN.id), { type: 'kev', target: 'all' })).rejects.toMatchObject({ status: 409 });
  });
});

describe('follow feed', () => {
  it("shows a followed actor's articles, never ones from feeds people added", async () => {
    await addFollow(db(), ADMIN.id, await project(ADMIN.id), { type: 'actor', target: 'test-panda' });
    const feed = await followFeed(db(), await listFollows(db(), ADMIN.id, await project(ADMIN.id)));
    expect(feed.articles.map(a => a.id)).toEqual([ARTICLE_ID]);
    expect(feed.articles[0].matchedBy).toEqual(['Test Panda']);
    expect(feed.articles.map(a => a.id)).not.toContain(PRIVATE_ARTICLE);
    expect(feed.kevs).toEqual([]);
  });

  it('matches industries and whole-word topic terms', async () => {
    await addFollow(db(), ADMIN.id, await project(ADMIN.id), { type: 'industry', target: 'Government' });
    await addFollow(db(), ADMIN.id, await project(ADMIN.id), { type: 'topic', target: 'Threat Intelligence' });
    const feed = await followFeed(db(), await listFollows(db(), ADMIN.id, await project(ADMIN.id)));
    expect(feed.articles.map(a => [a.id, a.matchedBy])).toEqual([[ARTICLE_ID, ['Industry: Government']]]);

    await testDb.pg.exec(`UPDATE articles SET summary = 'The group adapted its tooling.' WHERE id = '${ARTICLE_2}'`);
    const unrelated = await followFeed(db(), [{ id: 'x', type: 'topic', target: 'Threat Intelligence', label: '', createdAt: '' }]);
    // "APT" must not match inside "adapted".
    expect(unrelated.articles).toEqual([]);
  });

  it('lists all KEV entries or only ransomware-linked ones', async () => {
    await addFollow(db(), ADMIN.id, await project(ADMIN.id), { type: 'kev', target: 'ransomware' });
    let feed = await followFeed(db(), await listFollows(db(), ADMIN.id, await project(ADMIN.id)));
    expect(feed.kevs.map(k => [k.cveID, k.matchedBy])).toEqual([['CVE-2024-0001', ['Ransomware-linked KEV']]]);

    await addFollow(db(), ADMIN.id, await project(ADMIN.id), { type: 'kev', target: 'all' });
    feed = await followFeed(db(), await listFollows(db(), ADMIN.id, await project(ADMIN.id)));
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

describe('technology follows (WHA-79)', () => {
  it('follows vendors and products by slug or catalog id, with labels and slugs', async () => {
    const product = await addFollow(db(), ADMIN.id, await project(ADMIN.id), { type: 'product', vendor: 'Apache', product: 'http_server' });
    expect(product.follow).toMatchObject({ type: 'product', target: '2', label: 'Apache HTTP Server', vendor: 'apache', product: 'http_server' });
    const again = await addFollow(db(), ADMIN.id, await project(ADMIN.id), { type: 'product', target: '2' });
    expect(again).toMatchObject({ created: false, follow: { id: product.follow.id } });
    const vendor = await addFollow(db(), ADMIN.id, await project(ADMIN.id), { type: 'vendor', vendor: 'fortinet' });
    expect(vendor.follow).toMatchObject({ target: '1', label: 'Fortinet', vendor: 'fortinet' });
    expect((await listFollows(db(), ADMIN.id, await project(ADMIN.id))).map(f => f.label)).toEqual(['Apache HTTP Server', 'Fortinet']);
  });

  it("shows exactly the CVEs affecting a followed product, and its vendor's through the vendor list", async () => {
    await addFollow(db(), ADMIN.id, await project(ADMIN.id), { type: 'product', vendor: 'apache', product: 'http_server' });
    let feed = await followFeed(db(), await listFollows(db(), ADMIN.id, await project(ADMIN.id)));
    expect(feed.cves.map(c => [c.id, c.matchedBy])).toEqual([
      ['CVE-2024-0003', ['Apache HTTP Server']],
      ['CVE-2024-0002', ['Apache HTTP Server']],
    ]);
    expect(feed.kevs).toEqual([]);

    await addFollow(db(), ADMIN.id, await project(ADMIN.id), { type: 'vendor', vendor: 'fortinet' });
    feed = await followFeed(db(), await listFollows(db(), ADMIN.id, await project(ADMIN.id)));
    expect(feed.cves.map(c => c.id)).toEqual(['CVE-2024-0003', 'CVE-2024-0002', 'CVE-2024-0001']);
    expect(feed.cves.find(c => c.id === 'CVE-2024-0001')).toMatchObject({ isKev: true, matchedBy: ['Fortinet'] });
    // KEV entries for followed technology.
    expect(feed.kevs.map(k => [k.cveID, k.matchedBy])).toEqual([['CVE-2024-0001', ['Fortinet']]]);
  });

  it('limits technology follows by plan', async () => {
    const limit = FOLLOW_PLANS.free.technology;
    const projectId = await project(ADMIN.id);
    await testDb.pg.exec(`INSERT INTO subscriptions (user_id, project_id, target_type, target_id)
      SELECT ${ADMIN.id}, '${projectId}', 'product', (1000 + n)::text FROM generate_series(1, ${limit}) n`);
    await expect(addFollow(db(), ADMIN.id, await project(ADMIN.id), { type: 'vendor', vendor: 'apache' })).rejects.toMatchObject({ status: 409 });
    // Other kinds of follow still fit under the overall limit.
    await expect(addFollow(db(), ADMIN.id, await project(ADMIN.id), { type: 'kev', target: 'all' })).resolves.toMatchObject({ created: true });
  });

  it('searches vendors and products by name, slug, or vendor then product', async () => {
    const labels = async (q: string) => (await searchCatalog(db(), q)).map(m => `${m.type}:${m.label}`);
    expect(await labels('apa')).toEqual(['vendor:Apache']);
    expect(await labels('http')).toEqual(['product:Apache HTTP Server']);
    expect(await labels('apache http')).toEqual(['product:Apache HTTP Server']);
    expect(await labels('forti')).toEqual(['vendor:Fortinet', 'product:Fortinet FortiOS']);
    expect(await labels('a')).toEqual([]);
    expect(await labels('%')).toEqual([]);
  });

  it('turns a watchlist keyword that names a vendor into a vendor follow', async () => {
    await testDb.pg.exec(`CREATE TABLE IF NOT EXISTS watchlist_items (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id integer NOT NULL, keyword text NOT NULL, created_at timestamp DEFAULT now());
      DELETE FROM watchlist_items;
      INSERT INTO watchlist_items (id, user_id, keyword) VALUES
        ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', ${ADMIN.id}, ' Apache '),
        ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', ${ADMIN.id}, 'ransomware AND hospital'),
        ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', ${OTHER_USER.id}, 'Fortinet');`);
    const matches = await keywordVendorMatches(db(), ADMIN.id, await project(ADMIN.id));
    expect(matches.map(m => [m.keyword, m.vendor])).toEqual([[' Apache ', 'apache']]);

    await expect(convertKeyword(db(), ADMIN.id, await project(ADMIN.id), 'cccccccc-cccc-4ccc-8ccc-cccccccccccc')).rejects.toMatchObject({ status: 404 });
    const follow = await convertKeyword(db(), ADMIN.id, await project(ADMIN.id), matches[0].keywordId);
    expect(follow).toMatchObject({ type: 'vendor', label: 'Apache' });
    const { rows } = await testDb.pg.query<{ keyword: string }>(`SELECT keyword FROM watchlist_items WHERE user_id = ${ADMIN.id}`);
    expect(rows.map(r => r.keyword)).toEqual(['ransomware AND hospital']);
    expect(await keywordVendorMatches(db(), ADMIN.id, await project(ADMIN.id))).toEqual([]);
  });

  it('merges technology CVEs into the keyword CVE list', () => {
    const combined = combineFeeds(
      { articles: [], kevs: [], cves: [{ id: 'CVE-1', publishedDate: '2024-01-01T00:00:00Z' }] },
      { articles: [], kevs: [], cves: [{ id: 'CVE-1', publishedDate: '2024-01-01T00:00:00Z', matchedBy: ['Apache HTTP Server'] } as any, { id: 'CVE-2', publishedDate: '2024-02-01T00:00:00Z', matchedBy: ['Fortinet'] } as any] },
    );
    expect(combined.cves.map(c => [c.id, c.matchedBy])).toEqual([['CVE-2', ['Fortinet']], ['CVE-1', ['Keyword', 'Apache HTTP Server']]]);
  });
});
