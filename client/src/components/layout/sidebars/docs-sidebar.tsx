import { useLocation } from 'wouter';
import { BookOpen, Braces, FileText, KeyRound } from 'lucide-react';
import { SidebarItem, SidebarSection } from '@/components/layout/sidebar-primitives';
import { DOC_PAGES } from '@/lib/docs/content';

/** Sidebar for the developer docs (WHA-71): the guides in order, then the reference. */
export function DocsSidebar() {
  const [location] = useLocation();
  const current = location.replace(/\/+$/, '') || '/';

  return (
    <>
      <SidebarSection label="Guides" icon={BookOpen}>
        {DOC_PAGES.map((page) => (
          <SidebarItem
            key={page.slug}
            icon={FileText}
            label={page.nav}
            href={page.path}
            active={current === page.path}
            testId={`docs-nav-${page.slug}`}
          />
        ))}
      </SidebarSection>
      <SidebarSection label="Reference" icon={Braces}>
        <SidebarItem icon={Braces} label="API reference" href="/docs/reference" active={current === '/docs/reference'} testId="docs-nav-reference" />
        <SidebarItem icon={KeyRound} label="Your API keys" href="/settings?tab=api-integrations" testId="docs-nav-keys" />
      </SidebarSection>
    </>
  );
}
