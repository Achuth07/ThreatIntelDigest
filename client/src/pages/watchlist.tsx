
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { apiRequest } from "@/lib/queryClient";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Loader2, Trash2, Plus, Newspaper, ShieldAlert, Activity, Clock } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ScrollArea } from "@/components/ui/scroll-area";
import { formatDistanceToNow } from "date-fns";
import { ArticleCard } from "@/components/article-card";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { QueryBuilder } from "@/components/query-builder";
import { AppShell } from '@/components/layout/app-shell';
import { DashboardSidebar } from '@/components/layout/sidebars/dashboard-sidebar';
import { SEO } from '@/components/seo';

import { ArticleViewer } from '@/components/article-viewer';
import { FOLLOWS_KEY, useFollows } from '@/lib/follows';
import { withProject } from '@/lib/projects';

interface WatchlistItem {
    id: string;
    keyword: string;
    createdAt: string;
}

interface WatchlistFeed {
    articles: any[];
    cves: any[];
    kevs: any[];
}

export default function WatchlistPage() {
    const [newKeyword, setNewKeyword] = useState("");
    const { toast } = useToast();
    const queryClient = useQueryClient();

    // Layout state
    const [selectedArticleUrl, setSelectedArticleUrl] = useState<string | null>(null);
    const [isAddDialogOpen, setIsAddDialogOpen] = useState(false);

    // Queries
    const { data: watchlistItems, isLoading: isLoadingItems } = useQuery<WatchlistItem[]>({
        queryKey: ["/api/watchlist"],
    });

    // Followed actors, KEV, topics and industries (WHA-80) feed the same matches as keywords.
    // Each project (WHA-83) has its own follows and feed; keywords are the user's own and show in every project.
    const { follows, projectId, project } = useFollows();
    const hasSomething = (watchlistItems?.length ?? 0) > 0 || follows.length > 0;

    const { data: feed, isLoading: isLoadingFeed } = useQuery<WatchlistFeed>({
        queryKey: ["/api/watchlist/feed", projectId],
        queryFn: async () => (await apiRequest("GET", withProject("/api/watchlist/feed", projectId))).json(),
        enabled: !!watchlistItems && hasSomething && !!projectId,
    });

    // Keywords that name a catalog vendor (WHA-79): offer to follow the vendor instead, which matches
    // CVEs exactly rather than by text.
    const { data: keywordMatches } = useQuery<{ matches: { keywordId: string; keyword: string; label: string }[] }>({
        queryKey: ["/api/follows/keyword-matches", projectId],
        queryFn: async () => (await apiRequest("GET", withProject("/api/follows/keyword-matches", projectId))).json(),
        enabled: (watchlistItems?.length ?? 0) > 0 && !!projectId,
    });

    const convertMutation = useMutation({
        mutationFn: async (keywordId: string) => (await apiRequest("POST", "/api/follows/convert", { keywordId, project: projectId })).json(),
        onSuccess: (_data, keywordId) => {
            const match = keywordMatches?.matches.find((m) => m.keywordId === keywordId);
            queryClient.invalidateQueries({ queryKey: ["/api/watchlist"] });
            queryClient.invalidateQueries({ queryKey: ["/api/watchlist/feed"] });
            queryClient.invalidateQueries({ queryKey: ["/api/follows/keyword-matches"] });
            queryClient.invalidateQueries({ queryKey: FOLLOWS_KEY });
            toast({ title: `Following ${match?.label ?? "the vendor"}`, description: "The keyword was replaced by a vendor follow." });
        },
        onError: () => toast({ title: "Could not convert the keyword", variant: "destructive" }),
    });

    const reasons = (item: { matchedBy?: string[] }) => item.matchedBy?.length ? (
        <div className="mb-1 flex flex-wrap gap-1">
            {item.matchedBy.map((reason) => (
                <Badge key={reason} variant="outline" className="border-cyan-800 text-cyan-300 text-[11px] py-0">{reason}</Badge>
            ))}
        </div>
    ) : null;

    // Mutations
    const addMutation = useMutation({
        mutationFn: async (keyword: string) => {
            const res = await apiRequest("POST", "/api/watchlist", { keyword });
            return res.json();
        },
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["/api/watchlist"] });
            queryClient.invalidateQueries({ queryKey: ["/api/watchlist/feed"] });
            setNewKeyword("");
            setIsAddDialogOpen(false);
            toast({
                title: "Keyword added",
                description: "Your watchlist has been updated.",
            });
        },
        onError: () => {
            toast({
                title: "Error",
                description: "Failed to add keyword. Please try again.",
                variant: "destructive",
            });
        },
    });

    const deleteMutation = useMutation({
        mutationFn: async (id: string) => {
            await apiRequest("DELETE", `/api/watchlist/${id}`);
        },
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["/api/watchlist"] });
            queryClient.invalidateQueries({ queryKey: ["/api/watchlist/feed"] });
            toast({
                title: "Keyword removed",
                description: "Item removed from your watchlist.",
            });
        },
    });

    // Handlers
    const handleAddKeyword = () => {
        if (!newKeyword.trim()) return;
        addMutation.mutate(newKeyword.trim());
    };

    const handleReadHere = (articleUrl: string) => {
        setSelectedArticleUrl(articleUrl);
    };

    const handleCloseArticleViewer = () => {
        setSelectedArticleUrl(null);
    };

    const seoProps = {
        title: "My Watchlist | WhatCyber",
        description: "Track specific keywords across articles, vulnerabilities, and exploited threats.",
        keywords: "watchlist, keyword tracking, threat intelligence, cybersecurity"
    };

    return (
        <AppShell activeTab="dashboard" sidebar={<DashboardSidebar />}>
            <SEO {...seoProps} />
                    <div className="max-w-6xl mx-auto p-4 lg:p-8 space-y-8">
                        {/* Page Header */}
                        <div>
                            <h1 className="text-xl lg:text-2xl font-bold text-slate-100 mb-2 flex items-center gap-3">
                                My Watchlist
                                <Badge variant="outline" className="text-xs border-whatcyber-teal text-whatcyber-teal py-0 h-5">Beta</Badge>
                            </h1>
                            <p className="text-sm lg:text-base text-slate-400">
                                Track keywords, and the threat actors, KEV updates, topics and industries you follow.
                            </p>
                        </div>

                        <div className="grid gap-6 md:grid-cols-3">
                            {/* Keywords Management */}
                            <Card className="md:col-span-1 h-fit glass-card border border-whatcyber-light-gray/20">
                                <CardHeader>
                                    <CardTitle>Keywords</CardTitle>
                                    <CardDescription>Manage your tracked terms</CardDescription>
                                </CardHeader>
                                <CardContent className="space-y-4">
                                    <Dialog open={isAddDialogOpen} onOpenChange={setIsAddDialogOpen}>
                                        <DialogTrigger asChild>
                                            <Button className="w-full bg-whatcyber-teal hover:bg-emerald-600 text-white">
                                                <Plus className="h-4 w-4 mr-2" />
                                                Create New Watchlist Item
                                            </Button>
                                        </DialogTrigger>
                                        <DialogContent className="bg-slate-900 border-slate-700 text-slate-100 sm:max-w-[425px]">
                                            <DialogHeader>
                                                <DialogTitle>Add Watchlist Item</DialogTitle>
                                                <DialogDescription className="text-slate-400">
                                                    Construct a query using AND, OR, and NOT logic.
                                                </DialogDescription>
                                            </DialogHeader>
                                            <div className="py-4">
                                                <QueryBuilder onQueryChange={setNewKeyword} />
                                            </div>
                                            <DialogFooter>
                                                <Button
                                                    onClick={handleAddKeyword}
                                                    disabled={addMutation.isPending || !newKeyword.trim()}
                                                    className="w-full bg-whatcyber-teal hover:bg-emerald-600"
                                                >
                                                    {addMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
                                                    Add to Watchlist
                                                </Button>
                                            </DialogFooter>
                                        </DialogContent>
                                    </Dialog>

                                    <div className="space-y-2 pt-2">
                                        {isLoadingItems ? (
                                            <div className="flex justify-center p-4">
                                                <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                                            </div>
                                        ) : watchlistItems?.length === 0 ? (
                                            <div className="text-center p-4 text-sm text-muted-foreground">
                                                No keywords added yet.
                                            </div>
                                        ) : (
                                            <div className="flex flex-wrap gap-2">
                                                {watchlistItems?.map((item) => (
                                                    <Badge key={item.id} variant="secondary" className="px-3 py-1 flex items-center gap-2 bg-slate-800 hover:bg-slate-700">
                                                        {item.keyword}
                                                        <button
                                                            onClick={() => deleteMutation.mutate(item.id)}
                                                            disabled={deleteMutation.isPending}
                                                            className="hover:text-destructive transition-colors"
                                                        >
                                                            <Trash2 className="h-3 w-3" />
                                                        </button>
                                                    </Badge>
                                                ))}
                                            </div>
                                        )}
                                    </div>

                                    {keywordMatches?.matches.length ? (
                                        <div className="space-y-2 rounded-lg border border-cyan-900 bg-cyan-950/30 p-3">
                                            <p className="text-xs text-slate-300">
                                                These keywords name a vendor. Following the vendor shows exactly the CVEs in its products, not every mention.
                                            </p>
                                            {keywordMatches.matches.map((m) => (
                                                <div key={m.keywordId} className="flex items-center justify-between gap-2">
                                                    <span className="text-sm text-slate-200">{m.keyword}</span>
                                                    <Button
                                                        size="sm"
                                                        variant="outline"
                                                        onClick={() => convertMutation.mutate(m.keywordId)}
                                                        disabled={convertMutation.isPending}
                                                        className="h-7 px-2 text-xs"
                                                    >
                                                        Follow {m.label} instead
                                                    </Button>
                                                </div>
                                            ))}
                                        </div>
                                    ) : null}

                                    <div className="space-y-2 border-t border-slate-800 pt-4">
                                        <div className="flex items-center justify-between">
                                            <h2 className="text-sm font-medium text-slate-200">
                                                Following{project && !project.isDefault ? <span className="text-slate-400"> in {project.name}</span> : null}
                                            </h2>
                                            <span className="flex gap-3">
                                                <Link href="/projects" className="text-xs text-whatcyber-teal hover:underline">Projects</Link>
                                                <Link href="/settings?tab=following" className="text-xs text-whatcyber-teal hover:underline">Manage</Link>
                                            </span>
                                        </div>
                                        {follows.length === 0 ? (
                                            <p className="text-sm text-muted-foreground">
                                                Follow vendors, products, threat actors, KEV updates, topics or industries from their pages or in Settings.
                                            </p>
                                        ) : (
                                            <div className="flex flex-wrap gap-2">
                                                {follows.map((f) => (
                                                    <Badge key={f.id} variant="outline" className="border-slate-700 text-slate-300">{f.label}</Badge>
                                                ))}
                                            </div>
                                        )}
                                    </div>
                                </CardContent>
                            </Card>

                            {/* Feed Results */}
                            <Card className="md:col-span-2 glass-card border border-whatcyber-light-gray/20">
                                <CardHeader>
                                    <CardTitle>Matches Found</CardTitle>
                                    <CardDescription>Content matching your keywords and what you follow</CardDescription>
                                </CardHeader>
                                <CardContent>
                                    {isLoadingFeed ? (
                                        <div className="flex justify-center p-8">
                                            <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
                                        </div>
                                    ) : !hasSomething ? (
                                        <div className="text-center p-12 text-muted-foreground">
                                            Add keywords or follow something to see matching content.
                                        </div>
                                    ) : (
                                        <Tabs defaultValue="articles" className="w-full">
                                            <TabsList className="grid w-full grid-cols-3 bg-slate-800">
                                                <TabsTrigger value="articles" className="flex items-center gap-2">
                                                    <Newspaper className="h-4 w-4" /> Articles ({feed?.articles?.length || 0})
                                                </TabsTrigger>
                                                <TabsTrigger value="cves" className="flex items-center gap-2">
                                                    <ShieldAlert className="h-4 w-4" /> CVEs ({feed?.cves?.length || 0})
                                                </TabsTrigger>
                                                <TabsTrigger value="kevs" className="flex items-center gap-2">
                                                    <Activity className="h-4 w-4" /> KEVs ({feed?.kevs?.length || 0})
                                                </TabsTrigger>
                                            </TabsList>

                                            <TabsContent value="articles" className="mt-4">
                                                <ScrollArea className="h-[600px] pr-4">
                                                    <div className="space-y-4">
                                                        {feed?.articles?.length === 0 ? (
                                                            <div className="text-center py-8 text-muted-foreground">No matching articles found.</div>
                                                        ) : (
                                                            feed?.articles?.map((article) => (
                                                                <div key={article.id} className="mb-4">
                                                                    {reasons(article)}
                                                                    <ArticleCard article={article} onReadHere={handleReadHere} />
                                                                </div>
                                                            ))
                                                        )}
                                                    </div>
                                                </ScrollArea>
                                            </TabsContent>

                                            <TabsContent value="cves" className="mt-4">
                                                <ScrollArea className="h-[600px] pr-4">
                                                    {feed?.cves?.length === 0 ? (
                                                        <div className="text-center py-8 text-muted-foreground">No matching CVEs found.</div>
                                                    ) : (
                                                        <Table>
                                                            <TableHeader>
                                                                <TableRow className="border-slate-700 hover:bg-slate-800/50">
                                                                    <TableHead className="text-slate-400">ID</TableHead>
                                                                    <TableHead className="text-slate-400">Severity</TableHead>
                                                                    <TableHead className="text-slate-400">Published</TableHead>
                                                                </TableRow>
                                                            </TableHeader>
                                                            <TableBody>
                                                                {feed?.cves?.map((cve) => (
                                                                    <TableRow key={cve.id} className="border-slate-700 hover:bg-slate-800/50">
                                                                        <TableCell className="font-medium text-slate-200">
                                                                            {reasons(cve)}
                                                                            <Link href={`/cve/${cve.id}`} className="text-whatcyber-teal hover:underline">
                                                                                {cve.id}
                                                                            </Link>
                                                                            {cve.isKev && <Badge variant="destructive" className="ml-2 text-[10px] py-0">KEV</Badge>}
                                                                        </TableCell>
                                                                        <TableCell>
                                                                            <Badge variant={
                                                                                cve.cvssV3Severity === 'CRITICAL' ? 'destructive' :
                                                                                    cve.cvssV3Severity === 'HIGH' ? 'destructive' :
                                                                                        cve.cvssV3Severity === 'MEDIUM' ? 'default' : 'secondary'
                                                                            }>
                                                                                {cve.cvssV3Severity || 'N/A'}
                                                                            </Badge>
                                                                        </TableCell>
                                                                        <TableCell className="text-slate-400">{cve.publishedDate ? formatDistanceToNow(new Date(cve.publishedDate), { addSuffix: true }) : 'N/A'}</TableCell>
                                                                    </TableRow>
                                                                ))}
                                                            </TableBody>
                                                        </Table>
                                                    )}
                                                </ScrollArea>
                                            </TabsContent>

                                            <TabsContent value="kevs" className="mt-4">
                                                <ScrollArea className="h-[600px] pr-4">
                                                    {feed?.kevs?.length === 0 ? (
                                                        <div className="text-center py-8 text-muted-foreground">No matching KEVs found.</div>
                                                    ) : (
                                                        <Table>
                                                            <TableHeader>
                                                                <TableRow className="border-slate-700 hover:bg-slate-800/50">
                                                                    <TableHead className="text-slate-400">CVE ID</TableHead>
                                                                    <TableHead className="text-slate-400">Product</TableHead>
                                                                    <TableHead className="text-slate-400">Date Added</TableHead>
                                                                </TableRow>
                                                            </TableHeader>
                                                            <TableBody>
                                                                {feed?.kevs?.map((kev) => (
                                                                    <TableRow key={kev.cveID} className="border-slate-700 hover:bg-slate-800/50">
                                                                        <TableCell className="font-medium text-slate-200">
                                                                            {reasons(kev)}
                                                                            <Link href={`/cve/${kev.cveID}`} className="text-whatcyber-teal hover:underline">
                                                                                {kev.cveID}
                                                                            </Link>
                                                                        </TableCell>
                                                                        <TableCell className="text-slate-300">{kev.product}</TableCell>
                                                                        <TableCell className="text-slate-400">{kev.dateAdded ? formatDistanceToNow(new Date(kev.dateAdded), { addSuffix: true }) : 'N/A'}</TableCell>
                                                                    </TableRow>
                                                                ))}
                                                            </TableBody>
                                                        </Table>
                                                    )}
                                                </ScrollArea>
                                            </TabsContent>
                                        </Tabs>
                                    )}
                                </CardContent>
                            </Card>
                        </div>
                    </div>
            {/* Article Viewer */}
            <ArticleViewer
                articleUrl={selectedArticleUrl}
                onClose={handleCloseArticleViewer}
            />
        </AppShell>
    );
}
