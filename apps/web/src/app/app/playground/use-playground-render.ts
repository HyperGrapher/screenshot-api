import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';
import { useTRPC } from '@/lib/trpc';
import type { Result } from './preview';

/** Runs one render, or two (normal and with blocking off) when `compare` is set. Each side has its own mutation. */
export function usePlaygroundRender(params: Record<string, string>, compare: boolean) {
  const trpc = useTRPC();
  const mainMutation = useMutation(trpc.playground.render.mutationOptions());
  const otherMutation = useMutation(trpc.playground.render.mutationOptions());
  const [main, setMain] = useState<Result>();
  const [other, setOther] = useState<Result>();

  // The compare view shows what the clean-capture blockers removed: same options, blocking off.
  const rawParams = {
    ...params,
    block_ads: 'false',
    block_cookie_banners: 'false',
    block_chats: 'false',
  };

  async function run() {
    setMain(undefined);
    setOther(undefined);
    try {
      const [a, b] = await Promise.all([
        mainMutation.mutateAsync({ params }),
        compare ? otherMutation.mutateAsync({ params: rawParams }) : Promise.resolve(undefined),
      ]);
      setMain(a);
      setOther(b);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Render failed');
    }
  }

  return {
    run,
    main,
    other,
    pending: mainMutation.isPending || (compare && otherMutation.isPending),
  };
}
