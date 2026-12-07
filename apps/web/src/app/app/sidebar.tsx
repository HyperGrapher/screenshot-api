'use client';

import { Button } from '@repo/ui/components/button';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { authClient } from '@/lib/auth-client';

const NAV = [
  { href: '/app', label: 'Overview' },
  { href: '/app/playground', label: 'Playground' },
  { href: '/app/keys', label: 'API keys' },
  { href: '/app/requests', label: 'Requests' },
  { href: '/app/jobs', label: 'Jobs & webhooks' },
  { href: '/app/storage', label: 'Storage' },
  { href: '/app/settings', label: 'Settings' },
] as const;

export function Sidebar({ email }: { email: string }) {
  const pathname = usePathname();
  const router = useRouter();
  return (
    <aside className="bg-card flex w-56 shrink-0 flex-col gap-1 border-r p-3">
      <Link href="/" className="px-2 py-3 font-semibold">
        Screenshot API
      </Link>
      <nav className="flex flex-1 flex-col gap-1">
        {NAV.map((item) => {
          const active =
            item.href === '/app' ? pathname === '/app' : pathname.startsWith(item.href);
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? 'page' : undefined}
              className={`rounded-md px-2 py-1.5 text-sm ${active ? 'bg-muted font-medium' : 'text-muted-foreground hover:bg-muted/60'}`}
            >
              {item.label}
            </Link>
          );
        })}
      </nav>
      <div className="grid gap-2 border-t pt-3">
        <span className="text-muted-foreground truncate px-2 text-xs">{email}</span>
        <Button
          variant="outline"
          size="sm"
          onClick={async () => {
            await authClient.signOut();
            router.replace('/login');
            router.refresh();
          }}
        >
          Sign out
        </Button>
      </div>
    </aside>
  );
}
