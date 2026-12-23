import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'wouter';
import { Loader2, Plus, Search, Server, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useToast } from '@/hooks/use-toast';
import { apiRequest } from '@/lib/queryClient';
import { useDebounce } from '@/hooks/use-debounce';
import { findFollow, useFollowMutations, useFollows } from '@/lib/follows';
import { productUrl, vendorUrl } from '@/lib/urls';
import { TechnologyImport } from './technology-import';
import type { Follow } from '@shared/follows';

// Settings > Following > Vendors and products (WHA-79): search the catalog and follow a vendor or a
// product. Followed technology matches CVEs exactly, through each CVE's CPE configurations.

interface CatalogMatch { type: 'vendor' | 'product'; id: number; label: string; vendor: string; product?: string; cves: number }

const techUrl = (f: Pick<Follow, 'type' | 'vendor' | 'product'>) =>
  f.type === 'product' && f.vendor && f.product ? productUrl(f.vendor, f.product) : f.vendor ? vendorUrl(f.vendor) : null;

export function TechnologyPicker() {
  const { follows, maxTechnology } = useFollows();
  const { follow, unfollow, errorMessage } = useFollowMutations();
  const { toast } = useToast();
  const [query, setQuery] = useState('');
  const debounced = useDebounce(query.trim(), 250);
  const technology = follows.filter((f) => f.type === 'vendor' || f.type === 'product');

  const search = useQuery<{ results: CatalogMatch[] }>({
    queryKey: ['/api/follows/search', debounced],
    queryFn: async () => (await apiRequest('GET', `/api/follows/search?q=${encodeURIComponent(debounced)}`)).json(),
    enabled: debounced.length >= 2,
    staleTime: 5 * 60_000,
  });

  const add = async (match: CatalogMatch) => {
    try {
      await follow.mutateAsync({ type: match.type, target: String(match.id) });
      toast({ title: `Following ${match.label}`, description: 'Its CVEs show on your Watchlist page.' });
    } catch (error) {
      toast({ title: 'Could not follow', description: await errorMessage(error), variant: 'destructive' });
    }
  };

  const remove = async (f: Follow) => {
    try {
      await unfollow.mutateAsync(f.id);
      toast({ title: `Unfollowed ${f.label}` });
    } catch (error) {
      toast({ title: 'Could not unfollow', description: await errorMessage(error), variant: 'destructive' });
    }
  };

  const results = search.data?.results ?? [];

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-medium text-slate-300"><Server className="h-4 w-4" /> Vendors and products</h3>
        {maxTechnology && <span className="text-xs text-slate-500">{technology.length} here · up to {maxTechnology} across projects</span>}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-slate-500">
          Matches CVEs by the products NVD lists as affected, so you only see CVEs for what you run.
        </p>
        <TechnologyImport />
      </div>

      {technology.length > 0 && (
        <ul className="divide-y divide-slate-800 rounded-lg border border-slate-800">
          {technology.map((f) => {
            const href = techUrl(f);
            return (
              <li key={f.id} className="flex items-center justify-between gap-3 px-4 py-2">
                <span className="min-w-0">
                  {href ? <Link href={href} className="text-slate-200 hover:text-cyan-400">{f.label}</Link> : <span className="text-slate-200">{f.label}</span>}
                  <span className="ml-2 text-xs text-slate-500">{f.type}</span>
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => remove(f)}
                  disabled={unfollow.isPending}
                  className="text-slate-400 hover:text-red-400"
                  aria-label={`Unfollow ${f.label}`}
                >
                  <X className="mr-1 h-4 w-4" /> Unfollow
                </Button>
              </li>
            );
          })}
        </ul>
      )}

      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" aria-hidden="true" />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search vendors and products, e.g. fortinet or apache http"
          aria-label="Search vendors and products to follow"
          className="border-slate-700 bg-slate-950 pl-9 text-slate-200"
        />
      </div>

      {debounced.length >= 2 && (
        <div className="rounded-lg border border-slate-800" aria-live="polite">
          {search.isLoading ? (
            <div className="flex justify-center p-4"><Loader2 className="h-5 w-5 animate-spin text-slate-500" /></div>
          ) : results.length === 0 ? (
            <p className="p-4 text-sm text-slate-500">No vendors or products start with "{debounced}".</p>
          ) : (
            <ul className="divide-y divide-slate-800">
              {results.map((match) => {
                const followed = !!findFollow(follows, match.type, undefined, { vendor: match.vendor, product: match.product });
                return (
                  <li key={`${match.type}-${match.id}`} className="flex items-center justify-between gap-3 px-4 py-2">
                    <span className="min-w-0">
                      <span className="text-slate-200">{match.label}</span>
                      <span className="ml-2 text-xs text-slate-500">
                        {match.type} · {match.cves.toLocaleString('en-US')} CVEs
                      </span>
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => add(match)}
                      disabled={followed || follow.isPending}
                      aria-label={followed ? `Following ${match.label}` : `Follow ${match.label}`}
                    >
                      {followed ? 'Following' : <><Plus className="mr-1 h-4 w-4" /> Follow</>}
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
