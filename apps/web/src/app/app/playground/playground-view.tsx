'use client';

import { Badge } from '@repo/ui/components/badge';
import { Button } from '@repo/ui/components/button';
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/card';
import { Input } from '@repo/ui/components/input';
import { Label } from '@repo/ui/components/label';
import { Switch } from '@repo/ui/components/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@repo/ui/components/tabs';
import { Textarea } from '@repo/ui/components/textarea';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';
import { fmtBytes } from '@/lib/format';
import { toParams, usePlayground } from '@/lib/playground-store';
import { curlSnippet, nodeSnippet, pythonSnippet } from '@/lib/snippets';
import { useTRPC } from '@/lib/trpc';

const sel = 'border-input bg-background h-8 w-full rounded-md border px-2 text-sm';

type Result = {
  ok: boolean;
  status: number;
  elapsedMs: number;
  cache: string | null;
  requestId: string | null;
  contentType: string;
  bytes: number;
  data: string | null;
  json?: unknown;
};

function Preview({ r }: { r: Result | undefined }) {
  if (!r) return <p className="text-muted-foreground text-sm">Nothing rendered yet.</p>;
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Badge variant={r.ok ? 'secondary' : 'destructive'}>{r.status}</Badge>
        <span className="tabular-nums">{r.elapsedMs} ms</span>
        <span>{fmtBytes(r.bytes)}</span>
        {r.cache && <Badge variant="outline">cache {r.cache}</Badge>}
        {r.requestId && <span className="text-muted-foreground font-mono">{r.requestId}</span>}
      </div>
      {r.data && r.contentType.startsWith('image/') && (
        // biome-ignore lint/performance/noImgElement: data URL preview
        <img
          src={`data:${r.contentType};base64,${r.data}`}
          alt="Rendered screenshot"
          className="max-h-[70vh] w-full rounded-md border object-contain object-top"
        />
      )}
      {r.data && r.contentType === 'application/pdf' && (
        <iframe
          title="PDF preview"
          src={`data:application/pdf;base64,${r.data}`}
          className="h-[70vh] w-full rounded-md border"
        />
      )}
      {r.json != null && (
        <pre className="bg-muted max-h-96 overflow-auto rounded-md p-3 text-xs">
          {JSON.stringify(r.json, null, 2)}
        </pre>
      )}
    </div>
  );
}

