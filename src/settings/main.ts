import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { type AppConfig, type AudioStatus, DEFAULT_CONFIG } from '../shared/types.ts';

type SegmentedKey = 'visualMode' | 'starlingTint' | 'dynamicFlockSize' | 'cursorInteract' | 'showHud' | 'silenceBehavior' | 'layerMode';

const SLIDER_DEBOUNCE_MS = 50;

const PAUSE_ICON_PATHS =
  '<rect x="3" y="2.5" width="3.5" height="11" rx="1" /><rect x="9.5" y="2.5" width="3.5" height="11" rx="1" />';
const PLAY_ICON_PATH = '<path d="M4 2.5L13 8L4 13.5V2.5Z" />';

function getEl<T extends Element>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Settings element #${id} not found`);
  }
  return el as unknown as T;
}

const appIconStatus = getEl<HTMLSpanElement>('app-icon-status');
const pauseToggle = getEl<HTMLButtonElement>('pause-toggle');
const pauseIcon = getEl<SVGSVGElement>('pause-icon');
const pauseLabel = getEl<HTMLSpanElement>('pause-label');

const statusBadge = getEl<HTMLDivElement>('audio-status');
const statusLabel = getEl<HTMLSpanElement>('status-label');
const statusDetail = getEl<HTMLSpanElement>('status-detail');

const starlingTintRow = getEl<HTMLDivElement>('starling-tint-row');

const opacitySlider = getEl<HTMLInputElement>('opacity-slider');
const opacityValue = getEl<HTMLSpanElement>('opacity-value');

const flockLabel = getEl<HTMLSpanElement>('flock-label');
const flockSlider = getEl<HTMLInputElement>('flock-slider');
const flockValue = getEl<HTMLSpanElement>('flock-value');

const birdScaleSlider = getEl<HTMLInputElement>('bird-scale-slider');
const birdScaleValue = getEl<HTMLSpanElement>('bird-scale-value');

const sensitivitySlider = getEl<HTMLInputElement>('sensitivity-slider');
const sensitivityValue = getEl<HTMLSpanElement>('sensitivity-value');

const segButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.seg-btn'));

let currentConfig: AppConfig = { ...DEFAULT_CONFIG };
let debounceTimer: number | null = null;
let isSending = false;
let needsResend = false;
let hasLocalEdit = false;

function clampConfig(cfg: Partial<AppConfig>): AppConfig {
  const opacity =
    typeof cfg.opacity === 'number' && Number.isFinite(cfg.opacity)
      ? Math.round(Math.min(1.0, Math.max(0.2, cfg.opacity)) * 100) / 100
      : DEFAULT_CONFIG.opacity;

  const flockSize =
    typeof cfg.flockSize === 'number' && Number.isFinite(cfg.flockSize)
      ? Math.min(12000, Math.max(300, Math.round(cfg.flockSize)))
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
    layerMode: cfg.layerMode === 'topmost' ? 'topmost' : 'desktop',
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
  };
}

function setSliderFill(slider: HTMLInputElement, value: number, min: number, max: number): void {
  const pct = max > min ? ((value - min) / (max - min)) * 100 : 0;
  slider.style.setProperty('--pct', `${Math.min(100, Math.max(0, pct)).toFixed(2)}%`);
}

function formatSensitivity(value: number): string {
  return `${value.toFixed(2).replace(/0$/, '')}×`;
}

function renderConfig(cfg: AppConfig): void {
  appIconStatus.dataset.state = cfg.paused ? 'paused' : 'live';
  appIconStatus.title = cfg.paused ? 'Murmur — Paused' : 'Murmur — Live';

  pauseToggle.setAttribute('aria-pressed', String(cfg.paused));
  pauseLabel.textContent = cfg.paused ? 'Resume' : 'Pause';
  pauseIcon.innerHTML = cfg.paused ? PLAY_ICON_PATH : PAUSE_ICON_PATHS;

  const tintDisabled = cfg.visualMode === 'luminous';
  starlingTintRow.classList.toggle('is-disabled', tintDisabled);

  for (const btn of segButtons) {
    const key = btn.dataset.configKey as SegmentedKey | undefined;
    const val = btn.dataset.value;
    if (!key || !val) continue;

    const isSelected = String(cfg[key]) === val;
    btn.setAttribute('aria-pressed', String(isSelected));

    if (key === 'starlingTint') {
      btn.disabled = tintDisabled;
      btn.setAttribute('aria-disabled', String(tintDisabled));
    }
  }

  opacitySlider.value = String(cfg.opacity);
  opacityValue.textContent = `${Math.round(cfg.opacity * 100)}%`;
  setSliderFill(opacitySlider, cfg.opacity, 0.2, 1.0);

  flockLabel.textContent = cfg.dynamicFlockSize ? 'Max Flock Size' : 'Flock Size';
  flockSlider.value = String(cfg.flockSize);
  flockValue.textContent = cfg.flockSize.toLocaleString('en-US');
  setSliderFill(flockSlider, cfg.flockSize, 300, 12000);

  birdScaleSlider.value = String(cfg.birdScale);
  birdScaleValue.textContent = formatSensitivity(cfg.birdScale);
  setSliderFill(birdScaleSlider, cfg.birdScale, 0.25, 1.2);

  sensitivitySlider.value = String(cfg.sensitivity);
  sensitivityValue.textContent = formatSensitivity(cfg.sensitivity);
  setSliderFill(sensitivitySlider, cfg.sensitivity, 0.3, 2.5);
}

