import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from '@/lib/queryClient';
import { getAuthenticatedUser } from '@/lib/auth';
import { PROJECTS_KEY } from '@/lib/projects';
import type { Invitation, InvitationPreview, Member, OrgRole, Organization, ProjectRole } from '@shared/organizations';
import type { ProjectMember } from '@shared/projects';

// Organizations in the client (WHA-87): the list, members and invitations, and who works in each
// project. Signed-in users only, like projects. The server checks every permission; the pages only
// hide what it would refuse.

export const ORGANIZATIONS_KEY = ['/api/organizations'];

function signedIn(): boolean {
  const user = getAuthenticatedUser();
  return !!user?.token && !user.isGuest;
}

/** The message from an API error ("403: {"error":"..."}"), for toasts. */
export async function apiErrorMessage(error: unknown): Promise<string> {
  const body = (error instanceof Error ? error.message : '').replace(/^\d+:\s*/, '');
  try { return JSON.parse(body).error ?? body; } catch { return body || 'Please try again.'; }
}

export function useOrganizations() {
  const enabled = signedIn();
  const query = useQuery<{ organizations: Organization[]; max: number; maxMembers: number }>({
    queryKey: ORGANIZATIONS_KEY,
    queryFn: async () => (await apiRequest('GET', '/api/organizations')).json(),
    enabled,
    staleTime: 60_000,
  });
  return { signedIn: enabled, organizations: query.data?.organizations ?? [], max: query.data?.max, maxMembers: query.data?.maxMembers, isLoading: enabled && query.isLoading };
}

export interface OrgDetail {
  organization: { id: string; name: string; personal: boolean; role: OrgRole };
  members: Member[];
  invitations: Invitation[];
}

export function useOrganization(id: string | undefined) {
  return useQuery<OrgDetail>({
    queryKey: ['/api/organizations', id, 'members'],
    queryFn: async () => (await apiRequest('GET', `/api/organizations/${id}/members`)).json(),
    enabled: !!id && signedIn(),
    staleTime: 30_000,
  });
}

export interface InviteResult { invitation: Invitation; link: string; emailSent: boolean }

export function useOrganizationMutations() {
  const queryClient = useQueryClient();
  const refresh = (id?: string) => {
    queryClient.invalidateQueries({ queryKey: ORGANIZATIONS_KEY });
    if (id) queryClient.invalidateQueries({ queryKey: ['/api/organizations', id] });
    queryClient.invalidateQueries({ queryKey: PROJECTS_KEY });
  };
  const create = useMutation({
    mutationFn: async (name: string) => (await apiRequest('POST', '/api/organizations', { name })).json() as Promise<{ organization: Organization }>,
    onSuccess: () => refresh(),
  });
  const rename = useMutation({
    mutationFn: async ({ id, name }: { id: string; name: string }) => { await apiRequest('PATCH', `/api/organizations/${id}`, { name }); },
    onSuccess: (_d, v) => refresh(v.id),
  });
  // After deleting or leaving, drop the organization from the cached list first, so the page moves
  // off it before anything refetches it (that would be a 404).
  const gone = (id: string) => {
    queryClient.setQueryData<{ organizations: Organization[] }>(ORGANIZATIONS_KEY, (old) =>
      old ? { ...old, organizations: old.organizations.filter((o) => o.id !== id) } : old);
    queryClient.removeQueries({ queryKey: ['/api/organizations', id] });
    refresh();
  };
  const remove = useMutation({
    mutationFn: async (id: string) => { await apiRequest('DELETE', `/api/organizations/${id}`); },
    onSuccess: (_d, id) => gone(id),
  });
  const leave = useMutation({
    mutationFn: async ({ id, userId }: { id: string; userId: number }) => { await apiRequest('DELETE', `/api/organizations/${id}/members/${userId}`); },
    onSuccess: (_d, v) => gone(v.id),
  });
  const setRole = useMutation({
    mutationFn: async ({ id, userId, role }: { id: string; userId: number; role: OrgRole }) => { await apiRequest('PATCH', `/api/organizations/${id}/members/${userId}`, { role }); },
    onSuccess: (_d, v) => refresh(v.id),
  });
  const removeMember = useMutation({
    mutationFn: async ({ id, userId }: { id: string; userId: number }) => { await apiRequest('DELETE', `/api/organizations/${id}/members/${userId}`); },
    onSuccess: (_d, v) => refresh(v.id),
  });
  const invite = useMutation({
    mutationFn: async ({ id, email, role }: { id: string; email: string; role: OrgRole }) =>
      (await apiRequest('POST', `/api/organizations/${id}/invitations`, { email, role })).json() as Promise<InviteResult>,
    onSuccess: (_d, v) => refresh(v.id),
  });
  const resend = useMutation({
    mutationFn: async ({ id, invitationId }: { id: string; invitationId: string }) =>
      (await apiRequest('POST', `/api/organizations/${id}/invitations/${invitationId}/resend`)).json() as Promise<InviteResult>,
    onSuccess: (_d, v) => refresh(v.id),
  });
  const revoke = useMutation({
    mutationFn: async ({ id, invitationId }: { id: string; invitationId: string }) => { await apiRequest('DELETE', `/api/organizations/${id}/invitations/${invitationId}`); },
    onSuccess: (_d, v) => refresh(v.id),
  });
  return { create, rename, remove, leave, setRole, removeMember, invite, resend, revoke };
}

export function useProjectMembers(projectId: string | undefined) {
  return useQuery<{ members: ProjectMember[] }>({
    queryKey: ['/api/projects', projectId, 'members'],
    queryFn: async () => (await apiRequest('GET', `/api/projects/${projectId}/members`)).json(),
    enabled: !!projectId && signedIn(),
  });
}

export function useProjectMemberMutations(projectId: string) {
  const queryClient = useQueryClient();
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['/api/projects', projectId, 'members'] });
    queryClient.invalidateQueries({ queryKey: ['/api/organizations'] });
  };
  const set = useMutation({
    mutationFn: async ({ userId, role }: { userId: number; role: ProjectRole }) => { await apiRequest('PUT', `/api/projects/${projectId}/members/${userId}`, { role }); },
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: async (userId: number) => { await apiRequest('DELETE', `/api/projects/${projectId}/members/${userId}`); },
    onSuccess: refresh,
  });
  return { set, remove };
}

/** What an invitation link is for. Anyone with the link can read this; accepting needs the invited address. */
export function useInvitation(token: string | undefined) {
  return useQuery<{ invitation: InvitationPreview }>({
    queryKey: ['/api/invitations', token],
    queryFn: async () => (await apiRequest('GET', `/api/invitations/${token}`)).json(),
    enabled: !!token,
    retry: false,
  });
}

export function useAcceptInvitation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (token: string) => (await apiRequest('POST', `/api/invitations/${token}/accept`)).json() as Promise<{ organizationId: string }>,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ORGANIZATIONS_KEY });
      queryClient.invalidateQueries({ queryKey: PROJECTS_KEY });
    },
  });
}

// An invitation opened while signed out: remembered, so signing in comes back to it.
const PENDING_INVITE = 'whatcyber_pending_invite';
export function rememberInvite(path: string) { try { sessionStorage.setItem(PENDING_INVITE, path); } catch { /* ignore */ } }
/** The invitation page to return to after signing in, once. */
export function takePendingInvite(): string | null {
  try {
    const path = sessionStorage.getItem(PENDING_INVITE);
    sessionStorage.removeItem(PENDING_INVITE);
    return path && /^\/invite\/[A-Za-z0-9_-]{43}$/.test(path) ? path : null;
  } catch { return null; }
}
