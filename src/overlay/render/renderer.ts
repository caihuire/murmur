import * as THREE from 'three';
import { type AppConfig, type AudioFrame, DEFAULT_CONFIG } from '../../shared/types.ts';
import type { FlockSimulation } from '../sim/flock.ts';
import {
  createCompactStarlingGeometry,
  createStarlingGeometry,
} from './starlingGeometry.ts';
import { createMurmurationMaterial, type MurmurationUniforms } from './shaders.ts';
import { StageEnvironment } from './stage/stageEnvironment.ts';
import { StageThemeSelector } from './stage/stageThemes.ts';

export const MAX_BIRDS = 12000;

/**
 * Writes column-major 4x4 instance matrices directly into `outMatrices`
 * aligned to bird velocity and rolled by banking angle, with zero heap allocations.
 */
export function writeInstanceMatrices(
  count: number,
  pos: Float32Array,
  vel: Float32Array,
  bank: Float32Array,
  seed: Float32Array,
  outMatrices: Float32Array,
  scaleMultiplier = 1.0,
): void {
  for (let i = 0; i < count; i++) {
    const i3 = i * 3;
    const m16 = i * 16;

    let fx = vel[i3];
    let fy = vel[i3 + 1];
    let fz = vel[i3 + 2];
    const fLenSq = fx * fx + fy * fy + fz * fz;

    if (fLenSq > 1e-8) {
      const invLen = 1.0 / Math.sqrt(fLenSq);
      fx *= invLen;
      fy *= invLen;
      fz *= invLen;
    } else {
      fx = 0.0;
      fy = 0.0;
      fz = 1.0;
    }

    // Reference up vector (fallback to +X during near-vertical climbs/dives)
    let refX = 0.0;
    let refY = 1.0;
    let refZ = 0.0;
    if (Math.abs(fy) > 0.985) {
      refX = 1.0;
      refY = 0.0;
      refZ = 0.0;
    }

    // R0 = normalize(cross(ref, F))
    let rx0 = refY * fz - refZ * fy;
    let ry0 = refZ * fx - refX * fz;
    let rz0 = refX * fy - refY * fx;
    const rLen = Math.sqrt(rx0 * rx0 + ry0 * ry0 + rz0 * rz0);
    if (rLen > 1e-6) {
      const invR = 1.0 / rLen;
      rx0 *= invR;
      ry0 *= invR;
      rz0 *= invR;
    } else {
      rx0 = 1.0;
      ry0 = 0.0;
      rz0 = 0.0;
    }

    // U0 = cross(F, R0)
    const ux0 = fy * rz0 - fz * ry0;
    const uy0 = fz * rx0 - fx * rz0;
    const uz0 = fx * ry0 - fy * rx0;

    // Roll around forward axis F by bank[i]
    const b = bank[i];
    const cb = Math.cos(b);
    const sb = Math.sin(b);

    const rx = rx0 * cb + ux0 * sb;
    const ry = ry0 * cb + uy0 * sb;
    const rz = rz0 * cb + uz0 * sb;

    const ux = ux0 * cb - rx0 * sb;
    const uy = uy0 * cb - ry0 * sb;
    const uz = uz0 * cb - rz0 * sb;

    const scale = (0.85 + 0.25 * seed[i]) * scaleMultiplier;

    outMatrices[m16 + 0] = rx * scale;
    outMatrices[m16 + 1] = ry * scale;
    outMatrices[m16 + 2] = rz * scale;
    outMatrices[m16 + 3] = 0.0;

    outMatrices[m16 + 4] = ux * scale;
    outMatrices[m16 + 5] = uy * scale;
    outMatrices[m16 + 6] = uz * scale;
    outMatrices[m16 + 7] = 0.0;

    outMatrices[m16 + 8] = fx * scale;
    outMatrices[m16 + 9] = fy * scale;
    outMatrices[m16 + 10] = fz * scale;
    outMatrices[m16 + 11] = 0.0;

    outMatrices[m16 + 12] = pos[i3];
    outMatrices[m16 + 13] = pos[i3 + 1];
    outMatrices[m16 + 14] = pos[i3 + 2];
    outMatrices[m16 + 15] = 1.0;
  }
}

export class MurmurationRenderer {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly detailedGeometry: THREE.BufferGeometry;
  private readonly compactGeometry: THREE.BufferGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly uniforms: MurmurationUniforms;
  private readonly mesh: THREE.InstancedMesh;
  private readonly stageEnv: StageEnvironment;
  private readonly themeSelector = new StageThemeSelector();

  private readonly flapArray: Float32Array;
  private readonly glideArray: Float32Array;
  private readonly birdAlphaArray: Float32Array;
  private readonly bandArray: Float32Array;
  private readonly seedArray: Float32Array;

