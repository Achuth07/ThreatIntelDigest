import type { OrgRole, ProjectRole } from './organizations.js';

// Projects (WHA-83), shared by the server and the client. A project groups follows and notification
// channels, each with its own feed. Stored in `projects` (migrations/024_projects.sql). Projects
// belong to organizations (WHA-87); everyone who can see a project shares its follows, and each
// person adds their own alert channels.

export interface Project {
  id: string;
  name: string;
  slug: string;
  description: string;
  active: boolean;
  /** The project used when a request names none: the one in the user's personal organization. */
  isDefault: boolean;
  createdAt: string;
  organizationId: string;
  organizationName: string;
  /** In the user's personal organization. */
  personal: boolean;
  /** The user's role in the project: owners and admins of the organization are project admins. */
  role: ProjectRole;  /** The user's role in the project's organization (deleting a project needs owner or admin). */
  orgRole: OrgRole;
}

/** Someone who works in a project, or could be added to it. */
export interface ProjectMember {
  userId: number;
  name: string;
  email: string;
  orgRole: OrgRole;
  /** Their role in the project; null for an organization member not added to it. */
  role: ProjectRole | null;
  /** Owners and admins have every project through their organization role. */
  inherited: boolean;
}

/** Counts for the project overview (GET /api/projects/:id/overview). */
export interface ProjectOverview {
  follows: number;
  technology: number;
  channels: number;
  /** CVEs affecting the project's followed vendors and products, published in the last 7 days. */
  newThisWeek: number;
  /** Of those CVEs published in the last 30 days, the ones rated critical (CVSS v3). */
  critical30d: number;
  /** CVEs affecting the project's technology that are in CISA's KEV catalog. */
  kev: number;
}

export const PROJECT_NAME_MAX = 60;
export const PROJECT_DESCRIPTION_MAX = 500;

export type ProjectInputCheck =
  | { ok: true; name?: string; description?: string; active?: boolean }
  | { ok: false; field: string; message: string };

/** Checks the editable fields of a project. `create` requires a name. */
export function checkProjectInput(input: { name?: unknown; description?: unknown; active?: unknown }, create: boolean): ProjectInputCheck {
  const out: { name?: string; description?: string; active?: boolean } = {};
  if (input.name !== undefined || create) {
    if (typeof input.name !== 'string' || !input.name.trim()) return { ok: false, field: 'name', message: 'Give the project a name.' };
    const name = input.name.trim().replace(/\s+/g, ' ');
    if (name.length > PROJECT_NAME_MAX) return { ok: false, field: 'name', message: `Names can be up to ${PROJECT_NAME_MAX} characters.` };
    out.name = name;
  }
  if (input.description !== undefined) {
    if (typeof input.description !== 'string') return { ok: false, field: 'description', message: 'description must be text.' };
    const description = input.description.trim();
    if (description.length > PROJECT_DESCRIPTION_MAX) {
      return { ok: false, field: 'description', message: `Descriptions can be up to ${PROJECT_DESCRIPTION_MAX} characters.` };
    }
    out.description = description;
  }
  if (input.active !== undefined) {
    if (typeof input.active !== 'boolean') return { ok: false, field: 'active', message: 'active must be true or false.' };
    out.active = input.active;
  }
  return { ok: true, ...out };
}

/** "Client A — Prod" -> "client-a-prod". Names with no letters or digits become "project". */
export function slugify(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50)
    .replace(/-+$/, '');
  return slug || 'project';
}
