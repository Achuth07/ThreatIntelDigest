import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { useTestDb } from '../helpers/db.js';
import { ADMIN, OTHER_USER, SEED_SQL } from '../helpers/seed.js';
import { getDb } from '../../server/db.js';
import { addFollow, followFeed, listFollows } from '../../server/follows.js';
import {
  ProjectError, createProject, deleteProject, ensureDefaultProject, listProjects, projectOverview, resolveProject, updateProject,
} from '../../server/projects.js';
import { FOLLOW_PLANS } from '../../shared/follows.js';
import { checkProjectInput, slugify } from '../../shared/projects.js';

// Projects (WHA-83), against the in-process Postgres with the shared seed: Fortinet FortiOS has
// CVE-2024-0001 (in KEV); Apache HTTP Server has CVE-2024-0002 and CVE-2024-0003.

const testDb = useTestDb();
const db = () => getDb() as any;

describe('project input', () => {
  it('checks names and descriptions, and makes slugs', () => {
    expect(checkProjectInput({ name: '  Client   A ' }, true)).toEqual({ ok: true, name: 'Client A' });
    expect(checkProjectInput({}, true)).toMatchObject({ ok: false, field: 'name' });
    expect(checkProjectInput({ name: 'x'.repeat(61) }, true)).toMatchObject({ ok: false, field: 'name' });
    expect(checkProjectInput({ active: 'no' }, false)).toMatchObject({ ok: false, field: 'active' });
    expect(checkProjectInput({ description: ' prod ' }, false)).toEqual({ ok: true, description: 'prod' });
    expect(slugify('Client A — Prod')).toBe('client-a-prod');
    expect(slugify('Café Ünïcode')).toBe('cafe-unicode');
    expect(slugify('!!!')).toBe('project');
  });
});

