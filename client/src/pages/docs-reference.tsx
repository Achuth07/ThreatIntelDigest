import { Suspense, lazy } from 'react';
import { Loader2 } from 'lucide-react';
import { AppShell } from '@/components/layout/app-shell';
import { DocsSidebar } from '@/components/layout/sidebars/docs-sidebar';
import { SEO } from '@/components/seo';
import { useSsrHandoff } from '@/lib/ssr-handoff';
import { useTheme } from '@/components/theme-provider';
import { REFERENCE_META } from '@/lib/docs/meta';

// Scalar is large, so it loads only on this page and only in the browser.
const ScalarReference = lazy(() => import('@/components/docs/scalar-reference'));

/** /docs/reference: the interactive API reference, rendered from /api/v1/openapi.json (WHA-71). */
export default function DocsReferencePage() {
  const { theme } = useTheme();
  useSsrHandoff(true);

  return (
    <AppShell activeTab="developers" sidebar={<DocsSidebar />}>
      <SEO title={REFERENCE_META.title} description={REFERENCE_META.description} />
      <h1 className="sr-only">WhatCyber API reference</h1>
      <Suspense
        fallback={
          <div className="flex justify-center py-24">
            <Loader2 className="h-8 w-8 animate-spin text-whatcyber-teal" aria-label="Loading the API reference" />
          </div>
        }
      >
        <ScalarReference dark={theme === 'dark'} />
      </Suspense>
    </AppShell>
  );
}
