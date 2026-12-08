/** Emit generated/render-options.schema.json (input shape) for the Go API. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { CROSS_FIELD_RULES, ERROR_STATUS, RenderOptionsObject } from '../src/index';

// z.toJSONSchema silently drops .refine() checks, so Go would accept what Zod rejects (PKG-001).
// Fail the build when a field carries one unless its limit is restated in JSON Schema (and listed here).
const RESTATED_IN_JSON_SCHEMA = new Set([
  'headers', // .meta({ maxProperties })
  'storage_path', // ".." segments: restated as a not/pattern in JSON Schema
]);
// biome-ignore lint/suspicious/noExplicitAny: walking zod internals
const customChecks = (t: any): number => {
  let n = 0;
  for (let cur = t; cur?._zod; cur = cur._zod.def.innerType) {
    n += (cur._zod.def.checks ?? []).filter(
      // biome-ignore lint/suspicious/noExplicitAny: zod internals
      (c: any) => c._zod.def.check === 'custom',
    ).length;
  }
  return n;
};
for (const [field, t] of Object.entries(RenderOptionsObject.shape)) {
  if (customChecks(t) > 0 && !RESTATED_IN_JSON_SCHEMA.has(field)) {
    throw new Error(
      `render-options: "${field}" has a .refine() that JSON Schema cannot express; restate it with .meta() and add it to RESTATED_IN_JSON_SCHEMA in scripts/generate.ts`,
    );
  }
}

const out = join(import.meta.dirname, '..', 'generated');
mkdirSync(out, { recursive: true });
const schema = z.toJSONSchema(RenderOptionsObject, { io: 'input', target: 'draft-2020-12' });
// x-message / x-field are unknown keywords to validators (ignored) but let the Go API report the
// same sentence Zod does instead of "'oneOf' failed".
schema.allOf = CROSS_FIELD_RULES.map((r) => ({
  ...r.jsonSchema,
  'x-message': r.message,
  'x-field': r.path,
}));
writeFileSync(join(out, 'render-options.schema.json'), `${JSON.stringify(schema, null, 2)}\n`);
writeFileSync(join(out, 'error-codes.json'), `${JSON.stringify(ERROR_STATUS, null, 2)}\n`);
