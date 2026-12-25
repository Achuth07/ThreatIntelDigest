import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from '@/lib/queryClient';
import type { Automation, AutomationDefinition, Execution, Preview } from '@shared/automations';

// A project's when-if-then automations (WHA-95). Signed-in only.

export interface AutomationChannel { id: string; name: string; type: string; enabled: boolean; confirmed: boolean }
export type TechnologyOption = { type: 'vendor'; label: string; vendor: string } | { type: 'product'; label: string; productId: number };
export interface AutomationsData {
  automations: Automation[];
  channels: AutomationChannel[];
  technology: TechnologyOption[];
  limits: { automations: number; groups: number };
}

const key = (projectId: string | undefined) => ['/api/projects', projectId, 'automations'];

export function useAutomations(projectId: string | undefined) {
  return useQuery<AutomationsData>({
    queryKey: key(projectId),
    queryFn: async () => (await apiRequest('GET', `/api/projects/${projectId}/automations`)).json(),
    enabled: !!projectId,
    staleTime: 30_000,
  });
}

export function useAutomationHistory(projectId: string | undefined, enabled: boolean) {
  return useQuery<{ executions: Execution[] }>({
    queryKey: [...key(projectId), 'history'],
    queryFn: async () => (await apiRequest('GET', `/api/projects/${projectId}/automations/history`)).json(),
    enabled: !!projectId && enabled,
    staleTime: 15_000,
  });
}

export function useAutomationMutations(projectId: string) {
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: key(projectId) });
  const base = `/api/projects/${projectId}/automations`;
  return {
    create: useMutation({
      mutationFn: async (input: { name: string; enabled: boolean; definition: AutomationDefinition }) => (await apiRequest('POST', base, input)).json(),
      onSuccess: refresh,
    }),
    update: useMutation({
      mutationFn: async ({ id, ...input }: { id: string; name?: string; enabled?: boolean; definition?: AutomationDefinition }) => (await apiRequest('PATCH', `${base}/${id}`, input)).json(),
      onSuccess: refresh,
    }),
    remove: useMutation({
      mutationFn: async (id: string) => { await apiRequest('DELETE', `${base}/${id}`); },
      onSuccess: refresh,
    }),
    preview: useMutation({
      mutationFn: async (definition: AutomationDefinition) => ((await apiRequest('POST', `${base}/preview`, { definition })).json() as Promise<{ preview: Preview }>),
    }),
  };
}