  private readonly flapAttr: THREE.InstancedBufferAttribute;
  private readonly glideAttr: THREE.InstancedBufferAttribute;
  private readonly birdAlphaAttr: THREE.InstancedBufferAttribute;
  private readonly bandAttr: THREE.InstancedBufferAttribute;
  private readonly seedAttr: THREE.InstancedBufferAttribute;

  private config: AppConfig;
  private syncedSim: FlockSimulation | null = null;
  private elapsedSec = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.config = { ...DEFAULT_CONFIG };

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: true,
      antialias: false,
      stencil: false,
      premultipliedAlpha: true,
      powerPreference: 'low-power',
    });
    this.renderer.setClearColor(0x000000, 0);
    // Keep native 1x CSS pixel ratio to minimize full-screen transparent framebuffer & DWM bandwidth
    this.renderer.setPixelRatio(1);

    const width = Math.max(1, window.innerWidth);
    const height = Math.max(1, window.innerHeight);
    this.renderer.setSize(width, height, false);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(45, width / height, 0.5, 600);
    this.camera.position.set(0, 2, 128);
    this.camera.lookAt(0, 0, 0);

    this.detailedGeometry = createStarlingGeometry();
    this.compactGeometry = createCompactStarlingGeometry();

    this.flapArray = new Float32Array(MAX_BIRDS);
    this.glideArray = new Float32Array(MAX_BIRDS);
    this.birdAlphaArray = new Float32Array(MAX_BIRDS).fill(1.0);
    this.bandArray = new Float32Array(MAX_BIRDS);
    this.seedArray = new Float32Array(MAX_BIRDS);

    this.flapAttr = new THREE.InstancedBufferAttribute(this.flapArray, 1);
    this.flapAttr.setUsage(THREE.DynamicDrawUsage);
    this.glideAttr = new THREE.InstancedBufferAttribute(this.glideArray, 1);
    this.glideAttr.setUsage(THREE.DynamicDrawUsage);
    this.birdAlphaAttr = new THREE.InstancedBufferAttribute(this.birdAlphaArray, 1);
    this.birdAlphaAttr.setUsage(THREE.DynamicDrawUsage);
    this.bandAttr = new THREE.InstancedBufferAttribute(this.bandArray, 1);
    this.seedAttr = new THREE.InstancedBufferAttribute(this.seedArray, 1);

    for (const geom of [this.detailedGeometry, this.compactGeometry]) {
      geom.setAttribute('aFlapPhase', this.flapAttr);
      geom.setAttribute('aGlideBlend', this.glideAttr);
      geom.setAttribute('aBirdAlpha', this.birdAlphaAttr);
      geom.setAttribute('aBandIndex', this.bandAttr);
      geom.setAttribute('aSeed', this.seedAttr);
    }

    this.material = createMurmurationMaterial();
    this.uniforms = this.material.uniforms as MurmurationUniforms;

    this.mesh = new THREE.InstancedMesh(this.compactGeometry, this.material, MAX_BIRDS);
    this.mesh.frustumCulled = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.scene.add(this.mesh);

    this.stageEnv = new StageEnvironment();
    this.updateConfig(this.config);
  }

  public updateConfig(cfg: AppConfig): void {
    this.config = { ...cfg };

    const clampedCount = Math.min(MAX_BIRDS, Math.max(1, Math.round(cfg.flockSize)));
    if (cfg.dynamicFlockSize) {
      this.mesh.count = Math.min(this.mesh.count, clampedCount);
    } else {
      this.mesh.count = clampedCount;
    }

    // Switch LOD based on configured flockSize/birdScale (not dynamic activeCount)
    // so WebGL VAOs never churn mid-song.
    const useCompact = cfg.flockSize > 2500 || cfg.birdScale <= 0.65;
    const targetGeom = useCompact ? this.compactGeometry : this.detailedGeometry;
    if (this.mesh.geometry !== targetGeom) {
      this.mesh.geometry = targetGeom;
    }

    const isLuminous = cfg.visualMode === 'luminous';
    this.uniforms.uVisualMode.value = isLuminous ? 1.0 : 0.0;
    this.uniforms.uTint.value = cfg.starlingTint === 'light' ? 1.0 : 0.0;
    this.uniforms.uOpacity.value = Math.min(1.0, Math.max(0.2, cfg.opacity));
    this.material.depthWrite = !isLuminous;

    const isStage = cfg.layerMode === 'stage';
    this.stageEnv.setPalette(this.themeSelector.update(cfg.stageTheme, isStage));
    if (isStage) {
      this.stageEnv.activate(window.innerWidth, window.innerHeight);
      this.renderer.setClearColor(0x000000, 1);
    } else {
      if (this.stageEnv.isActive()) {
        this.stageEnv.deactivate();
      }
      this.uniforms.uClipWaterY.value = -9999.0;
      this.uniforms.uStageTintStrength.value = 0.0;
      this.renderer.setClearColor(0x000000, 0);
    }
  }

  private syncFlockBuffers(sim: FlockSimulation, audio: AudioFrame): number {
    const activeCount = Math.min(MAX_BIRDS, sim.count, Math.round(this.config.flockSize));
    if (activeCount <= 0) {
      this.mesh.count = 0;
      return 0;
    }
    this.mesh.count = activeCount;

    if (this.syncedSim !== sim) {
      const nStatic = Math.min(MAX_BIRDS, sim.maxBirds);
      const srcBand = sim.bandIndex;
      const srcSeed = sim.seed;
      for (let i = 0; i < nStatic; i++) {
        this.bandArray[i] = srcBand[i];
        this.seedArray[i] = srcSeed[i];
      }
      this.bandAttr.needsUpdate = true;
      this.seedAttr.needsUpdate = true;
      this.syncedSim = sim;
    }

    const matrixArray = this.mesh.instanceMatrix.array as Float32Array;
    writeInstanceMatrices(
      activeCount,
      sim.pos,
      sim.vel,
      sim.bank,
      sim.seed,
      matrixArray,
      this.config.birdScale,
    );

    const srcFlap = sim.flapPhase;
    const srcGlide = sim.glideBlend;
    const srcAlpha = sim.birdAlpha;
    const dstFlap = this.flapArray;
    const dstGlide = this.glideArray;
    const dstAlpha = this.birdAlphaArray;
    let alphaChanged = false;
    for (let i = 0; i < activeCount; i++) {
      dstFlap[i] = srcFlap[i];
      dstGlide[i] = srcGlide[i];
      const a = srcAlpha[i];
      if (dstAlpha[i] !== a) {
        dstAlpha[i] = a;
        alphaChanged = true;
      }
    }

    this.mesh.instanceMatrix.clearUpdateRanges();
    this.mesh.instanceMatrix.addUpdateRange(0, activeCount * 16);
    this.mesh.instanceMatrix.needsUpdate = true;

    this.flapAttr.clearUpdateRanges();
    this.flapAttr.addUpdateRange(0, activeCount);
    this.flapAttr.needsUpdate = true;

    this.glideAttr.clearUpdateRanges();
    this.glideAttr.addUpdateRange(0, activeCount);
    this.glideAttr.needsUpdate = true;

    if (alphaChanged) {
      this.birdAlphaAttr.clearUpdateRanges();
      this.birdAlphaAttr.addUpdateRange(0, activeCount);
      this.birdAlphaAttr.needsUpdate = true;
    }

    this.uniforms.uVisibility.value = Math.min(1.0, Math.max(0.0, sim.visibilityAlpha));
    this.uniforms.uBass.value = audio.isSilent ? 0.0 : audio.bass;
    this.uniforms.uMid.value = audio.isSilent ? 0.0 : audio.mid;
    this.uniforms.uHigh.value = audio.isSilent ? 0.0 : audio.high;
    this.uniforms.uBeat.value = audio.isSilent ? 0.0 : audio.beat;
    this.uniforms.uArousal.value = audio.isSilent ? 0.0 : (audio.arousal ?? audio.energy);
    this.uniforms.uValence.value = audio.isSilent ? 0.5 : (audio.valence ?? 0.5);
    return activeCount;
  }

  public render(sim: FlockSimulation, audio: AudioFrame, dt = 1 / 60): void {
    const activeCount = this.syncFlockBuffers(sim, audio);
    this.elapsedSec += dt;
    this.uniforms.uTime.value = this.elapsedSec;

    if (this.config.layerMode === 'stage') {
      this.stageEnv.renderStage(
        this.renderer,
        this.camera,
        this.scene,
        this.mesh,
        this.uniforms,
        sim,
        audio,
        dt,
        this.elapsedSec,
        true,
      );
      return;
    }

    if (activeCount <= 0) {
      this.clear();
      return;
    }
    this.renderer.render(this.scene, this.camera);
  }

  public renderStaticStage(sim: FlockSimulation, audio: AudioFrame): void {
    if (this.config.layerMode !== 'stage') return;
    this.syncFlockBuffers(sim, audio);
    this.uniforms.uTime.value = this.elapsedSec;
    this.stageEnv.renderStage(
      this.renderer,
      this.camera,
      this.scene,
      this.mesh,
      this.uniforms,
      sim,
      audio,
      0,
      this.elapsedSec,
      false,
    );
  }

  /** Rolls a new Random Stage palette; returns false when Random is not selected. */
  public rerollRandomTheme(): boolean {
    const palette = this.themeSelector.reroll();
    if (!palette) return false;
    this.stageEnv.setPalette(palette);
    return true;
  }

  public clear(): void {
    this.renderer.clear(true, true, false);
  }

  public resize(w: number, h: number): void {
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(w, h, false);
    this.stageEnv.resize(w, h);
  }

  public dispose(): void {
    this.detailedGeometry.dispose();
    this.compactGeometry.dispose();
    this.material.dispose();
    this.mesh.dispose();
    this.stageEnv.dispose();
    this.renderer.dispose();
  }
}
