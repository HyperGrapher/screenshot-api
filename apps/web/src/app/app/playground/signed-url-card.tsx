import { Button } from '@repo/ui/components/button';
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/card';
import { Label } from '@repo/ui/components/label';
import { Textarea } from '@repo/ui/components/textarea';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';
import { useTRPC } from '@/lib/trpc';

const sel = 'border-input bg-background h-8 w-full rounded-md border px-2 text-sm';

export function SignedUrlCard({ params }: { params: Record<string, string> }) {
  const trpc = useTRPC();
  const [ttl, setTtl] = useState('3600');
  const [signed, setSigned] = useState<string | null>(null);
  const sign = useMutation(trpc.playground.signUrl.mutationOptions());
  return (
    <Card>
      <CardHeader>
        <CardTitle>Signed URL</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-3">
        <p className="text-muted-foreground text-sm">
          A link anyone can open until it expires, without exposing your secret.
        </p>
        <div className="flex items-end gap-2">
          <div className="grid gap-1.5">
            <Label htmlFor="pg-ttl">Valid for</Label>
            <select
              id="pg-ttl"
              className={sel}
              value={ttl}
              onChange={(e) => setTtl(e.target.value)}
            >
              <option value="300">5 minutes</option>
              <option value="3600">1 hour</option>
              <option value="86400">1 day</option>
              <option value="604800">7 days</option>
            </select>
          </div>
          <Button
            variant="outline"
            disabled={sign.isPending}
            onClick={async () => {
              try {
                setSigned((await sign.mutateAsync({ params, ttlSeconds: Number(ttl) })).url);
              } catch (e) {
                toast.error(e instanceof Error ? e.message : 'Could not sign');
              }
            }}
          >
            Generate
          </Button>
        </div>
        {signed && (
          <>
            <Textarea
              readOnly
              rows={3}
              value={signed}
              data-testid="signed-url"
              className="font-mono text-xs"
            />
            <div>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  navigator.clipboard.writeText(signed);
                  toast.success('Copied');
                }}
              >
                Copy URL
              </Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
