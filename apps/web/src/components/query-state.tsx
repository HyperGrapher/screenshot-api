'use client';

import { Button } from '@repo/ui/components/button';
import type { ReactNode } from 'react';

interface QueryLike {
  isPending: boolean;
  isError: boolean;
  error: { message: string } | null;
  refetch: () => unknown;
}

/** Loading, error (with retry) and empty states for a list query; renders `children` otherwise. */
export function QueryState({
  query,
  empty,
  isEmpty,
  children,
}: {
  query: QueryLike;
  /** Shown when the query succeeded but `isEmpty` is true. */
  empty: ReactNode;
  isEmpty: boolean;
  children: ReactNode;
}) {
  if (query.isPending) {
    return (
      <p className="text-muted-foreground text-sm" role="status">
        Loading…
      </p>
    );
  }
  if (query.isError) {
    return (
      <div
        className="border-destructive/40 flex flex-wrap items-center gap-3 rounded-md border p-3 text-sm"
        role="alert"
      >
        <span>Could not load this page: {query.error?.message ?? 'unknown error'}</span>
        <Button size="sm" variant="outline" onClick={() => query.refetch()}>
          Try again
        </Button>
      </div>
    );
  }
  if (isEmpty) return <p className="text-muted-foreground text-sm">{empty}</p>;
  return <>{children}</>;
}
