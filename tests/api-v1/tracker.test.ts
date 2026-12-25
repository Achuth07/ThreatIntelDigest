import { beforeEach, describe, expect, it } from 'vitest';
import { useTestDb } from '../helpers/db.js';
import { ADMIN, OTHER_USER } from '../helpers/seed.js';
import { getDb } from '../../server/db.js';
import { addFollow } from '../../server/follows.js';
import { createProject, deleteProject, ensureDefaultProject, removeProjectMember, resolveProject, setProjectMember } from '../../server/projects.js';
import { getTracked, listTracked, updateTracked } from '../../server/tracker.js';
import type { Project } from '../../shared/projects.js';

// The CVE tracker (WHA-88). In the seed, FortiOS has CVE-2024-0001 (10.0, in KEV, due 2024-03-26) and
// Apache HTTP Server has CVE-2024-0002 (9.9) and CVE-2024-0003 (7.5 from CISA).

const testDb = useTestDb();
const db = () => getDb() as any;
let project: Project;
let team: Project;
const listed = (query: Record<string, unknown> = {}, p = project) => listTracked(db(), ADMIN.id, p, { days: '0', ...query });
const ids = async (query: Record<string, unknown> = {}) => (await listed(query)).cves.map(c => c.cveId);
const set = (cveIds: string | string[], change: Record<string, unknown>, p = project, user = ADMIN.id) => updateTracked(db(), user, p, { cveIds: [cveIds].flat(), ...change });
const [KEV, HIGH, MID] = ['CVE-2024-0001', 'CVE-2024-0002', 'CVE-2024-0003'];

beforeEach(async () => {
  await testDb.pg.exec(`TRUNCATE organizations CASCADE`);
  project = await ensureDefaultProject(db(), ADMIN.id);
  await addFollow(db(), ADMIN.id, project.id, { type: 'vendor', target: '1' });
  await addFollow(db(), ADMIN.id, project.id, { type: 'product', target: '2' });
  const { rows: [org] } = await testDb.pg.query<{ id: string }>(`INSERT INTO organizations (name) VALUES ('Acme') RETURNING id`);
  await testDb.pg.exec(`INSERT INTO memberships (organization_id, user_id, role) VALUES ('${org.id}', ${ADMIN.id}, 'owner'), ('${org.id}', ${OTHER_USER.id}, 'member')`);
  team = await createProject(db(), ADMIN.id, { name: 'Team', organization: org.id });
});

describe('triage', () => {
  it('lists matching CVEs nobody has decided on, KEV first, and moves one to resolved with history', async () => {
    const triage = await listed({ view: 'triage' });
    expect(triage.cves.map(c => c.cveId)).toEqual([KEV, HIGH, MID]);
    expect(triage).toMatchObject({ total: 3, counts: { open: 0, closed: 0, flagged: 0 }, followsTechnology: true, people: [{ userId: ADMIN.id, name: 'Admin' }] });
    expect(triage.cves[0]).toMatchObject({
      status: null, cvss: 10, kev: true, ransomware: true, dueDate: '2024-03-26', overdue: true, matched: ['Fortinet'], name: 'Fortinet FortiOS Authentication Bypass Vulnerability',
    });

    await set(KEV, { status: 'to_evaluate' });
    expect(await ids({ view: 'triage' })).toEqual([HIGH, MID]);
    expect(await ids()).toEqual([KEV]);
    await set(KEV, { status: 'remediation_in_progress', assigneeId: ADMIN.id });
    await set(KEV, { status: 'resolved', note: ' Patched to 7.4.3 ' });
    expect(await ids()).toEqual([]);
    expect(await ids({ view: 'closed' })).toEqual([KEV]);

    const { cve, events } = await getTracked(db(), project, KEV.toLowerCase());
    expect(cve).toMatchObject({ status: 'resolved', note: 'Patched to 7.4.3', assignee: { userId: ADMIN.id, name: 'Admin' }, flags: [], overdue: false });
    expect(events.map(e => [e.by, e.changes])).toEqual([
      ['Admin', { status: { from: 'remediation_in_progress', to: 'resolved' }, note: true }],
      ['Admin', { status: { from: 'to_evaluate', to: 'remediation_in_progress' }, assignee: { from: null, to: 'Admin' } }],
      ['Admin', { status: { from: null, to: 'to_evaluate' } }],
    ]);
  });

  it('limits triage by age, counting the date a CVE entered KEV', async () => {
    expect(await ids({ view: 'triage', days: '30' })).toEqual([]);
    await testDb.pg.exec(`UPDATE known_exploited_vulnerabilities SET date_added = current_date WHERE cve_id = '${KEV}'`);
    try {
      expect(await ids({ view: 'triage', days: '30' })).toEqual([KEV]);
    } finally {
      await testDb.pg.exec(`UPDATE known_exploited_vulnerabilities SET date_added = '2024-03-05' WHERE cve_id = '${KEV}'`);
    }
  });

  it('is empty for a project that follows no technology, which can still track any CVE', async () => {
    expect(await listed({ view: 'triage' }, team)).toMatchObject({ cves: [], total: 0, followsTechnology: false });
    await set(['CVE-2024-0006', 'CVE-2025-9999'], { status: 'pending_review' }, team); // no score; in KEV but not in the CVE table
    expect((await listed({}, team)).cves.map(c => [c.cveId, c.cvss, c.overdue])).toEqual([['CVE-2025-9999', null, false], ['CVE-2024-0006', null, false]]);
  });
});

