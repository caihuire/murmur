import type { AudioFrame } from '../../shared/types.ts';
import { SpatialHash3D } from './spatialHash.ts';
import {
  STAGE_CENTER_OFFSET_Y,
  WATER_LIFT_ZONE,
  WATER_MIN_CLEARANCE,
  Y_WATER,
} from '../render/stage/stageConstants.ts';
import {
  AttractorSystem,
  SPINE_SAMPLES,
  SPINE_STRIDE,
  type FormationLabel,
} from './attractors.ts';
export type { FormationLabel };

// Pure TypeScript 3D Murmuration Boids simulation engine.
// Zero Three.js or DOM dependencies; zero per-frame heap allocations.

const TWO_PI = Math.PI * 2;
const BOUND_X = 104.0;
const BOUND_Y = 54.0;
const BOUND_Z = 50.0;
const HARD_BOUND_X = 125.0;
const HARD_BOUND_Y = 72.0;
const HARD_BOUND_Z = 78.0;

const MIN_SPEED = 7.5;
const MAX_SPEED = 26.0;
const MAX_BANK = 1.18;

const MAX_NEIGHBOR_CANDIDATES = 18;
const DENSE_NEIGHBOR_CANDIDATES = 12;
const TOPOLOGICAL_K = 6;

// StarDisplay + Inertial Spin Model (ISM) constants:
// ~254 deg front/lateral vision cone (cos(127 deg) ~= -0.60); ignores birds directly behind
const FOV_COS = -0.6;
const FOV_COS_SQ = FOV_COS * FOV_COS;
// Slightly underdamped spin oscillator (J/chi vs eta/chi) for crisp, undamped turn waves
const SPIN_INERTIA_GAIN = 9.5;
const SPIN_DAMPING = 4.2;
const MAX_SPIN = 5.2; // rad/s aerodynamic turn-rate ceiling

function clampFinite(v: number, min: number, max: number, fallback = 0): number {
  return !Number.isFinite(v) ? fallback : v <= min ? min : v >= max ? max : v;
}

export type MoodLabel =
  | 'Silent'
  | 'Melancholic'
  | 'Calm'
  | 'Serene'
  | 'Moody'
  | 'Flowing'
  | 'Uplifting'
  | 'Intense'
  | 'Energetic'
  | 'Euphoric';

export interface FlockDiagnostics {
  moodLabel: MoodLabel;
  formation: FormationLabel;
  arousal: number;
  valence: number;
  bpm: number;
  bpmConfidence: number;
  activeCount: number;
  targetCount: number;
  maxCap: number;
  dynamicFlockSize: boolean;
  cruiseSpeed: number;
  cohesion: number;
  alignment: number;
  turbulence: number;
  flapFreq: number;
}

export function classifyMood(arousal: number, valence: number, isSilent: boolean): MoodLabel {
  if (isSilent) return 'Silent';
  const a = clampFinite(arousal, 0, 1, 0);
  const v = clampFinite(valence, 0, 1, 0.5);
  if (a < 0.30) {
    if (v < 0.44) return 'Melancholic';
    if (v > 0.62) return 'Serene';
    return 'Calm';
  }
  if (a < 0.64) {
    if (v < 0.42) return 'Moody';
    if (v > 0.62) return 'Uplifting';
    return 'Flowing';
  }
  if (v < 0.42) return 'Intense';
  if (v > 0.62) return 'Euphoric';
  return 'Energetic';
}

export function classifyFormation(
  driftWeight: number,
  ribbonWeight: number,
  vortexSplitWeight: number,
): FormationLabel {
  if (vortexSplitWeight >= ribbonWeight && vortexSplitWeight >= driftWeight) {
    return 'Dual Vortex';
  }
  if (ribbonWeight >= driftWeight) {
    return 'Figure-8 Ribbon';
  }
  return 'Orbital Drift';
}

export class FlockSimulation {
  public readonly maxBirds: number;
  public maxCap: number;
  public count: number;
  public targetCount: number;
  public visibilityAlpha = 1.0;

  public readonly diagnostics: FlockDiagnostics = {
    moodLabel: 'Silent',
    formation: 'Orbital Drift',
    arousal: 0,
    valence: 0.5,
    bpm: 0,
    bpmConfidence: 0,
    activeCount: 1500,
    targetCount: 1500,
    maxCap: 1500,
    dynamicFlockSize: false,
    cruiseSpeed: 16.5,
    cohesion: 0.55,
    alignment: 1.2,
    turbulence: 1.6,
    flapFreq: 7.5,
  };

  // Structure-of-Arrays typed buffers consumed by the GPU renderer
  public readonly pos: Float32Array;
  public readonly vel: Float32Array;
  public readonly bank: Float32Array;
  public readonly flapPhase: Float32Array;
  public readonly glideBlend: Float32Array;
  public readonly birdAlpha: Float32Array;
  public readonly bandIndex: Float32Array;
  public readonly seed: Float32Array;

  // Internal pre-allocated simulation state
  private readonly hash: SpatialHash3D;
  private readonly attractors: AttractorSystem;
  private readonly neighborIds: Int32Array;
  private readonly spin: Float32Array;
  private readonly waveImpulse: Float32Array;
  private readonly waveDelay: Float32Array;
  private readonly waveDir: Float32Array;
  private readonly ribbonU: Float32Array;
  private readonly ribbonV: Float32Array;
  private readonly ribbonThick: Float32Array;

  private simTime = 0;
  private beatCooldown = 0;
  private waveSign = 1;
  private smoothedTargetCount: number;

  // Hybrid cursor interaction state (slow sweep -> swirl, fast sweep -> falcon scatter)
  private cursorActive = false;
  private cursorInitialized = false;
  private cursorX = 0;
  private cursorY = 0;
  private prevCursorX = 0;
  private prevCursorY = 0;
  private cursorVx = 0;
  private cursorVy = 0;
  private cursorSpeed = 0;
  private cursorActivity = 0;

