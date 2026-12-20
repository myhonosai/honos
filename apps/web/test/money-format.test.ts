import { describe, expect, it } from 'vitest';
import { formatUsd } from '../src/components/money';

describe('formatUsd', () => {
  it('formats cents as dollars, optionally without .00 on whole dollars', () => {
    expect(formatUsd(24900)).toBe('$249.00');
    expect(formatUsd(24900, 'en-US', true)).toBe('$249');
    expect(formatUsd(19920, 'en-US', true)).toBe('$199.20');
    expect(formatUsd(5, 'en-US', true)).toBe('$0.05');
  });
});
