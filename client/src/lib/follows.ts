import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { apiRequest } from '@/lib/queryClient';
import { getAuthenticatedUser } from '@/lib/auth';
import { useCurrentProject, withProject } from '@/lib/projects';
import type { Follow, FollowType } from '@shared/follows';

// Follows in the client (WHA-80). The list is fetched once, only for signed-in users, and shared by
// every follow button through the React Query cache. Visitors who are not signed in, crawlers
// included, never call /api/follows. Follows belong to the selected project (WHA-83).

/** Prefix of every follow query; invalidating it refreshes all projects' follows. */
export const FOLLOWS_KEY = ['/api/follows'];
const FEED_KEY = ['/api/watchlist/feed'];

export function canFollow(): boolean {
  const user = getAuthenticatedUser();
  return !!user?.token && !user.isGuest;
}

export function useFollows() {
  const signedIn = canFollow();
  const { id: projectId, project } = useCurrentProject();
  const query = useQuery<{ follows: Follow[]; max: number; maxTechnology?: number }>({
    queryKey: [...FOLLOWS_KEY, projectId],
    queryFn: async () => (await apiRequest('GET', withProject('/api/follows', projectId))).json(),
    // Waits for the project list, so the first load does not fetch the default project's follows twice.
    enabled: signedIn && !!projectId,
    staleTime: 60_000,
  });
  return {
    signedIn, project, projectId, follows: query.data?.follows ?? [], max: query.data?.max, maxTechnology: query.data?.maxTechnology,
    isLoading: signedIn && (!projectId || query.isLoading), isError: query.isError,
  };
}

/** What a follow button points at. Vendors and products are found by their catalog slugs. */
export interface FollowTarget { type: FollowType; target?: string; vendor?: string; product?: string }

export function findFollow(follows: Follow[], type: FollowType, target?: string, slugs: { vendor?: string; product?: string } = {}): Follow | undefined {
  const lower = (value?: string) => value?.toLowerCase();
  if (type === 'vendor' && slugs.vendor) return follows.find((f) => f.type === 'vendor' && f.vendor === lower(slugs.vendor));
  if (type === 'product' && slugs.vendor && slugs.product) {
    return follows.find((f) => f.type === 'product' && f.vendor === lower(slugs.vendor) && f.product === lower(slugs.product));
  }
  return target === undefined ? undefined : follows.find((f) => f.type === type && f.target.toLowerCase() === target.toLowerCase());
}

export async function followErrorMessage(error: unknown): Promise<string> {
  // apiRequest throws "<status>: <body>"; show the server's message when there is one.
  const text = error instanceof Error ? error.message : '';
  const body = text.replace(/^\d+:\s*/, '');
  try { return JSON.parse(body).error ?? body; } catch { return body || 'Please try again.'; }
}

export function refreshFollows(queryClient: QueryClient) {
  queryClient.invalidateQueries({ queryKey: FOLLOWS_KEY });
  queryClient.invalidateQueries({ queryKey: FEED_KEY });
}

export function useFollowMutations() {
  const queryClient = useQueryClient();
  const { id: projectId } = useCurrentProject();
  const refresh = () => refreshFollows(queryClient);
  const follow = useMutation({
    mutationFn: async (target: FollowTarget) =>
      (await apiRequest('POST', '/api/follows', { ...target, project: projectId })).json() as Promise<{ follow: Follow }>,
    onSuccess: refresh,
  });
  const unfollow = useMutation({
    // The project matters: follows are found within it, and others' projects need their own access (WHA-87).
    mutationFn: async (id: string) => { await apiRequest('DELETE', withProject(`/api/follows/${id}`, projectId)); },
    onSuccess: refresh,
  });
  return { follow, unfollow, errorMessage: followErrorMessage };
}