describe('changes', () => {
  it('changes many at once, and records nothing when nothing changes', async () => {
    expect(await set([KEV, HIGH, MID, MID], { status: 'to_evaluate' })).toEqual({ changed: 3 });
    expect(await set([KEV, HIGH], { status: 'to_evaluate' })).toEqual({ changed: 0 });
    expect(await set([KEV, HIGH, MID], { assigneeId: null })).toEqual({ changed: 0 });
    expect((await getTracked(db(), project, HIGH)).events).toHaveLength(1);
    expect(await set(HIGH, { assigneeId: ADMIN.id })).toEqual({ changed: 1 });
    expect(await ids({ assignee: 'me' })).toEqual([HIGH]);
    expect(await ids({ assignee: 'none' })).toEqual([KEV, MID]);
  });

  it('starts tracking a CVE when it is only assigned or noted', async () => {
    await set(HIGH, { note: 'Ask ops' });
    expect((await getTracked(db(), project, HIGH))).toMatchObject({ cve: { status: 'to_evaluate' }, events: [{ changes: { status: { from: null, to: 'to_evaluate' }, note: true } }] });
  });

  it('filters by status, score, KEV, overdue and text', async () => {
    await set([KEV, HIGH, MID], { status: 'to_evaluate' });
    await set(MID, { status: 'pending_review', note: '100% internal' });
    expect(await ids({ status: 'pending_review' })).toEqual([MID]);
    expect(await ids({ min_cvss: '9' })).toEqual([KEV, HIGH]);
    expect(await ids({ kev: '1' })).toEqual([KEV]);
    expect(await ids({ overdue: '1' })).toEqual([KEV]);
    expect(await ids({ q: 'fortios' })).toEqual([KEV]);
    expect(await ids({ q: '0002' })).toEqual([HIGH]);
    expect(await ids({ q: '100%' })).toEqual([MID]);
    expect(await ids({ q: '%' })).toEqual([MID]);
    expect(await ids({ page: '2' })).toEqual([]);
  });

  it('refuses bad input and unknown CVEs, changing nothing', async () => {
    for (const change of [{ status: 'done' }, { status: 'constructor' }, { assigneeId: 'x' }, { note: 'x'.repeat(2001) }, {}]) await expect(set(KEV, change)).rejects.toMatchObject({ status: 400 });
    await expect(updateTracked(db(), ADMIN.id, project, { cveIds: Array(101).fill(KEV), status: 'resolved' })).rejects.toMatchObject({ status: 400 });
    await expect(set([], { status: 'resolved' })).rejects.toMatchObject({ status: 400 });
    await expect(set([KEV, 'CVE-2099-1234'], { status: 'resolved' })).rejects.toMatchObject({ status: 404 });
    await expect(getTracked(db(), project, 'nope')).rejects.toMatchObject({ status: 404 });
    for (const query of [{ view: 'all' }, { status: 'x' }, { assignee: 'x' }, { min_cvss: 'x' }, { days: '7' }, { page: '0' }]) await expect(listed(query)).rejects.toMatchObject({ status: 400 });
    expect((await listed()).counts).toEqual({ open: 0, closed: 0, flagged: 0 });
  });
});