export function PlaygroundView({ apiUrl }: { apiUrl: string }) {
  const trpc = useTRPC();
  const { mode, values, set, unset, setMode } = usePlayground();
  const [compare, setCompare] = useState(false);
  const [ttl, setTtl] = useState('3600');
  const [signed, setSigned] = useState<string | null>(null);
  const [main, setMain] = useState<Result>();
  const [other, setOther] = useState<Result>();

  const params = toParams(values);
  const otherEngine = (values.engine ?? 'chromium') === 'chromium' ? 'obscura' : 'chromium';

  const render = useMutation(trpc.playground.render.mutationOptions());
  const sign = useMutation(trpc.playground.signUrl.mutationOptions());

  async function run() {
    setMain(undefined);
    setOther(undefined);
    try {
      const jobs = [render.mutateAsync({ params })];
      if (compare) jobs.push(render.mutateAsync({ params: { ...params, engine: otherEngine } }));
      const [a, b] = (await Promise.all(jobs)) as [Result, Result | undefined];
      setMain(a);
      setOther(b);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Render failed');
    }
  }

  const text = (key: string, label: string, ph?: string, type = 'text') => (
    <div className="grid gap-1.5">
      <Label htmlFor={`pg-${key}`}>{label}</Label>
      <Input
        id={`pg-${key}`}
        type={type}
        placeholder={ph}
        value={values[key] ?? ''}
        onChange={(e) => (e.target.value ? set(key, e.target.value) : unset(key))}
      />
    </div>
  );
  const flag = (key: string, label: string) => (
    <div className="flex items-center justify-between gap-2">
      <Label htmlFor={`pg-${key}`}>{label}</Label>
      <Switch
        id={`pg-${key}`}
        checked={values[key] === 'true'}
        onCheckedChange={(on) => (on ? set(key, 'true') : unset(key))}
      />
    </div>
  );

  return (
    <div className="grid gap-6 xl:grid-cols-[22rem_1fr]">
      <Card className="h-fit">
        <CardHeader>
          <CardTitle>Options</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="pg-mode">Input</Label>
            <select
              id="pg-mode"
              className={sel}
              value={mode}
              onChange={(e) => setMode(e.target.value as typeof mode)}
            >
              <option value="url">URL</option>
              <option value="html">HTML</option>
              <option value="markdown">Markdown</option>
            </select>
          </div>
          {mode === 'url' ? (
            text('url', 'URL', 'https://example.com')
          ) : (
            <div className="grid gap-1.5">
              <Label htmlFor="pg-body">{mode === 'html' ? 'HTML' : 'Markdown'}</Label>
              <Textarea
                id="pg-body"
                rows={5}
                value={values[mode] ?? ''}
                onChange={(e) => set(mode, e.target.value)}
              />
            </div>
          )}
          <div className="grid grid-cols-2 gap-2">
            <div className="grid gap-1.5">
              <Label htmlFor="pg-engine">Engine</Label>
              <select
                id="pg-engine"
                className={sel}
                value={values.engine ?? 'chromium'}
                onChange={(e) => set('engine', e.target.value)}
              >
                <option value="chromium">chromium</option>
                <option value="obscura">obscura</option>
              </select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="pg-format">Format</Label>
              <select
                id="pg-format"
                className={sel}
                value={values.format ?? 'png'}
                onChange={(e) => set('format', e.target.value)}
              >
                {['png', 'jpeg', 'webp', 'pdf'].map((f) => (
                  <option key={f}>{f}</option>
                ))}
              </select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            {text('viewport_width', 'Width', '1280', 'number')}
            {text('viewport_height', 'Height', '800', 'number')}
          </div>
          {text('delay', 'Delay (s)', '0', 'number')}
          {text('selector', 'Element selector', '#main')}
          {flag('full_page', 'Full page')}
          {flag('dark_mode', 'Dark mode')}
          {flag('block_cookie_banners', 'Block cookie banners')}
          {flag('cache', 'Cache result')}
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor="pg-compare">Compare engines</Label>
            <Switch id="pg-compare" checked={compare} onCheckedChange={setCompare} />
          </div>
          <Button onClick={run} disabled={render.isPending}>
            {render.isPending ? 'Rendering…' : 'Render'}
          </Button>
        </CardContent>
      </Card>

      <div className="grid min-w-0 gap-6">
        <Card>
          <CardHeader>
            <CardTitle>Result</CardTitle>
          </CardHeader>
          <CardContent>
            {compare ? (
              <div className="grid gap-4 lg:grid-cols-2">
                <div>
                  <p className="mb-2 text-sm font-medium">{values.engine ?? 'chromium'}</p>
                  <Preview r={main} />
                </div>
                <div>
                  <p className="mb-2 text-sm font-medium">{otherEngine}</p>
                  <Preview r={other} />
                </div>
              </div>
            ) : (
              <Preview r={main} />
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Code</CardTitle>
          </CardHeader>
          <CardContent>
            <Tabs defaultValue="curl">
              <TabsList>
                <TabsTrigger value="curl">curl</TabsTrigger>
                <TabsTrigger value="node">Node</TabsTrigger>
                <TabsTrigger value="python">Python</TabsTrigger>
              </TabsList>
              {(
                [
                  ['curl', curlSnippet(apiUrl, params)],
                  ['node', nodeSnippet(apiUrl, params)],
                  ['python', pythonSnippet(apiUrl, params)],
                ] as const
              ).map(([id, code]) => (
                <TabsContent key={id} value={id} className="grid gap-2">
                  <pre
                    className="bg-muted overflow-auto rounded-md p-3 text-xs"
                    data-testid={`snippet-${id}`}
                  >
                    {code}
                  </pre>
                  <div>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        navigator.clipboard.writeText(code);
                        toast.success('Copied');
                      }}
                    >
                      Copy
                    </Button>
                  </div>
                </TabsContent>
              ))}
            </Tabs>
            <p className="text-muted-foreground mt-2 text-xs">
              Replace YOUR_ACCESS_KEY / the env var with a key from the API keys page.
            </p>
          </CardContent>
        </Card>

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
      </div>
    </div>
  );
}