  constructor(maxBirds = 12000) {
    this.maxBirds = Math.max(1, Math.floor(maxBirds));
    this.maxCap = Math.min(6000, this.maxBirds);
    this.count = this.maxCap;
    this.targetCount = this.maxCap;
    this.smoothedTargetCount = this.maxCap;

    this.pos = new Float32Array(this.maxBirds * 3);
    this.vel = new Float32Array(this.maxBirds * 3);
    this.bank = new Float32Array(this.maxBirds);
    this.flapPhase = new Float32Array(this.maxBirds);
    this.glideBlend = new Float32Array(this.maxBirds);
    this.birdAlpha = new Float32Array(this.maxBirds);
    this.bandIndex = new Float32Array(this.maxBirds);
    this.seed = new Float32Array(this.maxBirds);

    this.hash = new SpatialHash3D(this.maxBirds, 2.8, 65536);
    this.attractors = new AttractorSystem();
    this.neighborIds = new Int32Array(TOPOLOGICAL_K);
    this.spin = new Float32Array(this.maxBirds * 3);
    this.waveImpulse = new Float32Array(this.maxBirds);
    this.waveDelay = new Float32Array(this.maxBirds);
    this.waveDir = new Float32Array(this.maxBirds);
    this.ribbonU = new Float32Array(this.maxBirds);
    this.ribbonV = new Float32Array(this.maxBirds);
    this.ribbonThick = new Float32Array(this.maxBirds);

    // Deterministic LCG PRNG so initial flock layout and tests are reproducible
    let rng = 0x5f3759df;
    const nextRand = (): number => {
      rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
      return rng / 4294967296;
    };

    for (let i = 0; i < this.maxBirds; i++) {
      const u = nextRand() * 2 - 1;
      const theta = nextRand() * TWO_PI;
      const r = 8 + Math.cbrt(nextRand()) * 28;
      const sinPhi = Math.sqrt(Math.max(0, 1 - u * u));

      const x = r * sinPhi * Math.cos(theta) * 1.4;
      const y = r * u * 0.7;
      const z = r * sinPhi * Math.sin(theta);

      const i3 = i * 3;
      this.pos[i3] = x;
      this.pos[i3 + 1] = y;
      this.pos[i3 + 2] = z;

      // Gentle tangential initial velocity
      const speed = 15 + nextRand() * 4;
      const tx = -Math.sin(theta);
      const tz = Math.cos(theta);
      const ty = (nextRand() - 0.5) * 0.25;
      const invLen = speed / Math.sqrt(tx * tx + ty * ty + tz * tz);
      this.vel[i3] = tx * invLen;
      this.vel[i3 + 1] = ty * invLen;
      this.vel[i3 + 2] = tz * invLen;

      this.bank[i] = 0;
      this.flapPhase[i] = nextRand() * TWO_PI;
      this.glideBlend[i] = 0.2;
      this.birdAlpha[i] = i < this.count ? 1.0 : 0.0;
      this.bandIndex[i] = i % 3;
      this.seed[i] = nextRand();

      // Persistent folded-sheet coordinates:
      // u along spine (slight bias toward leading/mid body for organic silhouette),
      // v across ribbon width (-1..1), thick normal offset (-1..1).
      this.ribbonU[i] = Math.pow(nextRand(), 0.88);
      const rv = nextRand() * 2 - 1;
      this.ribbonV[i] = Math.sign(rv) * Math.pow(Math.abs(rv), 0.86);
      this.ribbonThick[i] = (nextRand() + nextRand() - 1.0);
    }
  }

  public setCursor(worldX: number, worldY: number, active: boolean): void {
    if (!active || !Number.isFinite(worldX) || !Number.isFinite(worldY)) {
      this.cursorActive = false;
      this.cursorInitialized = false;
      return;
    }
    this.cursorX = clampFinite(worldX, -HARD_BOUND_X, HARD_BOUND_X, 0);
    this.cursorY = clampFinite(worldY, -HARD_BOUND_Y, HARD_BOUND_Y, 0);
    if (!this.cursorInitialized) {
      this.prevCursorX = this.cursorX;
      this.prevCursorY = this.cursorY;
      this.cursorInitialized = true;
    }
    this.cursorActive = true;
  }

  public setCount(n: number, dynamicFlockSize = false): void {
    if (!Number.isFinite(n)) return;
    const clamped = Math.min(this.maxBirds, Math.max(1, Math.round(n)));
    const prevCount = this.count;
    this.maxCap = clamped;

    if (dynamicFlockSize) {
      // Never flash inactive birds up to maxCap when another setting changes;
      // only clamp active/target counts down if the user lowered the cap below current count.
      if (this.count > clamped) {
        this.count = clamped;
      }
      if (this.targetCount > clamped) {
        this.targetCount = clamped;
      }
      if (this.smoothedTargetCount > clamped) {
        this.smoothedTargetCount = clamped;
      }
      return;
    }

    this.targetCount = clamped;
    this.smoothedTargetCount = clamped;
    if (clamped > prevCount) {
      for (let i = prevCount; i < clamped; i++) {
        this.birdAlpha[i] = 1.0;
      }
    }
    this.count = clamped;
  }

  private respawnBirdAtEdge(
    i: number,
    targetX: number,
    targetY: number,
    targetZ: number,
    stageMode = false,
  ): void {
    const i3 = i * 3;
    const s = this.seed[i];
    const angle = s * TWO_PI + this.simTime * 0.37;
    const sideX = Math.cos(angle) * (BOUND_X * 0.92);
    let sideY = (Math.sin(s * 17.3 + this.simTime * 0.23) * 0.65 + 0.1) * (BOUND_Y * 0.82);
    if (stageMode) {
      sideY = Math.max(Y_WATER + WATER_MIN_CLEARANCE + 2.0, sideY + STAGE_CENTER_OFFSET_Y);
    }
    const sideZ = Math.sin(angle) * (BOUND_Z * 0.85);
    this.pos[i3] = sideX;
    this.pos[i3 + 1] = sideY;
    this.pos[i3 + 2] = sideZ;

    const dx = targetX - sideX;
    const dy = targetY - sideY;
    const dz = targetZ - sideZ;
    const len = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1.0;
    const speed = 18.0 + s * 6.0;
    this.vel[i3] = (dx / len) * speed;
    this.vel[i3 + 1] = (dy / len) * speed;
    this.vel[i3 + 2] = (dz / len) * speed;
    this.spin[i3] = 0;
    this.spin[i3 + 1] = 0;
    this.spin[i3 + 2] = 0;
    this.bank[i] = 0;
  }

