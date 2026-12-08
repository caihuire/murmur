import * as THREE from 'three';
import type { AudioFrame, StageTheme } from '../../../shared/types.ts';
import type { FlockSimulation } from '../../sim/flock.ts';
import type { MurmurationUniforms } from '../shaders.ts';
import { MAX_WAKES, Y_WATER, Z_WATER_FAR, Z_WATER_NEAR } from './stageConstants.ts';
import {
  SKY_FRAGMENT_SHADER,
  SKY_VERTEX_SHADER,
  WATER_FRAGMENT_SHADER,
  WATER_VERTEX_SHADER,
} from './stageShaders.ts';
import { getStageTheme, type StageThemePalette } from './stageThemes.ts';
import { ForegroundFoliage } from './foregroundFoliage.ts';
import { WakeTracker } from './wakeTracker.ts';

const BIAS_MATRIX = new THREE.Matrix4().set(
  0.5, 0.0, 0.0, 0.5,
  0.0, 0.5, 0.0, 0.5,
  0.0, 0.0, 0.5, 0.5,
  0.0, 0.0, 0.0, 1.0,
);

const WATER_WIDTH = 900.0; // Covers ultrawide 32:9 frustums cleanly

export function syncReflectionCamera(
  mainCam: THREE.PerspectiveCamera,
  reflCam: THREE.PerspectiveCamera,
  waterY = Y_WATER,
): void {
  reflCam.position.set(mainCam.position.x, 2 * waterY - mainCam.position.y, mainCam.position.z);
  reflCam.up.set(0, 1, 0);
  reflCam.lookAt(0, 2 * waterY, 0);
  if (
    reflCam.aspect !== mainCam.aspect ||
    reflCam.fov !== mainCam.fov ||
    reflCam.near !== mainCam.near ||
    reflCam.far !== mainCam.far
  ) {
    reflCam.aspect = mainCam.aspect;
    reflCam.fov = mainCam.fov;
    reflCam.near = mainCam.near;
    reflCam.far = mainCam.far;
    reflCam.updateProjectionMatrix();
  }
  reflCam.updateMatrixWorld();
}

export function computeTextureMatrix(
  reflCam: THREE.PerspectiveCamera,
  outMatrix: THREE.Matrix4,
): THREE.Matrix4 {
  outMatrix.copy(BIAS_MATRIX);
  outMatrix.multiply(reflCam.projectionMatrix);
  outMatrix.multiply(reflCam.matrixWorldInverse);
  return outMatrix;
}

export function computeHorizonScreenY(
  mainCam: THREE.PerspectiveCamera,
  waterY: number,
  waterFarZ: number,
  scratch: THREE.Vector3,
): number {
  scratch.set(0, waterY, waterFarZ).project(mainCam);
  const screenY = scratch.y * 0.5 + 0.5;
  return Math.min(0.95, Math.max(0.05, screenY));
}

export class StageEnvironment {
  private readonly skyScene: THREE.Scene;
  private readonly skyCamera: THREE.OrthographicCamera;
  private readonly skyGeometry: THREE.PlaneGeometry;
  private readonly skyMaterial: THREE.ShaderMaterial;

  private readonly waterScene: THREE.Scene;
  private readonly waterGeometry: THREE.PlaneGeometry;
  private readonly waterMaterial: THREE.ShaderMaterial;
  private readonly foliage: ForegroundFoliage;

  private readonly reflCamera: THREE.PerspectiveCamera;
  private readonly textureMatrix = new THREE.Matrix4();
  private readonly horizonScratch = new THREE.Vector3();
  private readonly wakeTracker = new WakeTracker();
  private readonly wakeUniforms: THREE.Vector4[];

  private reflectionTarget: THREE.WebGLRenderTarget | null = null;
  private active = false;
  private theme: StageThemePalette = getStageTheme('dusk-marsh');
  private rtWidth = 1;
  private rtHeight = 1;

