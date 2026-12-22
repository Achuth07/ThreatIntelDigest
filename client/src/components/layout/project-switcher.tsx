import { Link } from 'wouter';
import { FolderKanban } from 'lucide-react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { selectProject, useCurrentProject } from '@/lib/projects';
import { SidebarSection } from '@/components/layout/sidebar-primitives';

// Project switcher at the top of the sidebar (WHA-83). Shown only to signed-in users: the project
// list is fetched for them alone, so pages that crawlers visit never call /api/projects.

export function ProjectSwitcher() {
  const { project, projects, signedIn } = useCurrentProject();
  if (!signedIn || !project) return null;

  return (
    <SidebarSection
      label="Project"
      icon={FolderKanban}
      action={<Link href="/projects" className="text-xs text-whatcyber-teal hover:underline">Manage</Link>}
    >
      <div className="px-3">
        <Select value={project.id} onValueChange={selectProject}>
          <SelectTrigger aria-label="Switch project" className="h-9 border-slate-700 bg-slate-950 text-slate-200">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {projects.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.name}{p.active ? '' : ' (paused)'}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </SidebarSection>
  );
}
