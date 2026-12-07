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

export const SPINE_SAMPLES = 32;
// Stride per spine sample: [cx, cy, cz, tx, ty, tz, wx, wy, wz, nx, ny, nz]
export const SPINE_STRIDE = 12;

export interface AttractorState {
  primary: AttractorTarget;
  secondary: AttractorTarget;
  tertiary: AttractorTarget;
  /** Pre-allocated 32-sample folded-sheet ribbon spine for primary flock (SPINE_SAMPLES * SPINE_STRIDE floats) */
  primarySpine: Float32Array;
  /** Pre-allocated 32-sample folded-sheet ribbon spine for secondary sub-flock (dual vortex / double helix / triple) */
  secondarySpine: Float32Array;
  /** Pre-allocated 32-sample folded-sheet ribbon spine for tertiary sub-flock (triple cluster) */
  tertiarySpine: Float32Array;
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
    primarySpine: new Float32Array(SPINE_SAMPLES * SPINE_STRIDE),
    secondarySpine: new Float32Array(SPINE_SAMPLES * SPINE_STRIDE),
    tertiarySpine: new Float32Array(SPINE_SAMPLES * SPINE_STRIDE),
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

    // 2. Dual Vortex: heavy bass drop / intense bass-led chorus (reserved for genuine bass dominance)
    const rawVortex =
      smoothstep(0.56, 0.88, this.smoothBass * 0.72 + this.smoothEnergy * 0.18 + this.smoothArousal * 0.10) *
      (0.35 + 0.65 * bassLead) *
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
      (0.24 + 0.22 * this.smoothEnergy + 0.14 * this.smoothMid + 0.10 * this.smoothArousal + 0.22 * effPulse) *
      Math.max(0.72, Math.min(1.32, tempoScale));
    const p = this.phase;

    // Mood-based vertical lift & horizontal breadth (travels generously across the full 16:9 desktop)
    const moodLiftY = (this.smoothValence - 0.5) * 10.0;
    const breadthScale = 0.94 + 0.14 * this.smoothValence;

    // 1. Orbital Drift (wide serene arc sweeping across the full desktop)
    const dx = Math.sin(p * 0.55) * 70 * breadthScale;
    const dy = Math.sin(p * 0.37) * 27 + moodLiftY;
    const dz = Math.cos(p * 0.55) * 22;

    // 2. Figure-8 Ribbon (sweeping sculptural 3D Lissajous curve reaching toward corners)
    const rx = Math.sin(p * 0.95) * 76 * breadthScale;
    const ry = Math.sin(p * 1.9) * 30 + Math.cos(p * 0.65) * 5 + moodLiftY;
    const rz = Math.cos(p * 0.95) * 22;

    // 3. Swooping Wave (graceful curtain sweeping edge-to-edge)
    const wx = Math.sin(p * 0.72) * 80 * breadthScale;
    const wy = Math.sin(p * 1.44 + Math.cos(p * 0.36)) * 28 + 3.0 + moodLiftY * 0.6;
    const wz = Math.cos(p * 0.54) * 20;

    // 4. Rising Helix (gliding double-strand sweeping across the screen)
    const hDriftX = Math.sin(p * 0.42) * 44 * breadthScale;
    const hClimb1 = Math.sin(p * 0.68) * 29 + moodLiftY * 0.5;
    const h1x = hDriftX + Math.cos(p * 1.85) * 25;
    const h1y = hClimb1;
    const h1z = Math.sin(p * 1.85) * 20;

    const hClimb2 = Math.sin(p * 0.68 + Math.PI * 0.5) * 29 + moodLiftY * 0.5;
    const h2x = hDriftX + Math.cos(p * 1.85 + Math.PI) * 25;
    const h2y = hClimb2;
    const h2z = Math.sin(p * 1.85 + Math.PI) * 20;

    // 5. Torus Ring (roaming breathing halo gliding across the desktop)
    const tx = Math.sin(p * 0.42) * 44 * breadthScale;
    const ty = Math.cos(p * 0.56) * 20 + moodLiftY * 0.4;
    const tz = Math.cos(p * 0.42) * 14;

