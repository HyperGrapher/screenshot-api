'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { Button } from '@repo/ui/components/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@repo/ui/components/card';
import { Input } from '@repo/ui/components/input';
import { Label } from '@repo/ui/components/label';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@repo/ui/components/table';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { QueryState } from '@/components/query-state';
import { useTRPC } from '@/lib/trpc';

const schema = z.object({
  kind: z.enum(['s3', 'r2']),
  endpoint: z.string().url('Must be a URL').or(z.literal('')),
  bucket: z.string().trim().min(3, 'At least 3 characters').max(63),
  region: z.string().max(40).optional(),
  accessKeyId: z.string().trim().min(1, 'Required'),
  secretAccessKey: z.string().min(1, 'Required'),
});
type Values = z.infer<typeof schema>;

export default function StoragePage() {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const list = useQuery(trpc.storage.list.queryOptions());
  const refresh = () => qc.invalidateQueries({ queryKey: trpc.storage.list.queryKey() });
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      kind: 'r2',
      endpoint: '',
      bucket: '',
      region: '',
      accessKeyId: '',
      secretAccessKey: '',
    },
  });
  const create = useMutation(
    trpc.storage.create.mutationOptions({
      onSuccess: () => {
        toast.success('Storage target saved');
        form.reset();
        refresh();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const remove = useMutation(
    trpc.storage.remove.mutationOptions({
      onSuccess: refresh,
      onError: (e) => toast.error(e.message),
    }),
  );
  const { errors } = form.formState;
  const field = (name: keyof Values, label: string, type = 'text') => (
    <div className="grid gap-1.5">
      <Label htmlFor={name}>{label}</Label>
      <Input
        id={name}
        type={type}
        autoComplete="off"
        aria-invalid={!!errors[name]}
        aria-describedby={errors[name] ? `${name}-error` : undefined}
        {...form.register(name)}
      />
      {errors[name] && (
        <p id={`${name}-error`} className="text-destructive text-xs">
          {errors[name]?.message}
        </p>
      )}
    </div>
  );

  return (
    <div className="grid gap-6">
      <h1 className="text-2xl font-semibold">Storage</h1>
      <Card className="max-w-xl">
        <CardHeader>
          <CardTitle>Connect a bucket</CardTitle>
          <CardDescription>
            Renders requested with <code>storage=&lt;id&gt;</code> are copied into your bucket.
            Credentials are encrypted at rest.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form className="grid gap-3" onSubmit={form.handleSubmit((v) => create.mutate(v))}>
            <div className="grid gap-1.5">
              <Label htmlFor="kind">Provider</Label>
              <select
                id="kind"
                className="border-input bg-background h-8 rounded-md border px-2 text-sm"
                {...form.register('kind')}
              >
                <option value="r2">Cloudflare R2</option>
                <option value="s3">Amazon S3 / compatible</option>
              </select>
            </div>
            {field('endpoint', 'Endpoint (required for R2)')}
            {field('bucket', 'Bucket')}
            {field('region', 'Region (optional)')}
            {field('accessKeyId', 'Access key ID')}
            {field('secretAccessKey', 'Secret access key', 'password')}
            <Button type="submit" disabled={create.isPending}>
              Save target
            </Button>
          </form>
        </CardContent>
      </Card>

      <QueryState query={list} isEmpty={list.data?.length === 0} empty="No storage targets yet.">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>
                ID (use as <code>storage</code>)
              </TableHead>
              <TableHead>Provider</TableHead>
              <TableHead>Bucket</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {(list.data ?? []).map((t) => (
              <TableRow key={t.id}>
                <TableCell className="font-mono text-xs">{t.id}</TableCell>
                <TableCell>{t.kind}</TableCell>
                <TableCell>{t.bucket}</TableCell>
                <TableCell className="text-right">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={remove.isPending}
                    onClick={() =>
                      window.confirm('Remove this target?') && remove.mutate({ id: t.id })
                    }
                  >
                    Remove
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </QueryState>
    </div>
  );
}
