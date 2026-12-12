import { Link } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { AppShell } from '@/components/layout/app-shell';
import { ActorsSidebar } from '@/components/layout/sidebars/actors-sidebar';
import { DataProvenance } from '@/components/data-provenance';
import { SEO } from '@/components/seo';
import { STATIC_PAGE_META } from '@/lib/page-meta';
import { useSsrHandoff } from '@/lib/ssr-handoff';
import { RANSOMWARE_ANSWER, RANSOMWARE_FAQ, RANSOMWARE_PATH, RANSOMWARE_RULE } from '@/lib/ransomware-content';
import type { RansomwareGroupRow, RansomwareHub } from '@/lib/ransomware';
import { actorUrl } from '@/lib/urls';

function GroupList({ groups }: { groups: RansomwareGroupRow[] }) {
  return (
    <ul className="grid gap-3 md:grid-cols-2">
      {groups.map((group) => (
        <li key={group.id} className="rounded-lg border border-slate-700 bg-slate-800/50 p-4">
          <Link href={actorUrl(group)} className="text-lg font-semibold text-slate-100 hover:text-whatcyber-teal">
            {group.name}
          </Link>
          {group.aliases.length > 0 && <p className="mt-0.5 text-xs text-slate-500">Also known as {group.aliases.join(', ')}</p>}
          <p className="mt-2 text-sm text-slate-300">
            <span className="text-slate-500">Ransomware linked by MITRE ATT&amp;CK: </span>
            {group.families.join(', ')}
          </p>
          {group.snippet && <p className="mt-2 text-sm text-slate-400">{group.snippet}</p>}
          {group.cveCount > 0 && (
            <p className="mt-2 text-xs text-slate-500">
              {group.cveCount} linked {group.cveCount === 1 ? 'vulnerability' : 'vulnerabilities'}
              {group.kevCount > 0 ? `, ${group.kevCount} in the CISA KEV catalog` : ''}
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}

export default function RansomwareGroupsPage() {
  const { data, isLoading, isError } = useQuery<RansomwareHub>({
    queryKey: ['/api/hubs/ransomware-groups'],
    queryFn: async () => {
      const res = await fetch('/api/hubs/ransomware-groups');
      if (!res.ok) throw new Error('Failed to load ransomware groups');
      return res.json();
    },
  });

  // The server-written copy stays until the app has its own data.
  useSsrHandoff(!isLoading);

  return (
    <AppShell activeTab="actors" sidebar={<ActorsSidebar />}>
      <SEO {...STATIC_PAGE_META[RANSOMWARE_PATH]} />
      <div className="mx-auto max-w-5xl space-y-10 p-4 pb-20 lg:p-8">
        <div className="space-y-3">
          <h1 className="text-2xl font-bold text-slate-100 lg:text-3xl">Ransomware groups</h1>
          <p className="max-w-3xl text-slate-400">{RANSOMWARE_ANSWER}</p>
        </div>

        {isLoading && (
          <div className="flex justify-center py-20">
            <Loader2 className="h-8 w-8 animate-spin text-whatcyber-teal" />
          </div>
        )}
        {isError && <p className="text-sm text-red-400">Could not load the ransomware groups. Try again in a moment.</p>}

        {data && (
          <>
            <section aria-labelledby="kev-ransomware" className="space-y-3">
              <h2 id="kev-ransomware" className="border-b border-slate-700 pb-2 text-lg font-bold text-slate-100">
                Ransomware in the CISA KEV catalog
              </h2>
              <p className="max-w-3xl text-sm text-slate-300">
                <span className="font-mono text-xl font-bold text-red-300">{data.kev.known.toLocaleString('en-US')}</span> of the{' '}
                {data.kev.total.toLocaleString('en-US')} entries in the{' '}
                <Link href="/cisa-kev" className="text-whatcyber-teal hover:underline">
                  CISA Known Exploited Vulnerabilities catalog
                </Link>{' '}
                are marked as used in ransomware campaigns.
              </p>
              {data.kev.topVendors.length > 0 && (
                <p className="max-w-3xl text-sm text-slate-400">
                  Vendors with the most such entries:{' '}
                  {data.kev.topVendors.map((v) => `${v.vendor} (${v.count})`).join(', ')}. See which apply to what you run with the{' '}
                  <Link href="/tools/kev-exposure-checker" className="text-whatcyber-teal hover:underline">
                    KEV exposure checker
                  </Link>
                  .
                </p>
              )}
            </section>

            <section aria-labelledby="rw-groups" className="space-y-4">
              <h2 id="rw-groups" className="border-b border-slate-700 pb-2 text-lg font-bold text-slate-100">
                Ransomware groups <span className="text-sm font-normal text-slate-500">({data.groups.length})</span>
              </h2>
              <GroupList groups={data.groups} />
            </section>

            {data.stateLinked.length > 0 && (
              <section aria-labelledby="rw-state" className="space-y-4">
                <h2 id="rw-state" className="border-b border-slate-700 pb-2 text-lg font-bold text-slate-100">
                  State-linked groups that have used ransomware <span className="text-sm font-normal text-slate-500">({data.stateLinked.length})</span>
                </h2>
                <GroupList groups={data.stateLinked} />
              </section>
            )}
          </>
        )}

        <section aria-labelledby="rw-rule" className="space-y-3">
          <h2 id="rw-rule" className="border-b border-slate-700 pb-2 text-lg font-bold text-slate-100">
            How a group gets on this list
          </h2>
          <p className="max-w-3xl text-sm text-slate-400">{RANSOMWARE_RULE}</p>
        </section>

        <section aria-labelledby="rw-faq" className="space-y-4">
          <h2 id="rw-faq" className="border-b border-slate-700 pb-2 text-lg font-bold text-slate-100">
            Frequently asked questions
          </h2>
          <div className="grid gap-5 md:grid-cols-2">
            {RANSOMWARE_FAQ.map(({ question, answer }) => (
              <div key={question}>
                <h3 className="text-base font-semibold text-slate-200">{question}</h3>
                <p className="mt-1 text-sm text-slate-400">{answer}</p>
              </div>
            ))}
          </div>
        </section>

        <DataProvenance kind="actors" latest={data?.latest} label="Most recent update" />
      </div>
    </AppShell>
  );
}
