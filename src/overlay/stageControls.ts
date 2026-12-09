import { invoke } from '@tauri-apps/api/core';
import { t } from '../shared/i18n.ts';
import type { AppConfig, StageTheme } from '../shared/types.ts';

export const STAGE_HOVER_ZONE_PX = 80;
export const STAGE_BAR_AUTO_HIDE_MS = 2500;
/** Must match `#stage-bar { bottom: calc(20px + …) }` in index.html. */
export const STAGE_BAR_BOTTOM_PX = 20;

export type StageKeyAction =
  | { type: 'exit-stage' }
  | { type: 'toggle-local-stage' }
  | { type: 'toggle-pause' }
  | { type: 'set-theme'; theme: StageTheme };

/** Height of a bottom-docked taskbar that may draw over the Stage window (0 if none). */
export function bottomTaskbarInsetPx(): number {
  if (typeof window === 'undefined' || !window.screen) return 0;
  const inset = window.screen.height - window.screen.availHeight;
  return Number.isFinite(inset) && inset > 0 ? inset : 0;
}

export function isInBottomHoverZone(
  clientY: number,
  viewportHeight: number,
  bottomInsetPx = 0,
): boolean {
  const inset = Number.isFinite(bottomInsetPx) && bottomInsetPx > 0 ? bottomInsetPx : 0;
  return clientY >= viewportHeight - inset - STAGE_HOVER_ZONE_PX;
}

export function resolveStageKeyAction(
  key: string,
  isStage: boolean,
  isTauri: boolean,
): StageKeyAction | null {
  if (key === 'F11') {
    if (!isTauri) {
      return { type: 'toggle-local-stage' };
    }
    return isStage ? { type: 'exit-stage' } : null;
  }
  if (!isStage) return null;

  switch (key) {
    case 'Escape':
      return { type: 'exit-stage' };
    case ' ':
      return { type: 'toggle-pause' };
    case '1':
      return { type: 'set-theme', theme: 'dusk-marsh' };
    case '2':
      return { type: 'set-theme', theme: 'twilight-lake' };
    case '3':
      return { type: 'set-theme', theme: 'golden-estuary' };
    case '4':
      return { type: 'set-theme', theme: 'random' };
    default:
      return null;
  }
}

/** Choosing Random while Random is already active re-rolls the palette instead. */
export function isRandomThemeReroll(
  requested: StageTheme,
  current: StageTheme | undefined,
): boolean {
  return requested === 'random' && current === 'random';
}

export interface StageControlsCallbacks {
  onLocalConfigPatch: (patch: Partial<AppConfig>) => void;
  onLocalToggleStage: () => void;
  onRerollRandomTheme: () => void;
}

export class StageControls {
  private readonly barEl: HTMLElement | null;
  private readonly themeBtns: HTMLButtonElement[];
  private readonly pauseBtn: HTMLButtonElement | null;
  private readonly visualBtn: HTMLButtonElement | null;
  private readonly settingsBtn: HTMLButtonElement | null;
  private readonly exitBtn: HTMLButtonElement | null;
  private readonly callbacks: StageControlsCallbacks;

  private isStage = false;
  private bottomInset = 0;
  private pointerOverBar = false;
  private hideTimer: number | null = null;
  private currentConfig: AppConfig | null = null;

  private readonly handlePointerMove = (e: PointerEvent): void => {
    if (!this.isStage || !this.barEl) return;
    if (
      this.pointerOverBar ||
      isInBottomHoverZone(e.clientY, window.innerHeight, this.bottomInset)
    ) {
      this.showBar();
    } else {
      this.scheduleHide();
    }
  };

  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    if (e.repeat) return;
    if (e.key === ' ' && document.activeElement instanceof HTMLButtonElement) return;
    const isTauri = '__TAURI_INTERNALS__' in window;
    const action = resolveStageKeyAction(e.key, this.isStage, isTauri);
    if (!action) return;
    e.preventDefault();

