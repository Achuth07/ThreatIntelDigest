import { useMemo } from 'react';
import { Link } from 'wouter';
import { Bell, Check, Loader2, Users, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { useToast } from '@/hooks/use-toast';
import { FollowButton } from '@/components/follow-button';
import { TechnologyPicker } from './technology-picker';
import { findFollow, useFollowMutations, useFollows } from '@/lib/follows';
import { FOLLOW_INDUSTRIES, FOLLOW_TOPICS, type FollowType } from '@shared/follows';

// Settings > Following (WHA-80, WHA-79): everything the user follows, with unfollow, the vendor and
// product picker, and the topics and industries to pick from. Topics chosen at onboarding are suggested, not followed automatically.

function onboardingTopics(): string[] {
  try {
    const stored = JSON.parse(localStorage.getItem('user_topics') ?? '[]');
    return Array.isArray(stored) ? stored.filter((t): t is string => typeof t === 'string') : [];
  } catch {
    return [];
  }
}

function Chips({ type, options, suggested = [] }: { type: FollowType; options: readonly string[]; suggested?: string[] }) {
  const { follows } = useFollows();
  const { follow, unfollow, errorMessage } = useFollowMutations();
  const { toast } = useToast();
  const busy = follow.isPending || unfollow.isPending;

  const toggle = async (option: string) => {
    const existing = findFollow(follows, type, option);
    try {
      if (existing) await unfollow.mutateAsync(existing.id);
      else await follow.mutateAsync({ type, target: option });
    } catch (error) {
      toast({ title: 'Could not update', description: await errorMessage(error), variant: 'destructive' });
    }
  };

  return (
    <div className="flex flex-wrap gap-2">
      {options.map((option) => {
        const on = !!findFollow(follows, type, option);
        const hint = !on && suggested.includes(option);
        return (
          <button
            key={option}
            type="button"
            onClick={() => toggle(option)}
            disabled={busy}
            aria-pressed={on}
            className={`inline-flex items-center gap-1 rounded-full border px-3 py-1 text-sm transition-colors disabled:opacity-60 ${
              on
                ? 'border-cyan-500/60 bg-cyan-500/15 text-cyan-300'
                : hint
                  ? 'border-dashed border-cyan-700 text-slate-300 hover:border-cyan-500'
                  : 'border-slate-700 text-slate-400 hover:border-slate-500 hover:text-slate-200'
            }`}
          >
            {on && <Check className="h-3 w-3" />}
            {option}
            {hint && <span className="text-xs text-cyan-500">(from onboarding)</span>}
          </button>
        );
      })}
    </div>
  );
}

export function FollowingSection() {
  const { follows, max, project, isLoading, isError } = useFollows();
  const { unfollow, errorMessage } = useFollowMutations();
  const { toast } = useToast();
  const actors = follows.filter((f) => f.type === 'actor');
  const suggested = useMemo(onboardingTopics, []);

  const remove = async (id: string, label: string) => {
    try {
      await unfollow.mutateAsync(id);
      toast({ title: `Unfollowed ${label}` });
    } catch (error) {
      toast({ title: 'Could not unfollow', description: await errorMessage(error), variant: 'destructive' });
    }
  };

  if (isLoading) {
    return <div className="flex justify-center p-6"><Loader2 className="h-6 w-6 animate-spin text-slate-500" /></div>;
  }
  if (isError) {
    return <p className="text-sm text-red-400">Your follows could not be loaded. Refresh the page to try again.</p>;
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold text-slate-100">
            <Bell className="h-5 w-5 text-cyan-400" /> Following
          </h2>
          <p className="mt-1 text-sm text-slate-400">
            New articles, CVEs and KEV entries for what you follow appear on your{' '}
            <Link href="/watchlist" className="text-cyan-400 hover:underline">Watchlist</Link>.
            {project && !project.isDefault && (
              <> Showing the <span className="text-slate-200">{project.name}</span> project; switch projects in the sidebar or on{' '}
                <Link href="/projects" className="text-cyan-400 hover:underline">Projects</Link>.</>
            )}
          </p>
        </div>
        <Badge variant="outline" className="border-slate-700 text-slate-400">
          {follows.length} followed{max ? ` · up to ${max} across projects` : ''}
        </Badge>
      </div>

      <section className="space-y-3">
        <h3 className="flex items-center gap-2 text-sm font-medium text-slate-300"><Users className="h-4 w-4" /> Threat actors</h3>
        {actors.length === 0 ? (
          <p className="text-sm text-slate-500">
            You don't follow any threat actors yet. Use the Follow button on a{' '}
            <Link href="/threat-actors" className="text-cyan-400 hover:underline">threat actor's page</Link>.
          </p>
        ) : (
          <ul className="divide-y divide-slate-800 rounded-lg border border-slate-800">
            {actors.map((actor) => (
              <li key={actor.id} className="flex items-center justify-between gap-3 px-4 py-2">
                <Link href={`/threat-actors/${actor.target}`} className="text-slate-200 hover:text-cyan-400">{actor.label}</Link>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => remove(actor.id, actor.label)}
                  disabled={unfollow.isPending}
                  className="text-slate-400 hover:text-red-400"
                  aria-label={`Unfollow ${actor.label}`}
                >
                  <X className="mr-1 h-4 w-4" /> Unfollow
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <TechnologyPicker />
      </section>

      <section className="space-y-3">
        <h3 className="text-sm font-medium text-slate-300">CISA KEV</h3>
        <div className="flex flex-wrap gap-2">
          <FollowButton type="kev" target="all" name="new KEV entries" label="Follow all new KEV entries" />
          <FollowButton type="kev" target="ransomware" name="ransomware-linked KEV entries" label="Follow ransomware-linked entries" />
        </div>
      </section>

      <section className="space-y-3">
        <h3 className="text-sm font-medium text-slate-300">News topics</h3>
        <Chips type="topic" options={Object.keys(FOLLOW_TOPICS)} suggested={suggested} />
      </section>

      <section className="space-y-3">
        <h3 className="text-sm font-medium text-slate-300">Targeted industries</h3>
        <p className="text-xs text-slate-500">Articles our feed reader tags as targeting an industry.</p>
        <Chips type="industry" options={FOLLOW_INDUSTRIES} />
      </section>
    </div>
  );
}
