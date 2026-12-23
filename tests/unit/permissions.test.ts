import { describe, expect, it } from 'vitest';
import { ORG_ROLES, PROJECT_ROLES, can, canSetRole, effectiveProjectRole, type Action, type OrgRole, type ProjectRole } from '../../shared/organizations.js';

// The one permission check (WHA-87), for every role and action. Each row lists who may act:
// organization actions by organization role, project actions by the role someone ends up with in
// the project (owners and admins are project admins everywhere; members get what they are given).

const ORG_TABLE: Record<Extract<Action, `org:${string}`>, OrgRole[]> = {
  'org:view': ['owner', 'admin', 'member'],
  'org:rename': ['owner', 'admin'],
  'org:delete': ['owner'],
  'org:invite': ['owner', 'admin'],
  'org:manage_members': ['owner', 'admin'],
  'org:create_project': ['owner', 'admin'],
  'org:manage_keys': ['owner', 'admin'],
};

const PROJECT_TABLE: Record<Exclude<Action, `org:${string}`>, ProjectRole[]> = {
  'project:view': ['project_admin', 'contributor', 'viewer'],
  'project:edit': ['project_admin', 'contributor'],
  'project:manage': ['project_admin'],
  'project:delete': [], // only owners and admins, whatever their project role (below)
};

describe('can()', () => {
  for (const [action, allowed] of Object.entries(ORG_TABLE) as [Action, OrgRole[]][]) {
    for (const role of ORG_ROLES) {
      it(`${role} ${allowed.includes(role) ? 'may' : 'may not'} ${action}`, () => {
        expect(can({ org: role }, action)).toBe(allowed.includes(role));
      });
    }
    it(`nobody outside the organization may ${action}`, () => expect(can({ org: null }, action)).toBe(false));
  }

  for (const [action, allowed] of Object.entries(PROJECT_TABLE) as [Action, ProjectRole[]][]) {
    for (const assigned of [...PROJECT_ROLES, null]) {
      it(`a member who is ${assigned ?? 'not added'} ${action === 'project:delete' || !assigned || !allowed.includes(assigned) ? 'may not' : 'may'} ${action}`, () => {
        expect(can({ org: 'member', project: assigned }, action)).toBe(!!assigned && allowed.includes(assigned));
      });
    }
    for (const role of ['owner', 'admin'] as const) {
      it(`an ${role} may ${action} in every project, added or not`, () => {
        expect(can({ org: role, project: null }, action)).toBe(true);
        expect(can({ org: role, project: 'viewer' }, action)).toBe(true);
      });
    }
    it(`nobody outside the organization may ${action}, whatever the project says`, () => {
      expect(can({ org: null, project: 'project_admin' }, action)).toBe(false);
    });
  }

  it('never shares, deletes or manages members of a personal organization', () => {
    for (const action of ['org:invite', 'org:delete', 'org:manage_members'] as Action[]) expect(can({ org: 'owner', personal: true }, action)).toBe(false);
    for (const action of ['org:view', 'org:rename', 'org:create_project', 'org:manage_keys', 'project:manage', 'project:delete'] as Action[]) {
      expect(can({ org: 'owner', personal: true }, action)).toBe(true);
    }
  });
});

describe('effectiveProjectRole()', () => {
  it('makes owners and admins project admins, and members what they are given', () => {
    expect(effectiveProjectRole('owner', null)).toBe('project_admin');
    expect(effectiveProjectRole('admin', 'viewer')).toBe('project_admin');
    expect(effectiveProjectRole('member', 'contributor')).toBe('contributor');
    expect(effectiveProjectRole('member', null)).toBeNull();
    expect(effectiveProjectRole(null, 'project_admin')).toBeNull();
  });
});

describe('canSetRole()', () => {
  it('lets owners change anyone, admins everyone but owners, and members no one', () => {
    for (const from of ORG_ROLES) for (const to of [...ORG_ROLES, null]) {
      expect(canSetRole('owner', from, to)).toBe(true);
      expect(canSetRole('admin', from, to)).toBe(from !== 'owner' && to !== 'owner');
      expect(canSetRole('member', from, to)).toBe(false);
      expect(canSetRole(null, from, to)).toBe(false);
    }
  });
});
