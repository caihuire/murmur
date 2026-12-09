import type { AudioFrame } from '../shared/types.ts';
import type { FlockDiagnostics, MoodLabel } from './sim/flock.ts';
import { t } from '../shared/i18n.ts';

const HUD_UPDATE_INTERVAL_MS = 66; // ~15 Hz DOM updates

const MOOD_COLORS: Record<MoodLabel, string> = {
  Silent: '#94a3b8',
  Melancholic: '#818cf8',
  Calm: '#60a5fa',
  Serene: '#38bdf8',
  Moody: '#a78bfa',
  Flowing: '#2dd4bf',
  Uplifting: '#34d399',
  Intense: '#f43f5e',
  Energetic: '#fb923c',
  Euphoric: '#fbbf24',
};

function pct(v: number): string {
  const clamped = Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
  return `${Math.round(clamped * 100)}%`;
}

const HUD_MIN_BOTTOM_PX = 62;
const HUD_TASKBAR_GAP_PX = 14;
const HUD_RESERVE_GAP_PX = 12;

/**
 * CSS `bottom` for the HUD. The overlay spans the full monitor (including behind
 * the taskbar), so the HUD clears the taskbar with a 62px minimum, and also
 * clears any reserved bottom area (the Stage bar) with a small gap.
 */
export function hudBottomPx(taskbarHeightPx: number, bottomReservePx = 0): number {
  const taskbar = Number.isFinite(taskbarHeightPx) && taskbarHeightPx > 0 ? taskbarHeightPx : 0;
  const reserve = Number.isFinite(bottomReservePx) && bottomReservePx > 0 ? bottomReservePx : 0;
  const base = Math.max(HUD_MIN_BOTTOM_PX, taskbar + HUD_TASKBAR_GAP_PX);
  return reserve > 0 ? Math.max(base, reserve + HUD_RESERVE_GAP_PX) : base;
}

export class OverlayHud {
  private readonly root: HTMLElement | null;
  private readonly moodDot: HTMLElement | null;
  private readonly moodEl: HTMLElement | null;
  private readonly formationEl: HTMLElement | null;
  private readonly flockEl: HTMLElement | null;
  private readonly bpmEl: HTMLElement | null;
  private readonly beatEl: HTMLElement | null;
  private readonly barBass: HTMLElement | null;
  private readonly barMid: HTMLElement | null;
  private readonly barHigh: HTMLElement | null;
  private readonly barArousal: HTMLElement | null;
  private readonly barValence: HTMLElement | null;
  private readonly speedEl: HTMLElement | null;
  private readonly cohesionEl: HTMLElement | null;
  private readonly alignEl: HTMLElement | null;
  private readonly turbEl: HTMLElement | null;

  private visible = false;
  private lastUpdateMs = 0;
  private bottomReservePx = 0;

  constructor() {
    this.root = document.getElementById('hud');
    this.moodDot = document.getElementById('hud-mood-dot');
    this.moodEl = document.getElementById('hud-mood');
    this.formationEl = document.getElementById('hud-formation');
    this.flockEl = document.getElementById('hud-flock');
    this.bpmEl = document.getElementById('hud-bpm');
    this.beatEl = document.getElementById('hud-beat');
    this.barBass = document.getElementById('hud-bar-bass');
    this.barMid = document.getElementById('hud-bar-mid');
    this.barHigh = document.getElementById('hud-bar-high');
    this.barArousal = document.getElementById('hud-bar-arousal');
    this.barValence = document.getElementById('hud-bar-valence');
    this.speedEl = document.getElementById('hud-speed');
    this.cohesionEl = document.getElementById('hud-cohesion');
    this.alignEl = document.getElementById('hud-align');
    this.turbEl = document.getElementById('hud-turb');

    this.updatePosition();
    window.addEventListener('resize', () => this.updatePosition());
  }

  /**
   * Reserves `px` at the bottom of the viewport that the HUD must stay above
   * (Stage control bar). Pass 0 to release it.
   */
  public setBottomReserve(px: number): void {
    if (this.bottomReservePx === px) return;
    this.bottomReservePx = px;
    this.updatePosition();
  }

  private updatePosition(): void {
    if (!this.root) return;
    const taskbarHeight = (window.screen?.height ?? 0) - (window.screen?.availHeight ?? 0);
    this.root.style.bottom = `${hudBottomPx(taskbarHeight, this.bottomReservePx)}px`;
  }

  /** Forces the next update() to redraw (e.g. after the UI language changes). */
  public refresh(): void {
    this.lastUpdateMs = 0;
  }

  public setVisible(show: boolean): void {
    if (this.visible === show) return;
    this.visible = show;
    if (this.root) {
      this.root.classList.toggle('is-visible', show);
    }
    if (show) {
      this.lastUpdateMs = 0;
    }
  }

  public update(nowMs: number, audio: AudioFrame, diag: FlockDiagnostics, visibilityAlpha: number): void {
    if (!this.visible || !this.root) return;
    if (nowMs - this.lastUpdateMs < HUD_UPDATE_INTERVAL_MS) return;
    this.lastUpdateMs = nowMs;

    this.root.style.opacity = String(Math.min(1, Math.max(0, visibilityAlpha)).toFixed(2));

    if (this.moodEl) {
      this.moodEl.textContent = t(`mood.${diag.moodLabel}`);
    }
    if (this.moodDot) {
      const color = MOOD_COLORS[diag.moodLabel] ?? '#60a5fa';
      this.moodDot.style.background = color;
      this.moodDot.style.boxShadow = `0 0 8px ${color}`;
    }
    if (this.formationEl) {
      this.formationEl.textContent = t(`formation.${diag.formation}`);
    }
    if (this.flockEl) {
      const active = diag.activeCount.toLocaleString('en-US');
      const cap = diag.maxCap.toLocaleString('en-US');
      this.flockEl.textContent = diag.dynamicFlockSize ? `${active} / ${cap}` : `${cap} (Fixed)`;
    }
    if (this.bpmEl) {
      if (!audio.isSilent && diag.bpm > 40 && diag.bpmConfidence > 0.22) {
        this.bpmEl.textContent = `${Math.round(diag.bpm)} BPM`;
        this.bpmEl.className = 'hud-val';
      } else {
        this.bpmEl.textContent = t('hud.bpmEmpty');
        this.bpmEl.className = 'hud-label';
      }
    }
    if (this.beatEl) {
      this.beatEl.classList.toggle('is-hit', !audio.isSilent && audio.beat > 0.55);
    }

    const silent = audio.isSilent;
    if (this.barBass) this.barBass.style.width = silent ? '0%' : pct(audio.bass);
    if (this.barMid) this.barMid.style.width = silent ? '0%' : pct(audio.mid);
    if (this.barHigh) this.barHigh.style.width = silent ? '0%' : pct(audio.high);
    if (this.barArousal) this.barArousal.style.width = silent ? '0%' : pct(diag.arousal);
    if (this.barValence) this.barValence.style.width = pct(diag.valence);

    if (this.speedEl) this.speedEl.textContent = diag.cruiseSpeed.toFixed(1);
    if (this.cohesionEl) this.cohesionEl.textContent = diag.cohesion.toFixed(2);
    if (this.alignEl) this.alignEl.textContent = diag.alignment.toFixed(2);
    if (this.turbEl) this.turbEl.textContent = diag.turbulence.toFixed(1);
  }
}
