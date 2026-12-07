import { create } from 'zustand';

/** Only fields the user changed are sent, so defaults stay the server's business. */
export interface PlaygroundState {
  mode: 'url' | 'html' | 'markdown';
  values: Record<string, string>;
  set: (key: string, value: string) => void;
  unset: (key: string) => void;
  setMode: (m: PlaygroundState['mode']) => void;
  reset: () => void;
}

const initial = { mode: 'url' as const, values: { url: 'https://example.com' } };

export const usePlayground = create<PlaygroundState>((set) => ({
  ...initial,
  set: (key, value) => set((s) => ({ values: { ...s.values, [key]: value } })),
  unset: (key) =>
    set((s) => {
      const { [key]: _, ...rest } = s.values;
      return { values: rest };
    }),
  setMode: (mode) =>
    set((s) => {
      const { url: _u, html: _h, markdown: _m, ...rest } = s.values;
      return { mode, values: { ...rest, [mode]: mode === 'url' ? 'https://example.com' : '' } };
    }),
  reset: () => set(initial),
}));

/** Non-empty values only. */
export const toParams = (values: Record<string, string>) =>
  Object.fromEntries(Object.entries(values).filter(([, v]) => v !== ''));
