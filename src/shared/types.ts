import { type LanguageSetting, isLanguageSetting } from './i18n.ts';

export interface AudioFrame {
  bass: number;           // 0..1 normalized (30–250 Hz)
  mid: number;            // 0..1 normalized (250–2000 Hz)
  high: number;           // 0..1 normalized (2000–12000 Hz)
  energy: number;         // 0..1 overall smoothed energy
  beat: number;           // 0..1 decaying onset impulse (1.0 on beat hit)
  pulse?: number;         // 0..1 continuous fast-attack / smooth-release groove envelope
  bpm?: number;           // stabilized comb-filter + hysteresis tempo in BPM (0 when beatless/silent)
  bpmConfidence?: number; // 0..1 rhythmic periodicity confidence
  arousal?: number;       // 0..1 rolling calm <-> intense mood score
  valence?: number;       // 0..1 rolling dark/warm <-> bright/uplifting mood score
  isSilent: boolean;      // true after RMS < -55 dBFS for 8 continuous seconds
  captureEpochMs: number; // Unix epoch ms when WASAPI packet was read
}

export interface AudioStatus {
  state: 'listening' | 'silent' | 'no_device' | 'error';
  deviceName: string | null;
  detail: string | null;
}

export interface CursorState {
  nx: number;       // -1..1 normalized X across overlay screen (-1 left, +1 right)
  ny: number;       // -1..1 normalized Y across overlay screen (-1 bottom, +1 top)
  active: boolean;  // true when cursor is inside the overlay monitor bounds
}

export interface DisplayInfo {
  id: string;
  index: number;
  x: number;
  y: number;
  width: number;
  height: number;
  isPrimary: boolean;
}

export type LayerModeSetting = 'desktop' | 'topmost' | 'stage';
export type StageTheme = 'dusk-marsh' | 'twilight-lake' | 'golden-estuary' | 'random';

export const MAX_FLOCK_SIZE = 12000;

export interface AppConfig {
  paused: boolean;
  visualMode: 'starlings' | 'luminous';
  layerMode: LayerModeSetting;
  stageTheme: StageTheme;
  starlingTint: 'dark' | 'light';
  opacity: number;                    // 0.2..1.0
  flockSize: number;                  // 300..12000 (fixed count, or max cap when dynamicFlockSize is true)
  birdScale: number;                  // 0.25..1.20 visual bird size multiplier
  dynamicFlockSize: boolean;          // smoothly scale active flock size with musical mood
  cursorInteract: boolean;            // hybrid cursor interaction (slow swirl / fast falcon scatter)
  showHud: boolean;                   // show compact live mood/movement HUD panel above taskbar
  sensitivity: number;                // 0.3..2.5
  silenceBehavior: 'fade' | 'glide';
  language: LanguageSetting;          // 'auto' follows the Windows display language
  displayId: string | null;           // null = primary display
}

export const DEFAULT_CONFIG: AppConfig = {
  paused: false,
  visualMode: 'starlings',
  layerMode: 'desktop',
  stageTheme: 'dusk-marsh',
  starlingTint: 'dark',
  opacity: 0.92,
  flockSize: 6000,
  birdScale: 0.42,
  dynamicFlockSize: true,
  cursorInteract: true,
  showHud: false,
  sensitivity: 1.0,
  silenceBehavior: 'fade',
  language: 'auto',
  displayId: null,
};

function clampLayerMode(value: unknown): LayerModeSetting {
  if (value === 'topmost' || value === 'stage') {
    return value;
  }
  return 'desktop';
}

function clampStageTheme(value: unknown): StageTheme {
  if (value === 'twilight-lake' || value === 'golden-estuary' || value === 'random') {
    return value;
  }
  return 'dusk-marsh';
}

export function clampConfig(cfg: Partial<AppConfig>): AppConfig {
  const opacity =
    typeof cfg.opacity === 'number' && Number.isFinite(cfg.opacity)
      ? Math.round(Math.min(1.0, Math.max(0.2, cfg.opacity)) * 100) / 100
      : DEFAULT_CONFIG.opacity;

  const flockSize =
    typeof cfg.flockSize === 'number' && Number.isFinite(cfg.flockSize)
      ? Math.min(MAX_FLOCK_SIZE, Math.max(300, Math.round(cfg.flockSize)))
      : DEFAULT_CONFIG.flockSize;

  const birdScale =
    typeof cfg.birdScale === 'number' && Number.isFinite(cfg.birdScale)
      ? Math.round(Math.min(1.2, Math.max(0.25, cfg.birdScale)) * 100) / 100
      : DEFAULT_CONFIG.birdScale;

  const sensitivity =
    typeof cfg.sensitivity === 'number' && Number.isFinite(cfg.sensitivity)
      ? Math.round(Math.min(2.5, Math.max(0.3, cfg.sensitivity)) * 100) / 100
      : DEFAULT_CONFIG.sensitivity;

  return {
    paused: Boolean(cfg.paused),
    visualMode: cfg.visualMode === 'luminous' ? 'luminous' : 'starlings',
    layerMode: clampLayerMode(cfg.layerMode),
    stageTheme: clampStageTheme(cfg.stageTheme),
    starlingTint: cfg.starlingTint === 'light' ? 'light' : 'dark',
    opacity,
    flockSize,
    birdScale,
    dynamicFlockSize:
      typeof cfg.dynamicFlockSize === 'boolean'
        ? cfg.dynamicFlockSize
        : DEFAULT_CONFIG.dynamicFlockSize,
    cursorInteract:
      typeof cfg.cursorInteract === 'boolean'
        ? cfg.cursorInteract
        : DEFAULT_CONFIG.cursorInteract,
    showHud: typeof cfg.showHud === 'boolean' ? cfg.showHud : DEFAULT_CONFIG.showHud,
    sensitivity,
    silenceBehavior: cfg.silenceBehavior === 'glide' ? 'glide' : 'fade',
    language: isLanguageSetting(cfg.language) ? cfg.language : DEFAULT_CONFIG.language,
    displayId:
      typeof cfg.displayId === 'string' && cfg.displayId.trim().length > 0
        ? cfg.displayId.trim()
        : null,
  };
}
