import { Toaster } from '@repo/ui/components/sonner';
import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import { TRPCReactProvider } from '@/lib/trpc';
import { getSession } from '@/server/session';
import { Sidebar } from './sidebar';

export const dynamic = 'force-dynamic';

export default async function AppLayout({ children }: { children: ReactNode }) {
  const session = await getSession();
  if (!session) redirect('/login');
  return (
    <div className="flex min-h-svh">
      <Sidebar email={session.user.email} />
      <main className="min-w-0 flex-1 p-6 lg:p-8">
        <TRPCReactProvider>{children}</TRPCReactProvider>
      </main>
      <Toaster />
    </div>
  );
}
