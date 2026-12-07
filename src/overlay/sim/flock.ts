import type { AudioFrame } from '../../shared/types.ts';
import { SpatialHash3D } from './spatialHash.ts';
import { AttractorSystem, type FormationLabel } from './attractors.ts';
export type { FormationLabel };

// Pure TypeScript 3D Murmuration Boids simulation engine.
// Zero Three.js or DOM dependencies; zero per-frame heap allocations.

const TWO_PI = Math.PI * 2;
const BOUND_X = 85.0;
const BOUND_Y = 44.0;
const BOUND_Z = 48.0;
const HARD_BOUND_X = 125.0;
const HARD_BOUND_Y = 72.0;
const HARD_BOUND_Z = 78.0;

const MIN_SPEED = 9.0;
const MAX_SPEED = 42.0;
const MAX_BANK = 1.18;

const MAX_NEIGHBOR_CANDIDATES = 24;
const TOPOLOGICAL_K = 7;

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
  private readonly waveImpulse: Float32Array;
  private readonly waveDelay: Float32Array;
  private readonly waveDir: Float32Array;

  private simTime = 0;
  private beatCooldown = 0;
  private waveSign = 1;
  private smoothedTargetCount: number;

  constructor(maxBirds = 3500) {
    this.maxBirds = Math.max(1, Math.floor(maxBirds));
    this.maxCap = Math.min(1500, this.maxBirds);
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

    this.hash = new SpatialHash3D(this.maxBirds, 6.5, 16384);
    this.attractors = new AttractorSystem();
    this.neighborIds = new Int32Array(TOPOLOGICAL_K);
    this.waveImpulse = new Float32Array(this.maxBirds);
    this.waveDelay = new Float32Array(this.maxBirds);
    this.waveDir = new Float32Array(this.maxBirds);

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
    }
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

  private respawnBirdAtEdge(i: number, targetX: number, targetY: number, targetZ: number): void {
    const i3 = i * 3;
    const s = this.seed[i];
    const angle = s * TWO_PI + this.simTime * 0.37;
    const sideX = Math.cos(angle) * (BOUND_X * 0.92);
    const sideY = (Math.sin(s * 17.3 + this.simTime * 0.23) * 0.65 + 0.1) * (BOUND_Y * 0.82);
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
    this.bank[i] = 0;
  }

  public step(
    dt: number,
    audio: AudioFrame,
    sensitivity: number,
    silenceBehavior: 'fade' | 'glide',
    dynamicFlockSize = false,
  ): void {
    if (!Number.isFinite(dt) || dt <= 0) return;
    const h = Math.min(dt, 0.05);
    const sens = Number.isFinite(sensitivity) ? Math.min(Math.max(sensitivity, 0.3), 2.5) : 1.0;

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
            this.respawnBirdAtEdge(i, att.primary.x, att.primary.y, att.primary.z);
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
    const grooveSpeedSurge = effPulse * 6.5 + effBeat * 2.2;

    const sepWeight = 2.1 + 0.35 * effBass;
    const alignWeight = 1.2 + 1.1 * effMid;
    const cohWeight = 0.55 + 1.05 * effBass + 0.45 * effEnergy;
    const moodSpeedDelta = (effArousal - 0.35) * 3.5 + (effValence - 0.5) * 2.0;
    const cruiseSpeed =
      audio.isSilent && silenceBehavior === 'glide'
        ? 13.5
        : Math.min(
            MAX_SPEED,
            Math.max(
              11.0,
              15.5 + 8.0 * effMid + 3.8 * effEnergy + moodSpeedDelta + tempoNorm * 5.0 + grooveSpeedSurge,
            ),
          );

    const turbAmp = 1.6 + 6.5 * effHigh + 3.0 * effEnergy;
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
    const tripleActive = att.tripleWeight > 0.18;
    const dualActive = !tripleActive && (att.vortexSplitWeight > 0.12 || att.helixWeight > 0.22);
    const torusWeight = att.torusWeight;
    const pullStrength = att.pullStrength;
    const swirlStrength = att.swirlStrength;
    const orbitRadius = att.orbitRadius;
    const simTime = this.simTime;

    const bankDamp = 1 - Math.exp(-8.5 * h);
    const glideDamp = 1 - Math.exp(-4.5 * h);
    const waveDecay = Math.exp(-6.0 * h);
    const speedRelax = 1 - Math.exp(-3.5 * h);

    const sepRadiusSq = 9.0; // 3.0^2 personal space

    // 4. Per-bird Boids + attractor + wave integration
    for (let i = 0; i < n; i++) {
      const i3 = i * 3;
      const x = pos[i3];
      const y = pos[i3 + 1];
      const z = pos[i3 + 2];
      const vx = vel[i3];
      const vy = vel[i3 + 1];
      const vz = vel[i3 + 2];

      const nCount = hash.queryApproximateNearest(
        x,
        y,
        z,
        i,
        MAX_NEIGHBOR_CANDIDATES,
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

      if (nCount > 0) {
        for (let j = 0; j < nCount; j++) {
          const nid = neighborIds[j];
          const n3 = nid * 3;
          const dx = x - pos[n3];
          const dy = y - pos[n3 + 1];
          const dz = z - pos[n3 + 2];
          const d2 = dx * dx + dy * dy + dz * dz;

          if (d2 < sepRadiusSq && d2 > 1e-5) {
            const invD2 = 1.0 / Math.max(d2, 0.25);
            sepX += dx * invD2;
            sepY += dy * invD2;
            sepZ += dz * invD2;
          }

          aliX += vel[n3];
          aliY += vel[n3 + 1];
          aliZ += vel[n3 + 2];

          cohX += pos[n3];
          cohY += pos[n3 + 1];
          cohZ += pos[n3 + 2];
        }

        const invN = 1.0 / nCount;
        aliX = aliX * invN - vx;
        aliY = aliY * invN - vy;
        aliZ = aliZ * invN - vz;

        cohX = cohX * invN - x;
        cohY = cohY * invN - y;
        cohZ = cohZ * invN - z;
      }

      // Target attractor (single, dual vortex/double-helix, or triple cluster)
      let target = p1;
      let swirlSign = 1.0;
      if (tripleActive) {
        const group = i % 3;
        if (group === 1) {
          target = p2;
          swirlSign = -1.0;
        } else if (group === 2) {
          target = p3;
          swirlSign = 1.0;
        }
      } else if (dualActive && (i & 1) === 1) {
        target = p2;
        swirlSign = -1.0;
      }

      const axOff = target.x - x;
      const ayOff = target.y - y;
      const azOff = target.z - z;
      const distToAtt = Math.sqrt(axOff * axOff + ayOff * ayOff + azOff * azOff);

      let attFx = 0;
      let attFy = 0;
      let attFz = 0;
      if (distToAtt > 1e-4) {
        const invDist = 1.0 / distToAtt;
        const radialPull = (distToAtt - orbitRadius * 0.45) * 0.055 * pullStrength;
        const standardWeight = 1.0 - torusWeight * 0.85;
        attFx = axOff * invDist * radialPull * standardWeight;
        attFy = ayOff * invDist * radialPull * 1.15 * standardWeight;
        attFz = azOff * invDist * radialPull * standardWeight;

        // Tangential swirl + hollow Torus Ring radial shell when torusWeight is active
        const horizLen = Math.sqrt(axOff * axOff + azOff * azOff);
        if (horizLen > 1e-3) {
          const invH = swirlSign * swirlStrength * 14.0 / horizLen;
          attFx += -azOff * invH;
          attFz += axOff * invH;

          if (torusWeight > 0.05) {
            // Pull horizontally toward hollow ring radius `orbitRadius` and flatten gently toward ring plane
            const ringErr = horizLen - orbitRadius;
            const ringPull = (ringErr * 0.11 * pullStrength * torusWeight) / horizLen;
            attFx += axOff * ringPull;
            attFz += azOff * ringPull;
            attFy += ayOff * 0.14 * pullStrength * torusWeight;
          }
        }
      }

      // Subtle alignment with attractor travel direction
      attFx += (target.vx - vx) * 0.08;
      attFy += (target.vy - vy) * 0.08;
      attFz += (target.vz - vz) * 0.08;

      // Propagating beat-wave lateral turn impulse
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
            const wScale = (wi * 36.0 * waveDir[i]) / hSpd;
            waveFx = -vz * wScale;
            waveFz = vx * wScale;
            waveFy = wi * 7.5 * waveDir[i];
          }
          waveImpulse[i] = wi * waveDecay;
        }
      }

      // High-frequency micro-turbulence (smooth deterministic trigonometric field)
      const s = seed[i];
      const phaseSeed = s * 43.17;
      const turbX = Math.sin(simTime * 5.3 + phaseSeed) * turbAmp;
      const turbY = Math.cos(simTime * 4.7 + phaseSeed * 1.3) * turbAmp * 0.7;
      const turbZ = Math.sin(simTime * 6.1 + phaseSeed * 0.7) * turbAmp;

      // Soft arena containment bounds
      let bndFx = 0;
      let bndFy = 0;
      let bndFz = 0;
      if (x > BOUND_X * 0.78) bndFx = -(x - BOUND_X * 0.78) * 1.4;
      else if (x < -BOUND_X * 0.78) bndFx = -(x + BOUND_X * 0.78) * 1.4;

      if (y > BOUND_Y * 0.75) bndFy = -(y - BOUND_Y * 0.75) * 1.8;
      else if (y < -BOUND_Y * 0.75) bndFy = -(y + BOUND_Y * 0.75) * 1.8;

      if (z > BOUND_Z * 0.78) bndFz = -(z - BOUND_Z * 0.78) * 1.4;
      else if (z < -BOUND_Z * 0.78) bndFz = -(z + BOUND_Z * 0.78) * 1.4;

      // Silence fade-out fly-off bias & dynamic peel-off bias for exiting birds
      if (audio.isSilent && silenceBehavior === 'fade') {
        bndFy += 8.0;
      } else if (dynamicFlockSize && i >= this.targetCount) {
        bndFy += 6.5;
      }

      const accX = sepX * sepWeight * 16.0 + aliX * alignWeight + cohX * cohWeight * 0.5 + attFx + waveFx + turbX + bndFx;
      const accY = sepY * sepWeight * 16.0 + aliY * alignWeight + cohY * cohWeight * 0.5 + attFy + waveFy + turbY + bndFy;
      const accZ = sepZ * sepWeight * 16.0 + aliZ * alignWeight + cohZ * cohWeight * 0.5 + attFz + waveFz + turbZ + bndFz;

      let nvx = vx + accX * h;
      let nvy = vy + accY * h;
      let nvz = vz + accZ * h;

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
      else if (ny < -HARD_BOUND_Y) { ny = -HARD_BOUND_Y; nvy = Math.abs(nvy); }

      if (nz > HARD_BOUND_Z) { nz = HARD_BOUND_Z; nvz = -Math.abs(nvz); }
      else if (nz < -HARD_BOUND_Z) { nz = -HARD_BOUND_Z; nvz = Math.abs(nvz); }

      pos[i3] = nx;
      pos[i3 + 1] = ny;
      pos[i3 + 2] = nz;
      vel[i3] = nvx;
      vel[i3 + 1] = nvy;
      vel[i3 + 2] = nvz;

      // Centripetal banking angle from lateral acceleration
      const latAcc = (nvx * accZ - nvz * accX) / Math.max(speed, 1.0);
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
