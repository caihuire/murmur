import type { AudioFrame } from '../shared/types.ts';
import type { FlockDiagnostics, MoodLabel } from './sim/flock.ts';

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

  private updatePosition(): void {
    if (!this.root) return;
    // Overlay spans the full monitor height (including behind the taskbar),
    // so offset above the taskbar dynamically with a minimum 62px clearance.
    const taskbarHeight = Math.max(0, (window.screen?.height ?? 0) - (window.screen?.availHeight ?? 0));
    const bottomPx = Math.max(62, taskbarHeight + 14);
    this.root.style.bottom = `${bottomPx}px`;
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
      this.moodEl.textContent = diag.moodLabel;
    }
    if (this.moodDot) {
      const color = MOOD_COLORS[diag.moodLabel] ?? '#60a5fa';
      this.moodDot.style.background = color;
      this.moodDot.style.boxShadow = `0 0 8px ${color}`;
    }
    if (this.formationEl) {
      this.formationEl.textContent = diag.formation;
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
        this.bpmEl.textContent = '-- BPM';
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
