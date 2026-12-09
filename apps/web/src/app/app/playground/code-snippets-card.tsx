import { Button } from '@repo/ui/components/button';
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@repo/ui/components/tabs';
import { toast } from 'sonner';
import { curlSnippet, nodeSnippet, pythonSnippet } from '@/lib/snippets';

export function CodeSnippetsCard({
  apiUrl,
  params,
}: {
  apiUrl: string;
  params: Record<string, string>;
}) {
  return (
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
  );
}
