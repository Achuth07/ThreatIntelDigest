import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { Check, Copy, Rss } from 'lucide-react';
import { AppShell } from '@/components/layout/app-shell';
import { VulnsSidebar } from '@/components/layout/sidebars/vulns-sidebar';
import { SEO } from '@/components/seo';
import { STATIC_PAGE_META } from '@/lib/page-meta';
import { useSsrHandoff } from '@/lib/ssr-handoff';
import { FEEDS_ANSWER, FEEDS_FAQ, FEEDS_PATH, FEEDS_RULES, FEED_DOCS, FEED_EXAMPLE_JSON, feedUrl } from '@/lib/public-feeds-docs';

function CopyUrl({ url, label }: { url: string; label: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1800);
    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <div className="flex items-center gap-2 rounded-md border border-slate-700 bg-slate-900/60 px-3 py-2">
      <span className="w-12 shrink-0 text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</span>
      <a href={url} className="min-w-0 flex-1 truncate font-mono text-sm text-whatcyber-teal hover:underline">{url}</a>
      <button
        type="button"
        aria-label={`Copy the ${label} address`}
        className="rounded p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(url);
            setCopied(true);
          } catch {
            // Clipboard access can be refused; the address is still a link above.
          }
        }}
      >
        {copied ? <Check className="h-4 w-4 text-whatcyber-teal" /> : <Copy className="h-4 w-4" />}
      </button>
    </div>
  );
}

/** /feeds: the public RSS and JSON feeds and the rules for using them (WHA-31). */
export default function FeedsPage() {
  // The page is static, so the server-written copy can hand over straight away.
  useSsrHandoff(true);

  return (
    <AppShell activeTab="vulnerabilities" sidebar={<VulnsSidebar />}>
      <SEO {...STATIC_PAGE_META[FEEDS_PATH]} />
      <div className="mx-auto max-w-4xl space-y-10 p-4 pb-20 lg:p-8">
        <div className="space-y-3">
          <h1 className="flex items-center gap-3 text-2xl font-bold text-slate-100 lg:text-3xl">
            <Rss className="h-7 w-7 text-whatcyber-teal" aria-hidden="true" />
            RSS and JSON feeds
          </h1>
          <p className="max-w-3xl text-slate-400">{FEEDS_ANSWER}</p>
        </div>

        <section aria-labelledby="feeds-list" className="space-y-6">
          <h2 id="feeds-list" className="border-b border-slate-700 pb-2 text-lg font-bold text-slate-100">Feeds</h2>
          {FEED_DOCS.map((feed) => (
            <div key={feed.slug} className="space-y-3">
              <h3 className="font-semibold text-slate-100">{feed.name}</h3>
              <p className="max-w-3xl text-sm text-slate-400">{feed.summary}</p>
              <div className="space-y-2">
                <CopyUrl label="RSS" url={feedUrl(feed.slug, 'xml')} />
                <CopyUrl label="JSON" url={feedUrl(feed.slug, 'json')} />
              </div>
              <p className="text-xs text-slate-500">JSON fields, under <code className="font-mono">_whatcyber</code>: {feed.fields.join(', ')}.</p>
            </div>
          ))}
        </section>

        <section aria-labelledby="feeds-example" className="space-y-3">
          <h2 id="feeds-example" className="border-b border-slate-700 pb-2 text-lg font-bold text-slate-100">Example JSON item</h2>
          <pre className="overflow-x-auto rounded-md border border-slate-700 bg-slate-900/60 p-4 text-xs leading-relaxed text-slate-300"><code>{FEED_EXAMPLE_JSON}</code></pre>
        </section>

        <section aria-labelledby="feeds-rules" className="space-y-3">
          <h2 id="feeds-rules" className="border-b border-slate-700 pb-2 text-lg font-bold text-slate-100">Rules for using the feeds</h2>
          <ul className="list-disc space-y-2 pl-5 text-sm text-slate-400">
            {FEEDS_RULES.map((rule) => (
              <li key={rule} className="max-w-3xl">{rule}</li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="feeds-faq" className="space-y-4">
          <h2 id="feeds-faq" className="border-b border-slate-700 pb-2 text-lg font-bold text-slate-100">Frequently asked questions</h2>
          {FEEDS_FAQ.map(({ question, answer }) => (
            <div key={question} className="space-y-1">
              <h3 className="font-semibold text-slate-100">{question}</h3>
              <p className="max-w-3xl text-sm text-slate-400">{answer}</p>
            </div>
          ))}
        </section>

        <p className="text-sm text-slate-500">
          See also the <Link href="/cisa-kev" className="text-whatcyber-teal hover:underline">CISA KEV catalog</Link> and the{' '}
          <Link href="/reports/kev" className="text-whatcyber-teal hover:underline">monthly KEV reports</Link>. For other free sources, see the{' '}
          <Link href="/guides/free-threat-intelligence-feeds" className="text-whatcyber-teal hover:underline">guide to free threat intelligence feeds</Link>.
        </p>
      </div>
    </AppShell>
  );
}
