/** Emit generated/render-options.schema.json (input shape) for the Go API. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { ERROR_STATUS, RenderOptions } from '../src/index';

const out = join(import.meta.dirname, '..', 'generated');
mkdirSync(out, { recursive: true });
const schema = z.toJSONSchema(RenderOptions, { io: 'input', target: 'draft-2020-12' });
writeFileSync(join(out, 'render-options.schema.json'), `${JSON.stringify(schema, null, 2)}\n`);
writeFileSync(join(out, 'error-codes.json'), `${JSON.stringify(ERROR_STATUS, null, 2)}\n`);
