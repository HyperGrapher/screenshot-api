'use client';

import { Button } from '@repo/ui/components/button';
import { useTheme } from 'next-themes';
import { useEffect, useState } from 'react';

export function ThemeToggle() {
  const { theme, setTheme } = useTheme();
  // The stored theme is only known on the client; avoid a hydration mismatch.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return (
    <div className="flex gap-2">
      {(['system', 'light', 'dark'] as const).map((t) => (
        <Button
          key={t}
          size="sm"
          variant={mounted && theme === t ? 'default' : 'outline'}
          onClick={() => setTheme(t)}
        >
          {t}
        </Button>
      ))}
    </div>
  );
}
