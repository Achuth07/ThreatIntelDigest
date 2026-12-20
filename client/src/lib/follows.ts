import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from '@/lib/queryClient';
import { getAuthenticatedUser } from '@/lib/auth';
import type { Follow, FollowType } from '@shared/follows';

// Follows in the client (WHA-80). The list is fetched once, only for signed-in users, and shared by
// every follow button through the React Query cache. Visitors who are not signed in, crawlers
// included, never call /api/follows.

export const FOLLOWS_KEY = ['/api/follows'];
const FEED_KEY = ['/api/watchlist/feed'];

export function canFollow(): boolean {
  const user = getAuthenticatedUser();
  return !!user?.token && !user.isGuest;
}

export function useFollows() {
  const signedIn = canFollow();
  const query = useQuery<{ follows: Follow[]; max: number; maxTechnology?: number }>({
    queryKey: FOLLOWS_KEY,
    queryFn: async () => (await apiRequest('GET', '/api/follows')).json(),
    enabled: signedIn,
    staleTime: 60_000,
  });
  return {
    signedIn, follows: query.data?.follows ?? [], max: query.data?.max, maxTechnology: query.data?.maxTechnology,
    isLoading: signedIn && query.isLoading, isError: query.isError,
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

async function errorMessage(error: unknown): Promise<string> {
  // apiRequest throws "<status>: <body>"; show the server's message when there is one.
  const text = error instanceof Error ? error.message : '';
  const body = text.replace(/^\d+:\s*/, '');
  try { return JSON.parse(body).error ?? body; } catch { return body || 'Please try again.'; }
}

export function useFollowMutations() {
  const queryClient = useQueryClient();
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: FOLLOWS_KEY });
    queryClient.invalidateQueries({ queryKey: FEED_KEY });
  };
  const follow = useMutation({
    mutationFn: async (target: FollowTarget) =>
      (await apiRequest('POST', '/api/follows', target)).json() as Promise<{ follow: Follow }>,
    onSuccess: refresh,
  });
  const unfollow = useMutation({
    mutationFn: async (id: string) => { await apiRequest('DELETE', `/api/follows/${id}`); },
    onSuccess: refresh,
  });
  return { follow, unfollow, errorMessage };
}