function renderAudioStatus(status: AudioStatus): void {
  const deviceName = status.deviceName?.trim() || null;
  const detail = status.detail?.trim() || null;

  statusBadge.dataset.state = status.state;

  let text: string;
  switch (status.state) {
    case 'listening':
      text = deviceName ? `Listening (${deviceName})` : 'Listening';
      break;
    case 'silent':
      text = deviceName ? `Silent / No Signal (${deviceName})` : 'Silent / No Signal';
      break;
    case 'no_device':
      text = 'No Audio Device';
      break;
    case 'error':
      text = 'Capture Error';
      break;
    default:
      text = 'No Audio Device';
      break;
  }

  statusLabel.textContent = text;
  statusBadge.title = detail ? `${text} — ${detail}` : text;

  if (status.state === 'error' && detail) {
    statusDetail.textContent = detail;
    statusDetail.classList.add('is-visible');
  } else {
    statusDetail.textContent = '';
    statusDetail.classList.remove('is-visible');
  }
}

async function flushConfigUpdate(): Promise<void> {
  if (isSending) {
    needsResend = true;
    return;
  }

  isSending = true;
  try {
    do {
      needsResend = false;
      const payload: AppConfig = { ...currentConfig };
      const saved = await invoke<AppConfig>('update_config', { config: payload });
      if (!needsResend && debounceTimer === null && saved) {
        currentConfig = clampConfig(saved);
        renderConfig(currentConfig);
      }
    } while (needsResend);
  } catch {
    // Non-Tauri browser preview fallback
  } finally {
    isSending = false;
  }
}

function commitConfig(next: AppConfig, immediate: boolean): void {
  hasLocalEdit = true;
  currentConfig = clampConfig(next);
  renderConfig(currentConfig);

  if (immediate) {
    if (debounceTimer !== null) {
      window.clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    void flushConfigUpdate();
    return;
  }

  if (debounceTimer !== null) {
    window.clearTimeout(debounceTimer);
  }
  debounceTimer = window.setTimeout(() => {
    debounceTimer = null;
    void flushConfigUpdate();
  }, SLIDER_DEBOUNCE_MS);
}

pauseToggle.addEventListener('click', () => {
  commitConfig({ ...currentConfig, paused: !currentConfig.paused }, true);
});

for (const btn of segButtons) {
  btn.addEventListener('click', () => {
    const key = btn.dataset.configKey as SegmentedKey | undefined;
    const val = btn.dataset.value;
    if (!key || !val || btn.disabled) return;
    if (String(currentConfig[key]) === val) return;

    const parsedVal =
      key === 'dynamicFlockSize' || key === 'cursorInteract' || key === 'showHud'
        ? val === 'true'
        : val;
    commitConfig({ ...currentConfig, [key]: parsedVal } as AppConfig, true);
  });
}

opacitySlider.addEventListener('input', () => {
  const opacity = Number.parseFloat(opacitySlider.value);
  commitConfig({ ...currentConfig, opacity }, false);
});

opacitySlider.addEventListener('change', () => {
  const opacity = Number.parseFloat(opacitySlider.value);
  commitConfig({ ...currentConfig, opacity }, true);
});

flockSlider.addEventListener('input', () => {
  const flockSize = Number.parseInt(flockSlider.value, 10);
  commitConfig({ ...currentConfig, flockSize }, false);
});

flockSlider.addEventListener('change', () => {
  const flockSize = Number.parseInt(flockSlider.value, 10);
  commitConfig({ ...currentConfig, flockSize }, true);
});

birdScaleSlider.addEventListener('input', () => {
  const birdScale = Number.parseFloat(birdScaleSlider.value);
  commitConfig({ ...currentConfig, birdScale }, false);
});

birdScaleSlider.addEventListener('change', () => {
  const birdScale = Number.parseFloat(birdScaleSlider.value);
  commitConfig({ ...currentConfig, birdScale }, true);
});

sensitivitySlider.addEventListener('input', () => {
  const sensitivity = Number.parseFloat(sensitivitySlider.value);
  commitConfig({ ...currentConfig, sensitivity }, false);
});

sensitivitySlider.addEventListener('change', () => {
  const sensitivity = Number.parseFloat(sensitivitySlider.value);
  commitConfig({ ...currentConfig, sensitivity }, true);
});

async function init(): Promise<void> {
  renderConfig(currentConfig);
  renderAudioStatus({ state: 'no_device', deviceName: null, detail: null });

  try {
    await listen<AppConfig>('config-changed', (event) => {
      if (!event.payload) return;
      if (isSending || debounceTimer !== null) return;
      currentConfig = clampConfig(event.payload);
      renderConfig(currentConfig);
    });

    await listen<AudioStatus>('audio-status', (event) => {
      if (!event.payload) return;
      renderAudioStatus(event.payload);
    });
  } catch {
    // Non-Tauri browser preview fallback
  }

  try {
    const [initialConfig, initialStatus] = await Promise.all([
      invoke<AppConfig>('get_config'),
      invoke<AudioStatus>('get_audio_status'),
    ]);
    if (!hasLocalEdit && initialConfig) {
      currentConfig = clampConfig(initialConfig);
      renderConfig(currentConfig);
    }
    if (initialStatus) {
      renderAudioStatus(initialStatus);
    }
  } catch {
    // Non-Tauri browser preview fallback
  }
}

void init();
