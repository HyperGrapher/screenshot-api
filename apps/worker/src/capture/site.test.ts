import { describe, expect, it } from 'vitest';
import { registrableDomain, sameSite } from './site';

describe('sameSite', () => {
  it.each([
    ['example.com', 'www.example.com', true],
    ['a.example.com', 'b.example.com', true],
    ['example.com', 'example.org', false],
    ['example.com', 'evil-example.com', false],
    ['shop.example.co.uk', 'www.example.co.uk', true],
    ['example.co.uk', 'other.co.uk', false],
    ['127.0.0.1', '127.0.0.1', true],
    ['127.0.0.1', '127.0.0.2', false],
    ['localhost', 'localhost', true],
  ])('%s vs %s', (a, b, want) => {
    expect(sameSite(a, b)).toBe(want);
  });
  it('registrable domain', () => {
    expect(registrableDomain('x.y.example.com')).toBe('example.com');
  });
});
