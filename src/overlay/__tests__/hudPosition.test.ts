import { describe, expect, it } from 'vitest';
import { hudBottomPx } from '../hud.ts';

describe('hudBottomPx', () => {
  it('keeps the 62px minimum and clears the taskbar without a reserve', () => {
    expect(hudBottomPx(0)).toBe(62);
    expect(hudBottomPx(48)).toBe(62);
    expect(hudBottomPx(72)).toBe(86);
  });

  it('sits above the Stage bar when a bottom area is reserved', () => {
    // Stage bar: 20px offset + 48px taskbar inset + 38px tall = 106px
    expect(hudBottomPx(48, 106)).toBe(118);
    // Bar with no taskbar inset: 20 + 38 = 58 -> still clears it
    expect(hudBottomPx(0, 58)).toBe(70);
  });

  it('ignores zero, negative and non-finite inputs', () => {
    expect(hudBottomPx(48, 0)).toBe(62);
    expect(hudBottomPx(48, -20)).toBe(62);
    expect(hudBottomPx(Number.NaN, Number.NaN)).toBe(62);
    expect(hudBottomPx(-30)).toBe(62);
  });
});
