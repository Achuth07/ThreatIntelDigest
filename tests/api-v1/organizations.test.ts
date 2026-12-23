import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { useTestDb } from '../helpers/db.js';
import { call, sessionToken } from '../helpers/request.js';
import { ADMIN, OTHER_USER, SEED_SQL } from '../helpers/seed.js';
import { getDb } from '../../server/db.js';
import { addFollow, listFollows, removeFollow } from '../../server/follows.js';
import { createKey, listKeys, lookupKey, revokeKey } from '../../server/api-v1/api-keys.js';
import {
  OrgError, acceptInvitation, createInvitation, createOrganization, deleteOrganization, listInvitations, listMembers, listOrganizations,
  previewInvitation, removeMember, renameOrganization, resendInvitation, revokeInvitation, setMemberRole,
} from '../../server/organizations.js';
import {
  ProjectError, createProject, deleteProject, ensureDefaultProject, listProjectMembers, listProjects, removeProjectMember, resolveProject, setProjectMember, updateProject,
} from '../../server/projects.js';
import { createChannel, setNotificationIoForTests } from '../../server/notifications/service.js';
import type { OutgoingEmail } from '../../server/notifications/email.js';
import { FOLLOW_PLANS } from '../../shared/follows.js';
import { applyImport, previewImport } from '../../server/tech-import/index.js';

// Organizations, members, invitations and project members (WHA-87). The seed has two users:
// ADMIN (admin@test.local) and OTHER_USER (member@test.local). A third is added for some tests.

const testDb = useTestDb();
const db = () => getDb() as any;
const SITE = 'https://site.test';
const THIRD = { id: 3, email: 'third@test.local' };

let emails: OutgoingEmail[] = [];
beforeEach(async () => {
  emails = [];
  setNotificationIoForTests({
    email: async email => { emails.push(email); return { ok: true, status: 200, retryable: false }; },
    resolver: async () => [{ address: '93.184.216.34', family: 4 }],
  });
  await testDb.pg.exec(`INSERT INTO users (id, name, email) VALUES (${THIRD.id}, 'Third Person', '${THIRD.email}') ON CONFLICT (id) DO NOTHING`);
});
afterAll(() => setNotificationIoForTests(null));

const tokenOf = (link: string) => link.split('/invite/')[1];
const status = async (promise: Promise<unknown>) => {
  try { await promise; return 'ok'; } catch (error) {
    if (error instanceof OrgError || error instanceof ProjectError) return error.status;
    throw error;
  }
};

/** ADMIN's team organization with OTHER_USER as a member (invited and accepted). */
async function team(role: 'admin' | 'member' = 'member') {
  const org = await createOrganization(db(), ADMIN.id, { name: 'Acme Security' });
  const { link } = await createInvitation(db(), ADMIN.id, org.id, { email: OTHER_USER.email, role }, SITE);
  await acceptInvitation(db(), OTHER_USER.id, tokenOf(link));
  return org;
}