    // 6. Dual Vortex (cohesive counter-orbiting twin vortices sweeping wide left & right)
    const splitOsc = 0.58 + 0.42 * Math.sin(p * 0.5);
    const v1x = -40 * splitOsc + Math.cos(p * 1.55) * 20;
    const v1y = Math.sin(p * 1.15) * 23 + moodLiftY * 0.5;
    const v1z = Math.sin(p * 1.55) * 18;

    const v2x = 40 * splitOsc + Math.cos(-p * 1.55 + Math.PI) * 20;
    const v2y = Math.sin(-p * 1.15 + 0.7) * 23 + moodLiftY * 0.5;
    const v2z = Math.sin(-p * 1.55 + Math.PI) * 18;

    // 7. Triple Cluster (braided trefoil of 3 cohesive sub-flocks orbiting widely)
    const tRad = 46 + 10 * Math.sin(p * 0.65);
    const t1x = Math.cos(p * 1.35) * tRad;
    const t1y = Math.sin(p * 2.02) * 25 + moodLiftY * 0.5;
    const t1z = Math.sin(p * 1.35) * 20;

    const t2x = Math.cos(p * 1.35 + (2 * Math.PI) / 3) * tRad;
    const t2y = Math.sin(p * 2.02 + (2 * Math.PI) / 3) * 25 + moodLiftY * 0.5;
    const t2z = Math.sin(p * 1.35 + (2 * Math.PI) / 3) * 20;

    const t3x = Math.cos(p * 1.35 + (4 * Math.PI) / 3) * tRad;
    const t3y = Math.sin(p * 2.02 + (4 * Math.PI) / 3) * 25 + moodLiftY * 0.5;
    const t3z = Math.sin(p * 1.35 + (4 * Math.PI) / 3) * 20;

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
      0.22 * wd + 0.42 * wr + 0.34 * ww + 0.85 * wh + 1.10 * wt + 0.95 * wv + 0.80 * w3;
    this.state.pullStrength = 1.0 + 0.55 * this.smoothEnergy + 0.45 * wv + 0.40 * w3 + 0.35 * wh;
    this.state.orbitRadius =
      22 * wd + 16 * wr + 17 * ww + 11 * wh + (24 + 5 * this.smoothBass) * wt + 10 * wv + 9 * w3;

    // Populate zero-allocation 3D folded-sheet ribbon spines: wide graceful sweep across
    // the full desktop while keeping ribbon width cohesive so birds never scatter headlessly.
    const trailSpan =
      1.85 * wd + 1.95 * wr + 2.15 * ww + 1.65 * wh + 1.40 * wt + 1.50 * wv + 1.40 * w3;
    const baseRibbonWidth =
      (12.2 * wd + 11.2 * wr + 13.0 * ww + 8.4 * wh + 7.8 * wt + 7.8 * wv + 6.8 * w3) *
      (0.94 + 0.12 * this.smoothValence);
    const twistRate =
      2.3 * wd + 3.0 * wr + 2.6 * ww + 3.3 * wh + 2.1 * wt + 2.9 * wv + 2.7 * w3;
    const archAmp =
      4.4 * wd + 3.9 * wr + 5.0 * ww + 2.8 * wh + 2.2 * wt + 2.5 * wv + 2.3 * w3;

    this.fillSpine(
      this.state.primarySpine,
      0,
      p,
      trailSpan,
      baseRibbonWidth,
      twistRate,
      archAmp,
      moodLiftY,
      breadthScale,
      wd,
      wr,
      ww,
      wh,
      wt,
      wv,
      w3,
    );
    this.fillSpine(
      this.state.secondarySpine,
      1,
      p,
      trailSpan,
      baseRibbonWidth * 0.9,
      twistRate,
      archAmp * 0.85,
      moodLiftY,
      breadthScale,
      wd,
      wr,
      ww,
      wh,
      wt,
      wv,
      w3,
    );
    this.fillSpine(
      this.state.tertiarySpine,
      2,
      p,
      trailSpan,
      baseRibbonWidth * 0.85,
      twistRate,
      archAmp * 0.8,
      moodLiftY,
      breadthScale,
      wd,
      wr,
      ww,
      wh,
      wt,
      wv,
      w3,
    );

