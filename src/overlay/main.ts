import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { type AppConfig, type AudioFrame, type CursorState, DEFAULT_CONFIG, clampConfig } from '../shared/types.ts';
import { FlockSimulation } from './sim/flock.ts';
import { MAX_BIRDS, MurmurationRenderer } from './render/renderer.ts';
import { OverlayHud } from './hud.ts';
import { type Locale, detectSystemLocale, resolveLocale, setLocale } from '../shared/i18n.ts';
import { StageControls } from './stageControls.ts';
import { StaticFrameGate } from './staticFrameGate.ts';

export interface MurmurationTelemetry {
  lastBeatLatencyMs: number;
  avgBeatLatencyMs: number;
  maxBeatLatencyMs: number;
  beatSamples: number;
  fps: number;
  isHalted: boolean;
}

declare global {
  interface Window {
    __MURMURATION_TELEMETRY__?: MurmurationTelemetry;
  }
}

const STALE_FRAME_TIMEOUT_MS = 500;
// Cap rendering to 60 FPS on high-refresh monitors (120–240Hz) to avoid unnecessary
// full-screen transparent DWM compositing; 1.5 ms tolerance avoids skipping frames on 60Hz panels.
const MIN_FRAME_INTERVAL_MS = 1000 / 60 - 1.5;

function makeSilentAudio(): AudioFrame {
  return {
    bass: 0,
    mid: 0,
    high: 0,
    energy: 0,
    beat: 0,
    pulse: 0,
    bpm: 0,
    bpmConfidence: 0,
    arousal: 0,
    valence: 0.5,
    isSilent: true,
    captureEpochMs: 0,
  };
}

const canvas = document.getElementById('canvas') as HTMLCanvasElement | null;
if (!canvas) {
  throw new Error('Overlay canvas element #canvas not found');
}

const renderer = new MurmurationRenderer(canvas);
const sim = new FlockSimulation(MAX_BIRDS);
const hud = new OverlayHud();
const staticFrameGate = new StaticFrameGate();
const stageControls = new StageControls({
  onLocalConfigPatch: (patch) => {
    applyConfig({ ...config, ...patch });
  },
  onRerollRandomTheme: () => {
    if (!renderer.rerollRandomTheme()) return;
    staticFrameGate.markDirty();
    if (isStageMode() && telemetry.isHalted && staticFrameGate.consume()) {
      renderer.renderStaticStage(sim, currentAudio);
    }
  },
  onLocalToggleStage: () => {
    applyConfig({
      ...config,
      layerMode: config.layerMode === 'stage' ? 'desktop' : 'stage',
    });
  },
});

let config: AppConfig = { ...DEFAULT_CONFIG };
let systemLocale: Locale = 'en';
let isOccluded = false;
let isDocumentHidden = typeof document !== 'undefined' ? document.hidden : false;
let currentAudio: AudioFrame = makeSilentAudio();
let lastFrameTime = performance.now();
let lastLoopTime = 0;
let rafId: number | null = null;

// Latency & FPS telemetry
const telemetry: MurmurationTelemetry = {
  lastBeatLatencyMs: 0,
  avgBeatLatencyMs: 0,
  maxBeatLatencyMs: 0,
  beatSamples: 0,
  fps: 0,
  isHalted: false,
};
window.__MURMURATION_TELEMETRY__ = telemetry;

let totalBeatLatencyMs = 0;
let lastMeasuredEpochMs = 0;
let lastTelemetryLogTime = 0;
let fpsFrameCount = 0;
let fpsWindowStart = performance.now();

function isStageMode(): boolean {
  return config.layerMode === 'stage';
}

function canRun(): boolean {
  if (config.paused || isOccluded || isDocumentHidden) {
    return false;
  }
  // In Stage mode, keep the RAF loop alive during silence fade so sky & water stay animated
  if (
    !isStageMode() &&
    config.silenceBehavior === 'fade' &&
    currentAudio.isSilent &&
    sim.visibilityAlpha <= 0.001
  ) {
    return false;
  }
  return true;
}

