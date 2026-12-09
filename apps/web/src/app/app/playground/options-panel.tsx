import { Button } from '@repo/ui/components/button';
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/card';
import { Input } from '@repo/ui/components/input';
import { Label } from '@repo/ui/components/label';
import { Switch } from '@repo/ui/components/switch';
import { Textarea } from '@repo/ui/components/textarea';
import { isOn, toggleValue, usePlayground } from '@/lib/playground-store';

const sel = 'border-input bg-background h-8 w-full rounded-md border px-2 text-sm';

function OptionInput({
  name,
  label,
  placeholder,
  type = 'text',
}: {
  name: string;
  label: string;
  placeholder?: string;
  type?: string;
}) {
  const { values, set, unset } = usePlayground();
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={`pg-${name}`}>{label}</Label>
      <Input
        id={`pg-${name}`}
        type={type}
        placeholder={placeholder}
        value={values[name] ?? ''}
        onChange={(e) => (e.target.value ? set(name, e.target.value) : unset(name))}
      />
    </div>
  );
}

function OptionSwitch({ name, label }: { name: string; label: string }) {
  const { values, set, unset } = usePlayground();
  return (
    <div className="flex items-center justify-between gap-2">
      <Label htmlFor={`pg-${name}`}>{label}</Label>
      <Switch
        id={`pg-${name}`}
        checked={isOn(values, name)}
        onCheckedChange={(on) => {
          const v = toggleValue(name, on);
          if (v === null) unset(name);
          else set(name, v);
        }}
      />
    </div>
  );
}

export function OptionsPanel({
  compare,
  onCompareChange,
  onRender,
  pending,
}: {
  compare: boolean;
  onCompareChange: (v: boolean) => void;
  onRender: () => void;
  pending: boolean;
}) {
  const { mode, values, set, setMode } = usePlayground();
  return (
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
          <OptionInput name="url" label="URL" placeholder="https://example.com" />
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
          {<OptionInput name="viewport_width" label="Width" placeholder="1280" type="number" />}
          {<OptionInput name="viewport_height" label="Height" placeholder="800" type="number" />}
        </div>
        {<OptionInput name="delay" label="Delay (s)" placeholder="0" type="number" />}
        {<OptionInput name="selector" label="Element selector" placeholder="#main" />}
        {<OptionSwitch name="full_page" label="Full page" />}
        {<OptionSwitch name="dark_mode" label="Dark mode" />}
        {<OptionSwitch name="block_cookie_banners" label="Block cookie banners" />}
        {<OptionSwitch name="cache" label="Cache result" />}
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor="pg-compare">Compare with blocking off</Label>
          <Switch id="pg-compare" checked={compare} onCheckedChange={onCompareChange} />
        </div>
        <Button onClick={onRender} disabled={pending}>
          {pending ? 'Rendering…' : 'Render'}
        </Button>
      </CardContent>
    </Card>
  );
}
