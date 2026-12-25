import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from '@/lib/queryClient';
import type { TrackerDetail, TrackerList, TrackerUpdate } from '@shared/tracker';

// A project's CVE tracker (WHA-88). Signed-in only: callers pass a project id only once projects load.

const key = (projectId: string | undefined) => ['/api/projects', projectId, 'cves'];

export function useTracker(projectId: string | undefined, query: string) {
  return useQuery<TrackerList>({
    queryKey: [...key(projectId), 'list', query],
    queryFn: async () => (await apiRequest('GET', `/api/projects/${projectId}/cves?${query}`)).json(),
    enabled: !!projectId,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
  });
}

export function useTrackedCve(projectId: string | undefined, cveId: string | null) {
  return useQuery<TrackerDetail>({
    queryKey: [...key(projectId), 'one', cveId],
    queryFn: async () => (await apiRequest('GET', `/api/projects/${projectId}/cves/${cveId}`)).json(),
    enabled: !!projectId && !!cveId,
    staleTime: 30_000,
    retry: false,
  });
}

export function useUpdateTracked(projectId: string | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (update: TrackerUpdate) =>
      (await apiRequest('PATCH', `/api/projects/${projectId}/cves`, update)).json() as Promise<{ changed: number }>,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: key(projectId) }),
  });
}
