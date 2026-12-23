import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from '@/lib/queryClient';
import type { Report, ReportListItem, ReportSettings } from '@shared/reports';

// A project's scheduled reports (WHA-90). Signed-in only.

const key = (projectId: string | undefined) => ['/api/projects', projectId, 'reports'];

export function useReports(projectId: string | undefined) {
  return useQuery<{ reports: ReportListItem[]; settings: ReportSettings }>({
    queryKey: key(projectId),
    queryFn: async () => (await apiRequest('GET', `/api/projects/${projectId}/reports`)).json(),
    enabled: !!projectId,
    staleTime: 60_000,
  });
}

/** One report. Reports never change once made. */
export function useReport(projectId: string | undefined, reportId: string | undefined) {
  return useQuery<{ report: Report }>({
    queryKey: [...key(projectId), reportId],
    queryFn: async () => (await apiRequest('GET', `/api/projects/${projectId}/reports/${reportId}`)).json(),
    enabled: !!projectId && !!reportId,
    staleTime: Infinity,
    retry: false,
  });
}

export function useSaveReportSettings(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (settings: ReportSettings) =>
      (await apiRequest('PUT', `/api/projects/${projectId}/reports`, settings)).json() as Promise<{ settings: ReportSettings }>,
    onSuccess: ({ settings }) => queryClient.setQueryData(key(projectId), (old: { reports: ReportListItem[] } | undefined) => ({ reports: old?.reports ?? [], settings })),
  });
}
