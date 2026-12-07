import { Button } from '@repo/ui/components/button';
import Link from 'next/link';

const FEATURES = [
  ['Clean captures', 'Ad, cookie-banner and chat-widget blocking built in.'],
  ['URL, HTML or Markdown', 'Render anything to PNG, JPEG, WebP or PDF.'],
  ['Safe by default', 'Every request from the browser passes an SSRF guard, redirects included.'],
  [
    'Cached and deduplicated',
    'Identical requests share one render; repeats are served from cache.',
  ],
  ['Signed URLs', 'HMAC-signed links you can hand out without exposing your secret.'],
  ['Async + webhooks', 'Queue renders and get a signed callback, with retries and a delivery log.'],
] as const;

export default function HomePage() {
  return (
    <main className="mx-auto grid max-w-5xl gap-16 px-6 py-16">
      <header className="flex items-center justify-between">
        <span className="font-semibold">Screenshot API</span>
        <nav className="flex gap-2">
          <Button variant="ghost" nativeButton={false} render={<Link href="/docs" />}>
            Docs
          </Button>
          <Button nativeButton={false} render={<Link href="/login" />}>
            Sign in
          </Button>
        </nav>
      </header>

      <section className="grid gap-6">
        <h1 className="max-w-3xl text-5xl font-semibold tracking-tight">
          Website screenshots as a single GET request.
        </h1>
        <p className="text-muted-foreground max-w-2xl text-lg">
          Send a URL, get a clean image or PDF back. Built as a production-grade portfolio project:
          Go API, Playwright workers, Postgres and S3-compatible storage.
        </p>
        <pre className="bg-muted overflow-auto rounded-lg p-4 text-sm">{`curl -G 'https://api.example.com/v1/take' \\
  -H 'X-Access-Key: YOUR_ACCESS_KEY' \\
  --data-urlencode 'url=https://example.com' -o screenshot.png`}</pre>
        <div className="flex gap-2">
          <Button size="lg" nativeButton={false} render={<Link href="/login" />}>
            Try the playground
          </Button>
          <Button size="lg" variant="outline" nativeButton={false} render={<Link href="/docs" />}>
            Read the docs
          </Button>
        </div>
      </section>

      <section className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
        {FEATURES.map(([title, body]) => (
          <div key={title} className="grid gap-1">
            <h2 className="font-medium">{title}</h2>
            <p className="text-muted-foreground text-sm">{body}</p>
          </div>
        ))}
      </section>
    </main>
  );
}
