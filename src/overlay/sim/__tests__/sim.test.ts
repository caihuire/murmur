import { describe, expect, it } from 'vitest';
import type { AudioFrame } from '../../../shared/types.ts';
import { SpatialHash3D } from '../spatialHash.ts';
import { AttractorSystem } from '../attractors.ts';
import { classifyFormation, classifyMood, FlockSimulation } from '../flock.ts';
import { WATER_MIN_CLEARANCE, Y_WATER } from '../../render/stage/stageConstants.ts';

function makeAudio(overrides: Partial<AudioFrame> = {}): AudioFrame {
  return {
    bass: 0,
    mid: 0,
    high: 0,
    energy: 0,
    beat: 0,
    isSilent: false,
    captureEpochMs: 0,
    ...overrides,
  };
}

describe('SpatialHash3D', () => {
  it('finds sorted approximate nearest 7 neighbors excluding self across 200 distributed birds', () => {
    const count = 200;
    const hash = new SpatialHash3D(count, 8.0);
    const xs = new Float32Array(count);
    const ys = new Float32Array(count);
    const zs = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      // Deterministic distributed points in [-30, 30]^3
      xs[i] = ((i * 37) % 61) - 30;
      ys[i] = ((i * 53) % 61) - 30;
      zs[i] = ((i * 71) % 61) - 30;
      hash.insert(i, xs[i], ys[i], zs[i]);
    }

    const outIds = new Int32Array(7);
    const selfId = 42;
    const found = hash.queryApproximateNearest(
      xs[selfId],
      ys[selfId],
      zs[selfId],
      selfId,
      24,
      7,
      outIds,
    );

    expect(found).toBeGreaterThan(0);
    expect(found).toBeLessThanOrEqual(7);
    expect(hash.lastCandidatesInspected).toBeLessThanOrEqual(24);

    let prevDistSq = -1;
    const seen = new Set<number>();
    for (let j = 0; j < found; j++) {
      const id = outIds[j];
      expect(id).not.toBe(selfId);
      expect(id).toBeGreaterThanOrEqual(0);
      expect(id).toBeLessThan(count);
      expect(seen.has(id)).toBe(false);
      seen.add(id);

      const dx = xs[id] - xs[selfId];
      const dy = ys[id] - ys[selfId];
      const dz = zs[id] - zs[selfId];
      const d2 = dx * dx + dy * dy + dz * dz;
      expect(d2).toBeGreaterThanOrEqual(prevDistSq);
      // Within 3x3x3 neighborhood of 8-unit cells -> max distance <= sqrt(3)*16 < 28
      expect(Math.sqrt(d2)).toBeLessThanOrEqual(28);
      prevDistSq = d2;
    }
  });

  it('caps inspected candidates to maxCandidates (24) in a single dense cell of 200 birds', () => {
    const count = 200;
    const hash = new SpatialHash3D(count, 10.0);
    const xs = new Float32Array(count);
    const ys = new Float32Array(count);
    const zs = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      // All within [0.1, 4.9]^3 -> exact same cell (0, 0, 0)
      xs[i] = 0.1 + ((i * 13) % 48) * 0.1;
      ys[i] = 0.1 + ((i * 29) % 48) * 0.1;
      zs[i] = 0.1 + ((i * 41) % 48) * 0.1;
      hash.insert(i, xs[i], ys[i], zs[i]);
    }

    const outIds = new Int32Array(7);
    const found = hash.queryApproximateNearest(xs[0], ys[0], zs[0], 0, 24, 7, outIds);

    expect(found).toBe(7);
    expect(hash.lastCandidatesInspected).toBeLessThanOrEqual(24);
    expect(hash.lastCandidatesInspected).toBeGreaterThan(0);

    let prevDistSq = -1;
    for (let j = 0; j < found; j++) {
      const id = outIds[j];
      expect(id).not.toBe(0);
      const dx = xs[id] - xs[0];
      const dy = ys[id] - ys[0];
      const dz = zs[id] - zs[0];
      const d2 = dx * dx + dy * dy + dz * dz;
      expect(d2).toBeGreaterThanOrEqual(prevDistSq);
      prevDistSq = d2;
    }
  });

  it('clears all entries on clear()', () => {
    const hash = new SpatialHash3D(16, 8.0);
    hash.insert(0, 1, 2, 3);
    hash.insert(1, 1.5, 2, 3);
    hash.clear();

    const outIds = new Int32Array(7);
    const found = hash.queryApproximateNearest(1, 2, 3, 0, 24, 7, outIds);
    expect(found).toBe(0);
  });
});

