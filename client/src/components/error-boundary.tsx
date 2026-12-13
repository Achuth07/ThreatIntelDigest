import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Link } from 'wouter';
import { SEO } from '@/components/seo';
import { canKeepSsrContent, keepSsrContent } from '@/lib/ssr-handoff';

interface RouteErrorBoundaryProps {
  children: ReactNode;
  /** When this value changes (e.g. the URL), a crashed page gets another chance to render. */
  resetKey?: string;
}

interface RouteErrorBoundaryState {
  failed: boolean;
  /** The page's script did not arrive (network), which says nothing about the page itself. */
  loadFailed: boolean;
}

/** What browsers, and Vite for stylesheets, report when a lazy page cannot be fetched. */
const LOAD_ERROR = /dynamically imported module|Importing a module script failed|Unable to preload CSS/i;

/**
 * Catches errors thrown while rendering a page, so one broken page shows a message and a way
 * out instead of a blank screen (the whole React tree unmounts when an error is not caught).
 */
export class RouteErrorBoundary extends Component<RouteErrorBoundaryProps, RouteErrorBoundaryState> {
  state: RouteErrorBoundaryState = { failed: false, loadFailed: false };

  static getDerivedStateFromError(error: Error): RouteErrorBoundaryState {
    return { failed: true, loadFailed: LOAD_ERROR.test(error?.message ?? '') };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Page failed to render:', error, info.componentStack);
    if (canKeepSsrContent()) keepSsrContent();
  }

  componentDidUpdate(previous: RouteErrorBoundaryProps) {
    if (this.state.failed && previous.resetKey !== this.props.resetKey) {
      this.setState({ failed: false, loadFailed: false });
    }
  }

  render() {
    if (!this.state.failed) return this.props.children;
    // The server's copy of the page is readable and its links work: leave it, with its own tags.
    if (canKeepSsrContent()) return null;

    return (
      <main className="flex min-h-[60vh] flex-1 flex-col items-center justify-center gap-4 px-4 text-center">
        {/* A script that did not arrive leaves the page's own tags alone; only a real crash is kept out of the index. */}
        {!this.state.loadFailed && (
          <SEO title="Something went wrong | WhatCyber" description="This page could not be displayed." noindex />
        )}
        <h1 className="text-2xl font-bold text-slate-100">Something went wrong</h1>
        <p className="max-w-md text-slate-400">
          This page could not be displayed. Try reloading, or go back to the home page.
        </p>
        <div className="flex gap-3">
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="rounded-md border border-slate-600 px-4 py-2 text-sm text-slate-200 hover:bg-slate-800"
          >
            Reload
          </button>
          <Link href="/" className="rounded-md bg-whatcyber-teal px-4 py-2 text-sm font-medium text-black hover:opacity-90">
            Home
          </Link>
        </div>
      </main>
    );
  }
}
