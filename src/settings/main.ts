import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { type Locale, detectSystemLocale, resolveLocale, setLocale, t } from '../shared/i18n.ts';
import {
  type AppConfig,
  type AudioStatus,
  type DisplayInfo,
  DEFAULT_CONFIG,
  clampConfig,
} from '../shared/types.ts';

type SegmentedKey =
  | 'visualMode'
  | 'starlingTint'
  | 'dynamicFlockSize'
  | 'cursorInteract'
  | 'showHud'
  | 'silenceBehavior'
  | 'layerMode'
  | 'stageTheme'
  | 'language';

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
const stageThemeRow = getEl<HTMLDivElement>('stage-theme-row');
const displayRow = getEl<HTMLDivElement>('display-row');
const displayMap = getEl<HTMLDivElement>('display-map');
const displayMeta = getEl<HTMLSpanElement>('display-meta');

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
let systemLocale: Locale = 'en';
let lastAudioStatus: AudioStatus = { state: 'no_device', deviceName: null, detail: null };
let availableDisplays: DisplayInfo[] = [];

function resolveActiveDisplayId(displays: DisplayInfo[], configuredId: string | null): string | null {
  if (configuredId && displays.some((d) => d.id === configuredId)) {
    return configuredId;
  }
  const primary = displays.find((d) => d.isPrimary) ?? displays[0];
  return primary ? primary.id : null;
}

function renderDisplayMap(): void {
  if (availableDisplays.length <= 1) {
    displayRow.hidden = true;
    return;
  }

  displayRow.hidden = false;
  const activeId = resolveActiveDisplayId(availableDisplays, currentConfig.displayId);
  const activeDisplay = availableDisplays.find((d) => d.id === activeId);
  if (activeDisplay) {
    const suffix = activeDisplay.isPrimary ? ` · ${t('settings.displayPrimary')}` : '';
    displayMeta.textContent = `${activeDisplay.index} · ${activeDisplay.width}×${activeDisplay.height}${suffix}`;
  } else {
    displayMeta.textContent = '';
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const d of availableDisplays) {
    if (d.x < minX) minX = d.x;
    if (d.y < minY) minY = d.y;
    if (d.x + d.width > maxX) maxX = d.x + d.width;
    if (d.y + d.height > maxY) maxY = d.y + d.height;
  }

  const totalW = Math.max(1, maxX - minX);
  const totalH = Math.max(1, maxY - minY);
  const mapW = displayMap.clientWidth || 290;
  const mapH = displayMap.clientHeight || 56;
  const pad = 6;
  const availW = Math.max(20, mapW - pad * 2);
  const availH = Math.max(20, mapH - pad * 2);
  const scale = Math.min(availW / totalW, availH / totalH);
  const offsetX = pad + (availW - totalW * scale) * 0.5;
  const offsetY = pad + (availH - totalH * scale) * 0.5;
  const gap = 2;

  displayMap.innerHTML = '';
  for (const d of availableDisplays) {
    const left = offsetX + (d.x - minX) * scale + gap * 0.5;
    const top = offsetY + (d.y - minY) * scale + gap * 0.5;
    const width = Math.max(22, d.width * scale - gap);
    const height = Math.max(18, d.height * scale - gap);
    const isSelected = d.id === activeId;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'display-tile';
    btn.setAttribute('aria-pressed', String(isSelected));
    btn.style.left = `${left.toFixed(1)}px`;
    btn.style.top = `${top.toFixed(1)}px`;
    btn.style.width = `${width.toFixed(1)}px`;
    btn.style.height = `${height.toFixed(1)}px`;

    const primarySuffix = d.isPrimary ? ` (${t('settings.displayPrimary')})` : '';
    btn.title = `${t('settings.display')} ${d.index} — ${d.width}×${d.height}${primarySuffix}`;

    const num = document.createElement('span');
    num.className = 'display-tile-num';
    num.textContent = String(d.index);
    btn.appendChild(num);

    if (width >= 54 && height >= 30) {
      const res = document.createElement('span');
      res.className = 'display-tile-res';
      res.textContent = `${d.width}×${d.height}`;
      btn.appendChild(res);
    }

    if (d.isPrimary) {
      const star = document.createElement('span');
      star.className = 'display-tile-primary';
      star.textContent = '★';
      star.setAttribute('aria-hidden', 'true');
      btn.appendChild(star);
    }

    btn.addEventListener('click', () => {
      if (d.id === activeId) return;
      commitConfig({ ...currentConfig, displayId: d.id }, true);
    });

    displayMap.appendChild(btn);
  }
}

