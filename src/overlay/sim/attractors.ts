import type { AudioFrame } from '../../shared/types.ts';

// Pure TypeScript audio-driven 3D guide attractors.
// Zero Three.js or DOM dependencies; zero per-frame heap allocations.

export interface AttractorTarget {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
}

export interface AttractorState {
  primary: AttractorTarget;
  secondary: AttractorTarget;
  driftWeight: number;
  ribbonWeight: number;
  vortexSplitWeight: number;
  swirlStrength: number;
  pullStrength: number;
  orbitRadius: number;
}

function clamp01(v: number): number {
  return !Number.isFinite(v) || v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

export class AttractorSystem {
  private phase = 0;
  private smoothEnergy = 0;
  private smoothBass = 0;
  private smoothMid = 0;
  private smoothArousal = 0;
  private smoothValence = 0.5;

  private driftWeight = 1;
  private ribbonWeight = 0;
  private vortexSplitWeight = 0;

  private prevP1x = 0;
  private prevP1y = 0;
  private prevP1z = 0;
  private prevP2x = 0;
  private prevP2y = 0;
  private prevP2z = 0;
  private initialized = false;

  private readonly state: AttractorState = {
    primary: { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 },
    secondary: { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 },
    driftWeight: 1,
    ribbonWeight: 0,
    vortexSplitWeight: 0,
    swirlStrength: 0.25,
    pullStrength: 0.8,
    orbitRadius: 24,
  };

  public update(dt: number, audio: AudioFrame, sensitivity: number): AttractorState {
    const h = Number.isFinite(dt) ? Math.min(Math.max(dt, 0), 0.1) : 1 / 60;
    const sens = Number.isFinite(sensitivity) ? Math.min(Math.max(sensitivity, 0.3), 2.5) : 1.0;

    const rawE = audio.isSilent ? 0 : clamp01(clamp01(audio.energy) * sens);
    const rawB = audio.isSilent ? 0 : clamp01(clamp01(audio.bass) * sens);
    const rawM = audio.isSilent ? 0 : clamp01(clamp01(audio.mid) * sens);
    const rawA = audio.isSilent
      ? 0
      : clamp01((audio.arousal !== undefined ? clamp01(audio.arousal) : clamp01(audio.energy)) * sens);
    const rawV = audio.isSilent
      ? 0.5
      : audio.valence !== undefined && Number.isFinite(audio.valence)
        ? clamp01(audio.valence)
        : 0.5;

    const envAlpha = 1 - Math.exp(-4.5 * h);
    this.smoothEnergy += (rawE - this.smoothEnergy) * envAlpha;
    this.smoothBass += (rawB - this.smoothBass) * envAlpha;
    this.smoothMid += (rawM - this.smoothMid) * envAlpha;
    const moodAlpha = 1 - Math.exp(-2.0 * h);
    this.smoothArousal += (rawA - this.smoothArousal) * moodAlpha;
    this.smoothValence += (rawV - this.smoothValence) * moodAlpha;

    // Regime scores:
    // 1. High bass / energetic chorus -> dual counter-orbiting vortex split
    const rawVortex = smoothstep(
      0.38,
      0.80,
      this.smoothBass * 0.55 + this.smoothEnergy * 0.25 + this.smoothArousal * 0.20,
    );
    // 2. Mid-dominant flow -> sweeping 3D figure-8 ribbon
    const rawRibbon =
      smoothstep(0.24, 0.68, this.smoothMid * 0.7 + this.smoothEnergy * 0.3) *
      (1 - rawVortex * 0.82);
    // 3. Low energy -> wide gentle single orbital drift
    const rawDrift = Math.max(0.04, 1.0 - Math.min(1.0, rawVortex + rawRibbon));

    const wSum = rawDrift + rawRibbon + rawVortex;
    const targetDrift = rawDrift / wSum;
    const targetRibbon = rawRibbon / wSum;
    const targetVortex = rawVortex / wSum;

    const blendAlpha = 1 - Math.exp(-3.2 * h);
    this.driftWeight += (targetDrift - this.driftWeight) * blendAlpha;
    this.ribbonWeight += (targetRibbon - this.ribbonWeight) * blendAlpha;
    this.vortexSplitWeight += (targetVortex - this.vortexSplitWeight) * blendAlpha;

    // Advance trajectory phase smoothly with energy, mid tempo, and arousal
    this.phase += h * (0.42 + 0.55 * this.smoothEnergy + 0.30 * this.smoothMid + 0.25 * this.smoothArousal);
    const p = this.phase;

    // Mood-based vertical lift & horizontal breadth (warm/melancholic -> lower/intimate; bright/uplifting -> soaring/wide)
    const moodLiftY = (this.smoothValence - 0.5) * 10.0;
    const breadthScale = 0.88 + 0.24 * this.smoothValence;

    // 1. Wide orbital drift
    const dx = Math.sin(p * 0.55) * 42 * breadthScale;
    const dy = Math.sin(p * 0.37) * 14 + moodLiftY;
    const dz = Math.cos(p * 0.55) * 24;

    // 2. Sweeping 3D figure-8 ribbon
    const rx = Math.sin(p * 0.95) * 58 * breadthScale;
    const ry = Math.sin(p * 1.9) * 23 + Math.cos(p * 0.65) * 5 + moodLiftY;
    const rz = Math.cos(p * 0.95) * 26;

    // 3. Tight dual counter-orbiting vortices (periodically splitting and merging)
    const splitOsc = 0.55 + 0.45 * Math.sin(p * 0.5);
    const v1x = -28 * splitOsc + Math.cos(p * 1.55) * 17;
    const v1y = Math.sin(p * 1.15) * 13 + moodLiftY * 0.6;
    const v1z = Math.sin(p * 1.55) * 17;

    const v2x = 28 * splitOsc + Math.cos(-p * 1.55 + Math.PI) * 17;
    const v2y = Math.sin(-p * 1.15 + 0.7) * 13 + moodLiftY * 0.6;
    const v2z = Math.sin(-p * 1.55 + Math.PI) * 17;

    const wd = this.driftWeight;
    const wr = this.ribbonWeight;
    const wv = this.vortexSplitWeight;

    const p1x = wd * dx + wr * rx + wv * v1x;
    const p1y = wd * dy + wr * ry + wv * v1y;
    const p1z = wd * dz + wr * rz + wv * v1z;

    const p2x = wd * dx + wr * rx + wv * v2x;
    const p2y = wd * dy + wr * ry + wv * v2y;
    const p2z = wd * dz + wr * rz + wv * v2z;

    const invDt = h > 1e-5 ? 1 / h : 0;
    const p1 = this.state.primary;
    const p2 = this.state.secondary;

    if (this.initialized && invDt > 0) {
      p1.vx = (p1x - this.prevP1x) * invDt;
      p1.vy = (p1y - this.prevP1y) * invDt;
      p1.vz = (p1z - this.prevP1z) * invDt;
      p2.vx = (p2x - this.prevP2x) * invDt;
      p2.vy = (p2y - this.prevP2y) * invDt;
      p2.vz = (p2z - this.prevP2z) * invDt;
    } else {
      p1.vx = 0;
      p1.vy = 0;
      p1.vz = 0;
      p2.vx = 0;
      p2.vy = 0;
      p2.vz = 0;
      this.initialized = true;
    }

    p1.x = p1x;
    p1.y = p1y;
    p1.z = p1z;
    p2.x = p2x;
    p2.y = p2y;
    p2.z = p2z;

    this.prevP1x = p1x;
    this.prevP1y = p1y;
    this.prevP1z = p1z;
    this.prevP2x = p2x;
    this.prevP2y = p2y;
    this.prevP2z = p2z;

    this.state.driftWeight = wd;
    this.state.ribbonWeight = wr;
    this.state.vortexSplitWeight = wv;
    this.state.swirlStrength = 0.28 * wd + 0.58 * wr + 1.35 * wv;
    this.state.pullStrength = 0.8 + 0.65 * this.smoothEnergy + 0.55 * wv;
    this.state.orbitRadius = 26 * wd + 18 * wr + 11 * wv;

    return this.state;
  }
}