describe('projects', () => {
  it('creates the default project once, when first needed', async () => {
    const first = await ensureDefaultProject(db(), ADMIN.id);
    const again = await ensureDefaultProject(db(), ADMIN.id);
    expect(again.id).toBe(first.id);
    expect(first).toMatchObject({ name: 'Default', slug: 'default', isDefault: true, active: true });
    expect((await listProjects(db(), ADMIN.id)).map(p => p.slug)).toEqual(['default']);
  });

  it('gives two projects with different technology separate feeds', async () => {
    const clientA = await createProject(db(), ADMIN.id, { name: 'Client A', description: 'Web servers' });
    const clientB = await createProject(db(), ADMIN.id, { name: 'Client B' });
    await addFollow(db(), ADMIN.id, clientA.id, { type: 'product', vendor: 'apache', product: 'http_server' });
    await addFollow(db(), ADMIN.id, clientB.id, { type: 'vendor', vendor: 'fortinet' });

    const feedA = await followFeed(db(), await listFollows(db(), ADMIN.id, clientA.id));
    const feedB = await followFeed(db(), await listFollows(db(), ADMIN.id, clientB.id));
    expect(feedA.cves.map(c => c.id)).toEqual(['CVE-2024-0003', 'CVE-2024-0002']);
    expect(feedA.kevs).toEqual([]);
    expect(feedB.cves.map(c => c.id)).toEqual(['CVE-2024-0001']);
    expect(feedB.kevs.map(k => k.cveID)).toEqual(['CVE-2024-0001']);
    // The default project follows nothing.
    const defaultProject = await ensureDefaultProject(db(), ADMIN.id);
    expect(await listFollows(db(), ADMIN.id, defaultProject.id)).toEqual([]);
  });

  it('lets two projects follow the same thing', async () => {
    const a = await createProject(db(), ADMIN.id, { name: 'A' });
    const b = await createProject(db(), ADMIN.id, { name: 'B' });
    expect((await addFollow(db(), ADMIN.id, a.id, { type: 'vendor', vendor: 'apache' })).created).toBe(true);
    expect((await addFollow(db(), ADMIN.id, b.id, { type: 'vendor', vendor: 'apache' })).created).toBe(true);
    expect((await addFollow(db(), ADMIN.id, b.id, { type: 'vendor', vendor: 'apache' })).created).toBe(false);
  });

  it('gives each project a free slug, never "default"', async () => {
    expect((await createProject(db(), ADMIN.id, { name: 'Default' })).slug).toBe('default-2');
    expect((await createProject(db(), ADMIN.id, { name: 'Prod' })).slug).toBe('prod');
    expect((await createProject(db(), ADMIN.id, { name: 'prod' })).slug).toBe('prod-2');
    // Slugs are per owner.
    expect((await createProject(db(), OTHER_USER.id, { name: 'Prod' })).slug).toBe('prod');
  });

  it(`stops at ${FOLLOW_PLANS.free.projects} projects, counting the default one`, async () => {
    for (let n = 1; n < FOLLOW_PLANS.free.projects; n++) await createProject(db(), ADMIN.id, { name: `Project ${n}` });
    await expect(createProject(db(), ADMIN.id, { name: 'One more' })).rejects.toMatchObject({ status: 409 });
  });

  it('renames and pauses projects, but never pauses or deletes the default one', async () => {
    const project = await createProject(db(), ADMIN.id, { name: 'Lab' });
    const updated = await updateProject(db(), ADMIN.id, project.id, { name: 'Lab 2', description: 'Test hosts', active: false });
    expect(updated).toMatchObject({ name: 'Lab 2', description: 'Test hosts', active: false, slug: 'lab' });

    const defaultProject = await ensureDefaultProject(db(), ADMIN.id);
    await expect(updateProject(db(), ADMIN.id, defaultProject.id, { active: false })).rejects.toMatchObject({ status: 409 });
    await expect(deleteProject(db(), ADMIN.id, defaultProject.id)).rejects.toMatchObject({ status: 409 });
    expect((await updateProject(db(), ADMIN.id, defaultProject.id, { name: 'Home' })).name).toBe('Home');
  });

  it('deletes a project with its follows and channels', async () => {
    const project = await createProject(db(), ADMIN.id, { name: 'Temp' });
    await addFollow(db(), ADMIN.id, project.id, { type: 'kev', target: 'all' });
    const { rows: before } = await testDb.pg.query<any>(`SELECT count(*)::int AS n FROM subscriptions WHERE project_id = '${project.id}'`);
    expect(before[0].n).toBe(1);
    await deleteProject(db(), ADMIN.id, project.id);
    const { rows: after } = await testDb.pg.query<any>(`SELECT count(*)::int AS n FROM subscriptions WHERE project_id = '${project.id}'`);
    expect(after[0].n).toBe(0);
    await expect(resolveProject(db(), ADMIN.id, project.id)).rejects.toMatchObject({ status: 404 });
  });

  it("keeps each user to their own projects", async () => {
    const mine = await createProject(db(), ADMIN.id, { name: 'Mine' });
    await expect(resolveProject(db(), OTHER_USER.id, mine.id)).rejects.toBeInstanceOf(ProjectError);
    await expect(resolveProject(db(), OTHER_USER.id, mine.id)).rejects.toMatchObject({ status: 404 });
    await expect(updateProject(db(), OTHER_USER.id, mine.id, { name: 'Theirs' })).rejects.toMatchObject({ status: 404 });
    await expect(deleteProject(db(), OTHER_USER.id, mine.id)).rejects.toMatchObject({ status: 404 });
    await expect(resolveProject(db(), ADMIN.id, 'not-a-uuid')).rejects.toMatchObject({ status: 400 });
    // No project named means the default one.
    expect((await resolveProject(db(), OTHER_USER.id, undefined)).isDefault).toBe(true);
  });

  it('counts new, critical and KEV CVEs for the overview', async () => {
    const project = await createProject(db(), ADMIN.id, { name: 'Edge' });
    expect(await projectOverview(db(), ADMIN.id, project)).toEqual({
      follows: 0, technology: 0, channels: 0, newThisWeek: 0, critical30d: 0, kev: 0,
    });
    await addFollow(db(), ADMIN.id, project.id, { type: 'vendor', vendor: 'fortinet' });
    await addFollow(db(), ADMIN.id, project.id, { type: 'product', vendor: 'apache', product: 'http_server' });
    await addFollow(db(), ADMIN.id, project.id, { type: 'kev', target: 'all' });
    // Make two of the matched CVEs recent: CVE-2024-0001 (critical, KEV) now, CVE-2024-0002 20 days ago.
    await testDb.pg.query<any>(`UPDATE vulnerabilities SET published_date = now() WHERE id = 'CVE-2024-0001'`);
    await testDb.pg.query<any>(`UPDATE vulnerabilities SET published_date = now() - interval '20 days' WHERE id = 'CVE-2024-0002'`);
    expect(await projectOverview(db(), ADMIN.id, project)).toEqual({
      follows: 3, technology: 2, channels: 0, newThisWeek: 1, critical30d: 2, kev: 1,
    });
  });
});

