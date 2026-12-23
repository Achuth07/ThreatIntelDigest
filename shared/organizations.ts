// Organizations, members and roles (WHA-87), shared by the server and the client. Stored in
// organizations, memberships, invitations and project_memberships (migrations/027_organizations.sql).
//
// Roles follow OpenCVE's. Owners and admins act as project admins in every project of their
// organization; members see only the projects they are added to, with the role given there.
// Every access decision goes through can() below, on the server; the client uses it only to hide
// controls the server would refuse.

export const ORG_ROLES = ['owner', 'admin', 'member'] as const;
export type OrgRole = (typeof ORG_ROLES)[number];
export const PROJECT_ROLES = ['project_admin', 'contributor', 'viewer'] as const;
export type ProjectRole = (typeof PROJECT_ROLES)[number];
/** Owners are made by promoting a member, never by invitation. */
export const INVITE_ROLES = ['admin', 'member'] as const satisfies readonly OrgRole[];

export const ORG_ROLE_LABELS: Record<OrgRole, string> = { owner: 'Owner', admin: 'Admin', member: 'Member' };
export const PROJECT_ROLE_LABELS: Record<ProjectRole, string> = { project_admin: 'Project admin', contributor: 'Contributor', viewer: 'Viewer' };

export const INVITATION_DAYS = 7;
export const ORG_NAME_MAX = 80;

export type Action =
  // Organization
  | 'org:view'            // see the organization and its member list
  | 'org:rename'
  | 'org:delete'          // with all its projects; never a personal organization
  | 'org:invite'          // invite by email, resend and revoke invitations
  | 'org:manage_members'  // change roles and remove members (see canSetRole for owners)
  | 'org:create_project'
  | 'org:manage_keys'     // the organization's API keys
  // Project
  | 'project:view'        // see the project, its follows and feed, and add one's own alert channels
  | 'project:edit'        // add and remove follows
  | 'project:manage'      // rename, describe, pause, and choose which members work in it
  | 'project:delete';

const ORG_ACTIONS: Record<Extract<Action, `org:${string}`>, readonly OrgRole[]> = {
  'org:view': ['owner', 'admin', 'member'],
  'org:rename': ['owner', 'admin'],
  'org:delete': ['owner'],
  'org:invite': ['owner', 'admin'],
  'org:manage_members': ['owner', 'admin'],
  'org:create_project': ['owner', 'admin'],
  'org:manage_keys': ['owner', 'admin'],
};

const PROJECT_ACTIONS: Record<Exclude<Action, `org:${string}` | 'project:delete'>, readonly ProjectRole[]> = {
  'project:view': ['project_admin', 'contributor', 'viewer'],
  'project:edit': ['project_admin', 'contributor'],
  'project:manage': ['project_admin'],
};

/** The role someone has in a project: owners and admins manage every project, members only what they are given. */
export function effectiveProjectRole(orgRole: OrgRole | null | undefined, assigned: ProjectRole | null | undefined): ProjectRole | null {
  if (!orgRole) return null;
  if (orgRole === 'owner' || orgRole === 'admin') return 'project_admin';
  return assigned ?? null;
}

export interface Access {
  /** The person's role in the organization, or null when they are not a member. */
  org: OrgRole | null;
  /** Their own assignment in the project, for project actions. Ignored for owners and admins. */
  project?: ProjectRole | null;
  /** Personal organizations have one member and cannot be shared, deleted or left. */
  personal?: boolean;
}

/** The one permission check: may someone with this access do this? */
export function can(access: Access, action: Action): boolean {
  if (!access.org) return false;
  if (access.personal && (action === 'org:invite' || action === 'org:delete' || action === 'org:manage_members')) return false;
  if (action === 'project:delete') return access.org === 'owner' || access.org === 'admin';
  if (action.startsWith('org:')) return ORG_ACTIONS[action as keyof typeof ORG_ACTIONS].includes(access.org);
  const role = effectiveProjectRole(access.org, access.project);
  return !!role && PROJECT_ACTIONS[action as keyof typeof PROJECT_ACTIONS].includes(role);
}

/**
 * May `actor` change a member from `from` to `to` (or remove them, with `to` null)? Owners may do
 * anything; admins manage members and admins but never touch owners or make one. The server also
 * keeps at least one owner (lastOwner in server/organizations.ts).
 */
export function canSetRole(actor: OrgRole | null, from: OrgRole, to: OrgRole | null): boolean {
  if (actor === 'owner') return true;
  if (actor === 'admin') return from !== 'owner' && to !== 'owner';
  return false;
}

export interface Organization {
  id: string;
  name: string;
  personal: boolean;
  role: OrgRole;
  members: number;
  createdAt: string;
}

export interface Member {
  userId: number;
  name: string;
  email: string;
  role: OrgRole;
  /** Projects the member is added to, with their role there. Empty for owners and admins, who have all. */
  projects: { id: string; role: ProjectRole }[];
  joinedAt: string;
}

export interface Invitation {
  id: string;
  email: string;
  role: OrgRole;
  invitedBy: string | null;
  expiresAt: string;
  expired: boolean;
  createdAt: string;
}

/** What someone who opens an invitation link sees. */
export interface InvitationPreview {
  organization: string;
  role: OrgRole;
  email: string;
  invitedBy: string | null;
  expiresAt: string;
  status: 'open' | 'expired' | 'accepted' | 'revoked';
}

export function checkOrgName(input: unknown): { ok: true; name: string } | { ok: false; message: string } {
  if (typeof input !== 'string' || !input.trim()) return { ok: false, message: 'Give the organization a name.' };
  const name = input.trim().replace(/\s+/g, ' ');
  if (name.length > ORG_NAME_MAX) return { ok: false, message: `Names can be up to ${ORG_NAME_MAX} characters.` };
  return { ok: true, name };
}

export const normalizeEmail = (email: string) => email.trim().toLowerCase();
export const looksLikeEmail = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;