describe('closed CVEs that change', () => {
  const kevRow = (id: string) => `INSERT INTO known_exploited_vulnerabilities (cve_id, vendor_project, product, vulnerability_name, date_added, short_description, required_action, due_date, known_ransomware_campaign_use, notes)
    VALUES ('${id}', 'Apache', 'HTTP Server', 'Test', current_date, 'x', 'x', current_date + 21, 'Unknown', '')`;

  it('flags them when they enter KEV or score higher, until someone looks again', async () => {
    await set([HIGH, MID], { status: 'resolved' });
    await set('CVE-2024-0004', { status: 'not_applicable' });
    await set('CVE-2024-0006', { status: 'risk_accepted' }); // no score when closed
    expect((await listed()).counts).toEqual({ open: 0, closed: 4, flagged: 0 });
    try {
      await testDb.pg.exec(`${kevRow(HIGH)}; ${kevRow('CVE-2024-0004')}; UPDATE cve_scores SET cvss3_score = 8.8 WHERE cve_id = '${MID}'; UPDATE vulnerabilities SET cvss_v3_score = '5.0' WHERE id = 'CVE-2024-0006'`);
      const open = await listed();
      expect(open.cves.map(c => [c.cveId, c.status, c.flags])).toEqual([[HIGH, 'resolved', ['kev']], [MID, 'resolved', ['score']]]);
      expect(open.counts).toEqual({ open: 2, closed: 4, flagged: 2 });
      await testDb.pg.exec(`UPDATE vulnerabilities SET cvss_v3_score = '7.0' WHERE id = 'CVE-2024-0006'`);
      expect(await ids({ flagged: '1' })).toEqual([HIGH, MID, 'CVE-2024-0006']);

      await set(HIGH, { reviewed: true });
      expect((await getTracked(db(), project, HIGH))).toMatchObject({ cve: { status: 'resolved', flags: [] }, events: [{ changes: { reviewed: true } }, {}] });
      await set(MID, { status: 'analysis_in_progress' });
      expect((await getTracked(db(), project, MID)).cve).toMatchObject({ status: 'analysis_in_progress', flags: [] });
      // A note alone is not another look.
      await set('CVE-2024-0006', { note: 'hm' });
      expect(await ids({ flagged: '1' })).toEqual(['CVE-2024-0006']);
    } finally {
      await testDb.pg.exec(`DELETE FROM known_exploited_vulnerabilities WHERE cve_id IN ('${HIGH}', 'CVE-2024-0004'); UPDATE cve_scores SET cvss3_score = 7.5 WHERE cve_id = '${MID}'; UPDATE vulnerabilities SET cvss_v3_score = NULL WHERE id = 'CVE-2024-0006'`);
    }
  });
});

describe('people', () => {
  it('assigns only people who can see the project, and unassigns them when they leave it', async () => {
    await expect(set(KEV, { assigneeId: OTHER_USER.id }, team)).rejects.toMatchObject({ status: 400 });
    await setProjectMember(db(), ADMIN.id, team.id, OTHER_USER.id, 'viewer');
    await set(KEV, { assigneeId: OTHER_USER.id }, team);
    expect((await listed({}, team)).cves[0].assignee).toEqual({ userId: OTHER_USER.id, name: 'Member' });
    await removeProjectMember(db(), ADMIN.id, team.id, OTHER_USER.id);
    expect((await listed({}, team)).cves[0].assignee).toBeNull();
  });

  it('lets viewers look but not change, and hides the project from everyone else', async () => {
    await expect(resolveProject(db(), OTHER_USER.id, team.id)).rejects.toMatchObject({ status: 404 });
    await setProjectMember(db(), ADMIN.id, team.id, OTHER_USER.id, 'viewer');
    await expect(resolveProject(db(), OTHER_USER.id, team.id, 'project:edit')).rejects.toMatchObject({ status: 403 });
    await setProjectMember(db(), ADMIN.id, team.id, OTHER_USER.id, 'contributor');
    const theirs = await resolveProject(db(), OTHER_USER.id, team.id, 'project:edit');
    await set(KEV, { status: 'resolved' }, theirs, OTHER_USER.id);
    expect((await getTracked(db(), team, KEV)).events[0].by).toBe('Member');
    // Each project keeps its own decisions, and takes them with it.
    expect((await getTracked(db(), project, KEV)).cve.status).toBeNull();
    await deleteProject(db(), ADMIN.id, team.id);
    expect((await testDb.pg.query('SELECT 1 FROM cve_tracker_events')).rows).toHaveLength(0);
  });
});
