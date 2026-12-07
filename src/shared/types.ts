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

export interface AppConfig {
  paused: boolean;
  visualMode: 'starlings' | 'luminous';
  layerMode: 'desktop' | 'topmost';
  starlingTint: 'dark' | 'light';
  opacity: number;                    // 0.2..1.0
  flockSize: number;                  // 300..3500 (fixed count, or max cap when dynamicFlockSize is true)
  dynamicFlockSize: boolean;          // smoothly scale active flock size with musical mood
  showHud: boolean;                   // show compact live mood/movement HUD panel above taskbar
  sensitivity: number;                // 0.3..2.5
  silenceBehavior: 'fade' | 'glide';
}

export const DEFAULT_CONFIG: AppConfig = {
  paused: false,
  visualMode: 'starlings',
  layerMode: 'desktop',
  starlingTint: 'dark',
  opacity: 0.92,
  flockSize: 1500,
  dynamicFlockSize: true,
  showHud: false,
  sensitivity: 1.0,
  silenceBehavior: 'fade',
};
