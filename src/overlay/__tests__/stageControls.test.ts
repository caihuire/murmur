import { describe, expect, it } from 'vitest';
import {
  isInBottomHoverZone,
  isRandomThemeReroll,
  resolveStageKeyAction,
} from '../stageControls.ts';

describe('stageControls helpers', () => {
  it('detects pointer within bottom 80px of viewport', () => {
    expect(isInBottomHoverZone(1000, 1080)).toBe(true);
    expect(isInBottomHoverZone(1079, 1080)).toBe(true);
    expect(isInBottomHoverZone(999, 1080)).toBe(false);
    expect(isInBottomHoverZone(400, 1080)).toBe(false);
  });

  it('treats choosing Random again while Random is active as a re-roll', () => {
    expect(isRandomThemeReroll('random', 'random')).toBe(true);
    expect(isRandomThemeReroll('random', 'dusk-marsh')).toBe(false);
    expect(isRandomThemeReroll('dusk-marsh', 'random')).toBe(false);
    expect(isRandomThemeReroll('twilight-lake', 'twilight-lake')).toBe(false);
  });

  it('lifts the hover zone above a bottom taskbar inset', () => {
    // 48px taskbar: zone spans the 80px above it (and anything below)
    expect(isInBottomHoverZone(960, 1080, 48)).toBe(true);
    expect(isInBottomHoverZone(1000, 1080, 48)).toBe(true);
    expect(isInBottomHoverZone(951, 1080, 48)).toBe(false);
    // Negative or non-finite insets are ignored
    expect(isInBottomHoverZone(999, 1080, -30)).toBe(false);
    expect(isInBottomHoverZone(1000, 1080, Number.NaN)).toBe(true);
  });

  it('maps Stage keyboard shortcuts and F11 browser preview toggle', () => {
    // Stage active
    expect(resolveStageKeyAction('Escape', true, true)).toEqual({ type: 'exit-stage' });
    expect(resolveStageKeyAction('F11', true, true)).toEqual({ type: 'exit-stage' });
    expect(resolveStageKeyAction(' ', true, true)).toEqual({ type: 'toggle-pause' });
    expect(resolveStageKeyAction('1', true, true)).toEqual({ type: 'set-theme', theme: 'dusk-marsh' });
    expect(resolveStageKeyAction('2', true, true)).toEqual({ type: 'set-theme', theme: 'twilight-lake' });
    expect(resolveStageKeyAction('3', true, true)).toEqual({ type: 'set-theme', theme: 'golden-estuary' });
    expect(resolveStageKeyAction('4', true, true)).toEqual({ type: 'set-theme', theme: 'random' });
    expect(resolveStageKeyAction('a', true, true)).toBeNull();

    // Overlay active in Tauri -> ignores Stage shortcuts
    expect(resolveStageKeyAction('Escape', false, true)).toBeNull();
    expect(resolveStageKeyAction('F11', false, true)).toBeNull();
    expect(resolveStageKeyAction(' ', false, true)).toBeNull();

    // Overlay active in non-Tauri browser preview -> F11 enters Stage locally
    expect(resolveStageKeyAction('F11', false, false)).toEqual({ type: 'toggle-local-stage' });
    expect(resolveStageKeyAction('F11', true, false)).toEqual({ type: 'toggle-local-stage' });
  });
});