    return this.state;
  }

  private sampleFormationPoint(
    branch: 0 | 1 | 2,
    ps: number,
    moodLiftY: number,
    breadthScale: number,
    wd: number,
    wr: number,
    ww: number,
    wh: number,
    wt: number,
    wv: number,
    w3: number,
    out: Float32Array,
    offset: number,
  ): void {
    // 1. Orbital Drift (wide serene arc sweeping across the full desktop)
    const dx = Math.sin(ps * 0.55) * 70 * breadthScale;
    const dy = Math.sin(ps * 0.37) * 27 + Math.cos(ps * 0.74) * 3.5 + moodLiftY;
    const dz = Math.cos(ps * 0.55) * 22;

    // 2. Figure-8 Ribbon (sweeping sculptural 3D Lissajous veil)
    const rx = Math.sin(ps * 0.95) * 76 * breadthScale;
    const ry = Math.sin(ps * 1.9) * 30 + Math.cos(ps * 0.65) * 5 + moodLiftY;
    const rz = Math.cos(ps * 0.95) * 22;

    // 3. Swooping Wave (graceful curtain sweeping edge-to-edge)
    const wx = Math.sin(ps * 0.72) * 80 * breadthScale;
    const wy = Math.sin(ps * 1.44 + Math.cos(ps * 0.36)) * 28 + 3.0 + moodLiftY * 0.6;
    const wz = Math.cos(ps * 0.54) * 20;

    // 4. Rising Helix
    const hDriftX = Math.sin(ps * 0.42) * 44 * breadthScale;
    const hAngle = branch === 1 ? ps * 1.85 + Math.PI : ps * 1.85;
    const hClimb =
      Math.sin(branch === 1 ? ps * 0.68 + Math.PI * 0.5 : ps * 0.68) * 29 + moodLiftY * 0.5;
    const hx = hDriftX + Math.cos(hAngle) * 25;
    const hy = hClimb;
    const hz = Math.sin(hAngle) * 20;

    // 5. Torus Ring
    const tx = Math.sin(ps * 0.42) * 44 * breadthScale;
    const ty = Math.cos(ps * 0.56) * 20 + moodLiftY * 0.4;
    const tz = Math.cos(ps * 0.42) * 14;

    // 6. Dual Vortex
    const splitOsc = 0.58 + 0.42 * Math.sin(ps * 0.5);
    let vx: number;
    let vy: number;
    let vz: number;
    if (branch === 1) {
      vx = 40 * splitOsc + Math.cos(-ps * 1.55 + Math.PI) * 20;
      vy = Math.sin(-ps * 1.15 + 0.7) * 23 + moodLiftY * 0.5;
      vz = Math.sin(-ps * 1.55 + Math.PI) * 18;
    } else {
      vx = -40 * splitOsc + Math.cos(ps * 1.55) * 20;
      vy = Math.sin(ps * 1.15) * 23 + moodLiftY * 0.5;
      vz = Math.sin(ps * 1.55) * 18;
    }

    // 7. Triple Cluster
    const tRad = 46 + 10 * Math.sin(ps * 0.65);
    const tOff = branch === 1 ? (2 * Math.PI) / 3 : branch === 2 ? (4 * Math.PI) / 3 : 0;
    const t3x = Math.cos(ps * 1.35 + tOff) * tRad;
    const t3y = Math.sin(ps * 2.02 + tOff) * 25 + moodLiftY * 0.5;
    const t3z = Math.sin(ps * 1.35 + tOff) * 20;

    out[offset] = wd * dx + wr * rx + ww * wx + wh * hx + wt * tx + wv * vx + w3 * t3x;
    out[offset + 1] = wd * dy + wr * ry + ww * wy + wh * hy + wt * ty + wv * vy + w3 * t3y;
    out[offset + 2] = wd * dz + wr * rz + ww * wz + wh * hz + wt * tz + wv * vz + w3 * t3z;
  }

  private fillSpine(
    spine: Float32Array,
    branch: 0 | 1 | 2,
    p: number,
    trailSpan: number,
    baseWidth: number,
    twistRate: number,
    archAmp: number,
    moodLiftY: number,
    breadthScale: number,
    wd: number,
    wr: number,
    ww: number,
    wh: number,
    wt: number,
    wv: number,
    w3: number,
  ): void {
    const invLast = 1 / (SPINE_SAMPLES - 1);
    const eps = 0.04;

    // First pass: sample spine center positions along [p - trailSpan, p]
    for (let k = 0; k < SPINE_SAMPLES; k++) {
      const u = k * invLast; // 0 = leading edge, 1 = trailing edge
      const ps = p - u * trailSpan;
      this.sampleFormationPoint(
        branch,
        ps,
        moodLiftY,
        breadthScale,
        wd,
        wr,
        ww,
        wh,
        wt,
        wv,
        w3,
        spine,
        k * SPINE_STRIDE,
      );
    }

    // Second pass: compute smooth tangent T, twisting ribbon width vector W, and arched normal N
    for (let k = 0; k < SPINE_SAMPLES; k++) {
      const base = k * SPINE_STRIDE;
      const u = k * invLast;

      let tx: number;
      let ty: number;
      let tz: number;
      if (k === 0) {
        const next = SPINE_STRIDE;
        tx = spine[base] - spine[next];
        ty = spine[base + 1] - spine[next + 1];
        tz = spine[base + 2] - spine[next + 2];
      } else if (k === SPINE_SAMPLES - 1) {
        const prev = (k - 1) * SPINE_STRIDE;
        tx = spine[prev] - spine[base];
        ty = spine[prev + 1] - spine[base + 1];
        tz = spine[prev + 2] - spine[base + 2];
      } else {
        const prev = (k - 1) * SPINE_STRIDE;
        const next = (k + 1) * SPINE_STRIDE;
        tx = spine[prev] - spine[next];
        ty = spine[prev + 1] - spine[next + 1];
        tz = spine[prev + 2] - spine[next + 2];
      }

      const tLen = Math.sqrt(tx * tx + ty * ty + tz * tz);
      if (tLen > eps) {
        const invT = 1 / tLen;
        tx *= invT;
        ty *= invT;
        tz *= invT;
      } else {
        tx = 1;
        ty = 0;
        tz = 0;
      }

      // Build stable orthonormal frame (B0, N0) around tangent T
      let refX = 0;
      let refY = 1;
      let refZ = 0;
      if (Math.abs(ty) > 0.94) {
        refX = 0;
        refY = 0;
        refZ = 1;
      }
      // B0 = normalize(cross(ref, T))
      let bx0 = refY * tz - refZ * ty;
      let by0 = refZ * tx - refX * tz;
      let bz0 = refX * ty - refY * tx;
      const bLen = Math.sqrt(bx0 * bx0 + by0 * by0 + bz0 * bz0) || 1;
      bx0 /= bLen;
      by0 /= bLen;
      bz0 /= bLen;

      // N0 = cross(T, B0)
      const nx0 = ty * bz0 - tz * by0;
      const ny0 = tz * bx0 - tx * bz0;
      const nz0 = tx * by0 - ty * bx0;

      // Twist angle along ribbon creates dramatic edge-on dark ridges & broadside translucent veils
      const twist =
        u * twistRate + p * 0.42 + Math.sin(u * Math.PI * 2.0 + p * 0.65 + branch * 2.1) * 0.85;
      const ct = Math.cos(twist);
      const st = Math.sin(twist);

      // Organic silhouette taper: fuller leading body + graceful trailing mist
      const env = Math.pow(Math.max(0.0, Math.sin(u * Math.PI)), 0.52);
      const swell = 0.78 + 0.34 * Math.sin(u * Math.PI * 3.0 - p * 0.8);
      const width = baseWidth * (0.14 + 0.86 * env) * swell;
      const arch = archAmp * (0.25 + 0.75 * env);

      const wx = (bx0 * ct + nx0 * st) * width;
      const wy = (by0 * ct + ny0 * st) * width;
      const wz = (bz0 * ct + nz0 * st) * width;

      const nx = (nx0 * ct - bx0 * st) * arch;
      const ny = (ny0 * ct - by0 * st) * arch;
      const nz = (nz0 * ct - bz0 * st) * arch;

      spine[base + 3] = tx;
      spine[base + 4] = ty;
      spine[base + 5] = tz;
      spine[base + 6] = wx;
      spine[base + 7] = wy;
      spine[base + 8] = wz;
      spine[base + 9] = nx;
      spine[base + 10] = ny;
      spine[base + 11] = nz;
    }
  }
}
