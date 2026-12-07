export type Params = Record<string, string>;

const q = (params: Params) => new URLSearchParams(params).toString();
const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** Code samples for the current options. Placeholders stand in for the user's real keys. */
export function curlSnippet(api: string, p: Params): string {
  return `curl -G ${shq(`${api}/v1/take`)} \\\n  -H 'X-Access-Key: YOUR_ACCESS_KEY' \\\n${Object.entries(
    p,
  )
    .map(([k, v]) => `  --data-urlencode ${shq(`${k}=${v}`)}`)
    .join(' \\\n')} \\\n  -o screenshot.${p.format ?? 'png'}`;
}

export function nodeSnippet(api: string, p: Params): string {
  return `const params = new URLSearchParams(${JSON.stringify(p, null, 2)});

const res = await fetch(\`${api}/v1/take?\${params}\`, {
  headers: { 'X-Access-Key': process.env.SCREENSHOT_ACCESS_KEY },
});
if (!res.ok) throw new Error(JSON.stringify(await res.json()));
await Bun.write('screenshot.${p.format ?? 'png'}', await res.arrayBuffer());`.replace(
    "await Bun.write('",
    "await (await import('node:fs/promises')).writeFile('",
  );
}

export function pythonSnippet(api: string, p: Params): string {
  const entries = Object.entries(p)
    .map(([k, v]) => `    ${JSON.stringify(k)}: ${JSON.stringify(v)},`)
    .join('\n');
  return `import os
import requests

res = requests.get(
    "${api}/v1/take",
    headers={"X-Access-Key": os.environ["SCREENSHOT_ACCESS_KEY"]},
    params={
${entries}
    },
    timeout=90,
)
res.raise_for_status()
open("screenshot.${p.format ?? 'png'}", "wb").write(res.content)`;
}

export { q as queryString };
