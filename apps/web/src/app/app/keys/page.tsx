'use client';

import { Badge } from '@repo/ui/components/badge';
import { Button } from '@repo/ui/components/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@repo/ui/components/card';
import { Input } from '@repo/ui/components/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@repo/ui/components/table';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';
import { QueryState } from '@/components/query-state';
import { fmtDate } from '@/lib/format';
import { useTRPC } from '@/lib/trpc';

export default function KeysPage() {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const list = useQuery(trpc.keys.list.queryOptions());
  const [name, setName] = useState('');
  const [fresh, setFresh] = useState<{ accessKey: string; secretKey: string } | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: trpc.keys.list.queryKey() });

  const create = useMutation(
    trpc.keys.create.mutationOptions({
      onSuccess: (r) => {
        setFresh(r);
        setName('');
        refresh();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const rename = useMutation(
    trpc.keys.rename.mutationOptions({
      onSuccess: refresh,
      onError: (e) => toast.error(e.message),
    }),
  );
  const revoke = useMutation(
    trpc.keys.revoke.mutationOptions({
      onSuccess: () => {
        toast.success('Key revoked');
        refresh();
      },
      onError: (e) => toast.error(e.message),
    }),
  );

  return (
    <div className="grid gap-6">
      <h1 className="text-2xl font-semibold">API keys</h1>

      {fresh && (
        <Card className="border-primary">
          <CardHeader>
            <CardTitle>Copy your secret now</CardTitle>
            <CardDescription>It is shown once. Store it somewhere safe.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-2 font-mono text-sm">
            <div>access_key: {fresh.accessKey}</div>
            <div data-testid="new-secret">secret_key: {fresh.secretKey}</div>
            <div>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  navigator.clipboard.writeText(fresh.secretKey);
                  toast.success('Secret copied');
                }}
              >
                Copy secret
              </Button>{' '}
              <Button size="sm" variant="ghost" onClick={() => setFresh(null)}>
                Done
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      <form
        className="flex max-w-md gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) create.mutate({ name });
        }}
      >
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Key name, e.g. staging"
          aria-label="Key name"
        />
        <Button type="submit" disabled={create.isPending}>
          Create key
        </Button>
      </form>

      <QueryState
        query={list}
        isEmpty={list.data?.length === 0}
        empty="No keys yet. Create one above to start rendering."
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Access key</TableHead>
              <TableHead>Secret</TableHead>
              <TableHead>Last used</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {(list.data ?? []).map((k) => (
              <TableRow key={k.id}>
                <TableCell>
                  <button
                    type="button"
                    className="hover:underline"
                    onClick={() => {
                      const n = window.prompt('Rename key', k.name);
                      if (n?.trim()) rename.mutate({ id: k.id, name: n });
                    }}
                  >
                    {k.name}
                  </button>{' '}
                  {k.revokedAt && <Badge variant="destructive">revoked</Badge>}
                </TableCell>
                <TableCell className="font-mono text-xs">{k.accessKey}</TableCell>
                <TableCell className="font-mono text-xs">…{k.last4}</TableCell>
                <TableCell>{fmtDate(k.lastUsedAt)}</TableCell>
                <TableCell className="text-right">
                  {!k.revokedAt && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={revoke.isPending}
                      onClick={() =>
                        window.confirm(`Revoke "${k.name}"? Requests using it stop working.`) &&
                        revoke.mutate({ id: k.id })
                      }
                    >
                      Revoke
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </QueryState>
    </div>
  );
}