describe('024 and 025 projects migrations', () => {
  it("moves existing follows and channels into a default project, and keeps the old code working in between", async () => {
    const read = (name: string) => readFileSync(path.resolve(__dirname, '../../migrations', name), 'utf8');
    const pg = new PGlite();
    await pg.exec(readFileSync(path.resolve(__dirname, '../fixtures/schema.sql'), 'utf8'));
    for (const name of ['018_change_event_recorded_at.sql', '019_api_usage.sql', '020_dataset_status.sql', '021_notification_channels.sql', '022_cwe_catalog.sql', '023_subscriptions.sql']) {
      await pg.exec(read(name));
    }
    await pg.exec(SEED_SQL);
    // State before the migration: follows for both users, a channel for the admin.
    await pg.exec(`
      INSERT INTO subscriptions (user_id, target_type, target_id) VALUES
        (${ADMIN.id}, 'kev', 'all'), (${ADMIN.id}, 'vendor', '1'), (${OTHER_USER.id}, 'kev', 'all');
      INSERT INTO notification_channels (id, user_id, type, name, config_encrypted, target_hint)
        VALUES ('11111111-1111-4111-8111-111111111111', ${ADMIN.id}, 'slack', 'Ops', 'x', 'hooks.slack.com/…');`);

    await pg.exec(read('024_projects.sql'));
    // Running it again changes nothing.
    await pg.exec(read('024_projects.sql'));

    // Between the two steps the code from before projects still runs: its inserts name no project
    // and use the old per-user unique index.
    await pg.exec(`
      INSERT INTO subscriptions (user_id, target_type, target_id) VALUES (${ADMIN.id}, 'topic', 'Ransomware')
      ON CONFLICT (user_id, target_type, target_id) DO NOTHING;
      INSERT INTO notification_channels (id, user_id, type, name, config_encrypted, target_hint)
        VALUES ('22222222-2222-4222-8222-222222222222', ${OTHER_USER.id}, 'discord', 'Alerts', 'x', 'discord.com/…');`);
    const { rows: unassigned } = await pg.query<{ n: number }>(`
      SELECT (SELECT count(*) FROM subscriptions WHERE project_id IS NULL) + (SELECT count(*) FROM notification_channels WHERE project_id IS NULL) AS n`);
    expect(Number(unassigned[0].n)).toBe(0);

    await pg.exec(read('025_projects_finalize.sql'));
    await pg.exec(read('025_projects_finalize.sql'));
    await expect(pg.exec(`INSERT INTO subscriptions (user_id, target_type, target_id) VALUES (${ADMIN.id}, 'kev', 'ransomware')`))
      .rejects.toThrow(/project_id/);

    const { rows: projects } = await pg.query<{ owner_user_id: number; slug: string; is_default: boolean }>(
      'SELECT owner_user_id, slug, is_default FROM projects ORDER BY owner_user_id');
    expect(projects).toEqual([
      { owner_user_id: ADMIN.id, slug: 'default', is_default: true },
      { owner_user_id: OTHER_USER.id, slug: 'default', is_default: true },
    ]);
    const { rows: orphans } = await pg.query<{ n: number }>(`
      SELECT (SELECT count(*) FROM subscriptions s JOIN projects p ON p.id = s.project_id WHERE p.owner_user_id <> s.user_id)
           + (SELECT count(*) FROM notification_channels c JOIN projects p ON p.id = c.project_id WHERE p.owner_user_id <> c.user_id) AS n`);
    expect(Number(orphans[0].n)).toBe(0);
    const { rows: channels } = await pg.query<{ user_id: number; in_default: boolean }>(`
      SELECT c.user_id, p.is_default AS in_default FROM notification_channels c JOIN projects p ON p.id = c.project_id ORDER BY c.user_id`);
    expect(channels).toEqual([{ user_id: ADMIN.id, in_default: true }, { user_id: OTHER_USER.id, in_default: true }]);
    const { rows: follows } = await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM subscriptions`);
    expect(follows[0].n).toBe(4);
    await pg.close();
  });
});
