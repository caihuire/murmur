import { describe, expect, it } from 'vitest';
import { StaticFrameGate } from '../staticFrameGate.ts';

describe('StaticFrameGate', () => {
  it('allows exactly one static Stage render per change while halted', () => {
    const gate = new StaticFrameGate();
    // First halt after running: render once
    expect(gate.consume()).toBe(true);
    // Repeated halts driven by ~60 Hz audio frames while paused: no re-render
    for (let i = 0; i < 120; i++) {
      expect(gate.consume()).toBe(false);
    }
    // A config change / resize / running->halted transition re-arms it once
    gate.markDirty();
    expect(gate.consume()).toBe(true);
    expect(gate.consume()).toBe(false);
  });
});
