import { useLocation } from 'wouter';
import { ShieldAlert, Flame, Bug, Building2, Layers, Calculator, Crosshair, ListOrdered, ChartColumnBig, Rss, BookOpen, GraduationCap, CalendarCheck } from 'lucide-react';
import { SidebarSection, SidebarItem, SidebarBadge } from '@/components/layout/sidebar-primitives';

export function VulnsSidebar() {
  const [location] = useLocation();

  return (
    <>
      <SidebarSection label="Vulnerabilities" icon={ShieldAlert}>
        <SidebarItem
          icon={Bug}
          label="Latest CVEs"
          href="/cve"
          active={location.startsWith('/cve')}
          testId="button-vulnerabilities"
        />
        <SidebarItem
          icon={Flame}
          label="CISA KEV Catalog"
          href="/cisa-kev"
          active={location.startsWith('/cisa-kev')}
          badge={<SidebarBadge tone="accent">LIVE</SidebarBadge>}
          testId="button-kev-catalog"
        />
        <SidebarItem
          icon={Building2}
          label="By vendor"
          href="/vendors"
          active={location.startsWith('/vendors')}
          testId="button-vendors"
        />
        <SidebarItem
          icon={Layers}
          label="By weakness (CWE)"
          href="/cwe"
          active={location.startsWith('/cwe')}
          testId="button-cwe"
        />
        <SidebarItem
          icon={Calculator}
          label="CVSS calculator"
          href="/tools/cvss-calculator"
          active={location.startsWith('/tools/cvss-calculator')}
          testId="button-cvss-calculator"
        />
        <SidebarItem
          icon={Crosshair}
          label="KEV exposure checker"
          href="/tools/kev-exposure-checker"
          active={location.startsWith('/tools/kev-exposure-checker')}
          testId="button-kev-exposure-checker"
        />
        <SidebarItem
          icon={ListOrdered}
          label="CVE prioritiser"
          href="/tools/cve-prioritiser"
          active={location.startsWith('/tools/cve-prioritiser')}
          testId="button-cve-prioritiser"
        />
        <SidebarItem
          icon={ChartColumnBig}
          label="KEV monthly reports"
          href="/reports/kev"
          active={location.startsWith('/reports/kev')}
          testId="button-kev-reports"
        />
        <SidebarItem
          icon={CalendarCheck}
          label="Patch Tuesday reports"
          href="/reports/patch-tuesday"
          active={location.startsWith('/reports/patch-tuesday')}
          testId="button-patch-tuesday"
        />
        <SidebarItem
          icon={BookOpen}
          label="Glossary"
          href="/glossary"
          active={location.startsWith('/glossary')}
          testId="button-glossary"
        />
        <SidebarItem
          icon={GraduationCap}
          label="Guides"
          href="/guides"
          active={location.startsWith('/guides')}
          testId="button-guides"
        />
        <SidebarItem
          icon={Rss}
          label="RSS and JSON feeds"
          href="/feeds"
          active={location === '/feeds'}
          testId="button-feeds"
        />
      </SidebarSection>
    </>
  );
}