function haltRendering(): void {
  const wasRunning = rafId !== null || !telemetry.isHalted;
  if (rafId !== null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
  telemetry.isHalted = true;
  telemetry.fps = 0;
  hud.setVisible(false);
  if (isStageMode()) {
    // Draw the scenic frame once per change while paused & visible; skip when hidden/occluded.
    if (!isOccluded && !isDocumentHidden) {
      if (wasRunning) staticFrameGate.markDirty();
      if (staticFrameGate.consume()) {
        renderer.renderStaticStage(sim, currentAudio);
      }
    }
  } else {
    renderer.clear();
  }
}

function ensureLoopRunning(): void {
  if (!canRun()) {
    haltRendering();
    return;
  }
  if (rafId === null) {
    telemetry.isHalted = false;
    lastLoopTime = performance.now();
    fpsWindowStart = lastLoopTime;
    fpsFrameCount = 0;
    rafId = requestAnimationFrame(tick);
  }
}

// Camera frustum half-height at z = 0 (camera at y=2, z=128, fov=45deg)
const FRUSTUM_HALF_H = 128 * Math.tan((45 * Math.PI) / 360);

function applyCursorNdc(nx: number, ny: number, active: boolean): void {
  if (!config.cursorInteract || !active) {
    sim.setCursor(0, 0, false);
    return;
  }
  const aspect = window.innerWidth / Math.max(1, window.innerHeight);
  const worldX = nx * FRUSTUM_HALF_H * aspect;
  const worldY = 2.0 + ny * FRUSTUM_HALF_H;
  sim.setCursor(worldX, worldY, true);
}

function applyConfig(next: AppConfig): void {
  config = clampConfig(next);
  if (setLocale(resolveLocale(config.language, systemLocale))) {
    hud.refresh();
  }
  sim.setCount(config.flockSize, config.dynamicFlockSize);
  if (!config.cursorInteract) {
    sim.setCursor(0, 0, false);
  }
  renderer.updateConfig(config);
  stageControls.updateConfig(config);
  hud.setBottomReserve(stageControls.reservedBottomPx());
  staticFrameGate.markDirty();
  if (canRun()) {
    hud.setVisible(config.showHud);
    ensureLoopRunning();
  } else {
    haltRendering();
  }
}

function tick(now: number): void {
  rafId = null;

  if (config.paused || isOccluded || isDocumentHidden) {
    haltRendering();
    return;
  }

  // Throttle on high-refresh-rate monitors (>60Hz) before stepping or submitting WebGL work
  if (lastLoopTime > 0 && now - lastLoopTime < MIN_FRAME_INTERVAL_MS) {
    rafId = requestAnimationFrame(tick);
    return;
  }

  const rawDt = lastLoopTime > 0 ? (now - lastLoopTime) / 1000 : 1 / 60;
  lastLoopTime = now;
  const dt = Math.min(Math.max(rawDt, 0.001), 0.05);

  // 500 ms stale-frame watchdog: smoothly decay active audio to zero-energy silent state
  if (now - lastFrameTime > STALE_FRAME_TIMEOUT_MS) {
    const decay = Math.exp(-8.0 * dt);
    currentAudio.bass = currentAudio.bass * decay < 0.001 ? 0 : currentAudio.bass * decay;
    currentAudio.mid = currentAudio.mid * decay < 0.001 ? 0 : currentAudio.mid * decay;
    currentAudio.high = currentAudio.high * decay < 0.001 ? 0 : currentAudio.high * decay;
    currentAudio.energy = currentAudio.energy * decay < 0.001 ? 0 : currentAudio.energy * decay;
    currentAudio.beat = currentAudio.beat * decay < 0.001 ? 0 : currentAudio.beat * decay;
    const prevPulse = currentAudio.pulse ?? 0;
    currentAudio.pulse = prevPulse * decay < 0.001 ? 0 : prevPulse * decay;
    const prevBpmConf = currentAudio.bpmConfidence ?? 0;
    currentAudio.bpmConfidence = prevBpmConf * decay < 0.001 ? 0 : prevBpmConf * decay;
    const prevArousal = currentAudio.arousal ?? 0;
    currentAudio.arousal = prevArousal * decay < 0.001 ? 0 : prevArousal * decay;
    const prevValence = currentAudio.valence ?? 0.5;
    currentAudio.valence = prevValence + (0.5 - prevValence) * (1 - decay);
    currentAudio.isSilent = true;
  }

  sim.step(
    dt,
    currentAudio,
    config.sensitivity,
    config.silenceBehavior,
    config.dynamicFlockSize,
    isStageMode(),
  );

  if (
    !isStageMode() &&
    config.silenceBehavior === 'fade' &&
    currentAudio.isSilent &&
    sim.visibilityAlpha <= 0.001
  ) {
    haltRendering();
    return;
  }

  renderer.render(sim, currentAudio, dt);
  hud.setVisible(config.showHud);
  hud.update(now, currentAudio, sim.diagnostics, sim.visibilityAlpha);

  // Beat end-to-end latency telemetry
  if (
    !currentAudio.isSilent &&
    currentAudio.beat > 0.7 &&
    currentAudio.captureEpochMs > 0 &&
    currentAudio.captureEpochMs !== lastMeasuredEpochMs
  ) {
    lastMeasuredEpochMs = currentAudio.captureEpochMs;
    const latencyMs = Math.max(0, performance.timeOrigin + performance.now() - currentAudio.captureEpochMs);
    telemetry.lastBeatLatencyMs = latencyMs;
    telemetry.beatSamples += 1;
    totalBeatLatencyMs += latencyMs;
    telemetry.avgBeatLatencyMs = totalBeatLatencyMs / telemetry.beatSamples;
    if (latencyMs > telemetry.maxBeatLatencyMs) {
      telemetry.maxBeatLatencyMs = latencyMs;
    }
    if (now - lastTelemetryLogTime > 3000) {
      lastTelemetryLogTime = now;
      console.debug(
        `[murmuration] beat latency: ${latencyMs.toFixed(1)} ms (avg ${telemetry.avgBeatLatencyMs.toFixed(1)} ms)`,
      );
    }
  }

  fpsFrameCount += 1;
  const fpsElapsed = now - fpsWindowStart;
  if (fpsElapsed >= 1000) {
    telemetry.fps = (fpsFrameCount * 1000) / fpsElapsed;
    fpsFrameCount = 0;
    fpsWindowStart = now;
  }

  rafId = requestAnimationFrame(tick);
}

window.addEventListener('resize', () => {
  renderer.resize(window.innerWidth, window.innerHeight);
  hud.setBottomReserve(stageControls.reservedBottomPx());
  staticFrameGate.markDirty();
  if (isStageMode() && telemetry.isHalted && !isOccluded && !isDocumentHidden && staticFrameGate.consume()) {
    renderer.renderStaticStage(sim, currentAudio);
  }
});

document.addEventListener('visibilitychange', () => {
  isDocumentHidden = document.hidden;
  ensureLoopRunning();
});

// Fallback pointer listener for non-Tauri browser preview
window.addEventListener('pointermove', (e) => {
  if (!config.cursorInteract) return;
  if (stageControls.isPointerOverBar()) {
    sim.setCursor(0, 0, false);
    return;
  }
  const w = Math.max(1, window.innerWidth);
  const h = Math.max(1, window.innerHeight);
  const nx = (e.clientX / w) * 2 - 1;
  const ny = 1 - (e.clientY / h) * 2;
  applyCursorNdc(nx, ny, true);
});

window.addEventListener('pointerleave', () => {
  sim.setCursor(0, 0, false);
});

window.addEventListener('beforeunload', () => {
  haltRendering();
  stageControls.dispose();
  renderer.dispose();
});

async function init(): Promise<void> {
  systemLocale = await detectSystemLocale();
  try {
    const initial = await invoke<AppConfig>('get_config');
    applyConfig(initial);
  } catch {
    const stagePreview = new URLSearchParams(window.location.search).get('stage') === '1';
    applyConfig(
      stagePreview
        ? { ...DEFAULT_CONFIG, layerMode: 'stage', silenceBehavior: 'glide' }
        : DEFAULT_CONFIG,
    );
  }

  try {
    await listen<AudioFrame>('audio-frame', (event) => {
      const payload = event.payload;
      if (!payload) return;
      currentAudio = { ...payload };
      lastFrameTime = performance.now();
      if (!currentAudio.isSilent) {
        ensureLoopRunning();
      }
    });

    await listen<AppConfig>('config-changed', (event) => {
      if (event.payload) {
        applyConfig(event.payload);
      }
    });

    await listen<boolean>('occlusion-changed', (event) => {
      isOccluded = Boolean(event.payload);
      ensureLoopRunning();
    });

    await listen<CursorState>('cursor-move', (event) => {
      const payload = event.payload;
      if (!payload) return;
      applyCursorNdc(payload.nx, payload.ny, Boolean(payload.active));
    });
  } catch {
    // Non-Tauri browser preview fallback
  }

  ensureLoopRunning();
}

void init();
