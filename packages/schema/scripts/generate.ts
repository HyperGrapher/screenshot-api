/** Emit generated/render-options.schema.json (input shape) for the Go API. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { CROSS_FIELD_RULES, ERROR_STATUS, RenderOptionsObject } from '../src/index';

const out = join(import.meta.dirname, '..', 'generated');
mkdirSync(out, { recursive: true });
const schema = z.toJSONSchema(RenderOptionsObject, { io: 'input', target: 'draft-2020-12' });
schema.allOf = CROSS_FIELD_RULES.map((r) => r.jsonSchema);
writeFileSync(join(out, 'render-options.schema.json'), `${JSON.stringify(schema, null, 2)}\n`);
writeFileSync(join(out, 'error-codes.json'), `${JSON.stringify(ERROR_STATUS, null, 2)}\n`);