describe('organizations (WHA-87)', () => {
  it('lets an owner invite a member and assign a project, and the member sees only that project', async () => {
    const org = await createOrganization(db(), ADMIN.id, { name: 'Acme Security' });
    const assigned = await createProject(db(), ADMIN.id, { name: 'Client A', organization: org.id });
    const other = await createProject(db(), ADMIN.id, { name: 'Client B', organization: org.id });

    const { invitation, link, emailSent } = await createInvitation(db(), ADMIN.id, org.id, { email: 'Member@Test.local ', role: 'member' }, SITE);
    expect(invitation).toMatchObject({ email: OTHER_USER.email, role: 'member', expired: false });
    expect(emailSent).toBe(true);
    expect(emails).toHaveLength(1);
    expect(emails[0]).toMatchObject({ to: OTHER_USER.email, subject: 'Join Acme Security on WhatCyber' });
    expect(emails[0].text).toContain(link);
    expect(link).toMatch(/^https:\/\/site\.test\/invite\/[A-Za-z0-9_-]{43}$/);

    // No access until the invitation is accepted.
    expect((await listProjects(db(), OTHER_USER.id)).map(p => p.name)).toEqual(['Default']);
    expect(await status(resolveProject(db(), OTHER_USER.id, assigned.id))).toBe(404);
    expect(await previewInvitation(db(), tokenOf(link))).toMatchObject({ organization: 'Acme Security', role: 'member', email: OTHER_USER.email, status: 'open' });

    await acceptInvitation(db(), OTHER_USER.id, tokenOf(link));
    expect((await listOrganizations(db(), OTHER_USER.id)).map(o => [o.name, o.role])).toEqual([['Personal', 'owner'], ['Acme Security', 'member']]);
    // A member sees no project until added to one.
    expect((await listProjects(db(), OTHER_USER.id)).map(p => p.name)).toEqual(['Default']);

    await setProjectMember(db(), ADMIN.id, assigned.id, OTHER_USER.id, 'viewer');
    const seen = await listProjects(db(), OTHER_USER.id);
    expect(seen.map(p => [p.organizationName, p.name, p.role])).toEqual([['Personal', 'Default', 'project_admin'], ['Acme Security', 'Client A', 'viewer']]);
    expect(await status(resolveProject(db(), OTHER_USER.id, other.id))).toBe(404);
    // The owner still sees every project in the organization.
    expect((await listProjects(db(), ADMIN.id)).filter(p => p.organizationId === org.id).map(p => p.name)).toEqual(['Client A', 'Client B']);
  });

  it('shares a project\'s follows with everyone in it, and lets only contributors change them', async () => {
    const org = await team();
    const project = await createProject(db(), ADMIN.id, { name: 'Client A', organization: org.id });
    const { follow } = await addFollow(db(), ADMIN.id, project.id, { type: 'vendor', vendor: 'fortinet' });
    await setProjectMember(db(), ADMIN.id, project.id, OTHER_USER.id, 'viewer');

    const asMember = await resolveProject(db(), OTHER_USER.id, project.id);
    expect((await listFollows(db(), asMember.id)).map(f => f.label)).toEqual(['Fortinet']);
    expect(await status(resolveProject(db(), OTHER_USER.id, project.id, 'project:edit'))).toBe(403);

    await setProjectMember(db(), ADMIN.id, project.id, OTHER_USER.id, 'contributor');
    await resolveProject(db(), OTHER_USER.id, project.id, 'project:edit');
    // A contributor removes a follow someone else added.
    expect(await removeFollow(db(), project.id, follow.id)).toBe(true);
    expect(await status(resolveProject(db(), OTHER_USER.id, project.id, 'project:manage'))).toBe(403);
    expect(await status(updateProject(db(), OTHER_USER.id, project.id, { name: 'Mine' }))).toBe(403);

    await setProjectMember(db(), ADMIN.id, project.id, OTHER_USER.id, 'project_admin');
    expect((await updateProject(db(), OTHER_USER.id, project.id, { name: 'Client A (prod)' })).name).toBe('Client A (prod)');
    // Deleting a project, and creating one, stay with owners and admins.
    expect(await status(deleteProject(db(), OTHER_USER.id, project.id))).toBe(403);
    expect(await status(createProject(db(), OTHER_USER.id, { name: 'Side project', organization: org.id }))).toBe(403);
  });

  it('imports technology into a shared project for contributors, replacing the project\'s list', async () => {
    const org = await team();
    const shared = await createProject(db(), ADMIN.id, { name: 'Client A', organization: org.id });
    const vendor = { id: 1 }; // Fortinet, from the seed
    await addFollow(db(), ADMIN.id, shared.id, { type: 'kev', target: 'all' });
    const owners = await addFollow(db(), ADMIN.id, shared.id, { type: 'vendor', target: String(vendor.id) });

    await setProjectMember(db(), ADMIN.id, shared.id, OTHER_USER.id, 'viewer');
    expect(await status(applyImport(db(), OTHER_USER.id, shared.id, { mode: 'replace', targets: [{ type: 'vendor', id: vendor.id }] }))).toBe(403);
    expect(await status(previewImport(db(), OTHER_USER.id, shared.id, 'cpe:2.3:a:x:y:1:*:*:*:*:*:*:*'))).toBe(403);
    expect(await status(applyImport(db(), THIRD.id, shared.id, { mode: 'add', targets: [{ type: 'vendor', id: vendor.id }] }))).toBe(404);

    await setProjectMember(db(), ADMIN.id, shared.id, OTHER_USER.id, 'contributor');
    // Replacing with the same vendor keeps the owner's follow; KEV is never touched.
    expect(await applyImport(db(), OTHER_USER.id, shared.id, { mode: 'replace', targets: [{ type: 'vendor', id: vendor.id }] })).toEqual({ added: 0, removed: 0, total: 1 });
    const follows = await listFollows(db(), shared.id);
    expect(follows.map(f => f.type).sort()).toEqual(['kev', 'vendor']);
    expect(follows.find(f => f.type === 'vendor')!.id).toBe(owners.follow.id);
  });

  it('lists who works in a project, and adds only organization members', async () => {
    const org = await team();
    const project = await createProject(db(), ADMIN.id, { name: 'Client A', organization: org.id });
    expect((await listProjectMembers(db(), ADMIN.id, project.id)).map(m => [m.email, m.role, m.inherited])).toEqual([
      [ADMIN.email, 'project_admin', true], [OTHER_USER.email, null, false],
    ]);
    expect(await status(setProjectMember(db(), ADMIN.id, project.id, THIRD.id, 'viewer'))).toBe(404);
    expect(await status(setProjectMember(db(), ADMIN.id, project.id, ADMIN.id, 'viewer'))).toBe(409);
    expect(await status(setProjectMember(db(), ADMIN.id, project.id, OTHER_USER.id, 'boss'))).toBe(400);
    await setProjectMember(db(), ADMIN.id, project.id, OTHER_USER.id, 'viewer');
    // A viewer sees who else is in the project, but not the members who are not.
    expect((await listProjectMembers(db(), OTHER_USER.id, project.id)).map(m => m.email)).toEqual([ADMIN.email, OTHER_USER.email]);
    expect(await status(setProjectMember(db(), OTHER_USER.id, project.id, OTHER_USER.id, 'project_admin'))).toBe(403);
    expect((await listMembers(db(), ADMIN.id, org.id)).find(m => m.userId === OTHER_USER.id)?.projects).toEqual([{ id: project.id, role: 'viewer' }]);
  });

  it('takes away channels and assignments with access', async () => {
    const org = await team();
    const project = await createProject(db(), ADMIN.id, { name: 'Client A', organization: org.id });
    await setProjectMember(db(), ADMIN.id, project.id, OTHER_USER.id, 'viewer');
    const channel = async () => (await createChannel(db(), { id: OTHER_USER.id, email: OTHER_USER.email, google: false },
      { projectId: project.id, type: 'webhook', name: 'Mine', url: 'https://hooks.example.com/in' }, SITE)).row;
    const channels = async () => Number((await testDb.pg.query<{ n: number }>(`SELECT count(*) AS n FROM notification_channels WHERE user_id = ${OTHER_USER.id}`)).rows[0].n);

    await channel();
    await removeProjectMember(db(), ADMIN.id, project.id, OTHER_USER.id);
    expect(await channels()).toBe(0);

    // Promoted to admin they see every project; demoted, the unassigned ones go again.
    await setMemberRole(db(), ADMIN.id, org.id, OTHER_USER.id, 'admin');
    await channel();
    await setMemberRole(db(), ADMIN.id, org.id, OTHER_USER.id, 'member');
    expect(await channels()).toBe(0);
    expect(await status(resolveProject(db(), OTHER_USER.id, project.id))).toBe(404);

    await setProjectMember(db(), ADMIN.id, project.id, OTHER_USER.id, 'viewer');
    await channel();
    await removeMember(db(), ADMIN.id, org.id, OTHER_USER.id);
    expect(await channels()).toBe(0);
    expect(Number((await testDb.pg.query<{ n: number }>(`SELECT count(*) AS n FROM project_memberships`)).rows[0].n)).toBe(0);
  });

  it('keeps an owner, and keeps admins away from owners', async () => {
    const org = await team('admin');
    await createInvitation(db(), ADMIN.id, org.id, { email: THIRD.email }, SITE).then(r => acceptInvitation(db(), THIRD.id, tokenOf(r.link)));

    expect(await status(removeMember(db(), ADMIN.id, org.id, ADMIN.id))).toBe(409); // the only owner cannot leave
    expect(await status(setMemberRole(db(), ADMIN.id, org.id, ADMIN.id, 'member'))).toBe(409);
    expect(await status(setMemberRole(db(), OTHER_USER.id, org.id, ADMIN.id, 'member'))).toBe(403); // an admin cannot touch an owner
    expect(await status(setMemberRole(db(), OTHER_USER.id, org.id, THIRD.id, 'owner'))).toBe(403); // or make one
    expect(await status(removeMember(db(), OTHER_USER.id, org.id, ADMIN.id))).toBe(403);
    await setMemberRole(db(), OTHER_USER.id, org.id, THIRD.id, 'admin'); // but manages the rest
    expect(await status(setMemberRole(db(), THIRD.id, org.id, OTHER_USER.id, 'nobody'))).toBe(400);

    await setMemberRole(db(), ADMIN.id, org.id, OTHER_USER.id, 'owner');
    await removeMember(db(), ADMIN.id, org.id, ADMIN.id); // now someone else owns it
    expect((await listMembers(db(), OTHER_USER.id, org.id)).map(m => [m.email, m.role])).toEqual([[OTHER_USER.email, 'owner'], [THIRD.email, 'admin']]);
    expect(await status(listMembers(db(), ADMIN.id, org.id))).toBe(404);
  });

  it('checks invitations: the address, expiry, revoking, resending and one use', async () => {
    const org = await createOrganization(db(), ADMIN.id, { name: 'Acme Security' });
    const first = await createInvitation(db(), ADMIN.id, org.id, { email: OTHER_USER.email }, SITE);

    expect(await status(acceptInvitation(db(), THIRD.id, tokenOf(first.link)))).toBe(403); // someone else's address
    expect(await status(acceptInvitation(db(), OTHER_USER.id, 'x'.repeat(43)))).toBe(404);
    expect(await status(createInvitation(db(), ADMIN.id, org.id, { email: 'not an address' }, SITE))).toBe(400);
    expect(await status(createInvitation(db(), ADMIN.id, org.id, { email: THIRD.email, role: 'owner' }, SITE))).toBe(400);
    expect(await status(createInvitation(db(), ADMIN.id, org.id, { email: ADMIN.email }, SITE))).toBe(409); // already a member

    // Resending makes a new link; the old one stops working.
    const resent = await resendInvitation(db(), ADMIN.id, org.id, first.invitation.id, SITE);
    expect(resent.link).not.toBe(first.link);
    expect(await status(acceptInvitation(db(), OTHER_USER.id, tokenOf(first.link)))).toBe(404);

    // Inviting the same address again replaces the open invitation.
    const again = await createInvitation(db(), ADMIN.id, org.id, { email: OTHER_USER.email, role: 'admin' }, SITE);
    expect((await listInvitations(db(), ADMIN.id, org.id)).map(i => [i.email, i.role])).toEqual([[OTHER_USER.email, 'admin']]);
    expect((await previewInvitation(db(), tokenOf(resent.link))).status).toBe('revoked');

    await testDb.pg.exec(`UPDATE invitations SET expires_at = now() - interval '1 minute'`);
    expect((await previewInvitation(db(), tokenOf(again.link))).status).toBe('expired');
    expect(await status(acceptInvitation(db(), OTHER_USER.id, tokenOf(again.link)))).toBe(410);

    const last = await createInvitation(db(), ADMIN.id, org.id, { email: OTHER_USER.email }, SITE);
    await revokeInvitation(db(), ADMIN.id, org.id, last.invitation.id);
    expect(await status(acceptInvitation(db(), OTHER_USER.id, tokenOf(last.link)))).toBe(410);

    const used = await createInvitation(db(), ADMIN.id, org.id, { email: OTHER_USER.email }, SITE);
    await acceptInvitation(db(), OTHER_USER.id, tokenOf(used.link));
    await acceptInvitation(db(), OTHER_USER.id, tokenOf(used.link)); // opening it again is harmless
    expect((await listMembers(db(), ADMIN.id, org.id)).map(m => [m.email, m.role])).toEqual([[ADMIN.email, 'owner'], [OTHER_USER.email, 'member']]);
    // Members do not see or send invitations.
    expect(await status(listInvitations(db(), OTHER_USER.id, org.id))).toBe(403);
    expect(await status(createInvitation(db(), OTHER_USER.id, org.id, { email: THIRD.email }, SITE))).toBe(403);
    // Only hashes are stored.
    const { rows } = await testDb.pg.query<{ token_hash: string }>('SELECT token_hash FROM invitations');
    expect(rows.every(r => /^[0-9a-f]{64}$/.test(r.token_hash) && !r.token_hash.includes(tokenOf(used.link)))).toBe(true);
  });

  it('keeps personal organizations to their owner', async () => {
    const personal = (await listOrganizations(db(), ADMIN.id))[0];
    expect(personal).toMatchObject({ name: 'Personal', personal: true, role: 'owner', members: 1 });
    expect(await status(createInvitation(db(), ADMIN.id, personal.id, { email: OTHER_USER.email }, SITE))).toBe(403);
    expect(await status(deleteOrganization(db(), ADMIN.id, personal.id))).toBe(403);
    expect(await status(removeMember(db(), ADMIN.id, personal.id, ADMIN.id))).toBe(403);
    expect(await status(listMembers(db(), OTHER_USER.id, personal.id))).toBe(404);
    // Projects made without an organization go into the personal one.
    expect((await createProject(db(), ADMIN.id, { name: 'Home lab' })).organizationId).toBe(personal.id);
  });

  it('renames and deletes team organizations, and limits them by plan', async () => {
    const org = await team();
    const project = await createProject(db(), ADMIN.id, { name: 'Client A', organization: org.id });
    await addFollow(db(), ADMIN.id, project.id, { type: 'kev', target: 'all' });
    expect(await status(renameOrganization(db(), OTHER_USER.id, org.id, { name: 'Mine' }))).toBe(403);
    await renameOrganization(db(), ADMIN.id, org.id, { name: '  Acme   Ltd ' });
    expect((await listOrganizations(db(), OTHER_USER.id))[1].name).toBe('Acme Ltd');
    expect(await status(deleteOrganization(db(), OTHER_USER.id, org.id))).toBe(403);
    await deleteOrganization(db(), ADMIN.id, org.id);
    expect((await listOrganizations(db(), OTHER_USER.id)).map(o => o.name)).toEqual(['Personal']);
    expect(Number((await testDb.pg.query<{ n: number }>(`SELECT count(*) AS n FROM subscriptions`)).rows[0].n)).toBe(0);

    for (let i = 0; i < FOLLOW_PLANS.free.organizations; i++) await createOrganization(db(), ADMIN.id, { name: `Org ${i}` });
    expect(await status(createOrganization(db(), ADMIN.id, { name: 'One too many' }))).toBe(409);
    expect(await status(createOrganization(db(), ADMIN.id, { name: ' ' }))).toBe(400);
  });

  it('limits members per organization, counting open invitations', async () => {
    const org = await createOrganization(db(), ADMIN.id, { name: 'Acme Security' });
    for (let i = 1; i < FOLLOW_PLANS.free.members; i++) await createInvitation(db(), ADMIN.id, org.id, { email: `person${i}@test.local` }, SITE);
    expect(await status(createInvitation(db(), ADMIN.id, org.id, { email: OTHER_USER.email }, SITE))).toBe(409);
    // Re-inviting someone already invited is not an extra seat.
    await createInvitation(db(), ADMIN.id, org.id, { email: 'person1@test.local' }, SITE);
  });

  it('lets organizations own API keys that share one quota', async () => {
    const org = await team();
    const { key, summary } = await createKey(db(), ADMIN.id, { name: 'SIEM', organizationId: org.id });
    expect(summary.organizationId).toBe(org.id);
    expect((await lookupKey(db(), key))?.organizationId).toBe(org.id);
    expect((await listKeys(db(), ADMIN.id)).map(k => k.name)).not.toContain('SIEM');
    expect((await listKeys(db(), ADMIN.id, org.id)).map(k => k.name)).toEqual(['SIEM']);
    // Members cannot revoke it; requests count against the organization, not the person.
    expect(await revokeKey(db(), OTHER_USER.id, summary.id)).toBe(false);
    await call('/v1/cves?page_size=1', { key });
    const { rows } = await testDb.pg.query<{ bucket: string }>(`SELECT bucket FROM api_rate_limits WHERE bucket LIKE '%:org:%' OR bucket LIKE '%:admin:%'`);
    expect(rows.map(r => r.bucket).every(b => b.endsWith(`:org:${org.id}`))).toBe(true);
    expect(rows.length).toBeGreaterThan(0);
    // The key routes: only owners and admins of the organization.
    const token = (claims = {}) => sessionToken(claims);
    const listed = await call(`/v1/account/keys?organization_id=${org.id}`, { token: token() });
    expect(listed.status).toBe(200);
    expect((await listed.json()).keys.map((k: any) => [k.name, k.organization_id])).toEqual([['SIEM', org.id]]);
    const other = await call(`/v1/account/keys?organization_id=${org.id}`, { token: token({ userId: OTHER_USER.id }) });
    expect(other.status).not.toBe(200);
    // It keeps working after its maker leaves the organization's admins, and goes with the organization.
    await setMemberRole(db(), ADMIN.id, org.id, OTHER_USER.id, 'owner');
    await setMemberRole(db(), OTHER_USER.id, org.id, ADMIN.id, 'member');
    expect(await lookupKey(db(), key)).not.toBeNull();
    expect(await revokeKey(db(), ADMIN.id, summary.id)).toBe(false);
    await deleteOrganization(db(), OTHER_USER.id, org.id);
    expect(await lookupKey(db(), key)).toBeNull();
  });

  it('gives each user a personal organization with their default project in it', async () => {
    const project = await ensureDefaultProject(db(), OTHER_USER.id);
    expect(project).toMatchObject({ name: 'Default', isDefault: true, personal: true, organizationName: 'Personal', role: 'project_admin' });
    await ensureDefaultProject(db(), OTHER_USER.id);
    expect(Number((await testDb.pg.query<{ n: number }>(`SELECT count(*) AS n FROM organizations WHERE personal_user_id = ${OTHER_USER.id}`)).rows[0].n)).toBe(1);
  });
});