    switch (action.type) {
      case 'exit-stage':
        void this.dispatchExitStage();
        break;
      case 'toggle-local-stage':
        this.callbacks.onLocalToggleStage();
        break;
      case 'toggle-pause':
        void this.dispatchTogglePause();
        break;
      case 'set-theme':
        void this.dispatchSetTheme(action.theme);
        break;
    }
  };

  constructor(callbacks: StageControlsCallbacks) {
    this.callbacks = callbacks;
    this.barEl = document.getElementById('stage-bar');
    this.themeBtns = this.barEl
      ? Array.from(this.barEl.querySelectorAll<HTMLButtonElement>('[data-stage-theme]'))
      : [];
    this.pauseBtn = document.getElementById('stage-pause-btn') as HTMLButtonElement | null;
    this.visualBtn = document.getElementById('stage-visual-btn') as HTMLButtonElement | null;
    this.settingsBtn = document.getElementById('stage-settings-btn') as HTMLButtonElement | null;
    this.exitBtn = document.getElementById('stage-exit-btn') as HTMLButtonElement | null;

    if (this.barEl) {
      this.barEl.addEventListener('pointerenter', () => {
        this.pointerOverBar = true;
        this.cancelHide();
      });
      this.barEl.addEventListener('pointerleave', () => {
        this.pointerOverBar = false;
        this.scheduleHide();
      });
    }

    for (const btn of this.themeBtns) {
      btn.addEventListener('click', () => {
        const theme = btn.dataset.stageTheme as StageTheme | undefined;
        if (theme) void this.dispatchSetTheme(theme);
      });
    }
    this.pauseBtn?.addEventListener('click', () => void this.dispatchTogglePause());
    this.visualBtn?.addEventListener('click', () => void this.dispatchToggleVisualMode());
    this.settingsBtn?.addEventListener('click', () => void this.dispatchOpenSettings());
    this.exitBtn?.addEventListener('click', () => void this.dispatchExitStage());

    window.addEventListener('pointermove', this.handlePointerMove);
    window.addEventListener('keydown', this.handleKeyDown);
  }

  /**
   * Bottom area (px) taken by the Stage bar, measured from the viewport bottom
   * to the bar's top edge; 0 outside Stage. Reserved even while the bar is
   * auto-hidden so the HUD doesn't jump when the bar appears.
   */
  public reservedBottomPx(): number {
    if (!this.isStage || !this.barEl) return 0;
    return STAGE_BAR_BOTTOM_PX + this.bottomInset + this.barEl.offsetHeight;
  }

  public isPointerOverBar(): boolean {
    return this.isStage && this.pointerOverBar;
  }

  public updateConfig(cfg: AppConfig): void {
    this.currentConfig = cfg;
    const nextIsStage = cfg.layerMode === 'stage';
    this.isStage = nextIsStage;

    if (this.barEl) {
      this.barEl.classList.toggle('is-mounted', nextIsStage);
      // Keep the bar clear of a topmost Windows taskbar that may overlap Stage's bottom edge.
      this.bottomInset = nextIsStage ? bottomTaskbarInsetPx() : 0;
      this.barEl.style.setProperty('--stage-bar-inset', `${this.bottomInset}px`);
      if (!nextIsStage) {
        this.pointerOverBar = false;
        this.hideBarNow();
      }
    }

    for (const btn of this.themeBtns) {
      btn.setAttribute('aria-pressed', String(btn.dataset.stageTheme === cfg.stageTheme));
    }
    if (this.pauseBtn) {
      this.pauseBtn.textContent = t(cfg.paused ? 'common.resume' : 'common.pause');
      this.pauseBtn.setAttribute('aria-pressed', String(cfg.paused));
    }
    if (this.visualBtn) {
      this.visualBtn.textContent = t(
        cfg.visualMode === 'luminous' ? 'visual.luminous' : 'visual.starlings',
      );
    }
  }

  private showBar(): void {
    this.cancelHide();
    this.barEl?.classList.add('is-visible');
  }

  private scheduleHide(): void {
    if (this.hideTimer !== null || !this.barEl?.classList.contains('is-visible')) return;
    this.hideTimer = window.setTimeout(() => {
      this.hideTimer = null;
      if (!this.pointerOverBar) {
        this.barEl?.classList.remove('is-visible');
      }
    }, STAGE_BAR_AUTO_HIDE_MS);
  }

  private cancelHide(): void {
    if (this.hideTimer !== null) {
      window.clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
  }

  private hideBarNow(): void {
    this.cancelHide();
    this.barEl?.classList.remove('is-visible');
  }

  private isTauriRuntime(): boolean {
    return '__TAURI_INTERNALS__' in window;
  }

  private async dispatchSetTheme(theme: StageTheme): Promise<void> {
    if (isRandomThemeReroll(theme, this.currentConfig?.stageTheme)) {
      this.callbacks.onRerollRandomTheme();
      return;
    }
    if (!this.isTauriRuntime()) {
      this.callbacks.onLocalConfigPatch({ stageTheme: theme });
      return;
    }
    try {
      await invoke('set_stage_theme', { theme });
    } catch (err) {
      console.error('[stage] set_stage_theme failed:', err);
    }
  }

  private async dispatchTogglePause(): Promise<void> {
    if (!this.isTauriRuntime()) {
      this.callbacks.onLocalConfigPatch({ paused: !(this.currentConfig?.paused ?? false) });
      return;
    }
    try {
      await invoke('toggle_pause');
    } catch (err) {
      console.error('[stage] toggle_pause failed:', err);
    }
  }

  private async dispatchToggleVisualMode(): Promise<void> {
    if (!this.isTauriRuntime()) {
      const next = this.currentConfig?.visualMode === 'luminous' ? 'starlings' : 'luminous';
      this.callbacks.onLocalConfigPatch({ visualMode: next });
      return;
    }
    try {
      await invoke('toggle_visual_mode');
    } catch (err) {
      console.error('[stage] toggle_visual_mode failed:', err);
    }
  }

  private async dispatchOpenSettings(): Promise<void> {
    if (!this.isTauriRuntime()) return;
    try {
      await invoke('open_settings');
    } catch (err) {
      console.error('[stage] open_settings failed:', err);
    }
  }

  private async dispatchExitStage(): Promise<void> {
    if (!this.isTauriRuntime()) {
      this.callbacks.onLocalConfigPatch({ layerMode: 'desktop' });
      return;
    }
    try {
      await invoke('exit_stage');
    } catch (err) {
      console.error('[stage] exit_stage failed:', err);
    }
  }

  public dispose(): void {
    this.cancelHide();
    window.removeEventListener('pointermove', this.handlePointerMove);
    window.removeEventListener('keydown', this.handleKeyDown);
  }
}
