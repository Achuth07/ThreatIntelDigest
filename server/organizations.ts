import { createHash, randomBytes } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import { FOLLOW_PLANS } from '../shared/follows.js';
import {
  INVITATION_DAYS, INVITE_ROLES, ORG_ROLES, ORG_ROLE_LABELS, can, canSetRole, checkOrgName, looksLikeEmail, normalizeEmail,
  type Action, type Invitation, type InvitationPreview, type Member, type OrgRole, type Organization,
} from '../shared/organizations.js';
import { planFor } from './follows.js';
import { invitationEmail } from './notifications/email.js';
import { currentEmailSender } from './notifications/service.js';

// Organizations, members, roles and invitations (WHA-87). Every user has a personal organization,
// made the first time it is needed; team organizations are created by users, who invite others by
// email. Access rules are in shared/organizations.ts (can, canSetRole); this module checks them
// before every change. Only signed-in users reach it.

interface Executor { execute(query: SQL): Promise<{ rows: any[] }> }

export class OrgError extends Error {
  constructor(public status: 400 | 403 | 404 | 409 | 410, message: string, public field?: string) { super(message); }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
const iso = (value: unknown) => new Date(value as string).toISOString();

export interface OrgAccess { id: string; name: string; personal: boolean; role: OrgRole }

/** The user's personal organization, created with its owner membership the first time. */
export async function ensurePersonalOrg(db: Executor, userId: number): Promise<string> {
  const read = async () => (await db.execute(sql`SELECT id FROM organizations WHERE personal_user_id = ${userId}`)).rows[0]?.id as string | undefined;
  let id = await read();
  if (!id) {
    await db.execute(sql`INSERT INTO organizations (name, personal_user_id) VALUES ('Personal', ${userId}) ON CONFLICT (personal_user_id) DO NOTHING`);
    id = (await read())!;
  }
  await db.execute(sql`INSERT INTO memberships (organization_id, user_id, role) VALUES (${id}::uuid, ${userId}, 'owner') ON CONFLICT DO NOTHING`);
  return id;
}

/** The user's role in an organization, or null when they are not a member (or it does not exist). */
export async function orgAccess(db: Executor, userId: number, orgId: unknown): Promise<OrgAccess | null> {
  if (!isUuid(orgId)) return null;
  const { rows } = await db.execute(sql`
    SELECT o.id, o.name, o.personal_user_id IS NOT NULL AS personal, m.role
    FROM organizations o JOIN memberships m ON m.organization_id = o.id AND m.user_id = ${userId}
    WHERE o.id = ${orgId}::uuid`);
  return rows[0] ? { id: rows[0].id, name: rows[0].name, personal: rows[0].personal, role: rows[0].role } : null;
}

/** The organization, if the user may take the action there. 404 for non-members, so ids reveal nothing. */
export async function requireOrg(db: Executor, userId: number, orgId: unknown, action: Action): Promise<OrgAccess> {
  const access = await orgAccess(db, userId, orgId);
  if (!access) throw new OrgError(404, 'No such organization.');
  if (!can({ org: access.role, personal: access.personal }, action)) {
    throw new OrgError(403, access.personal ? 'Your personal organization cannot be shared. Create an organization to work with others.' : 'Your role in this organization does not allow that.');
  }
  return access;
}

export async function listOrganizations(db: Executor, userId: number): Promise<Organization[]> {
  await ensurePersonalOrg(db, userId);
  const { rows } = await db.execute(sql`
    SELECT o.id, o.name, o.personal_user_id IS NOT NULL AS personal, m.role, o.created_at,
           (SELECT count(*)::int FROM memberships x WHERE x.organization_id = o.id) AS members
    FROM memberships m JOIN organizations o ON o.id = m.organization_id
    WHERE m.user_id = ${userId}
    ORDER BY (o.personal_user_id IS NOT NULL) DESC, o.created_at, o.id`);
  return rows.map(r => ({ id: r.id, name: r.name, personal: r.personal, role: r.role, members: r.members, createdAt: iso(r.created_at) }));
}

export async function createOrganization(db: Executor, userId: number, input: { name?: unknown }): Promise<Organization> {
  const checked = checkOrgName(input.name);
  if (!checked.ok) throw new OrgError(400, checked.message, 'name');
  const limit = FOLLOW_PLANS[planFor(userId)].organizations;
  const { rows: [{ n }] } = await db.execute(sql`
    SELECT count(*)::int AS n FROM memberships m JOIN organizations o ON o.id = m.organization_id
    WHERE m.user_id = ${userId} AND m.role = 'owner' AND o.personal_user_id IS NULL`);
  if (n >= limit) throw new OrgError(409, `You can own up to ${limit} organizations on your plan.`);
  const { rows: [org] } = await db.execute(sql`INSERT INTO organizations (name) VALUES (${checked.name}) RETURNING id, name, created_at`);
  await db.execute(sql`INSERT INTO memberships (organization_id, user_id, role) VALUES (${org.id}::uuid, ${userId}, 'owner')`);
  return { id: org.id, name: org.name, personal: false, role: 'owner', members: 1, createdAt: iso(org.created_at) };
}

export async function renameOrganization(db: Executor, userId: number, orgId: unknown, input: { name?: unknown }): Promise<void> {
  const org = await requireOrg(db, userId, orgId, 'org:rename');
  const checked = checkOrgName(input.name);
  if (!checked.ok) throw new OrgError(400, checked.message, 'name');
  await db.execute(sql`UPDATE organizations SET name = ${checked.name}, updated_at = now() WHERE id = ${org.id}::uuid`);
}

/** Deletes a team organization with its projects, follows, channels, invitations and API keys. */
export async function deleteOrganization(db: Executor, userId: number, orgId: unknown): Promise<void> {
  const org = await requireOrg(db, userId, orgId, 'org:delete');
  await db.execute(sql`DELETE FROM organizations WHERE id = ${org.id}::uuid AND personal_user_id IS NULL`);
}

// ---- Members ----

export async function listMembers(db: Executor, userId: number, orgId: unknown): Promise<Member[]> {
  const org = await requireOrg(db, userId, orgId, 'org:view');
  const [{ rows: members }, { rows: assigned }] = await Promise.all([
    db.execute(sql`
      SELECT m.user_id, m.role, m.created_at, u.name, u.email
      FROM memberships m JOIN users u ON u.id = m.user_id
      WHERE m.organization_id = ${org.id}::uuid
      ORDER BY array_position(ARRAY['owner', 'admin', 'member'], m.role), lower(u.name), m.user_id`),
    db.execute(sql`
      SELECT pm.user_id, pm.project_id, pm.role FROM project_memberships pm JOIN projects p ON p.id = pm.project_id
      WHERE p.organization_id = ${org.id}::uuid ORDER BY pm.created_at`),
  ]);
  return members.map(m => ({
    userId: m.user_id, name: m.name, email: m.email, role: m.role, joinedAt: iso(m.created_at),
    projects: m.role === 'member' ? assigned.filter(a => a.user_id === m.user_id).map(a => ({ id: a.project_id, role: a.role })) : [],
  }));
}

async function memberRole(db: Executor, orgId: string, userId: number): Promise<OrgRole | null> {
  const { rows } = await db.execute(sql`SELECT role FROM memberships WHERE organization_id = ${orgId}::uuid AND user_id = ${userId}`);
  return rows[0]?.role ?? null;
}

async function ownerCount(db: Executor, orgId: string): Promise<number> {
  const { rows: [{ n }] } = await db.execute(sql`SELECT count(*)::int AS n FROM memberships WHERE organization_id = ${orgId}::uuid AND role = 'owner'`);
  return n;
}

/**
 * Removes what a user may no longer have after a change in an organization: their alert channels and
 * assigned CVEs in its projects they cannot see any more, and project assignments once they have left or became an
 * admin (who has every project anyway).
 */
export async function pruneAccess(db: Executor, orgId: string, userId: number): Promise<void> {
  const role = await memberRole(db, orgId, userId);
  if (role !== 'member') {
    await db.execute(sql`
      DELETE FROM project_memberships pm USING projects p
      WHERE pm.project_id = p.id AND p.organization_id = ${orgId}::uuid AND pm.user_id = ${userId}`);
  }
  if (role === 'owner' || role === 'admin') return;
  // CVEs assigned to them in projects they can no longer see (WHA-88) go back to unassigned.
  await db.execute(sql`
    UPDATE cve_trackers t SET assignee_id = NULL FROM projects p
    WHERE t.project_id = p.id AND p.organization_id = ${orgId}::uuid AND t.assignee_id = ${userId}
      AND NOT EXISTS (SELECT 1 FROM project_memberships pm WHERE pm.project_id = p.id AND pm.user_id = ${userId})`);
  await db.execute(sql`
    DELETE FROM notification_channels c USING projects p
    WHERE c.project_id = p.id AND p.organization_id = ${orgId}::uuid AND c.user_id = ${userId}
      AND NOT EXISTS (SELECT 1 FROM project_memberships pm WHERE pm.project_id = p.id AND pm.user_id = ${userId})`);
}

export async function setMemberRole(db: Executor, actorId: number, orgId: unknown, targetId: number, role: unknown): Promise<void> {
  const org = await requireOrg(db, actorId, orgId, 'org:manage_members');
  if (typeof role !== 'string' || !(ORG_ROLES as readonly string[]).includes(role)) throw new OrgError(400, 'role must be owner, admin or member.', 'role');
  const from = await memberRole(db, org.id, targetId);
  if (!from) throw new OrgError(404, 'No such member.');
  if (from === role) return;
  if (!canSetRole(org.role, from, role as OrgRole)) throw new OrgError(403, 'Only an owner can change an owner, or make someone an owner.');
  if (from === 'owner' && await ownerCount(db, org.id) <= 1) throw new OrgError(409, 'An organization needs at least one owner. Make someone else an owner first.');
  await db.execute(sql`UPDATE memberships SET role = ${role} WHERE organization_id = ${org.id}::uuid AND user_id = ${targetId}`);
  await pruneAccess(db, org.id, targetId);
}

/** Removes a member, or lets someone leave when they remove themselves. */
export async function removeMember(db: Executor, actorId: number, orgId: unknown, targetId: number): Promise<void> {
  const leaving = actorId === targetId;
  const org = leaving ? await requireOrg(db, actorId, orgId, 'org:view') : await requireOrg(db, actorId, orgId, 'org:manage_members');
  if (org.personal) throw new OrgError(403, 'You cannot leave your personal organization.');
  const from = await memberRole(db, org.id, targetId);
  if (!from) throw new OrgError(404, 'No such member.');
  if (!leaving && !canSetRole(org.role, from, null)) throw new OrgError(403, 'Only an owner can remove an owner.');
  if (from === 'owner' && await ownerCount(db, org.id) <= 1) {
    throw new OrgError(409, leaving ? 'You are the only owner. Make someone else an owner, or delete the organization.' : 'An organization needs at least one owner.');
  }
  await db.execute(sql`DELETE FROM memberships WHERE organization_id = ${org.id}::uuid AND user_id = ${targetId}`);
  await pruneAccess(db, org.id, targetId);
}

// ---- Invitations ----

function toInvitation(row: any): Invitation {
  return {
    id: row.id, email: row.email, role: row.role, invitedBy: row.invited_by_name ?? null,
    expiresAt: iso(row.expires_at), expired: new Date(row.expires_at) <= new Date(), createdAt: iso(row.created_at),
  };
}

const OPEN = sql`i.accepted_at IS NULL AND i.revoked_at IS NULL`;

export async function listInvitations(db: Executor, userId: number, orgId: unknown): Promise<Invitation[]> {
  const org = await requireOrg(db, userId, orgId, 'org:invite');
  const { rows } = await db.execute(sql`
    SELECT i.*, u.name AS invited_by_name FROM invitations i LEFT JOIN users u ON u.id = i.invited_by
    WHERE i.organization_id = ${org.id}::uuid AND ${OPEN} ORDER BY i.created_at DESC`);
  return rows.map(toInvitation);
}

async function sendInvitation(db: Executor, org: OrgAccess, inviterId: number, invitation: { email: string; role: OrgRole; token: string }, siteUrl: string) {
  const { rows: [inviter] } = await db.execute(sql`SELECT name FROM users WHERE id = ${inviterId}`);
  const link = `${siteUrl}/invite/${invitation.token}`;
  const sent = await currentEmailSender()(invitationEmail(invitation.email, org.name, inviter?.name ?? null, ORG_ROLE_LABELS[invitation.role].toLowerCase(), link, INVITATION_DAYS));
  if (!sent.ok) console.error(`[organizations] invitation email for organization ${org.id} failed: ${sent.error}`);
  return { link, emailSent: sent.ok };
}

/**
 * Invites someone by email. Inviting an address again replaces its open invitation. Returns the link
 * too, so it can be shared another way if email fails: it only works for someone signed in with the
 * invited address.
 */
export async function createInvitation(db: Executor, actorId: number, orgId: unknown, input: { email?: unknown; role?: unknown }, siteUrl: string): Promise<{ invitation: Invitation; link: string; emailSent: boolean }> {
  const org = await requireOrg(db, actorId, orgId, 'org:invite');
  const email = typeof input.email === 'string' ? normalizeEmail(input.email) : '';
  if (!looksLikeEmail(email)) throw new OrgError(400, 'Enter an email address.', 'email');
  const role = (input.role ?? 'member') as OrgRole;
  if (!(INVITE_ROLES as readonly string[]).includes(role)) throw new OrgError(400, 'Invite people as admin or member. Make someone an owner after they join.', 'role');
  const { rows: existing } = await db.execute(sql`
    SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.organization_id = ${org.id}::uuid AND lower(u.email) = ${email}`);
  if (existing.length) throw new OrgError(409, 'That person is already a member.', 'email');

  const limit = FOLLOW_PLANS[planFor(actorId)].members;
  const { rows: [{ n }] } = await db.execute(sql`
    SELECT (SELECT count(*) FROM memberships WHERE organization_id = ${org.id}::uuid)
         + (SELECT count(*) FROM invitations i WHERE i.organization_id = ${org.id}::uuid AND ${OPEN} AND i.email <> ${email} AND i.expires_at > now()) AS n`);
  if (Number(n) >= limit) throw new OrgError(409, `An organization can have up to ${limit} members, counting open invitations.`);

  await db.execute(sql`UPDATE invitations i SET revoked_at = now() WHERE i.organization_id = ${org.id}::uuid AND i.email = ${email} AND ${OPEN}`);
  const token = randomBytes(32).toString('base64url');
  const { rows: [row] } = await db.execute(sql`
    INSERT INTO invitations (organization_id, email, role, token_hash, invited_by, expires_at)
    VALUES (${org.id}::uuid, ${email}, ${role}, ${hashToken(token)}, ${actorId}, now() + make_interval(days => ${INVITATION_DAYS}))
    RETURNING *`);
  const sent = await sendInvitation(db, org, actorId, { email, role, token }, siteUrl);
  const { rows: [inviter] } = await db.execute(sql`SELECT name FROM users WHERE id = ${actorId}`);
  return { invitation: toInvitation({ ...row, invited_by_name: inviter?.name }), ...sent };
}

/** Sends an open invitation again with a new link and a new expiry. The old link stops working. */
export async function resendInvitation(db: Executor, actorId: number, orgId: unknown, invitationId: unknown, siteUrl: string): Promise<{ invitation: Invitation; link: string; emailSent: boolean }> {
  const org = await requireOrg(db, actorId, orgId, 'org:invite');
  if (!isUuid(invitationId)) throw new OrgError(404, 'No such invitation.');
  const token = randomBytes(32).toString('base64url');
  const { rows: [row] } = await db.execute(sql`
    UPDATE invitations i SET token_hash = ${hashToken(token)}, expires_at = now() + make_interval(days => ${INVITATION_DAYS})
    WHERE i.id = ${invitationId}::uuid AND i.organization_id = ${org.id}::uuid AND ${OPEN} RETURNING *`);
  if (!row) throw new OrgError(404, 'No such invitation.');
  const sent = await sendInvitation(db, org, actorId, { email: row.email, role: row.role, token }, siteUrl);
  return { invitation: toInvitation(row), ...sent };
}

export async function revokeInvitation(db: Executor, actorId: number, orgId: unknown, invitationId: unknown): Promise<void> {
  const org = await requireOrg(db, actorId, orgId, 'org:invite');
  if (!isUuid(invitationId)) throw new OrgError(404, 'No such invitation.');
  const { rows } = await db.execute(sql`
    UPDATE invitations i SET revoked_at = now() WHERE i.id = ${invitationId}::uuid AND i.organization_id = ${org.id}::uuid AND ${OPEN} RETURNING id`);
  if (!rows.length) throw new OrgError(404, 'No such invitation.');
}

async function findInvitation(db: Executor, token: unknown) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const { rows } = await db.execute(sql`
    SELECT i.*, o.name AS organization_name, u.name AS invited_by_name
    FROM invitations i JOIN organizations o ON o.id = i.organization_id LEFT JOIN users u ON u.id = i.invited_by
    WHERE i.token_hash = ${hashToken(token)}`);
  return rows[0] ?? null;
}

