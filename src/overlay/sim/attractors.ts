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

export type FormationLabel =
  | 'Orbital Drift'
  | 'Figure-8 Ribbon'
  | 'Swooping Wave'
  | 'Rising Helix'
  | 'Torus Ring'
  | 'Dual Vortex'
  | 'Triple Cluster';

export interface AttractorState {
  primary: AttractorTarget;
  secondary: AttractorTarget;
  tertiary: AttractorTarget;
  driftWeight: number;
  ribbonWeight: number;
  waveWeight: number;
  helixWeight: number;
  torusWeight: number;
  vortexSplitWeight: number;
  tripleWeight: number;
  dominantFormation: FormationLabel;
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
  private slowEnergy = 0;
  private smoothBass = 0;
  private smoothMid = 0;
  private smoothHigh = 0;
  private smoothArousal = 0;
  private smoothValence = 0.5;

  private driftWeight = 1;
  private ribbonWeight = 0;
  private waveWeight = 0;
  private helixWeight = 0;
  private torusWeight = 0;
  private vortexSplitWeight = 0;
  private tripleWeight = 0;

  private prevP1x = 0;
  private prevP1y = 0;
  private prevP1z = 0;
  private prevP2x = 0;
  private prevP2y = 0;
  private prevP2z = 0;
  private prevP3x = 0;
  private prevP3y = 0;
  private prevP3z = 0;
  private initialized = false;

