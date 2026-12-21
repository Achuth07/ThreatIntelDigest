import { Link } from 'wouter';
import { Bell, Check, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import { findFollow, useFollowMutations, useFollows } from '@/lib/follows';
import type { FollowType } from '@shared/follows';

// Follow button for actor pages and the KEV hub (WHA-80). Signed-out visitors get a link to sign in,
// so the page makes no follow request for them. What a user follows shows up on /watchlist.

interface Props {
  type: FollowType;
  /** The follow target. Vendor and product buttons give the catalog slugs instead. */
  target?: string;
  vendor?: string;
  product?: string;
  /** Shown in the button and the confirmation, e.g. "APT29" or "ransomware-linked KEV entries". */
  name: string;
  /** Button text when not followed. Defaults to "Follow". */
  label?: string;
  className?: string;
  /** A smaller button, for lists such as a CVE's affected products. */
  compact?: boolean;
}

export function FollowButton({ type, target, vendor, product, name, label = 'Follow', className, compact }: Props) {
  const { signedIn, follows, isLoading } = useFollows();
  const { follow, unfollow, errorMessage } = useFollowMutations();
  const { toast } = useToast();

  if (!signedIn) {
    return (
      <Button asChild variant="outline" size="sm" className={`${compact ? 'h-7 px-2 text-xs' : ''} ${className ?? ''}`}>
        <Link href="/login" aria-label={`Sign in to follow ${name}`}>
          <Bell className="mr-2 h-4 w-4" />
          {label}
        </Link>
      </Button>
    );
  }

  const existing = findFollow(follows, type, target, { vendor, product });
  const busy = isLoading || follow.isPending || unfollow.isPending;

  const toggle = async () => {
    try {
      if (existing) {
        await unfollow.mutateAsync(existing.id);
        toast({ title: `Unfollowed ${name}` });
      } else {
        await follow.mutateAsync({ type, target, vendor, product });
        toast({ title: `Following ${name}`, description: 'New matches show on your Watchlist page.' });
      }
    } catch (error) {
      toast({ title: existing ? 'Could not unfollow' : 'Could not follow', description: await errorMessage(error), variant: 'destructive' });
    }
  };

  return (
    <Button
      variant={existing ? 'secondary' : 'outline'}
      size="sm"
      onClick={toggle}
      disabled={busy}
      aria-pressed={!!existing}
      aria-label={existing ? `Following ${name}` : `Follow ${name}`}
      className={`${compact ? 'h-7 px-2 text-xs' : ''} ${className ?? ''}`}
    >
      {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : existing ? <Check className="mr-2 h-4 w-4" /> : <Bell className="mr-2 h-4 w-4" />}
      {existing ? 'Following' : label}
    </Button>
  );
}
