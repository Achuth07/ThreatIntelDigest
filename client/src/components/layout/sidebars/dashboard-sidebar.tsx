import { Building2, Bug, Globe, LayoutDashboard, Newspaper, TrendingUp } from 'lucide-react';
import { SidebarItem, SidebarSection } from '@/components/layout/sidebar-primitives';

const SECTIONS = [
  { id: 'trends', label: 'CVE trends', icon: TrendingUp },
  { id: 'vendors', label: 'Vendors and products', icon: Building2 },
  { id: 'threats', label: 'Weaknesses and threats', icon: Bug },
  { id: 'map', label: 'Global threat map', icon: Globe },
  { id: 'news', label: 'In the news', icon: Newspaper },
];

function jumpTo(id: string) {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  document.getElementById(id)?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth' });
}

export function DashboardSidebar() {
  return (
    <SidebarSection label="On this page" icon={LayoutDashboard}>
      {SECTIONS.map(({ id, label, icon }) => (
        <SidebarItem key={id} icon={icon} label={label} onClick={() => jumpTo(id)} testId={`button-dashboard-${id}`} />
      ))}
    </SidebarSection>
  );
}
