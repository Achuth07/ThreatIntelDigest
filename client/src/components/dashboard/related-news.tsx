import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { formatDistanceToNow } from 'date-fns';
import { Panel } from '@/components/dashboard/panel';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';

interface Article { id: string; title: string; url: string; source: string; publishedAt: string }

interface RelatedNewsProps {
  industries: string[];
  malware: string[];
  onArticleClick: (url: string) => void;
}

/** News for one industry or malware family at a time, so the page makes one request, not one per topic. */
export function RelatedNews({ industries, malware, onArticleClick }: RelatedNewsProps) {
  const [chosen, setChosen] = useState<string | null>(null);
  const topic = chosen ?? (industries.length ? `industry:${industries[0]}` : malware.length ? `search:${malware[0]}` : '');
  const split = topic.indexOf(':');
  const name = topic.slice(split + 1);

  const { data: articles, isLoading, isError } = useQuery<Article[]>({
    queryKey: [`/api/articles?${topic.slice(0, split)}=${encodeURIComponent(name)}&limit=8`],
    enabled: topic !== '',
    refetchOnWindowFocus: false,
  });

  return (
    <Panel
      title="Related news"
      description="Recent articles that name an industry or malware family."
      action={topic && (
        <Select value={topic} onValueChange={setChosen}>
          <SelectTrigger className="h-9 w-[160px] shrink-0 sm:w-[200px]" aria-label="News topic"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectLabel>Industries</SelectLabel>
              {industries.map((industry) => <SelectItem key={industry} value={`industry:${industry}`}>{industry}</SelectItem>)}
            </SelectGroup>
            <SelectGroup>
              <SelectLabel>Malware</SelectLabel>
              {malware.map((family) => <SelectItem key={family} value={`search:${family}`}>{family}</SelectItem>)}
            </SelectGroup>
          </SelectContent>
        </Select>
      )}
    >
      {isLoading ? (
        <div className="grid gap-x-8 gap-y-4 md:grid-cols-2">
          {Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-11" />)}
        </div>
      ) : isError || !articles?.length ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          {isError ? 'The news could not be loaded. Try another topic.' : `No recent news about ${name || 'this topic'}.`}
        </p>
      ) : (
        <ul className="grid gap-x-8 md:grid-cols-2">
          {articles.map((article) => (
            <li key={article.id} className="min-w-0 border-t border-border py-3">
              <a
                href={article.url}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => { e.preventDefault(); onArticleClick(article.url); }}
                className="line-clamp-2 text-sm font-medium text-foreground underline-offset-4 hover:text-accent-foreground hover:underline"
              >
                {article.title}
              </a>
              <p className="mt-1 text-xs text-muted-foreground">
                {article.source} · {formatDistanceToNow(new Date(article.publishedAt), { addSuffix: true })}
              </p>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
