import { useSyncExternalStore } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from '@/lib/queryClient';
import { getAuthenticatedUser } from '@/lib/auth';
import type { Project, ProjectOverview } from '@shared/projects';

// Projects in the client (WHA-83). The selected project is kept in localStorage, so the switcher,
// follow buttons, the Watchlist and alert channels all work on the same one. Only signed-in users
// fetch projects; crawlers and visitors who are not signed in never call /api/projects.

export const PROJECTS_KEY = ['/api/projects'];
const STORAGE_KEY = 'whatcyber_project';
const listeners = new Set<() => void>();

function storedProjectId(): string | null {
  try { return localStorage.getItem(STORAGE_KEY); } catch { return null; }
}

/** Selects a project for this browser. */
export function selectProject(id: string) {
  try { localStorage.setItem(STORAGE_KEY, id); } catch { /* private mode: keep it for this page only */ }
  memoryId = id;
  listeners.forEach((listener) => listener());
}
let memoryId: string | null = null;

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => { if (event.key === STORAGE_KEY) listener(); };
  window.addEventListener('storage', onStorage);
  return () => { listeners.delete(listener); window.removeEventListener('storage', onStorage); };
}

function signedIn(): boolean {
  const user = getAuthenticatedUser();
  return !!user?.token && !user.isGuest;
}

export function useProjects() {
  const enabled = signedIn();
  const query = useQuery<{ projects: Project[]; max: number }>({
    queryKey: PROJECTS_KEY,
    queryFn: async () => (await apiRequest('GET', '/api/projects')).json(),
    enabled,
    staleTime: 60_000,
  });
  return { signedIn: enabled, projects: query.data?.projects ?? [], max: query.data?.max, isLoading: enabled && query.isLoading };
}

/**
 * The selected project. Falls back to the default project when nothing is selected or the stored
 * project is gone. `id` is undefined until projects load; the API then uses the default project.
 */
export function useCurrentProject() {
  const { projects, signedIn: enabled, isLoading } = useProjects();
  const selected = useSyncExternalStore(subscribe, () => memoryId ?? storedProjectId(), () => null);
  const project = projects.find((p) => p.id === selected) ?? projects.find((p) => p.isDefault);
  return { project, id: project?.id, projects, signedIn: enabled, isLoading };
}

/** Appends ?project= (or &project=) to an API path when a project is known. */
export function withProject(path: string, projectId: string | undefined): string {
  if (!projectId) return path;
  return `${path}${path.includes('?') ? '&' : '?'}project=${encodeURIComponent(projectId)}`;
}

export function useProjectOverview(projectId: string | undefined) {
  return useQuery<{ project: Project; overview: ProjectOverview }>({
    queryKey: ['/api/projects', projectId, 'overview'],
    queryFn: async () => (await apiRequest('GET', `/api/projects/${projectId}/overview`)).json(),
    enabled: !!projectId,
    staleTime: 60_000,
  });
}

export function useProjectMutations() {
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: PROJECTS_KEY });
  const create = useMutation({
    mutationFn: async (input: { name: string; description?: string; organization?: string }) =>
      (await apiRequest('POST', '/api/projects', input)).json() as Promise<{ project: Project }>,
    onSuccess: refresh,
  });
  const update = useMutation({
    mutationFn: async ({ id, ...input }: { id: string; name?: string; description?: string; active?: boolean }) =>
      (await apiRequest('PATCH', `/api/projects/${id}`, input)).json() as Promise<{ project: Project }>,
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: async (id: string) => { await apiRequest('DELETE', `/api/projects/${id}`); },
    onSuccess: (_data, id) => {
      // Drop the deleted project's own queries first, so the refresh below does not refetch them (404).
      queryClient.removeQueries({ queryKey: ['/api/projects', id] });
      queryClient.removeQueries({ queryKey: ['/api/follows', id] });
      refresh();
      queryClient.invalidateQueries({ queryKey: ['/api/follows'] });
      queryClient.invalidateQueries({ queryKey: ['/api/watchlist/feed'] });
    },
  });
  return { create, update, remove };
}
