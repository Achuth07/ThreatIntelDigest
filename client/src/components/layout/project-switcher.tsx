import { Link } from 'wouter';
import { FolderKanban } from 'lucide-react';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select';
import { selectProject, useCurrentProject } from '@/lib/projects';
import { SidebarSection } from '@/components/layout/sidebar-primitives';
import type { Project } from '@shared/projects';

// Project switcher at the top of the sidebar (WHA-83). Shown only to signed-in users: the project
// list is fetched for them alone, so pages that crawlers visit never call /api/projects. Projects
// are grouped by organization once the user is in more than one (WHA-87).

function groupByOrganization(projects: Project[]) {
  const groups = new Map<string, { name: string; projects: Project[] }>();
  for (const p of projects) {
    const group = groups.get(p.organizationId) ?? { name: p.personal ? 'Personal' : p.organizationName, projects: [] };
    group.projects.push(p);
    groups.set(p.organizationId, group);
  }
  return [...groups.entries()];
}

export function ProjectSwitcher() {
  const { project, projects, signedIn } = useCurrentProject();
  if (!signedIn || !project) return null;
  const groups = groupByOrganization(projects);
  const item = (p: Project) => <SelectItem key={p.id} value={p.id}>{p.name}{p.active ? '' : ' (paused)'}</SelectItem>;

  return (
    <SidebarSection
      label="Project"
      icon={FolderKanban}
      action={<Link href="/projects" className="text-xs text-whatcyber-teal hover:underline">Manage</Link>}
    >
      <div className="space-y-1 px-3">
        <Select value={project.id} onValueChange={selectProject}>
          <SelectTrigger aria-label="Switch project" className="h-9 border-slate-700 bg-slate-950 text-slate-200">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {groups.length > 1
              ? groups.map(([id, group]) => (
                <SelectGroup key={id}>
                  <SelectLabel className="text-xs text-slate-500">{group.name}</SelectLabel>
                  {group.projects.map(item)}
                </SelectGroup>
              ))
              : projects.map(item)}
          </SelectContent>
        </Select>
        {!project.personal && <p className="truncate text-xs text-slate-500">in {project.organizationName}</p>}
        <Link href={`/projects/${project.id}/tracker`} className="block text-xs text-slate-400 hover:text-whatcyber-teal">CVE tracker</Link>
        <Link href="/organizations" className="block text-xs text-slate-400 hover:text-whatcyber-teal">Organizations and members</Link>
      </div>
    </SidebarSection>
  );
}