  public step(
    dt: number,
    audio: AudioFrame,
    sensitivity: number,
    silenceBehavior: 'fade' | 'glide',
    dynamicFlockSize = false,
    stageMode = false,
  ): void {
    if (!Number.isFinite(dt) || dt <= 0) return;
    const h = Math.min(dt, 0.05);
    const sens = Number.isFinite(sensitivity) ? Math.min(Math.max(sensitivity, 0.3), 2.5) : 1.0;

    // Stage framing: lower vertical center and a soft water-floor cushion (no-op in Overlay).
    const stageOffsetY = stageMode ? STAGE_CENTER_OFFSET_Y : 0.0;
    const waterFloorY = Y_WATER + WATER_MIN_CLEARANCE;
    const waterLiftStartY = waterFloorY + WATER_LIFT_ZONE;

    this.simTime += h;
    if (this.beatCooldown > 0) {
      this.beatCooldown = Math.max(0, this.beatCooldown - h);
    }

    // Visibility fade-out (~1.8-2.0s) & swoop-in recovery (~0.8s)
    if (audio.isSilent && silenceBehavior === 'fade') {
      this.visibilityAlpha = Math.max(0.0, this.visibilityAlpha - h * 0.56);
    } else {
      this.visibilityAlpha = Math.min(1.0, this.visibilityAlpha + h * 1.25);
    }

    const att = this.attractors.update(h, audio, sens);

    const effBass = audio.isSilent ? 0 : clampFinite(clampFinite(audio.bass, 0, 1, 0) * sens, 0, 1.5, 0);
    const effMid = audio.isSilent ? 0 : clampFinite(clampFinite(audio.mid, 0, 1, 0) * sens, 0, 1.5, 0);
    const effHigh = audio.isSilent ? 0 : clampFinite(clampFinite(audio.high, 0, 1, 0) * sens, 0, 1.5, 0);
    const effEnergy = audio.isSilent ? 0 : clampFinite(clampFinite(audio.energy, 0, 1, 0) * sens, 0, 1.5, 0);
    const effBeat = audio.isSilent ? 0 : clampFinite(audio.beat, 0, 1, 0);
    const effArousal = audio.isSilent
      ? 0
      : clampFinite(
          clampFinite(audio.arousal !== undefined ? audio.arousal : audio.energy, 0, 1, 0) *
            (0.65 + 0.35 * sens),
          0,
          1.0,
          0,
        );
    const effValence = audio.isSilent
      ? 0.5
      : clampFinite(audio.valence !== undefined ? audio.valence : 0.5, 0, 1, 0.5);

    // Mood-reactive dynamic flock sizing (smoothly scales between 28% floor and maxCap)
    const birdAlpha = this.birdAlpha;
    const cap = this.maxCap;
    if (dynamicFlockSize) {
      const minFlock = Math.min(cap, Math.max(120, Math.round(cap * 0.28)));
      const moodFactor = clampFinite(
        effArousal * 0.72 + effValence * 0.16 + Math.min(1.0, effEnergy) * 0.12,
        0,
        1,
        0,
      );
      const desired = minFlock + (cap - minFlock) * moodFactor;
      const countTau = desired > this.smoothedTargetCount ? 1.6 : 2.8;
      const countAlpha = 1 - Math.exp(-h / countTau);
      this.smoothedTargetCount += (desired - this.smoothedTargetCount) * countAlpha;
      const target = Math.min(cap, Math.max(minFlock, Math.round(this.smoothedTargetCount)));
      this.targetCount = target;

      if (target > this.count) {
        for (let i = this.count; i < target; i++) {
          if (birdAlpha[i] <= 0.002) {
            this.respawnBirdAtEdge(i, att.primary.x, att.primary.y, att.primary.z, stageMode);
          }
        }
        this.count = target;
      }

      const fadeInStep = h * 0.72;
      const fadeOutStep = h * 0.56;
      for (let i = 0; i < this.count; i++) {
        if (i < target) {
          if (birdAlpha[i] < 1.0) {
            birdAlpha[i] = Math.min(1.0, birdAlpha[i] + fadeInStep);
          }
        } else {
          birdAlpha[i] = Math.max(0.0, birdAlpha[i] - fadeOutStep);
        }
      }

      while (this.count > target && birdAlpha[this.count - 1] <= 0.002) {
        this.count -= 1;
      }
    } else {
      this.targetCount = cap;
      this.smoothedTargetCount = cap;
      if (this.count !== cap) {
        this.count = cap;
      }
      const restoreStep = h * 1.4;
      for (let i = 0; i < cap; i++) {
        if (birdAlpha[i] < 1.0) {
          birdAlpha[i] = Math.min(1.0, birdAlpha[i] + restoreStep);
        }
      }
    }

    const n = this.count;
    const pos = this.pos;
    const vel = this.vel;
    const bank = this.bank;
    const flapPhase = this.flapPhase;
    const glideBlend = this.glideBlend;
    const seed = this.seed;
    const waveImpulse = this.waveImpulse;
    const waveDelay = this.waveDelay;
    const waveDir = this.waveDir;
    const spin = this.spin;
    const neighborIds = this.neighborIds;

    // 1. Rebuild spatial hash (O(N), zero allocations)
    const hash = this.hash;
    hash.clear();
    for (let i = 0; i < n; i++) {
      const i3 = i * 3;
      hash.insert(i, pos[i3], pos[i3 + 1], pos[i3 + 2]);
    }

    // 2. Propagating beat-wave turn impulse starting at the flock's leading front on beat > 0.7
    if (effBeat > 0.7 && this.beatCooldown <= 0) {
      this.beatCooldown = 0.25;
      this.waveSign = -this.waveSign;

      let cx = 0;
      let cy = 0;
      let cz = 0;
      let hvx = 0;
      let hvy = 0;
      let hvz = 0;
      for (let i = 0; i < n; i++) {
        const i3 = i * 3;
        cx += pos[i3];
        cy += pos[i3 + 1];
        cz += pos[i3 + 2];
        hvx += vel[i3];
        hvy += vel[i3 + 1];
        hvz += vel[i3 + 2];
      }
      const invN = 1 / n;
      cx *= invN;
      cy *= invN;
      cz *= invN;

      const hLen = Math.sqrt(hvx * hvx + hvy * hvy + hvz * hvz);
      if (hLen > 1e-4) {
        hvx /= hLen;
        hvy /= hLen;
        hvz /= hLen;
      } else {
        hvx = 1;
        hvy = 0;
        hvz = 0;
      }

      let maxProj = -1e9;
      for (let i = 0; i < n; i++) {
        const i3 = i * 3;
        const proj = (pos[i3] - cx) * hvx + (pos[i3 + 1] - cy) * hvy + (pos[i3 + 2] - cz) * hvz;
        if (proj > maxProj) maxProj = proj;
      }

      const waveSign = this.waveSign;
      const strength = 0.7 + 0.3 * effBeat;
      for (let i = 0; i < n; i++) {
        const i3 = i * 3;
        const proj = (pos[i3] - cx) * hvx + (pos[i3 + 1] - cy) * hvy + (pos[i3 + 2] - cz) * hvz;
        const distFromFront = Math.max(0, maxProj - proj);
        waveDelay[i] = distFromFront * 0.0055;
        waveImpulse[i] = strength;
        waveDir[i] = waveSign;
      }
    }

    // 3. Audio-, groove-pulse-, BPM-, and mood-modulated flight parameters
    const effBpmConf = audio.isSilent
      ? 0
      : clampFinite(audio.bpmConfidence ?? 0, 0, 1, 0);
    const effBpm =
      !audio.isSilent && effBpmConf > 0.25
        ? clampFinite(audio.bpm ?? 0, 0, 200, 0)
        : 0;
    const tempoNorm =
      effBpm > 40 ? clampFinite((effBpm - 105) / 55, -0.75, 1.0, 0) * effBpmConf : 0;
    const effPulse = audio.isSilent
      ? 0
      : clampFinite(
          (audio.pulse !== undefined ? clampFinite(audio.pulse, 0, 1, 0) : effBeat * 0.7) *
            (0.65 + 0.35 * sens),
          0,
          1.2,
          0,
        );
    const grooveSpeedSurge = effPulse * 3.2 + effBeat * 2.4;

    const sepWeight = 1.15 + 0.15 * effBass;
    const alignWeight = 2.5 + 1.25 * effMid;
    const cohWeight = 1.35 + 1.15 * effBass + 0.55 * effEnergy;
    const moodSpeedDelta = (effArousal - 0.35) * 2.4 + (effValence - 0.5) * 1.4;
    const cruiseSpeed =
      audio.isSilent && silenceBehavior === 'glide'
        ? 10.5
        : Math.min(
            MAX_SPEED,
            Math.max(
              9.5,
              11.2 + 4.4 * effMid + 2.4 * effEnergy + moodSpeedDelta + tempoNorm * 5.2 + grooveSpeedSurge,
            ),
          );

    const turbAmp = 0.85 + 2.1 * effHigh + 1.1 * effEnergy;
    const baseFlapFreq =
      audio.isSilent && silenceBehavior === 'glide'
        ? 5.8
        : 7.5 + 7.5 * effHigh + 3.2 * effEnergy + 1.8 * effArousal + tempoNorm * 2.0 + effPulse * 3.2;
    const moodGlideBias = (1.0 - effArousal) * 0.18 + (0.5 - effValence) * 0.14;

    // Update zero-allocation live diagnostics snapshot for optional on-screen HUD
    const diag = this.diagnostics;
    diag.moodLabel = classifyMood(effArousal, effValence, audio.isSilent);
    diag.formation = att.dominantFormation;
    diag.arousal = effArousal;
    diag.valence = effValence;
    diag.bpm = effBpm;
    diag.bpmConfidence = effBpmConf;
    diag.activeCount = this.count;
    diag.targetCount = this.targetCount;
    diag.maxCap = cap;
    diag.dynamicFlockSize = dynamicFlockSize;
    diag.cruiseSpeed = cruiseSpeed;
    diag.cohesion = cohWeight;
    diag.alignment = alignWeight;
    diag.turbulence = turbAmp;
    diag.flapFreq = baseFlapFreq;

    const p1 = att.primary;
    const p2 = att.secondary;
    const p3 = att.tertiary;
    const spine1 = att.primarySpine;
    const spine2 = att.secondarySpine;
    const spine3 = att.tertiarySpine;
    const tripleActive = att.tripleWeight > 0.34;
    const dualWeight = Math.max(att.vortexSplitWeight, att.helixWeight);
    const dualActive = !tripleActive && (att.vortexSplitWeight > 0.36 || att.helixWeight > 0.38);
    // Smoothly transition secondary branch swirl from co-rotating (+1) to counter-orbiting (-1)
    const dualSwirlSign = 1.0 - 2.0 * clampFinite((dualWeight - 0.36) / 0.24, 0.0, 1.0, 0.0);
    const torusWeight = att.torusWeight;
    const pullStrength = att.pullStrength;
    const swirlStrength = att.swirlStrength;
    const orbitRadius = att.orbitRadius;
    const simTime = this.simTime;
    const ribbonU = this.ribbonU;
    const ribbonV = this.ribbonV;
    const ribbonThick = this.ribbonThick;

    const bankDamp = 1 - Math.exp(-8.5 * h);
    const glideDamp = 1 - Math.exp(-4.5 * h);
    const waveDecay = Math.exp(-6.0 * h);
    const speedRelax = 1 - Math.exp(-3.5 * h);
    const spinDecay = Math.exp(-SPIN_DAMPING * h);
    const spinGain = SPIN_INERTIA_GAIN * (alignWeight / 2.5);

    // Tighter personal space so high-density flocks pack into ink-dark folded ridges
    const sepRadiusSq = 2.25; // 1.5^2
    const maxCandidates = n > 6000 ? DENSE_NEIGHBOR_CANDIDATES : MAX_NEIGHBOR_CANDIDATES;
    const spineMaxIdx = SPINE_SAMPLES - 1;
    const sheetThickness = 0.95 + 0.45 * effHigh;
    // Slightly looser spring pull so emergent StarDisplay/ISM waves ripple cleanly across all 7 formations
    const sheetPullGain = (0.48 + 0.20 * pullStrength) * (1.0 - torusWeight * 0.72);
    const flowGain = 0.36 + 0.14 * effEnergy;

    // Hybrid cursor dynamics: slow movement creates a gentle swirling eddy;
    // fast sweeps part the flock like a diving peregrine falcon; idle cursor fades out cleanly.
    const cVelAlpha = 1 - Math.exp(-14.0 * h);
    const cSpdAlpha = 1 - Math.exp(-8.5 * h);
    if (this.cursorActive) {
      const cdx = this.cursorX - this.prevCursorX;
      const cdy = this.cursorY - this.prevCursorY;
      this.prevCursorX = this.cursorX;
      this.prevCursorY = this.cursorY;
      const movedDist = Math.hypot(cdx, cdy);
      const instVx = cdx / h;
      const instVy = cdy / h;
      this.cursorVx += (instVx - this.cursorVx) * cVelAlpha;
      this.cursorVy += (instVy - this.cursorVy) * cVelAlpha;
      const instSpeed = Math.hypot(this.cursorVx, this.cursorVy);
      this.cursorSpeed += (instSpeed - this.cursorSpeed) * cSpdAlpha;
      if (movedDist > 0.03) {
        this.cursorActivity = Math.min(1.0, this.cursorActivity + h * 7.0);
      } else {
        this.cursorActivity = Math.max(0.0, this.cursorActivity - h * 0.62);
      }
    } else {
      this.cursorVx *= Math.exp(-10.0 * h);
      this.cursorVy *= Math.exp(-10.0 * h);
      this.cursorSpeed *= Math.exp(-8.0 * h);
      this.cursorActivity = Math.max(0.0, this.cursorActivity - h * 1.8);
    }

    const curAct = this.cursorActivity;
    const curX = this.cursorX;
    const curY = this.cursorY;
    const curVx = this.cursorVx;
    const curVy = this.cursorVy;
    // Smoothstep(30, 82, cursorSpeed): 0 = slow conductor swirl, 1 = fast falcon scatter
    const fT = clampFinite((this.cursorSpeed - 30.0) / 52.0, 0.0, 1.0, 0.0);
    const falconBlend = fT * fT * (3.0 - 2.0 * fT);
    const swirlBlend = 1.0 - falconBlend;
    const curRadius = 32.0;
    const curRadiusSq = curRadius * curRadius;

    // 4. Per-bird StarDisplay (topological k=6 + blind-spot FOV) + Inertial Spin turning + 7-formation attractor
    for (let i = 0; i < n; i++) {
      const i3 = i * 3;
      const x = pos[i3];
      const y = pos[i3 + 1];
      const z = pos[i3 + 2];
      const vx = vel[i3];
      const vy = vel[i3 + 1];
      const vz = vel[i3 + 2];

      const curSpeedSq = vx * vx + vy * vy + vz * vz;
      const curSpeed = curSpeedSq > 1e-8 ? Math.sqrt(curSpeedSq) : cruiseSpeed;
      const invCurSpeed = 1.0 / curSpeed;
      const vhx = vx * invCurSpeed;
      const vhy = vy * invCurSpeed;
      const vhz = vz * invCurSpeed;

      const nCount = hash.queryApproximateNearest(
        x,
        y,
        z,
        i,
        maxCandidates,
        TOPOLOGICAL_K,
        neighborIds,
      );

      let sepX = 0;
      let sepY = 0;
      let sepZ = 0;
      let aliX = 0;
      let aliY = 0;
      let aliZ = 0;
      let cohX = 0;
      let cohY = 0;
      let cohZ = 0;
      let torqX = 0;
      let torqY = 0;
      let torqZ = 0;
      let visCount = 0;

      if (nCount > 0) {
        for (let j = 0; j < nCount; j++) {
          const nid = neighborIds[j];
          const n3 = nid * 3;
          const dx = x - pos[n3];
          const dy = y - pos[n3 + 1];
          const dz = z - pos[n3 + 2];
          const d2 = dx * dx + dy * dy + dz * dz;

          // Short-range metric separation applies in all directions (collision avoidance)
          if (d2 < sepRadiusSq && d2 > 1e-5) {
            const invD2 = 1.0 / Math.max(d2, 0.22);
            sepX += dx * invD2;
            sepY += dy * invD2;
            sepZ += dz * invD2;
          }

          // StarDisplay blind-spot FOV filter for alignment & cohesion (zero-sqrt check):
          // Vector to neighbor is (-dx, -dy, -dz); visible if in front hemisphere or cos(angle) > FOV_COS
          const dotToN = -(dx * vhx + dy * vhy + dz * vhz);
          if (dotToN >= 0 || dotToN * dotToN < FOV_COS_SQ * d2) {
            aliX += vel[n3];
            aliY += vel[n3 + 1];
            aliZ += vel[n3 + 2];

            cohX += pos[n3];
            cohY += pos[n3 + 1];
            cohZ += pos[n3 + 2];
            visCount++;
          }
        }

        if (visCount > 0) {
          const invVis = 1.0 / visCount;
          const avgVx = aliX * invVis;
          const avgVy = aliY * invVis;
          const avgVz = aliZ * invVis;

          // Inertial Spin social alignment torque: v_hat x avg_u_hat
          const avgVLenSq = avgVx * avgVx + avgVy * avgVy + avgVz * avgVz;
          if (avgVLenSq > 1e-6) {
            const invAvgV = 1.0 / Math.sqrt(avgVLenSq);
            const uhx = avgVx * invAvgV;
            const uhy = avgVy * invAvgV;
            const uhz = avgVz * invAvgV;
            torqX = vhy * uhz - vhz * uhy;
            torqY = vhz * uhx - vhx * uhz;
            torqZ = vhx * uhy - vhy * uhx;
          }

          aliX = avgVx - vx;
          aliY = avgVy - vy;
          aliZ = avgVz - vz;

          cohX = cohX * invVis - x;
          cohY = cohY * invVis - y;
          cohZ = cohZ * invVis - z;
        }
      }

      // Select branch spine (single folded veil, dual vortex/double-helix, or triple cluster)
      let target = p1;
      let spine = spine1;
      let swirlSign = 1.0;
      if (tripleActive) {
        const group = i % 3;
        if (group === 1) {
          target = p2;
          spine = spine2;
          swirlSign = -1.0;
        } else if (group === 2) {
          target = p3;
          spine = spine3;
          swirlSign = 1.0;
        }
      } else if (dualActive && (i & 1) === 1) {
        target = p2;
        spine = spine2;
        swirlSign = dualSwirlSign;
      }

      // Smoothly oscillate bird's slot along and across the folded sheet without teleporting
      // (avoids straight return beelines that occur when wrapping u from 0 back to 1).
      const s = seed[i];
      const uRaw =
        ribbonU[i] + 0.14 * Math.sin(simTime * (0.32 + 0.24 * s) + s * 37.699);
      const u = uRaw <= 0 ? 0 : uRaw >= 1 ? 1 : uRaw;

      const sPos = u * spineMaxIdx;
      const sIdx0 = sPos | 0;
      const sIdx1 = sIdx0 < spineMaxIdx ? sIdx0 + 1 : spineMaxIdx;
      const sFrac = sPos - sIdx0;
      const b0 = sIdx0 * SPINE_STRIDE;
      const b1 = sIdx1 * SPINE_STRIDE;

      const cxS = spine[b0] + (spine[b1] - spine[b0]) * sFrac;
      const cyS = spine[b0 + 1] + (spine[b1 + 1] - spine[b0 + 1]) * sFrac;
      const czS = spine[b0 + 2] + (spine[b1 + 2] - spine[b0 + 2]) * sFrac;

      const txS = spine[b0 + 3] + (spine[b1 + 3] - spine[b0 + 3]) * sFrac;
      const tyS = spine[b0 + 4] + (spine[b1 + 4] - spine[b0 + 4]) * sFrac;
      const tzS = spine[b0 + 5] + (spine[b1 + 5] - spine[b0 + 5]) * sFrac;

      const wxS = spine[b0 + 6] + (spine[b1 + 6] - spine[b0 + 6]) * sFrac;
      const wyS = spine[b0 + 7] + (spine[b1 + 7] - spine[b0 + 7]) * sFrac;
      const wzS = spine[b0 + 8] + (spine[b1 + 8] - spine[b0 + 8]) * sFrac;

      const nxS = spine[b0 + 9] + (spine[b1 + 9] - spine[b0 + 9]) * sFrac;
      const nyS = spine[b0 + 10] + (spine[b1 + 10] - spine[b0 + 10]) * sFrac;
      const nzS = spine[b0 + 11] + (spine[b1 + 11] - spine[b0 + 11]) * sFrac;

      // Arched folded-sheet surface point with smooth organic weave across width
      const rvRaw =
        ribbonV[i] + 0.16 * Math.cos(simTime * (0.38 + 0.22 * s) + s * 59.13);
      const rv = rvRaw <= -1 ? -1 : rvRaw >= 1 ? 1 : rvRaw;
      const archFactor = 1.0 - rv * rv;
      const thickOff = ribbonThick[i] * sheetThickness;
      const nLen = Math.sqrt(nxS * nxS + nyS * nyS + nzS * nzS) || 1.0;
      const invNLen = thickOff / nLen;

      const goalX = cxS + wxS * rv + nxS * archFactor + nxS * invNLen;
      const goalY = cyS + wyS * rv + nyS * archFactor + nyS * invNLen + stageOffsetY;
      const goalZ = czS + wzS * rv + nzS * archFactor + nzS * invNLen;

      // Soft spring pull onto the folded 3D sheet (clamped so birds curve gracefully rather than snapping)
      const gxOff = goalX - x;
      const gyOff = goalY - y;
      const gzOff = goalZ - z;
      const gDist = Math.sqrt(gxOff * gxOff + gyOff * gyOff + gzOff * gzOff);
      const clampedPull = gDist > 26.0 ? (26.0 / gDist) * sheetPullGain : sheetPullGain;

      let attFx = gxOff * clampedPull + (txS * cruiseSpeed - vx) * flowGain;
      let attFy = gyOff * clampedPull + (tyS * cruiseSpeed - vy) * flowGain;
      let attFz = gzOff * clampedPull + (tzS * cruiseSpeed - vz) * flowGain;

      // Blend in hollow Torus Ring radial shell & swirl when torusWeight or vortex swirl is active
      const axOff = target.x - x;
      const ayOff = target.y + stageOffsetY - y;
      const azOff = target.z - z;
      const horizLen = Math.sqrt(axOff * axOff + azOff * azOff);
      if (horizLen > 1e-3) {
        const swirlScale = swirlSign * swirlStrength * (torusWeight > 0.05 ? 12.0 : 4.2) / horizLen;
        attFx += -azOff * swirlScale;
        attFz += axOff * swirlScale;

        if (torusWeight > 0.05) {
          const ringErr = horizLen - orbitRadius;
          const ringPull = (ringErr * 0.14 * pullStrength * torusWeight) / horizLen;
          attFx += axOff * ringPull;
          attFz += azOff * ringPull;
          attFy += ayOff * 0.16 * pullStrength * torusWeight;
        }
      }

      // Propagating beat-wave lateral turn impulse (restrained so beats ripple smoothly without scattering)
      let waveFx = 0;
      let waveFy = 0;
      let waveFz = 0;
      const wi = waveImpulse[i];
      if (wi > 0.002) {
        if (waveDelay[i] > 0) {
          waveDelay[i] -= h;
        } else {
          const hSpd = Math.sqrt(vx * vx + vz * vz);
          if (hSpd > 1e-3) {
            const wScale = (wi * 14.0 * waveDir[i]) / hSpd;
            waveFx = -vz * wScale;
            waveFz = vx * wScale;
            waveFy = wi * 3.2 * waveDir[i];
          }
          waveImpulse[i] = wi * waveDecay;
        }
      }

      // Spatially coherent 3D curl-like wind field so neighboring birds billow & fold together
      const fx = x * 0.042 + simTime * 0.55;
      const fy = y * 0.048 - simTime * 0.42;
      const fz = z * 0.042 + simTime * 0.38;
      const micro = 0.14 * turbAmp;
      const phaseSeed = s * 43.17;
      const turbX =
        (Math.sin(fy + Math.cos(fz * 1.1)) - Math.cos(fz * 0.9 + fx * 0.5)) * turbAmp * 0.65 +
        Math.sin(simTime * 4.1 + phaseSeed) * micro;
      const turbY =
        (Math.sin(fz + Math.cos(fx * 1.1)) - Math.cos(fx * 0.9 + fy * 0.5)) * turbAmp * 0.48 +
        Math.cos(simTime * 3.7 + phaseSeed * 1.3) * micro * 0.7;
      const turbZ =
        (Math.sin(fx + Math.cos(fy * 1.1)) - Math.cos(fy * 0.9 + fz * 0.5)) * turbAmp * 0.65 +
        Math.sin(simTime * 4.5 + phaseSeed * 0.7) * micro;

      // Soft arena containment bounds
      let bndFx = 0;
      let bndFy = 0;
      let bndFz = 0;
      if (x > BOUND_X * 0.78) bndFx = -(x - BOUND_X * 0.78) * 1.4;
      else if (x < -BOUND_X * 0.78) bndFx = -(x + BOUND_X * 0.78) * 1.4;

      if (stageMode) {
        if (y > 22.0) bndFy = -(y - 22.0) * 1.9;
        if (y < waterLiftStartY) {
          const depth = waterLiftStartY - y;
          bndFy += depth * 2.4 + depth * depth * 0.28;
          if (vy < 0) {
            bndFy += -vy * 2.2;
          }
        }
      } else {
        if (y > BOUND_Y * 0.75) bndFy = -(y - BOUND_Y * 0.75) * 1.8;
        else if (y < -BOUND_Y * 0.75) bndFy = -(y + BOUND_Y * 0.75) * 1.8;
      }

      if (z > BOUND_Z * 0.78) bndFz = -(z - BOUND_Z * 0.78) * 1.4;
      else if (z < -BOUND_Z * 0.78) bndFz = -(z + BOUND_Z * 0.78) * 1.4;

      // Silence fade-out fly-off bias & dynamic peel-off bias for exiting birds
      if (audio.isSilent && silenceBehavior === 'fade') {
        bndFy += 8.0;
      } else if (dynamicFlockSize && i >= this.targetCount) {
        bndFy += 6.5;
      }

      // Hybrid cursor force (slow -> gentle conductor swirl; fast -> falcon parting wave)
      let curFx = 0;
      let curFy = 0;
      let curFz = 0;
      if (curAct > 0.005) {
        const dxC = x - curX;
        const dyC = y - curY;
        const dzC = z;
        // Soft Z-cylinder weighting so pointer interacts across visual flock depth layers
        const dSqC = dxC * dxC + dyC * dyC + dzC * dzC * 0.22;
        if (dSqC < curRadiusSq && dSqC > 1e-4) {
          const distC = Math.sqrt(dSqC);
          const falloff = 1.0 - distC / curRadius;
          const falloff2 = falloff * falloff;
          const invDistC = 1.0 / distC;
          const rxC = dxC * invDistC;
          const ryC = dyC * invDistC;
          const rzC = (dzC * 0.45) * invDistC;

          // Slow mode: tangential vortex swirl + gentle inward pull + subtle pointer drift
          if (swirlBlend > 0.01) {
            const sw = curAct * swirlBlend * falloff;
            const tangX = -ryC;
            const tangY = rxC;
            const radialPull = (distC - 9.0) * 0.08;
            curFx += (tangX * 26.0 - rxC * radialPull * 18.0 + curVx * 0.22) * sw;
            curFy += (tangY * 26.0 - ryC * radialPull * 18.0 + curVy * 0.22) * sw;
            curFz += (-rzC * 12.0) * sw;
          }

          // Fast mode: crisp peregrine falcon dive repulsion & parting wave
          if (falconBlend > 0.01) {
            const fc = curAct * falconBlend * (falloff2 * 95.0 + falloff * 24.0);
            curFx += rxC * fc;
            curFy += ryC * fc;
            curFz += (rzC * 0.65 + (s - 0.5) * 0.55) * fc;
          }
        }
      }

      // Inertial Spin update: social alignment torque + gentle coupling to external turns (beat/cursor/formation)
      const extX = attFx + waveFx + curFx;
      const extY = attFy + waveFy + curFy;
      const extZ = attFz + waveFz + curFz;
      const extSpinScale = 0.16 * invCurSpeed;
      const extTorqX = (vhy * extZ - vhz * extY) * extSpinScale;
      const extTorqY = (vhz * extX - vhx * extZ) * extSpinScale;
      const extTorqZ = (vhx * extY - vhy * extX) * extSpinScale;

      let sx = spin[i3] * spinDecay + (torqX * spinGain + extTorqX) * h;
      let sy = spin[i3 + 1] * spinDecay + (torqY * spinGain + extTorqY) * h;
      let sz = spin[i3 + 2] * spinDecay + (torqZ * spinGain + extTorqZ) * h;
      const spinMagSq = sx * sx + sy * sy + sz * sz;
      let spinMag = 0;
      if (spinMagSq > 1e-8) {
        spinMag = Math.sqrt(spinMagSq);
        if (spinMag > MAX_SPIN) {
          const sClamp = MAX_SPIN / spinMag;
          sx *= sClamp;
          sy *= sClamp;
          sz *= sClamp;
          spinMag = MAX_SPIN;
        }
      }
      spin[i3] = sx;
      spin[i3 + 1] = sy;
      spin[i3 + 2] = sz;

      // Exact Rodrigues rotation of velocity around spin axis (preserves speed, zero allocations)
      let rvx = vx;
      let rvy = vy;
      let rvz = vz;
      if (spinMag > 1e-4) {
        const theta = spinMag * h;
        const invSm = 1.0 / spinMag;
        const kx = sx * invSm;
        const ky = sy * invSm;
        const kz = sz * invSm;
        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);
        const oneMinusCos = 1.0 - cosT;
        const cxv = ky * vz - kz * vy;
        const cyv = kz * vx - kx * vz;
        const czv = kx * vy - ky * vx;
        const kdv = kx * vx + ky * vy + kz * vz;
        rvx = vx * cosT + cxv * sinT + kx * kdv * oneMinusCos;
        rvy = vy * cosT + cyv * sinT + ky * kdv * oneMinusCos;
        rvz = vz * cosT + czv * sinT + kz * kdv * oneMinusCos;
      }

      // Linear forces (light residual alignment damping complements spin-driven wave turning)
      const residualAlign = alignWeight * 0.35;
      const accX = sepX * sepWeight * 8.5 + aliX * residualAlign + cohX * cohWeight * 0.75 + extX + turbX + bndFx;
      const accY = sepY * sepWeight * 8.5 + aliY * residualAlign + cohY * cohWeight * 0.75 + extY + turbY + bndFy;
      const accZ = sepZ * sepWeight * 8.5 + aliZ * residualAlign + cohZ * cohWeight * 0.75 + extZ + turbZ + bndFz;

      let nvx = rvx + accX * h;
      let nvy = rvy + accY * h;
      let nvz = rvz + accZ * h;

      // Speed regulation toward cruiseSpeed & hard clamp [MIN_SPEED, MAX_SPEED]
      const speedSq = nvx * nvx + nvy * nvy + nvz * nvz;
      let speed = Math.sqrt(speedSq);
      if (!Number.isFinite(speed) || speed < 1e-4) {
        nvx = cruiseSpeed;
        nvy = 0;
        nvz = 0;
        speed = cruiseSpeed;
      } else {
        const targetSpeed = Math.min(MAX_SPEED, Math.max(MIN_SPEED, speed + (cruiseSpeed - speed) * speedRelax));
        const scale = targetSpeed / speed;
        nvx *= scale;
        nvy *= scale;
        nvz *= scale;
        speed = targetSpeed;
      }

      // Integrate position with safety clamp
      let nx = x + nvx * h;
      let ny = y + nvy * h;
      let nz = z + nvz * h;

      if (nx > HARD_BOUND_X) { nx = HARD_BOUND_X; nvx = -Math.abs(nvx); }
      else if (nx < -HARD_BOUND_X) { nx = -HARD_BOUND_X; nvx = Math.abs(nvx); }

      if (ny > HARD_BOUND_Y) { ny = HARD_BOUND_Y; nvy = -Math.abs(nvy); }
      else if (stageMode && ny < waterFloorY) { ny = waterFloorY; nvy = Math.abs(nvy) * 0.35 + 1.5; }
      else if (ny < -HARD_BOUND_Y) { ny = -HARD_BOUND_Y; nvy = Math.abs(nvy); }

      if (nz > HARD_BOUND_Z) { nz = HARD_BOUND_Z; nvz = -Math.abs(nvz); }
      else if (nz < -HARD_BOUND_Z) { nz = -HARD_BOUND_Z; nvz = Math.abs(nvz); }

      pos[i3] = nx;
      pos[i3 + 1] = ny;
      pos[i3 + 2] = nz;
      vel[i3] = nvx;
      vel[i3 + 1] = nvy;
      vel[i3 + 2] = nvz;

      // Centripetal + aerodynamic spin banking angle (rolls naturally into every ISM turning wave)
      const latAcc = (nvx * accZ - nvz * accX) / Math.max(speed, 1.0) - sy * speed * 0.65;
      const targetBank = Number.isFinite(latAcc)
        ? clampFinite(Math.atan(latAcc * 0.085), -MAX_BANK, MAX_BANK, 0)
        : 0;
      bank[i] += (targetBank - bank[i]) * bankDamp;

      // Natural flap-and-glide rhythm (soaring when diving/banking or in silent glide)
      const climbBias = nvy < -1.5 ? 0.35 : nvy > 2.0 ? -0.25 : 0.0;
      const bankBias = Math.abs(bank[i]) * 0.3;
      const rhythm = 0.5 + 0.5 * Math.sin(simTime * 1.15 + s * TWO_PI);
      const silenceGlideBias = audio.isSilent && silenceBehavior === 'glide' ? 0.45 : 0.0;
      const targetGlide = clampFinite(
        rhythm * 0.48 + climbBias + bankBias + silenceGlideBias + moodGlideBias - effHigh * 0.25,
        0.0,
        1.0,
        0.2,
      );
      glideBlend[i] += (targetGlide - glideBlend[i]) * glideDamp;

      const flapSpeed = baseFlapFreq * (0.88 + 0.24 * s) * (1.0 - 0.65 * glideBlend[i]);
      flapPhase[i] = (flapPhase[i] + flapSpeed * h) % TWO_PI;
    }
  }
}