function setSliderFill(slider: HTMLInputElement, value: number, min: number, max: number): void {
  const pct = max > min ? ((value - min) / (max - min)) * 100 : 0;
  slider.style.setProperty('--pct', `${Math.min(100, Math.max(0, pct)).toFixed(2)}%`);
}

function formatSensitivity(value: number): string {
  return `${value.toFixed(2).replace(/0$/, '')}×`;
}

function renderConfig(cfg: AppConfig): void {
  if (setLocale(resolveLocale(cfg.language, systemLocale))) {
    renderAudioStatus(lastAudioStatus);
  }

  appIconStatus.dataset.state = cfg.paused ? 'paused' : 'live';
  appIconStatus.title = t(cfg.paused ? 'app.paused' : 'app.live');

  pauseToggle.setAttribute('aria-pressed', String(cfg.paused));
  pauseLabel.textContent = t(cfg.paused ? 'common.resume' : 'common.pause');
  pauseIcon.innerHTML = cfg.paused ? PLAY_ICON_PATH : PAUSE_ICON_PATHS;

  const tintDisabled = cfg.visualMode === 'luminous';
  starlingTintRow.classList.toggle('is-disabled', tintDisabled);

  const stageThemeDisabled = cfg.layerMode !== 'stage';
  stageThemeRow.classList.toggle('is-disabled', stageThemeDisabled);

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
    if (key === 'stageTheme') {
      btn.disabled = stageThemeDisabled;
      btn.setAttribute('aria-disabled', String(stageThemeDisabled));
    }
  }

  opacitySlider.value = String(cfg.opacity);
  opacityValue.textContent = `${Math.round(cfg.opacity * 100)}%`;
  setSliderFill(opacitySlider, cfg.opacity, 0.2, 1.0);

  flockLabel.textContent = t(cfg.dynamicFlockSize ? 'settings.maxFlockSize' : 'settings.flockSize');
  flockSlider.value = String(cfg.flockSize);
  flockValue.textContent = cfg.flockSize.toLocaleString('en-US');
  setSliderFill(flockSlider, cfg.flockSize, 300, 12000);

  birdScaleSlider.value = String(cfg.birdScale);
  birdScaleValue.textContent = formatSensitivity(cfg.birdScale);
  setSliderFill(birdScaleSlider, cfg.birdScale, 0.25, 1.2);

  sensitivitySlider.value = String(cfg.sensitivity);
  sensitivityValue.textContent = formatSensitivity(cfg.sensitivity);
  setSliderFill(sensitivitySlider, cfg.sensitivity, 0.3, 2.5);

  renderDisplayMap();
}

/** Translates the one status detail Rust produces in prose; OS error text stays as-is. */
function localizeDetail(detail: string | null): string | null {
  return detail === 'Switching audio device' ? t('status.switchingDevice') : detail;
}

function renderAudioStatus(status: AudioStatus): void {
  lastAudioStatus = status;
  const deviceName = status.deviceName?.trim() || null;
  const detail = localizeDetail(status.detail?.trim() || null);

  statusBadge.dataset.state = status.state;

  let text: string;
  switch (status.state) {
    case 'listening':
      text = deviceName ? t('status.listeningDevice', { device: deviceName }) : t('status.listening');
      break;
    case 'silent':
      text = deviceName ? t('status.silentDevice', { device: deviceName }) : t('status.silent');
      break;
    case 'no_device':
      text = t('status.noDevice');
      break;
    case 'error':
      text = t('status.error');
      break;
    default:
      text = t('status.noDevice');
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
  systemLocale = await detectSystemLocale();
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
    const [initialConfig, initialStatus, displays] = await Promise.all([
      invoke<AppConfig>('get_config'),
      invoke<AudioStatus>('get_audio_status'),
      invoke<DisplayInfo[]>('get_displays'),
    ]);
    if (Array.isArray(displays)) {
      availableDisplays = displays;
    }
    if (!hasLocalEdit && initialConfig) {
      currentConfig = clampConfig(initialConfig);
      renderConfig(currentConfig);
    } else {
      renderDisplayMap();
    }
    if (initialStatus) {
      renderAudioStatus(initialStatus);
    }
  } catch {
    // Non-Tauri browser preview fallback
  }
  window.addEventListener('focus', () => {
    void invoke<DisplayInfo[]>('get_displays')
      .then((displays) => {
        if (Array.isArray(displays)) {
          availableDisplays = displays;
          renderDisplayMap();
        }
      })
      .catch(() => {});
  });
}

void init();