const statusOf = (row: any): InvitationPreview['status'] =>
  row.accepted_at ? 'accepted' : row.revoked_at ? 'revoked' : new Date(row.expires_at) <= new Date() ? 'expired' : 'open';

/** What the invitation link shows. Knowing the link is what lets someone see it. */
export async function previewInvitation(db: Executor, token: unknown): Promise<InvitationPreview> {
  const row = await findInvitation(db, token);
  if (!row) throw new OrgError(404, 'This invitation link is not valid. Ask for a new one.');
  return {
    organization: row.organization_name, role: row.role, email: row.email, invitedBy: row.invited_by_name ?? null,
    expiresAt: iso(row.expires_at), status: statusOf(row),
  };
}

/** Joins the organization. Only for a signed-in user whose account has the invited address. */
export async function acceptInvitation(db: Executor, userId: number, token: unknown): Promise<{ organizationId: string }> {
  const row = await findInvitation(db, token);
  if (!row) throw new OrgError(404, 'This invitation link is not valid. Ask for a new one.');
  const { rows: [user] } = await db.execute(sql`SELECT email FROM users WHERE id = ${userId}`);
  if (!user || normalizeEmail(user.email) !== row.email) {
    throw new OrgError(403, `This invitation is for ${row.email}. Sign in with that address to accept it.`);
  }
  const status = statusOf(row);
  if (status === 'accepted' && row.accepted_by === userId) return { organizationId: row.organization_id };
  if (status !== 'open') {
    throw new OrgError(410, status === 'expired' ? 'This invitation has expired. Ask for a new one.' : 'This invitation is no longer valid. Ask for a new one.');
  }
  await db.execute(sql`
    INSERT INTO memberships (organization_id, user_id, role) VALUES (${row.organization_id}::uuid, ${userId}, ${row.role})
    ON CONFLICT DO NOTHING`);
  await db.execute(sql`UPDATE invitations SET accepted_at = now(), accepted_by = ${userId} WHERE id = ${row.id}::uuid`);
  return { organizationId: row.organization_id };
}