  private readonly state: AttractorState = {
    primary: { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 },
    secondary: { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 },
    tertiary: { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 },
    driftWeight: 1,
    ribbonWeight: 0,
    waveWeight: 0,
    helixWeight: 0,
    torusWeight: 0,
    vortexSplitWeight: 0,
    tripleWeight: 0,
    dominantFormation: 'Orbital Drift',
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
    const rawH = audio.isSilent ? 0 : clamp01(clamp01(audio.high) * sens);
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
    this.smoothHigh += (rawH - this.smoothHigh) * envAlpha;

    const slowAlpha = 1 - Math.exp(-0.9 * h);
    this.slowEnergy += (this.smoothEnergy - this.slowEnergy) * slowAlpha;
    const energyRise =
      smoothstep(0.10, 0.30, this.smoothEnergy - this.slowEnergy) *
      smoothstep(0.52, 0.72, this.smoothValence);

    const moodAlpha = 1 - Math.exp(-2.0 * h);
    this.smoothArousal += (rawA - this.smoothArousal) * moodAlpha;
    this.smoothValence += (rawV - this.smoothValence) * moodAlpha;

    // Slow musical phrase cycle (~12s per phrase) so steady tracks naturally explore
    // compatible formations instead of locking onto one shape for an entire song.
    const phrasePhase = this.phase * 0.16;
    const waveCycle = 0.5 + 0.5 * Math.sin(phrasePhase);
    const helixCycle = 0.5 + 0.5 * Math.sin(phrasePhase + 2.094);
    const torusCycle = 0.5 + 0.5 * Math.sin(phrasePhase + 4.188);
    const tripleCycle = 0.5 + 0.5 * Math.cos(phrasePhase * 1.15);

    // Real-music calibrated regime affinities (avoid multiplying 3 steep smoothsteps):
    const bassLead = clamp01((this.smoothBass - this.smoothMid) * 2.2);
    const midLead = clamp01((this.smoothMid - this.smoothBass) * 1.8);
    const bassMidBalance = 1 - Math.min(1, Math.abs(this.smoothBass - this.smoothMid) * 2.0);
    const highPresence = smoothstep(0.22, 0.65, this.smoothHigh);
    const brightMood = smoothstep(0.46, 0.72, this.smoothValence);
    const midHighAvg = (this.smoothMid + this.smoothHigh) * 0.5;
    const isPeakEnergy = smoothstep(0.56, 0.86, this.smoothEnergy * 0.5 + this.smoothArousal * 0.5);
    const isMidEnergy = smoothstep(0.18, 0.50, this.smoothEnergy) * (1 - isPeakEnergy * 0.55);

    // 1. Triple Cluster: bright/sparkling peak climax (highs + peak arousal + bright mood)
    const rawTriple =
      isPeakEnergy *
      smoothstep(0.35, 0.75, this.smoothHigh) *
      (0.50 * highPresence + 0.35 * brightMood + 0.15 * tripleCycle) *
      (1 - bassLead * 0.65) *
      1.65;

    // 2. Dual Vortex: heavy bass drop / intense bass-led chorus
    const rawVortex =
      smoothstep(0.44, 0.82, this.smoothBass * 0.68 + this.smoothEnergy * 0.22 + this.smoothArousal * 0.10) *
      (0.55 + 0.45 * bassLead) *
      (1 - clamp01(rawTriple) * 0.65) *
      1.25;

    // 3. Rising Helix: buildups (rising energy) OR energetic bright mid-high ascents
    const rawHelix =
      (energyRise * 1.05 +
        smoothstep(0.32, 0.68, midHighAvg) *
          smoothstep(0.35, 0.70, this.smoothArousal) *
          (0.55 * brightMood + 0.25 * highPresence + 0.20 * helixCycle)) *
      (1 - Math.min(0.82, rawVortex * 0.70 + clamp01(rawTriple) * 0.70)) *
      1.15;

    // 4. Torus Ring: hypnotic steady groove (balanced bass + mid, moderate-high energy)
    const rawTorus =
      smoothstep(0.26, 0.58, Math.min(this.smoothBass, this.smoothMid)) *
      smoothstep(0.35, 0.80, bassMidBalance) *
      (0.65 + 0.35 * torusCycle) *
      (1 - bassLead * 0.75) *
      (1 - Math.min(0.80, rawVortex * 0.55 + clamp01(rawTriple) * 0.75)) *
      1.25;

    // 5. Swooping Wave: serene / bright / airy flow (noticeable valence or high shimmer, gentler bass)
    const rawWave =
      (0.65 * brightMood + 0.20 * highPresence + 0.15 * waveCycle * smoothstep(0.12, 0.40, this.smoothEnergy)) *
      smoothstep(0.12, 0.42, midHighAvg) *
      (1 - smoothstep(0.50, 0.80, this.smoothBass) * 0.85) *
      (1 - Math.min(0.85, rawVortex * 0.85 + clamp01(rawTriple) * 0.80 + clamp01(rawHelix) * 0.50)) *
      1.25;

    // 6. Figure-8 Ribbon: warm/melodic mid-dominant flow
    const rawRibbon =
      smoothstep(0.24, 0.68, this.smoothMid * 0.72 + this.smoothEnergy * 0.28) *
      (0.55 + 0.45 * midLead + 0.15 * isMidEnergy) *
      (1 -
        Math.min(
          0.88,
          rawVortex * 0.80 +
            clamp01(rawTriple) * 0.80 +
            clamp01(rawTorus) * 0.55 +
            clamp01(rawWave) * 0.55 +
            clamp01(rawHelix) * 0.50,
        ));

    // 7. Orbital Drift: calm / warm / low-energy ambient baseline
    const activeSum = rawVortex + rawTriple + rawHelix + rawTorus + rawWave + rawRibbon;
    const rawDrift = Math.max(0.03, 1.0 - Math.min(1.0, activeSum));

    const wSum = rawDrift + rawRibbon + rawWave + rawHelix + rawTorus + rawVortex + rawTriple;
    const blendAlpha = 1 - Math.exp(-3.0 * h);
    this.driftWeight += (rawDrift / wSum - this.driftWeight) * blendAlpha;
    this.ribbonWeight += (rawRibbon / wSum - this.ribbonWeight) * blendAlpha;
    this.waveWeight += (rawWave / wSum - this.waveWeight) * blendAlpha;
    this.helixWeight += (rawHelix / wSum - this.helixWeight) * blendAlpha;
    this.torusWeight += (rawTorus / wSum - this.torusWeight) * blendAlpha;
    this.vortexSplitWeight += (rawVortex / wSum - this.vortexSplitWeight) * blendAlpha;
    this.tripleWeight += (rawTriple / wSum - this.tripleWeight) * blendAlpha;

    // Advance trajectory phase smoothly with energy, mid, arousal, continuous pulse envelope, and locked BPM
    const effPulse = audio.isSilent
      ? 0
      : clamp01(
          (audio.pulse !== undefined && Number.isFinite(audio.pulse)
            ? clamp01(audio.pulse)
            : clamp01(audio.beat) * 0.6) * sens,
        );
    const bpmConf =
      audio.isSilent || !Number.isFinite(audio.bpmConfidence) ? 0 : clamp01(audio.bpmConfidence ?? 0);
    const bpmVal =
      !audio.isSilent && Number.isFinite(audio.bpm) && (audio.bpm ?? 0) > 40 ? (audio.bpm ?? 0) : 0;
    const tempoScale = bpmConf > 0.25 && bpmVal > 0 ? 1.0 + ((bpmVal - 110) / 110) * 0.40 * bpmConf : 1.0;
    this.phase +=
      h *
      (0.42 + 0.45 * this.smoothEnergy + 0.25 * this.smoothMid + 0.20 * this.smoothArousal + 0.55 * effPulse) *
      Math.max(0.68, Math.min(1.50, tempoScale));
    const p = this.phase;

    // Mood-based vertical lift & horizontal breadth
    const moodLiftY = (this.smoothValence - 0.5) * 9.0;
    const breadthScale = 0.88 + 0.24 * this.smoothValence;

    // 1. Orbital Drift (wide serene ellipse)
    const dx = Math.sin(p * 0.55) * 42 * breadthScale;
    const dy = Math.sin(p * 0.37) * 14 + moodLiftY;
    const dz = Math.cos(p * 0.55) * 24;

    // 2. Figure-8 Ribbon (sweeping 3D Lissajous curve)
    const rx = Math.sin(p * 0.95) * 58 * breadthScale;
    const ry = Math.sin(p * 1.9) * 23 + Math.cos(p * 0.65) * 5 + moodLiftY;
    const rz = Math.cos(p * 0.95) * 26;

    // 3. Swooping Wave (graceful undulating curtain crests across sky)
    const wx = Math.sin(p * 0.72) * 64 * breadthScale;
    const wy = Math.sin(p * 1.44 + Math.cos(p * 0.36)) * 22 + 4.0 + moodLiftY * 0.6;
    const wz = Math.cos(p * 0.54) * 22;

    // 4. Rising Helix (double-strand corkscrew climbing & looping smoothly)
    const hClimb1 = Math.sin(p * 0.68) * 26 + moodLiftY * 0.5;
    const h1x = Math.cos(p * 1.85) * 24;
    const h1y = hClimb1;
    const h1z = Math.sin(p * 1.85) * 24;

    const hClimb2 = Math.sin(p * 0.68 + Math.PI * 0.5) * 26 + moodLiftY * 0.5;
    const h2x = Math.cos(p * 1.85 + Math.PI) * 24;
    const h2y = hClimb2;
    const h2z = Math.sin(p * 1.85 + Math.PI) * 24;

    // 5. Torus Ring (centered breathing halo ring)
    const tx = Math.sin(p * 0.45) * 12;
    const ty = Math.cos(p * 0.62) * 8 + moodLiftY * 0.4;
    const tz = Math.cos(p * 0.45) * 10;

    // 6. Dual Vortex (tight counter-orbiting twin vortices splitting & merging)
    const splitOsc = 0.55 + 0.45 * Math.sin(p * 0.5);
    const v1x = -28 * splitOsc + Math.cos(p * 1.55) * 17;
    const v1y = Math.sin(p * 1.15) * 13 + moodLiftY * 0.5;
    const v1z = Math.sin(p * 1.55) * 17;

    const v2x = 28 * splitOsc + Math.cos(-p * 1.55 + Math.PI) * 17;
    const v2y = Math.sin(-p * 1.15 + 0.7) * 13 + moodLiftY * 0.5;
    const v2z = Math.sin(-p * 1.55 + Math.PI) * 17;

    // 7. Triple Cluster (braided trefoil of 3 orbiting sub-flocks: 0, 120, 240 deg)
    const tRad = 32 + 8 * Math.sin(p * 0.65);
    const t1x = Math.cos(p * 1.35) * tRad;
    const t1y = Math.sin(p * 2.02) * 16 + moodLiftY * 0.5;
    const t1z = Math.sin(p * 1.35) * 22;

    const t2x = Math.cos(p * 1.35 + (2 * Math.PI) / 3) * tRad;
    const t2y = Math.sin(p * 2.02 + (2 * Math.PI) / 3) * 16 + moodLiftY * 0.5;
    const t2z = Math.sin(p * 1.35 + (2 * Math.PI) / 3) * 22;

    const t3x = Math.cos(p * 1.35 + (4 * Math.PI) / 3) * tRad;
    const t3y = Math.sin(p * 2.02 + (4 * Math.PI) / 3) * 16 + moodLiftY * 0.5;
    const t3z = Math.sin(p * 1.35 + (4 * Math.PI) / 3) * 22;

    const wd = this.driftWeight;
    const wr = this.ribbonWeight;
    const ww = this.waveWeight;
    const wh = this.helixWeight;
    const wt = this.torusWeight;
    const wv = this.vortexSplitWeight;
    const w3 = this.tripleWeight;

    const p1x = wd * dx + wr * rx + ww * wx + wh * h1x + wt * tx + wv * v1x + w3 * t1x;
    const p1y = wd * dy + wr * ry + ww * wy + wh * h1y + wt * ty + wv * v1y + w3 * t1y;
    const p1z = wd * dz + wr * rz + ww * wz + wh * h1z + wt * tz + wv * v1z + w3 * t1z;

    const p2x = wd * dx + wr * rx + ww * wx + wh * h2x + wt * tx + wv * v2x + w3 * t2x;
    const p2y = wd * dy + wr * ry + ww * wy + wh * h2y + wt * ty + wv * v2y + w3 * t2y;
    const p2z = wd * dz + wr * rz + ww * wz + wh * h2z + wt * tz + wv * v2z + w3 * t2z;

    const p3x = wd * dx + wr * rx + ww * wx + wh * h1x + wt * tx + wv * v1x + w3 * t3x;
    const p3y = wd * dy + wr * ry + ww * wy + wh * h1y + wt * ty + wv * v1y + w3 * t3y;
    const p3z = wd * dz + wr * rz + ww * wz + wh * h1z + wt * tz + wv * v1z + w3 * t3z;

    const invDt = h > 1e-5 ? 1 / h : 0;
    const p1 = this.state.primary;
    const p2 = this.state.secondary;
    const p3 = this.state.tertiary;

    if (this.initialized && invDt > 0) {
      p1.vx = (p1x - this.prevP1x) * invDt;
      p1.vy = (p1y - this.prevP1y) * invDt;
      p1.vz = (p1z - this.prevP1z) * invDt;
      p2.vx = (p2x - this.prevP2x) * invDt;
      p2.vy = (p2y - this.prevP2y) * invDt;
      p2.vz = (p2z - this.prevP2z) * invDt;
      p3.vx = (p3x - this.prevP3x) * invDt;
      p3.vy = (p3y - this.prevP3y) * invDt;
      p3.vz = (p3z - this.prevP3z) * invDt;
    } else {
      p1.vx = p1.vy = p1.vz = 0;
      p2.vx = p2.vy = p2.vz = 0;
      p3.vx = p3.vy = p3.vz = 0;
      this.initialized = true;
    }

    p1.x = p1x;
    p1.y = p1y;
    p1.z = p1z;
    p2.x = p2x;
    p2.y = p2y;
    p2.z = p2z;
    p3.x = p3x;
    p3.y = p3y;
    p3.z = p3z;

    this.prevP1x = p1x;
    this.prevP1y = p1y;
    this.prevP1z = p1z;
    this.prevP2x = p2x;
    this.prevP2y = p2y;
    this.prevP2z = p2z;
    this.prevP3x = p3x;
    this.prevP3y = p3y;
    this.prevP3z = p3z;

    this.state.driftWeight = wd;
    this.state.ribbonWeight = wr;
    this.state.waveWeight = ww;
    this.state.helixWeight = wh;
    this.state.torusWeight = wt;
    this.state.vortexSplitWeight = wv;
    this.state.tripleWeight = w3;

    // Pick dominant formation label without allocations
    let maxW = wd;
    let dominant: FormationLabel = 'Orbital Drift';
    if (wr > maxW) { maxW = wr; dominant = 'Figure-8 Ribbon'; }
    if (ww > maxW) { maxW = ww; dominant = 'Swooping Wave'; }
    if (wh > maxW) { maxW = wh; dominant = 'Rising Helix'; }
    if (wt > maxW) { maxW = wt; dominant = 'Torus Ring'; }
    if (wv > maxW) { maxW = wv; dominant = 'Dual Vortex'; }
    if (w3 > maxW) { dominant = 'Triple Cluster'; }
    this.state.dominantFormation = dominant;

    this.state.swirlStrength =
      0.28 * wd + 0.56 * wr + 0.42 * ww + 1.15 * wh + 1.45 * wt + 1.35 * wv + 1.10 * w3;
    this.state.pullStrength = 0.8 + 0.65 * this.smoothEnergy + 0.55 * wv + 0.45 * w3 + 0.4 * wh;
    this.state.orbitRadius =
      26 * wd + 18 * wr + 20 * ww + 12 * wh + (28 + 6 * this.smoothBass) * wt + 11 * wv + 10 * w3;

    return this.state;
  }
}
