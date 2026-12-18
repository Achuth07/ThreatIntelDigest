import { Fragment } from 'react';
import { Link, useParams } from 'wouter';
import { AppShell } from '@/components/layout/app-shell';
import { VulnsSidebar } from '@/components/layout/sidebars/vulns-sidebar';
import { SEO } from '@/components/seo';
import { useSsrHandoff } from '@/lib/ssr-handoff';
import { GUIDES, GUIDE_AUTHOR, authorMeta, authorPath, formatDay, guidePath, profileLabel } from '@/lib/guides';
import NotFound from '@/pages/not-found';

/** /authors/:slug: who writes the guides (WHA-27). Only the bio the author supplied is shown. */
export default function AuthorPage() {
  const { slug } = useParams<{ slug: string }>();
  useSsrHandoff(true);
  if (authorPath(slug) !== authorPath(GUIDE_AUTHOR.slug)) return <NotFound />;
  const meta = authorMeta();
  return (
    <AppShell activeTab="vulnerabilities" sidebar={<VulnsSidebar />}>
      <SEO title={meta.title} description={meta.description} type="profile" />
      <div className="mx-auto max-w-3xl space-y-8 p-4 pb-20 lg:p-8">
        <div className="space-y-2">
          <h1 className="text-2xl font-bold text-slate-100 lg:text-3xl">{GUIDE_AUTHOR.name}</h1>
          <p className="text-slate-400">{GUIDE_AUTHOR.jobTitle}</p>
        </div>
        <p className="leading-7 text-slate-300">{GUIDE_AUTHOR.bio}</p>
        {GUIDE_AUTHOR.sameAs.length > 0 && (
          <p className="mt-3 text-slate-300">
            Profiles:{' '}
            {GUIDE_AUTHOR.sameAs.map((url, index) => (
              <Fragment key={url}>
                {index > 0 && ', '}
                <a href={url} rel="me noopener noreferrer" className="text-sky-400 hover:underline">{profileLabel(url)}</a>
              </Fragment>
            ))}
          </p>
        )}
        <section className="space-y-3">
          <h2 className="border-b border-slate-700 pb-2 text-lg font-bold text-slate-100">Guides</h2>
          <ul className="space-y-3">
            {GUIDES.map((g) => (
              <li key={g.slug}>
                <Link href={guidePath(g.slug)} className="font-semibold text-whatcyber-teal hover:underline">{g.title}</Link>
                <p className="text-xs text-slate-500">Published {formatDay(g.published)}</p>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </AppShell>
  );
}
