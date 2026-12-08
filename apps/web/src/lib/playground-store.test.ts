import { describe, expect, it } from 'vitest';
import { isOn, toggleValue } from './playground-store';

describe('toggles follow the server defaults', () => {
  it('unset default-true flag renders checked', () => {
    expect(isOn({}, 'cache')).toBe(true);
    expect(isOn({}, 'full_page')).toBe(false);
  });
  it('turning off a default-true flag sends "false"', () => {
    expect(toggleValue('cache', false)).toBe('false');
    expect(toggleValue('cache', true)).toBeNull();
  });
  it('turning on a default-false flag sends "true"', () => {
    expect(toggleValue('full_page', true)).toBe('true');
    expect(toggleValue('full_page', false)).toBeNull();
  });
  it('an explicit false renders unchecked', () => {
    expect(isOn({ cache: 'false' }, 'cache')).toBe(false);
  });
});
