'use client';

import { Button } from '@repo/ui/components/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@repo/ui/components/dialog';
import { Switch } from '@repo/ui/components/switch';
import { useTheme } from 'next-themes';

// Placeholder landing: shadcn (Base UI) components with the light/dark theme.
export function Demo({ engine }: { engine: string }) {
  const { resolvedTheme, setTheme } = useTheme();
  return (
    <main className="flex min-h-svh flex-col gap-4 bg-background p-6 text-foreground">
      <h1 className="font-heading text-2xl font-semibold">Screenshot API</h1>
      <p className="text-muted-foreground">Default engine: {engine}</p>
      <div className="flex items-center gap-3 text-sm">
        <Switch
          checked={resolvedTheme === 'dark'}
          onCheckedChange={(on) => setTheme(on ? 'dark' : 'light')}
          aria-label="Dark mode"
        />
        Dark mode
      </div>
      <div className="flex items-center gap-3">
        <Button>Render</Button>
        <Dialog>
          <DialogTrigger render={<Button variant="outline">Open dialog</Button>} />
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Dialog</DialogTitle>
              <DialogDescription>Base UI Dialog styled by shadcn.</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <DialogClose render={<Button variant="outline">Close</Button>} />
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </main>
  );
}