  constructor() {
    this.wakeUniforms = Array.from(
      { length: MAX_WAKES },
      () => new THREE.Vector4(0, 0, 99.0, 0),
    );

    // 1. Sky backdrop (fullscreen quad)
    this.skyScene = new THREE.Scene();
    this.skyCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.skyGeometry = new THREE.PlaneGeometry(2, 2);
    this.skyMaterial = new THREE.ShaderMaterial({
      vertexShader: SKY_VERTEX_SHADER,
      fragmentShader: SKY_FRAGMENT_SHADER,
      depthWrite: false,
      depthTest: false,
      uniforms: {
        uTime: { value: 0 },
        uAspect: { value: 16 / 9 },
        uHorizonScreenY: { value: 0.41 },
        uAudioEnergy: { value: 0 },
        uBass: { value: 0 },
        uSkyZenith: { value: new THREE.Color() },
        uSkyUpper: { value: new THREE.Color() },
        uSkyMid: { value: new THREE.Color() },
        uSkyHorizon: { value: new THREE.Color() },
        uSunGlow: { value: new THREE.Color() },
        uTreelineColor: { value: new THREE.Color() },
        uTreelineHeight: { value: 0.068 },
        uTreelineDensity: { value: 1.0 },
        uSunX: { value: 0.52 },
        uSunElevation: { value: 0.042 },
        uCloudCoverage: { value: 0.56 },
        uMistDensity: { value: 0.72 },
        uMountainHeight: { value: 0.24 },
        uTreeStyle: { value: 0.12 },
        uStarVisibility: { value: 0.18 },
        uMoonPresence: { value: 0.0 },
        uLandscapeSeed: { value: 1.37 },
      },
    });
    const skyMesh = new THREE.Mesh(this.skyGeometry, this.skyMaterial);
    skyMesh.frustumCulled = false;
    this.skyScene.add(skyMesh);

    // 2. Horizontal reflective water plane at y = Y_WATER
    this.waterScene = new THREE.Scene();
    const waterDepth = Z_WATER_NEAR - Z_WATER_FAR;
    this.waterGeometry = new THREE.PlaneGeometry(WATER_WIDTH, waterDepth, 1, 1);
    this.waterGeometry.rotateX(-Math.PI / 2);
    this.waterMaterial = new THREE.ShaderMaterial({
      vertexShader: WATER_VERTEX_SHADER,
      fragmentShader: WATER_FRAGMENT_SHADER,
      transparent: false,
      depthWrite: true,
      depthTest: true,
      uniforms: {
        uTextureMatrix: { value: this.textureMatrix },
        uReflectionMap: { value: null },
        uTime: { value: 0 },
        uAspect: { value: 16 / 9 },
        uHorizonScreenY: { value: 0.41 },
        uBass: { value: 0 },
        uAudioEnergy: { value: 0 },
        uSkyZenith: { value: new THREE.Color() },
        uSkyUpper: { value: new THREE.Color() },
        uSkyMid: { value: new THREE.Color() },
        uSkyHorizon: { value: new THREE.Color() },
        uSunGlow: { value: new THREE.Color() },
        uWaterTint: { value: new THREE.Color() },
        uWaterDeep: { value: new THREE.Color() },
        uTreelineColor: { value: new THREE.Color() },
        uTreelineHeight: { value: 0.068 },
        uTreelineDensity: { value: 1.0 },
        uSunX: { value: 0.52 },
        uSunElevation: { value: 0.042 },
        uCloudCoverage: { value: 0.56 },
        uMistDensity: { value: 0.72 },
        uMountainHeight: { value: 0.24 },
        uTreeStyle: { value: 0.12 },
        uStarVisibility: { value: 0.18 },
        uMoonPresence: { value: 0.0 },
        uWaterCalmness: { value: 0.62 },
        uLandscapeSeed: { value: 1.37 },
        uWakes: { value: this.wakeUniforms },
      },
    });
    const waterMesh = new THREE.Mesh(this.waterGeometry, this.waterMaterial);
    waterMesh.position.set(0, Y_WATER, (Z_WATER_NEAR + Z_WATER_FAR) * 0.5);
    waterMesh.frustumCulled = false;
    this.waterScene.add(waterMesh);

    this.foliage = new ForegroundFoliage();
    this.reflCamera = new THREE.PerspectiveCamera(45, 16 / 9, 0.5, 600);
    this.applyThemeUniforms(this.theme);
  }

  public isActive(): boolean {
    return this.active;
  }

  public activate(width: number, height: number): void {
    this.active = true;
    this.ensureRenderTarget(width, height);
  }

  public deactivate(): void {
    this.active = false;
    this.wakeTracker.reset();
    if (this.reflectionTarget) {
      this.reflectionTarget.dispose();
      this.reflectionTarget = null;
      this.waterMaterial.uniforms.uReflectionMap.value = null;
    }
  }

  public setTheme(themeId: StageTheme): void {
    this.setPalette(getStageTheme(themeId));
  }