describe('027 and 028 organizations migrations', () => {
  it('moves projects into personal organizations, and keeps the old code working in between', async () => {
    const read = (name: string) => readFileSync(path.resolve(__dirname, '../../migrations', name), 'utf8');
    const pg = new PGlite();
    await pg.exec(readFileSync(path.resolve(__dirname, '../fixtures/schema.sql'), 'utf8'));
    for (const name of ['018_change_event_recorded_at.sql', '019_api_usage.sql', '020_dataset_status.sql', '021_notification_channels.sql', '022_cwe_catalog.sql', '023_subscriptions.sql', '024_projects.sql', '025_projects_finalize.sql', '026_alert_engine.sql']) {
      await pg.exec(read(name));
    }
    await pg.exec(SEED_SQL);
    // Before: the admin has a default project and another one, made the old way.
    await pg.exec(`INSERT INTO projects (owner_user_id, name, slug, is_default) VALUES (${ADMIN.id}, 'Default', 'default', true), (${ADMIN.id}, 'Lab', 'lab', false)`);

    await pg.exec(read('027_organizations.sql'));
    await pg.exec(read('027_organizations.sql'));

    // The old code still inserts projects by owner only, and reads them by owner.
    await pg.exec(`INSERT INTO projects (owner_user_id, name, slug, is_default) VALUES (${OTHER_USER.id}, 'Default', 'default', true) ON CONFLICT DO NOTHING`);
    const { rows: old } = await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM projects WHERE owner_user_id = ${ADMIN.id}`);
    expect(old[0].n).toBe(2);

    await pg.exec(read('028_organizations_finalize.sql'));
    await pg.exec(read('028_organizations_finalize.sql'));
    await expect(pg.exec(`INSERT INTO projects (owner_user_id, name, slug) VALUES (${ADMIN.id}, 'X', 'x')`)).rejects.toThrow(/organization_id/);

    const { rows } = await pg.query<{ name: string; personal_user_id: number; role: string; projects: number }>(`
      SELECT o.name, o.personal_user_id, m.role, (SELECT count(*)::int FROM projects p WHERE p.organization_id = o.id) AS projects
      FROM organizations o JOIN memberships m ON m.organization_id = o.id AND m.user_id = o.personal_user_id ORDER BY o.personal_user_id`);
    expect(rows).toEqual([
      { name: 'Personal', personal_user_id: ADMIN.id, role: 'owner', projects: 2 },
      { name: 'Personal', personal_user_id: OTHER_USER.id, role: 'owner', projects: 1 },
    ]);
    await pg.close();
  });
});