describe('AttractorSystem', () => {
  it('morphs smoothly across calm/drift, mid/ribbon, and high-bass/split-vortex regimes', () => {
    const attractors = new AttractorSystem();
    const dt = 1 / 60;

    // 1. Calm / low energy -> orbital drift dominates
    const calmAudio = makeAudio({ bass: 0.05, mid: 0.05, high: 0.05, energy: 0.06 });
    let state = attractors.update(dt, calmAudio, 1.0);
    for (let i = 0; i < 120; i++) {
      state = attractors.update(dt, calmAudio, 1.0);
    }
    expect(state.driftWeight).toBeGreaterThan(0.6);
    expect(state.driftWeight).toBeGreaterThan(state.ribbonWeight);
    expect(state.driftWeight).toBeGreaterThan(state.vortexSplitWeight);

    // 2. Mid-dominant -> sweeping 3D figure-8 ribbon dominates, with bounded per-frame change
    const midAudio = makeAudio({ bass: 0.15, mid: 0.9, high: 0.25, energy: 0.55 });
    let prevRibbon = state.ribbonWeight;
    for (let i = 0; i < 120; i++) {
      state = attractors.update(dt, midAudio, 1.0);
      expect(Math.abs(state.ribbonWeight - prevRibbon)).toBeLessThan(0.1);
      prevRibbon = state.ribbonWeight;
    }
    expect(state.ribbonWeight).toBeGreaterThan(0.55);
    expect(state.ribbonWeight).toBeGreaterThan(state.driftWeight);
    expect(state.ribbonWeight).toBeGreaterThan(state.vortexSplitWeight);

    // 3. High bass / energetic chorus -> dual counter-orbiting vortex split dominates
    const bassAudio = makeAudio({ bass: 0.95, mid: 0.35, high: 0.45, energy: 0.9, beat: 0.8 });
    let prevVortex = state.vortexSplitWeight;
    for (let i = 0; i < 120; i++) {
      state = attractors.update(dt, bassAudio, 1.0);
      expect(Math.abs(state.vortexSplitWeight - prevVortex)).toBeLessThan(0.1);
      prevVortex = state.vortexSplitWeight;
    }
    expect(state.vortexSplitWeight).toBeGreaterThan(0.55);
    expect(state.vortexSplitWeight).toBeGreaterThan(state.driftWeight);

    // Dual vortices should diverge primary and secondary targets
    const dx = state.primary.x - state.secondary.x;
    const dy = state.primary.y - state.secondary.y;
    const dz = state.primary.z - state.secondary.z;
    const sep = Math.sqrt(dx * dx + dy * dy + dz * dz);
    expect(sep).toBeGreaterThan(5.0);
    expect(Number.isFinite(sep)).toBe(true);
  });

  it('activates Swooping Wave, Rising Helix, Torus Ring, and Triple Cluster for their coupled moods and nuances', () => {
    const dt = 1 / 60;

    // 1. Swooping Wave: serene/bright airy flow (high valence, low bass, gentle mid/high)
    const waveAtt = new AttractorSystem();
    const waveAudio = makeAudio({
      bass: 0.12,
      mid: 0.35,
      high: 0.45,
      energy: 0.32,
      arousal: 0.25,
      valence: 0.88,
    });
    let state = waveAtt.update(dt, waveAudio, 1.0);
    for (let i = 0; i < 150; i++) state = waveAtt.update(dt, waveAudio, 1.0);
    expect(state.dominantFormation).toBe('Swooping Wave');
    expect(state.waveWeight).toBeGreaterThan(0.35);

    // 2. Rising Helix: bright mid-high energetic ascent
    const helixAtt = new AttractorSystem();
    const helixAudio = makeAudio({
      bass: 0.25,
      mid: 0.72,
      high: 0.65,
      energy: 0.65,
      arousal: 0.68,
      valence: 0.82,
    });
    for (let i = 0; i < 120; i++) state = helixAtt.update(dt, helixAudio, 1.0);
    expect(state.dominantFormation).toBe('Rising Helix');
    expect(state.helixWeight).toBeGreaterThan(0.3);

    // 3. Torus Ring: steady balanced bass+mid groove
    const torusAtt = new AttractorSystem();
    const torusAudio = makeAudio({
      bass: 0.58,
      mid: 0.58,
      high: 0.22,
      energy: 0.55,
      arousal: 0.60,
      valence: 0.45,
    });
    for (let i = 0; i < 150; i++) state = torusAtt.update(dt, torusAudio, 1.0);
    expect(state.dominantFormation).toBe('Torus Ring');
    expect(state.torusWeight).toBeGreaterThan(0.3);

    // 4. Triple Cluster: euphoric high-treble + high-arousal climax with 3 diverging targets
    const tripleAtt = new AttractorSystem();
    const tripleAudio = makeAudio({
      bass: 0.55,
      mid: 0.75,
      high: 0.92,
      energy: 0.90,
      beat: 0.85,
      arousal: 0.92,
      valence: 0.90,
    });
    for (let i = 0; i < 150; i++) state = tripleAtt.update(dt, tripleAudio, 1.0);
    expect(state.dominantFormation).toBe('Triple Cluster');
    expect(state.tripleWeight).toBeGreaterThan(0.35);
    const d13 = Math.hypot(
      state.primary.x - state.tertiary.x,
      state.primary.y - state.tertiary.y,
      state.primary.z - state.tertiary.z,
    );
    expect(d13).toBeGreaterThan(5.0);
  });
});

