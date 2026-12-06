export interface AudioFrame {
  bass: number;           // 0..1 normalized (30–250 Hz)
  mid: number;            // 0..1 normalized (250–2000 Hz)
  high: number;           // 0..1 normalized (2000–12000 Hz)
  energy: number;         // 0..1 overall smoothed energy
  beat: number;           // 0..1 decaying onset impulse (1.0 on beat hit)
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
  flockSize: number;                  // 300..3500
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
  sensitivity: 1.0,
  silenceBehavior: 'fade',
};
