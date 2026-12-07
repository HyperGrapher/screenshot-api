import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { canonical, sign } from './sign';

const file = JSON.parse(
  readFileSync(resolve(__dirname, '../../../../testdata/signing-vectors.json'), 'utf8'),
);

describe('signing vectors', () => {
  for (const v of file.vectors) {
    it(v.name, () => {
      expect(canonical(v.params)).toBe(v.canonical);
      expect(sign(file.secret_key, v.params)).toBe(v.signature);
    });
  }
});