describe('FlockSimulation', () => {
  function assertFiniteAndBounded(sim: FlockSimulation) {
    const n = sim.count;
    for (let i = 0; i < n; i++) {
      const i3 = i * 3;
      const x = sim.pos[i3];
      const y = sim.pos[i3 + 1];
      const z = sim.pos[i3 + 2];
      const vx = sim.vel[i3];
      const vy = sim.vel[i3 + 1];
      const vz = sim.vel[i3 + 2];

      expect(Number.isFinite(x)).toBe(true);
      expect(Number.isFinite(y)).toBe(true);
      expect(Number.isFinite(z)).toBe(true);
      expect(Number.isFinite(vx)).toBe(true);
      expect(Number.isFinite(vy)).toBe(true);
      expect(Number.isFinite(vz)).toBe(true);
      expect(Number.isFinite(sim.bank[i])).toBe(true);
      expect(Number.isFinite(sim.flapPhase[i])).toBe(true);
      expect(Number.isFinite(sim.glideBlend[i])).toBe(true);

      // Arena bounds & speed limits
      expect(Math.abs(x)).toBeLessThanOrEqual(140);
      expect(Math.abs(y)).toBeLessThanOrEqual(85);
      expect(Math.abs(z)).toBeLessThanOrEqual(90);

      const speed = Math.sqrt(vx * vx + vy * vy + vz * vz);
      expect(speed).toBeGreaterThan(1.0);
      expect(speed).toBeLessThanOrEqual(50.0);
      expect(Math.abs(sim.bank[i])).toBeLessThanOrEqual(1.6);
    }
  }

  it('stays finite and bounded over 120 steps at 1,500 birds across silent, calm, and beat=1.0 frames', () => {
    const sim = new FlockSimulation(3500);
    sim.setCount(1500);
    expect(sim.count).toBe(1500);

    const dt = 1 / 60;
    const silent = makeAudio({ isSilent: true });
    const calm = makeAudio({ bass: 0.2, mid: 0.3, high: 0.15, energy: 0.22, beat: 0.0 });
    const beatHit = makeAudio({ bass: 0.92, mid: 0.65, high: 0.7, energy: 0.9, beat: 1.0 });

    for (let f = 0; f < 40; f++) {
      sim.step(dt, silent, 1.0, 'glide');
    }
    assertFiniteAndBounded(sim);

    for (let f = 0; f < 40; f++) {
      sim.step(dt, calm, 1.0, 'fade');
    }
    assertFiniteAndBounded(sim);

    for (let f = 0; f < 40; f++) {
      sim.step(dt, f % 10 === 0 ? beatHit : calm, 1.5, 'fade');
    }
    assertFiniteAndBounded(sim);
  });

  it('stays finite and bounded over 60 steps at 3,500 birds', () => {
    const sim = new FlockSimulation(3500);
    sim.setCount(3500);
    expect(sim.count).toBe(3500);

    const dt = 1 / 60;
    const energetic = makeAudio({ bass: 0.85, mid: 0.75, high: 0.8, energy: 0.88, beat: 0.9 });

    for (let f = 0; f < 60; f++) {
      sim.step(dt, energetic, 1.2, 'fade');
    }
    assertFiniteAndBounded(sim);
  });

  it('stays finite and bounded over 20 steps at 12,000 birds (high-density murmuration cap)', () => {
    const sim = new FlockSimulation(12000);
    sim.setCount(12000);
    expect(sim.count).toBe(12000);

    const dt = 1 / 60;
    const swooping = makeAudio({
      bass: 0.35,
      mid: 0.65,
      high: 0.55,
      energy: 0.62,
      beat: 0.8,
      arousal: 0.6,
      valence: 0.72,
    });

    for (let f = 0; f < 20; f++) {
      sim.step(dt, swooping, 1.0, 'fade');
    }
    assertFiniteAndBounded(sim);
  });

  it('fades visibilityAlpha to 0.0 within ~2s on silenceBehavior=fade and recovers when active, while glide keeps visibilityAlpha > 0', () => {
    const sim = new FlockSimulation(3500);
    sim.setCount(600);
    const dt = 1 / 60;

    const silent = makeAudio({ isSilent: true });
    const active = makeAudio({ bass: 0.4, mid: 0.5, high: 0.3, energy: 0.45, isSilent: false });

    // 2.0 seconds of silence in 'fade' mode -> drops smoothly to 0.0
    for (let f = 0; f < 120; f++) {
      sim.step(dt, silent, 1.0, 'fade');
    }
    expect(sim.visibilityAlpha).toBeCloseTo(0.0, 2);

    // 1.5 seconds of active audio -> recovers toward 1.0
    for (let f = 0; f < 90; f++) {
      sim.step(dt, active, 1.0, 'fade');
    }
    expect(sim.visibilityAlpha).toBeGreaterThan(0.9);

    // 2.5 seconds of silence in 'glide' mode -> stays visible (> 0)
    for (let f = 0; f < 150; f++) {
      sim.step(dt, silent, 1.0, 'glide');
    }
    expect(sim.visibilityAlpha).toBeGreaterThan(0.9);
  });

  it('handles min count (300), dt=0, large dt=0.2, and extreme sensitivities (0.3 & 2.5)', () => {
    const sim = new FlockSimulation(3500);
    sim.setCount(300);
    expect(sim.count).toBe(300);

    const active = makeAudio({ bass: 0.9, mid: 0.85, high: 0.9, energy: 0.92, beat: 1.0 });

    const beforePos = new Float32Array(sim.pos.subarray(0, 300 * 3));
    sim.step(0, active, 1.0, 'fade');
    expect(sim.pos.subarray(0, 300 * 3)).toEqual(beforePos);

    for (let f = 0; f < 20; f++) {
      sim.step(0.2, active, 0.3, 'fade');
    }
    assertFiniteAndBounded(sim);

    sim.setCount(3500);
    for (let f = 0; f < 20; f++) {
      sim.step(0.2, active, 2.5, 'glide');
    }
    assertFiniteAndBounded(sim);
  });

  it('stays finite if NaN audio fields are passed to FlockSimulation and AttractorSystem', () => {
    const sim = new FlockSimulation(3500);
    sim.setCount(300);
    const nanAudio: AudioFrame = {
      bass: Number.NaN,
      mid: Number.NaN,
      high: Number.NaN,
      energy: Number.NaN,
      beat: Number.NaN,
      isSilent: false,
      captureEpochMs: Number.NaN,
    };

    const attractors = new AttractorSystem();
    const attState = attractors.update(1 / 60, nanAudio, 1.0);
    expect(Number.isFinite(attState.primary.x)).toBe(true);
    expect(Number.isFinite(attState.driftWeight)).toBe(true);

    sim.step(1 / 60, nanAudio, 1.0, 'fade');
    assertFiniteAndBounded(sim);
  });

  it('smoothly shrinks and swells active flock size based on musical mood when dynamicFlockSize is enabled', () => {
    const sim = new FlockSimulation(3500);
    sim.setCount(1500);
    const dt = 1 / 60;

    // 1. Calm, warm ambient mood -> flock smoothly thins down well below maxCap (toward ~28% floor)
    const calmMood = makeAudio({
      bass: 0.08,
      mid: 0.08,
      high: 0.04,
      energy: 0.08,
      arousal: 0.05,
      valence: 0.2,
    });
    for (let f = 0; f < 420; f++) {
      sim.step(dt, calmMood, 1.0, 'fade', true);
    }
    const calmCount = sim.count;
    expect(calmCount).toBeLessThan(800);
    expect(calmCount).toBeGreaterThanOrEqual(400);
    assertFiniteAndBounded(sim);

    // Calling setCount(1500, true) on unrelated config changes must NOT flash inactive birds back to 1500
    sim.setCount(1500, true);
    expect(sim.count).toBe(calmCount);
    expect(sim.birdAlpha[calmCount]).toBeLessThanOrEqual(0.002);

    // 2. High-arousal bright chorus -> flock smoothly grows back near maxCap with fading-in birds
    const intenseMood = makeAudio({
      bass: 0.9,
      mid: 0.85,
      high: 0.8,
      energy: 0.92,
      beat: 0.9,
      arousal: 0.96,
      valence: 0.9,
    });
    for (let f = 0; f < 360; f++) {
      sim.step(dt, intenseMood, 1.0, 'fade', true);
    }
    expect(sim.count).toBeGreaterThan(1250);
    expect(sim.count).toBeLessThanOrEqual(1500);
    assertFiniteAndBounded(sim);

    // 3. Disabling dynamicFlockSize restores fixed maxCap
    sim.step(dt, calmMood, 1.0, 'fade', false);
    expect(sim.count).toBe(1500);
  });

  it('classifies moods, formations, and populates live diagnostics snapshot cleanly', () => {
    expect(classifyMood(0.1, 0.2, true)).toBe('Silent');
    expect(classifyMood(0.1, 0.2, false)).toBe('Melancholic');
    expect(classifyMood(0.1, 0.8, false)).toBe('Serene');
    expect(classifyMood(0.85, 0.85, false)).toBe('Euphoric');
    expect(classifyMood(0.85, 0.2, false)).toBe('Intense');

    expect(classifyFormation(0.7, 0.2, 0.1)).toBe('Orbital Drift');
    expect(classifyFormation(0.1, 0.7, 0.2)).toBe('Figure-8 Ribbon');
    expect(classifyFormation(0.1, 0.2, 0.7)).toBe('Dual Vortex');

    const sim = new FlockSimulation(3500);
    sim.setCount(1500);
    const euphoric = makeAudio({
      bass: 0.9,
      mid: 0.75,
      high: 0.85,
      energy: 0.9,
      arousal: 0.9,
      valence: 0.85,
    });
    for (let i = 0; i < 60; i++) {
      sim.step(1 / 60, euphoric, 1.0, 'fade', true);
    }
    expect(sim.diagnostics.moodLabel).toBe('Euphoric');
    expect(sim.diagnostics.maxCap).toBe(1500);
    expect(sim.diagnostics.dynamicFlockSize).toBe(true);
    expect(sim.diagnostics.cruiseSpeed).toBeGreaterThan(16);

    // Beat surges and higher BPM increase cruiseSpeed measurably
    const baseAudio = makeAudio({
      bass: 0.4,
      mid: 0.4,
      high: 0.3,
      energy: 0.4,
      beat: 0.0,
      bpm: 75,
      bpmConfidence: 0.85,
      arousal: 0.4,
      valence: 0.5,
    });
    sim.step(1 / 60, baseAudio, 1.0, 'fade', false);
    const slowSpeed = sim.diagnostics.cruiseSpeed;

    sim.step(
      1 / 60,
      { ...baseAudio, bpm: 165, beat: 1.0 },
      1.0,
      'fade',
      false,
    );
    expect(sim.diagnostics.cruiseSpeed).toBeGreaterThan(slowSpeed + 6.0);
    expect(sim.diagnostics.bpm).toBe(165);
  });

  it('handles hybrid cursor interaction (slow swirl, fast falcon scatter, and clean disable) without instability', () => {
    const sim = new FlockSimulation(1000);
    sim.setCount(600);
    const dt = 1 / 60;
    const calm = makeAudio({ bass: 0.25, mid: 0.35, high: 0.2, energy: 0.3 });

    // Slow conductor sweep across center
    for (let f = 0; f < 30; f++) {
      sim.setCursor(-10 + f * 0.3, Math.sin(f * 0.1) * 4, true);
      sim.step(dt, calm, 1.0, 'glide');
    }
    assertFiniteAndBounded(sim);

    // Fast falcon dive sweep across center
    for (let f = 0; f < 20; f++) {
      sim.setCursor(-40 + f * 4.0, -15 + f * 1.5, true);
      sim.step(dt, calm, 1.0, 'glide');
    }
    assertFiniteAndBounded(sim);

    // Disable cursor & verify graceful decay
    sim.setCursor(0, 0, false);
    for (let f = 0; f < 20; f++) {
      sim.step(dt, calm, 1.0, 'glide');
    }
    assertFiniteAndBounded(sim);
  });

  it('propagates StarDisplay FOV + Inertial Spin turns cleanly without breaking cohesion or banking', () => {
    const sim = new FlockSimulation(1000);
    sim.setCount(400);
    const dt = 1 / 60;
    const groove = makeAudio({
      bass: 0.55,
      mid: 0.6,
      high: 0.35,
      energy: 0.58,
      beat: 0.0,
      arousal: 0.55,
      valence: 0.65,
    });

    // Warm up flock
    for (let f = 0; f < 30; f++) {
      sim.step(dt, groove, 1.0, 'glide');
    }

    // Trigger a sharp beat turn wave and verify banking + spin response stays finite and active
    sim.step(dt, { ...groove, beat: 1.0 }, 1.2, 'glide');
    let maxAbsBank = 0;
    for (let f = 0; f < 25; f++) {
      sim.step(dt, groove, 1.0, 'glide');
      for (let i = 0; i < sim.count; i++) {
        const b = Math.abs(sim.bank[i]);
        if (b > maxAbsBank) maxAbsBank = b;
      }
    }

    assertFiniteAndBounded(sim);
    expect(maxAbsBank).toBeGreaterThan(0.05);
  });

  it('stays a single cohesive flock on typical balanced music and only splits on true heavy bass drops', () => {
    const dt = 1 / 60;
    const centroidSep = (sim: FlockSimulation): number => {
      let ex = 0, ey = 0, ez = 0, ec = 0;
      let ox = 0, oy = 0, oz = 0, oc = 0;
      for (let i = 0; i < sim.count; i++) {
        const i3 = i * 3;
        if ((i & 1) === 0) {
          ex += sim.pos[i3]; ey += sim.pos[i3 + 1]; ez += sim.pos[i3 + 2]; ec++;
        } else {
          ox += sim.pos[i3]; oy += sim.pos[i3 + 1]; oz += sim.pos[i3 + 2]; oc++;
        }
      }
      return Math.hypot(ex / ec - ox / oc, ey / ec - oy / oc, ez / ec - oz / oc);
    };

    // 1. Typical balanced pop/electronic music -> stays unified (no premature 2-cluster split)
    const balancedSim = new FlockSimulation(1000);
    balancedSim.setCount(400);
    const balancedAudio = makeAudio({
      bass: 0.60,
      mid: 0.55,
      high: 0.35,
      energy: 0.58,
      arousal: 0.55,
      valence: 0.55,
    });
    for (let f = 0; f < 180; f++) {
      balancedSim.step(dt, balancedAudio, 1.0, 'glide');
    }
    expect(balancedSim.diagnostics.formation).not.toBe('Dual Vortex');
    expect(centroidSep(balancedSim)).toBeLessThan(6.0);

    // 2. Heavy bass-led drop -> genuinely splits into Dual Vortex
    const dropSim = new FlockSimulation(1000);
    dropSim.setCount(400);
    const dropAudio = makeAudio({
      bass: 0.95,
      mid: 0.35,
      high: 0.40,
      energy: 0.90,
      beat: 0.85,
      arousal: 0.88,
      valence: 0.5,
    });
    for (let f = 0; f < 180; f++) {
      dropSim.step(dt, dropAudio, 1.0, 'glide');
    }
    expect(dropSim.diagnostics.formation).toBe('Dual Vortex');
    expect(centroidSep(dropSim)).toBeGreaterThan(10.0);
  });

  it('enforces water-floor cushion and lower framing in stageMode while leaving Overlay mode unchanged', () => {
    const dt = 1 / 60;
    const active = makeAudio({
      bass: 0.65,
      mid: 0.7,
      high: 0.5,
      energy: 0.7,
      beat: 0.4,
      arousal: 0.6,
      valence: 0.55,
    });

    // Stage mode: force birds near/below water plane and verify hard floor & cushion
    const stageSim = new FlockSimulation(600);
    stageSim.setCount(400);
    for (let i = 0; i < 400; i++) {
      stageSim.pos[i * 3 + 1] = Y_WATER - 5.0;
      stageSim.vel[i * 3 + 1] = -12.0;
    }

    const hardFloor = Y_WATER + WATER_MIN_CLEARANCE;
    for (let f = 0; f < 120; f++) {
      stageSim.step(dt, active, 1.0, 'glide', false, true);
      for (let i = 0; i < stageSim.count; i++) {
        expect(stageSim.pos[i * 3 + 1]).toBeGreaterThanOrEqual(hardFloor - 1e-4);
      }
    }

    // Compare average vertical center: Stage mode frames lower than Overlay mode
    const overlaySim = new FlockSimulation(600);
    overlaySim.setCount(400);
    const freshStageSim = new FlockSimulation(600);
    freshStageSim.setCount(400);
    for (let f = 0; f < 180; f++) {
      overlaySim.step(dt, active, 1.0, 'glide', false, false);
      freshStageSim.step(dt, active, 1.0, 'glide', false, true);
    }

    let overlayAvgY = 0;
    let stageAvgY = 0;
    for (let i = 0; i < 400; i++) {
      overlayAvgY += overlaySim.pos[i * 3 + 1];
      stageAvgY += freshStageSim.pos[i * 3 + 1];
    }
    overlayAvgY /= 400;
    stageAvgY /= 400;
    expect(stageAvgY).toBeLessThan(overlayAvgY - 2.0);

    // Overlay mode allows birds below Y_WATER (unchanged from v1)
    const overlayLow = new FlockSimulation(300);
    overlayLow.setCount(100);
    overlayLow.pos[1] = Y_WATER - 10.0;
    overlayLow.vel[1] = -2.0;
    overlayLow.step(dt, active, 1.0, 'glide', false, false);
    expect(overlayLow.pos[1]).toBeLessThan(hardFloor);
  });
});
