'use client';

import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/card';
import { useState } from 'react';
import { toParams, usePlayground } from '@/lib/playground-store';
import { CodeSnippetsCard } from './code-snippets-card';
import { OptionsPanel } from './options-panel';
import { Preview } from './preview';
import { SignedUrlCard } from './signed-url-card';
import { usePlaygroundRender } from './use-playground-render';

export function PlaygroundView({ apiUrl }: { apiUrl: string }) {
  const { values } = usePlayground();
  const [compare, setCompare] = useState(false);
  const params = toParams(values);
  const { run, main, other, pending } = usePlaygroundRender(params, compare);

  return (
    <div className="grid gap-6 xl:grid-cols-[22rem_1fr]">
      <OptionsPanel
        compare={compare}
        onCompareChange={setCompare}
        onRender={run}
        pending={pending}
      />

      <div className="grid min-w-0 gap-6">
        <Card>
          <CardHeader>
            <CardTitle>Result</CardTitle>
          </CardHeader>
          <CardContent>
            {compare ? (
              <div className="grid gap-4 lg:grid-cols-2">
                <div>
                  <p className="mb-2 text-sm font-medium">With blocking</p>
                  <Preview r={main} />
                </div>
                <div>
                  <p className="mb-2 text-sm font-medium">Without blocking</p>
                  <Preview r={other} />
                </div>
              </div>
            ) : (
              <Preview r={main} />
            )}
          </CardContent>
        </Card>

        <CodeSnippetsCard apiUrl={apiUrl} params={params} />
        <SignedUrlCard params={params} />
      </div>
    </div>
  );
}
