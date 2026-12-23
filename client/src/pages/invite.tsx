import { Link, useLocation, useParams } from 'wouter';
import { Building2, Loader2 } from 'lucide-react';
import { AppShell } from '@/components/layout/app-shell';
import { DashboardSidebar } from '@/components/layout/sidebars/dashboard-sidebar';
import { SEO } from '@/components/seo';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import { getAuthenticatedUser } from '@/lib/auth';
import { apiErrorMessage, rememberInvite, useAcceptInvitation, useInvitation } from '@/lib/organizations';
import { ORG_ROLE_LABELS } from '@shared/organizations';

// /invite/:token (WHA-87): what an emailed invitation is for, and accepting it. Joining needs a
// signed-in account with the invited address; signing in from here comes back to this page.
// Kept out of search (vercel.json, seo-core.ts).

export default function InvitePage() {
  const { token } = useParams<{ token: string }>();
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const { data, isLoading, error } = useInvitation(token);
  const accept = useAcceptInvitation();
  const user = getAuthenticatedUser();
  const signedIn = !!user?.token && !user.isGuest;
  const invitation = data?.invitation;
  const wrongAccount = signedIn && invitation && user?.email && user.email.trim().toLowerCase() !== invitation.email;

  const join = async () => {
    try {
      await accept.mutateAsync(token);
      toast({ title: `You joined ${invitation?.organization}`, description: 'Projects you are added to appear in the project switcher.' });
      setLocation('/organizations');
    } catch (err) {
      toast({ title: 'Could not accept the invitation', description: await apiErrorMessage(err), variant: 'destructive' });
    }
  };

  const signIn = () => {
    rememberInvite(`/invite/${token}`);
    setLocation('/login');
  };

  return (
    <AppShell activeTab="dashboard" sidebar={<DashboardSidebar />}>
      <SEO title="Invitation | WhatCyber" description="Accept an invitation to join an organization on WhatCyber." />
      <div className="mx-auto max-w-lg p-4 lg:p-8">
        <div className="rounded-lg border border-slate-800 bg-slate-900/40 p-6">
          <h1 className="flex items-center gap-2 text-xl font-bold text-slate-100">
            <Building2 className="h-5 w-5 text-whatcyber-teal" /> Invitation
          </h1>
          {isLoading ? (
            <div className="flex justify-center p-6"><Loader2 className="h-6 w-6 animate-spin text-slate-500" /></div>
          ) : error || !invitation ? (
            <p className="mt-4 text-slate-400">This invitation link is not valid. Ask whoever invited you for a new one.</p>
          ) : (
            <div className="mt-4 space-y-4">
              <p className="text-slate-300">
                {invitation.invitedBy ?? 'Someone'} invited <span className="font-medium text-slate-100">{invitation.email}</span> to
                join <span className="font-medium text-slate-100">{invitation.organization}</span> as {ORG_ROLE_LABELS[invitation.role].toLowerCase()}.
              </p>
              {invitation.status === 'open' ? (
                <>
                  <p className="text-sm text-slate-500">The link works until {new Date(invitation.expiresAt).toLocaleDateString()}.</p>
                  {!signedIn ? (
                    <Button onClick={signIn}>Sign in to accept</Button>
                  ) : wrongAccount ? (
                    <p className="text-sm text-amber-400">
                      You are signed in as {user?.email}. Sign out and sign in with {invitation.email} to accept.
                    </p>
                  ) : (
                    <Button onClick={join} disabled={accept.isPending}>
                      {accept.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Join {invitation.organization}
                    </Button>
                  )}
                </>
              ) : (
                <p className="text-sm text-slate-400">
                  {invitation.status === 'accepted' ? 'This invitation has been accepted. ' : invitation.status === 'expired' ? 'This invitation has expired. ' : 'This invitation was withdrawn. '}
                  {invitation.status === 'accepted'
                    ? <Link href="/organizations" className="text-whatcyber-teal hover:underline">Go to your organizations</Link>
                    : 'Ask for a new one.'}
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </AppShell>
  );
}