  /** Applies a resolved palette (built-in or a generated Random roll). */
  public setPalette(palette: StageThemePalette): void {
    this.theme = palette;
    this.applyThemeUniforms(this.theme);
  }

  public getTheme(): StageThemePalette {
    return this.theme;
  }

  public resize(width: number, height: number): void {
    if (!this.active) return;
    this.ensureRenderTarget(width, height);
  }

  private ensureRenderTarget(width: number, height: number): void {
    const rw = Math.max(1, Math.floor(width * 0.5));
    const rh = Math.max(1, Math.floor(height * 0.5));
    if (this.reflectionTarget && this.rtWidth === rw && this.rtHeight === rh) {
      return;
    }
    if (this.reflectionTarget) {
      this.reflectionTarget.dispose();
    }
    this.rtWidth = rw;
    this.rtHeight = rh;
    this.reflectionTarget = new THREE.WebGLRenderTarget(rw, rh, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      depthBuffer: true,
      stencilBuffer: false,
    });
    this.waterMaterial.uniforms.uReflectionMap.value = this.reflectionTarget.texture;
  }

  private applyThemeUniforms(p: StageThemePalette): void {
    const s = this.skyMaterial.uniforms;
    (s.uSkyZenith.value as THREE.Color).setRGB(p.skyZenith[0], p.skyZenith[1], p.skyZenith[2]);
    (s.uSkyUpper.value as THREE.Color).setRGB(p.skyUpper[0], p.skyUpper[1], p.skyUpper[2]);
    (s.uSkyMid.value as THREE.Color).setRGB(p.skyMid[0], p.skyMid[1], p.skyMid[2]);
    (s.uSkyHorizon.value as THREE.Color).setRGB(p.skyHorizon[0], p.skyHorizon[1], p.skyHorizon[2]);
    (s.uSunGlow.value as THREE.Color).setRGB(p.sunGlow[0], p.sunGlow[1], p.sunGlow[2]);
    (s.uTreelineColor.value as THREE.Color).setRGB(
      p.treelineColor[0],
      p.treelineColor[1],
      p.treelineColor[2],
    );
    s.uTreelineHeight.value = p.treelineHeight;
    s.uTreelineDensity.value = p.treelineDensity;
    s.uSunX.value = p.sunX;
    s.uSunElevation.value = p.sunElevation;
    s.uCloudCoverage.value = p.cloudCoverage;
    s.uMistDensity.value = p.mistDensity;
    s.uMountainHeight.value = p.mountainHeight;
    s.uTreeStyle.value = p.treeStyle;
    s.uStarVisibility.value = p.starVisibility;
    s.uMoonPresence.value = p.moonPresence;
    s.uLandscapeSeed.value = p.landscapeSeed;

    const w = this.waterMaterial.uniforms;
    (w.uSkyZenith.value as THREE.Color).setRGB(p.skyZenith[0], p.skyZenith[1], p.skyZenith[2]);
    (w.uSkyUpper.value as THREE.Color).setRGB(p.skyUpper[0], p.skyUpper[1], p.skyUpper[2]);
    (w.uSkyMid.value as THREE.Color).setRGB(p.skyMid[0], p.skyMid[1], p.skyMid[2]);
    (w.uSkyHorizon.value as THREE.Color).setRGB(p.skyHorizon[0], p.skyHorizon[1], p.skyHorizon[2]);
    (w.uSunGlow.value as THREE.Color).setRGB(p.sunGlow[0], p.sunGlow[1], p.sunGlow[2]);
    (w.uWaterTint.value as THREE.Color).setRGB(p.waterTint[0], p.waterTint[1], p.waterTint[2]);
    (w.uWaterDeep.value as THREE.Color).setRGB(p.waterDeep[0], p.waterDeep[1], p.waterDeep[2]);
    (w.uTreelineColor.value as THREE.Color).setRGB(
      p.treelineColor[0],
      p.treelineColor[1],
      p.treelineColor[2],
    );
    w.uTreelineHeight.value = p.treelineHeight;
    w.uTreelineDensity.value = p.treelineDensity;
    w.uSunX.value = p.sunX;
    w.uSunElevation.value = p.sunElevation;
    w.uCloudCoverage.value = p.cloudCoverage;
    w.uMistDensity.value = p.mistDensity;
    w.uMountainHeight.value = p.mountainHeight;
    w.uTreeStyle.value = p.treeStyle;
    w.uStarVisibility.value = p.starVisibility;
    w.uMoonPresence.value = p.moonPresence;
    w.uWaterCalmness.value = p.waterCalmness;
    w.uLandscapeSeed.value = p.landscapeSeed;

    this.foliage.applyTheme(p);
  }

  public renderStage(
    renderer: THREE.WebGLRenderer,
    mainCam: THREE.PerspectiveCamera,
    flockScene: THREE.Scene,
    flockMesh: THREE.InstancedMesh,
    flockUniforms: MurmurationUniforms,
    sim: FlockSimulation,
    audio: AudioFrame,
    dt: number,
    elapsedSec: number,
    stepWakes: boolean,
  ): void {
    if (!this.reflectionTarget) {
      const size = renderer.getSize(new THREE.Vector2());
      this.ensureRenderTarget(size.x, size.y);
    }

    mainCam.updateMatrixWorld();
    const horizonScreenY = computeHorizonScreenY(mainCam, Y_WATER, Z_WATER_FAR, this.horizonScratch);
    const bass = audio.isSilent ? 0 : audio.bass;
    const energy = audio.isSilent ? 0 : audio.energy;

    // Update sky uniforms
    const s = this.skyMaterial.uniforms;
    s.uTime.value = elapsedSec;
    s.uAspect.value = mainCam.aspect;
    s.uHorizonScreenY.value = horizonScreenY;
    s.uAudioEnergy.value = energy;
    s.uBass.value = bass;

    // Update wakes (zero heap allocations; always advance/expire active wakes even when flock is faded out)
    if (stepWakes) {
      this.wakeTracker.update(dt, sim.visibilityAlpha > 0.01 ? flockMesh.count : 0, sim.pos);
    }
    const wd = this.wakeTracker.data;
    for (let i = 0; i < MAX_WAKES; i++) {
      const o = i * 4;
      this.wakeUniforms[i].set(wd[o], wd[o + 1], wd[o + 2], wd[o + 3]);
    }

    // Update mirrored reflection camera & projective texture matrix
    syncReflectionCamera(mainCam, this.reflCamera, Y_WATER);
    computeTextureMatrix(this.reflCamera, this.textureMatrix);

    // Update water uniforms
    const w = this.waterMaterial.uniforms;
    w.uTime.value = elapsedSec;
    w.uAspect.value = mainCam.aspect;
    w.uHorizonScreenY.value = horizonScreenY;
    w.uBass.value = bass;
    w.uAudioEnergy.value = energy;

    // Update foreground reeds & dusk air motes
    this.foliage.update(elapsedSec, mainCam.aspect, bass, energy);

    // Update starling dusk rim-tint uniform
    const rim = this.theme.starlingRimTint;
    (flockUniforms.uStageTint.value as THREE.Color).setRGB(rim[0], rim[1], rim[2]);
    flockUniforms.uStageTintStrength.value = 0.28;

    const showFlock = flockMesh.count > 0 && sim.visibilityAlpha > 0.001;
    flockMesh.visible = showFlock;

    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;

    // Pass 1: Planar bird reflection into half-res transparent render target
    renderer.setRenderTarget(this.reflectionTarget);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, true, false);
    if (showFlock) {
      flockUniforms.uClipWaterY.value = Y_WATER;
      renderer.render(flockScene, this.reflCamera);
      flockUniforms.uClipWaterY.value = -9999.0;
    }

    // Pass 2: Main framebuffer opaque clear + Sky & Distant Treeline
    renderer.setRenderTarget(null);
    renderer.setClearColor(0x000000, 1);
    renderer.clear(true, true, false);
    renderer.render(this.skyScene, this.skyCamera);

    // Pass 3: Reflective Water Surface, Wakes & Marsh Shoreline/Reeds
    renderer.render(this.waterScene, mainCam);

    // Pass 4: Main 3D Flock on top
    if (showFlock) {
      renderer.render(flockScene, mainCam);
    }

    // Pass 5: Foreground 3D botanical reed/cattail silhouettes & dusk motes
    renderer.render(this.foliage.scene, this.foliage.camera);

    renderer.autoClear = prevAutoClear;
    flockMesh.visible = true;
  }

  public dispose(): void {
    this.deactivate();
    this.skyGeometry.dispose();
    this.skyMaterial.dispose();
    this.waterGeometry.dispose();
    this.waterMaterial.dispose();
    this.foliage.dispose();
  }
}
