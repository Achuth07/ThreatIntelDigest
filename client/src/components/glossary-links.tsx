import { Link } from 'wouter';
import { GLOSSARY_LINKS, type GlossaryContext } from '@/lib/glossary-links';

/** One line of links from a data page to the glossary terms it uses (WHA-25). */
export function GlossaryLinks({ context }: { context: GlossaryContext }) {
  return (
    <p className="text-xs text-slate-500">
      Terms explained:{' '}
      {GLOSSARY_LINKS[context].map((t, i) => (
        <span key={t.slug}>
          {i > 0 && ' · '}
          <Link href={`/glossary/${t.slug}`} className="text-slate-400 underline underline-offset-2 hover:text-whatcyber-teal">{t.label}</Link>
        </span>
      ))}
    </p>
  );
}
