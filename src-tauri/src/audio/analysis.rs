use rustfft::{num_complex::Complex, Fft, FftPlanner};
use serde::{Deserialize, Serialize};
use std::f32::consts::PI;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

const FFT_SIZE: usize = 2048;
const SILENCE_RMS_THRESHOLD: f32 = 0.00178; // -55 dBFS
const SILENCE_DURATION_SECS: f64 = 8.0;
const BEAT_COOLDOWN_SECS: f64 = 0.180;
const AGC_ATTACK: f32 = 0.35;
const AGC_DECAY: f32 = 0.994;
const AGC_FLOOR: f32 = 0.002;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioFrame {
    pub bass: f32,
    pub mid: f32,
    pub high: f32,
    pub energy: f32,
    pub beat: f32,
    #[serde(default)]
    pub arousal: f32,
    #[serde(default = "default_valence")]
    pub valence: f32,
    pub is_silent: bool,
    pub capture_epoch_ms: f64,
}

fn default_valence() -> f32 {
    0.5
}

impl AudioFrame {
    pub fn zero_silent(capture_epoch_ms: f64) -> Self {
        Self {
            bass: 0.0,
            mid: 0.0,
            high: 0.0,
            energy: 0.0,
            beat: 0.0,
            arousal: 0.0,
            valence: 0.5,
            is_silent: true,
            capture_epoch_ms,
        }
    }

    pub fn zero_silent_now() -> Self {
        Self::zero_silent(current_epoch_ms())
    }
}

fn current_epoch_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

pub struct AudioAnalyzer {
    sample_rate: u32,
    hop_size: usize,
    ring: [f32; FFT_SIZE],
    ring_pos: usize,
    samples_since_hop: usize,
    hann: [f32; FFT_SIZE],
    fft: Arc<dyn Fft<f32>>,
    fft_buf: Vec<Complex<f32>>,
    mag_buf: Vec<f32>,
    prev_mag: Vec<f32>,
    bass_bins: (usize, usize),
    mid_bins: (usize, usize),
    high_bins: (usize, usize),
    agc_peak: f32,
    energy_smooth: f32,
    beat_value: f32,
    beat_rate_smooth: f32,
    arousal_smooth: f32,
    valence_smooth: f32,
    flux_mean: f32,
    cooldown_samples: usize,
    silence_samples: u64,
    is_silent: bool,
}

impl AudioAnalyzer {
    pub fn new(sample_rate: u32) -> Self {
        let safe_rate = sample_rate.max(1);
        let hop_size = ((safe_rate as f32) / 60.0).round().max(1.0) as usize;

        let mut hann = [0.0f32; FFT_SIZE];
        let denom = (FFT_SIZE - 1) as f32;
        for (i, slot) in hann.iter_mut().enumerate() {
            *slot = 0.5 * (1.0 - (2.0 * PI * (i as f32) / denom).cos());
        }

        let mut planner = FftPlanner::<f32>::new();
        let fft = planner.plan_fft_forward(FFT_SIZE);

        let bin_hz = (safe_rate as f32) / (FFT_SIZE as f32);
        let nyquist_bins = FFT_SIZE / 2;

        let bass_start = ((30.0 / bin_hz).floor() as usize).clamp(1, nyquist_bins);
        let bass_end = ((250.0 / bin_hz).round() as usize)
            .max(bass_start.saturating_add(1))
            .min(nyquist_bins);
        let mid_start = bass_end;
        let mid_end = ((2000.0 / bin_hz).round() as usize)
            .max(mid_start.saturating_add(1))
            .min(nyquist_bins);
        let high_start = mid_end;
        let high_end = ((12000.0 / bin_hz).round() as usize)
            .max(high_start.saturating_add(1))
            .min(nyquist_bins);

        Self {
            sample_rate: safe_rate,
            hop_size,
            ring: [0.0; FFT_SIZE],
            ring_pos: 0,
            samples_since_hop: 0,
            hann,
            fft,
            fft_buf: vec![Complex::new(0.0, 0.0); FFT_SIZE],
            mag_buf: vec![0.0; nyquist_bins],
            prev_mag: vec![0.0; nyquist_bins],
            bass_bins: (bass_start, bass_end),
            mid_bins: (mid_start, mid_end),
            high_bins: (high_start, high_end),
            agc_peak: AGC_FLOOR,
            energy_smooth: 0.0,
            beat_value: 0.0,
            beat_rate_smooth: 0.0,
            arousal_smooth: 0.0,
            valence_smooth: 0.5,
            flux_mean: 0.0,
            cooldown_samples: 0,
            silence_samples: 0,
            is_silent: false,
        }
    }

    pub fn push_samples(&mut self, mono: &[f32]) -> Vec<AudioFrame> {
        self.push_samples_at(mono, current_epoch_ms())
    }

    pub fn push_samples_at(&mut self, mono: &[f32], capture_epoch_ms: f64) -> Vec<AudioFrame> {
        let mut frames = Vec::with_capacity(mono.len() / self.hop_size + 1);
        for &sample in mono {
            let clean = if sample.is_finite() { sample } else { 0.0 };
            self.ring[self.ring_pos] = clean;
            self.ring_pos = (self.ring_pos + 1) % FFT_SIZE;
            self.samples_since_hop += 1;

            if self.samples_since_hop >= self.hop_size {
                self.samples_since_hop -= self.hop_size;
                frames.push(self.analyze_hop(capture_epoch_ms));
            }
        }
        frames
    }

    fn analyze_hop(&mut self, capture_epoch_ms: f64) -> AudioFrame {
        let mut sum_sq = 0.0f32;
        for i in 0..FFT_SIZE {
            let x = self.ring[(self.ring_pos + i) % FFT_SIZE];
            sum_sq += x * x;
            self.fft_buf[i] = Complex::new(x * self.hann[i], 0.0);
        }
        let rms = (sum_sq / (FFT_SIZE as f32)).sqrt();

        // Sample-time silence tracking (8.0 continuous seconds below -55 dBFS)
        let silence_threshold_samples =
            (SILENCE_DURATION_SECS * (self.sample_rate as f64)).round() as u64;
        if rms < SILENCE_RMS_THRESHOLD {
            self.silence_samples = self.silence_samples.saturating_add(self.hop_size as u64);
            if self.silence_samples >= silence_threshold_samples {
                self.is_silent = true;
            }
        } else {
            self.silence_samples = 0;
            self.is_silent = false;
        }

        self.fft.process(&mut self.fft_buf);

        let mag_norm = 4.0 / (FFT_SIZE as f32);
        for (dst, src) in self.mag_buf.iter_mut().zip(self.fft_buf.iter()) {
            *dst = src.norm() * mag_norm;
        }

        // Parseval band RMS normalized to match sine amplitude regardless of bin count
        let parseval_scale = 1.0 / ((FFT_SIZE as f32) * (0.375f32 / 4.0).sqrt());
        let band_rms = |range: (usize, usize), spectrum: &[Complex<f32>]| -> f32 {
            let (start, end) = range;
            if start >= end {
                return 0.0;
            }
            let power: f32 = spectrum[start..end].iter().map(|c| c.norm_sqr()).sum();
            power.sqrt() * parseval_scale
        };

        let bass_raw = band_rms(self.bass_bins, &self.fft_buf);
        let mid_raw = band_rms(self.mid_bins, &self.fft_buf) * 1.15;
        let high_raw = band_rms(self.high_bins, &self.fft_buf) * 1.45;

        // Rolling peak AGC
        let peak_input = bass_raw.max(mid_raw).max(high_raw);
        if peak_input > self.agc_peak {
            self.agc_peak += AGC_ATTACK * (peak_input - self.agc_peak);
        } else {
            self.agc_peak = (self.agc_peak * AGC_DECAY).max(AGC_FLOOR);
        }

        let denom = self.agc_peak.max(AGC_FLOOR);
        let bass = (bass_raw / denom).clamp(0.0, 1.0);
        let mid = (mid_raw / denom).clamp(0.0, 1.0);
        let high = (high_raw / denom).clamp(0.0, 1.0);

        let rms_bands = ((bass * bass + mid * mid + high * high) / 3.0).sqrt();
        let peak_band = bass.max(mid).max(high);
        let energy_target = (0.5 * rms_bands + 0.5 * peak_band).clamp(0.0, 1.0);
        let energy_alpha = if energy_target > self.energy_smooth {
            0.45
        } else {
            0.15
        };
        self.energy_smooth += energy_alpha * (energy_target - self.energy_smooth);

        // Positive half-wave rectified spectral flux onset detector on low + mid bins
        // Cooldown tracked strictly in sample/hop audio time
        self.cooldown_samples = self.cooldown_samples.saturating_sub(self.hop_size);
        let dt_secs = (self.hop_size as f32) / (self.sample_rate as f32);
        self.beat_value *= (-dt_secs / 0.12).exp();

        let mut flux = 0.0f32;
        for k in self.bass_bins.0..self.mid_bins.1 {
            let diff = self.mag_buf[k] - self.prev_mag[k];
            if diff > 0.0 {
                flux += diff;
            }
        }
        self.prev_mag.copy_from_slice(&self.mag_buf);

        let norm_flux = flux / denom;
        let flux_threshold = self.flux_mean * 1.5 + 0.35;
        let mut beat_triggered = false;
        if self.cooldown_samples == 0
            && rms >= SILENCE_RMS_THRESHOLD
            && norm_flux > flux_threshold
        {
            self.beat_value = 1.0;
            beat_triggered = true;
            self.cooldown_samples =
                (BEAT_COOLDOWN_SECS * (self.sample_rate as f64)).round() as usize;
        }
        self.flux_mean = self.flux_mean * 0.88 + norm_flux * 0.12;

        // Mood analysis (arousal: calm <-> intense, valence: warm/dark <-> bright/uplifting)
        // Rolling beat density (beats/sec, 3.0 bps -> 1.0)
        let beat_decay = (-dt_secs / 3.0).exp();
        self.beat_rate_smooth = self.beat_rate_smooth * beat_decay
            + if beat_triggered { 1.0 / 3.0 } else { 0.0 };
        let beat_density = (self.beat_rate_smooth / 3.0).clamp(0.0, 1.0);
        let flux_level = (norm_flux / 2.5).clamp(0.0, 1.0);

        // Spectral centroid across active bins (150 Hz -> 0.0, 5000 Hz -> 1.0 on log scale)
        let bin_hz = (self.sample_rate as f32) / (FFT_SIZE as f32);
        let mut weighted_freq_sum = 0.0f32;
        let mut mag_sum = 0.0f32;
        for k in self.bass_bins.0..self.high_bins.1 {
            let m = self.mag_buf[k];
            weighted_freq_sum += (k as f32) * bin_hz * m;
            mag_sum += m;
        }
        let centroid_norm = if mag_sum > 1e-6 {
            let centroid_hz = (weighted_freq_sum / mag_sum).clamp(150.0, 5000.0);
            ((centroid_hz / 150.0).ln() / (5000.0f32 / 150.0).ln()).clamp(0.0, 1.0)
        } else {
            0.5
        };
        let band_brightness =
            ((mid * 0.45 + high * 0.90) / (bass + mid + high + 0.15)).clamp(0.0, 1.0);
        let valence_target = (0.60 * centroid_norm + 0.40 * band_brightness).clamp(0.0, 1.0);

        let arousal_target =
            (0.55 * self.energy_smooth + 0.30 * beat_density + 0.15 * flux_level).clamp(0.0, 1.0);
        let arousal_tau = if arousal_target > self.arousal_smooth {
            2.0
        } else {
            4.5
        };
        let arousal_alpha = 1.0 - (-dt_secs / arousal_tau).exp();
        self.arousal_smooth += arousal_alpha * (arousal_target - self.arousal_smooth);

        let valence_alpha = 1.0 - (-dt_secs / 3.0).exp();
        self.valence_smooth += valence_alpha * (valence_target - self.valence_smooth);

        if self.is_silent {
            self.energy_smooth = 0.0;
            self.beat_value = 0.0;
            self.arousal_smooth *= (-dt_secs / 2.0).exp();
            self.valence_smooth += (0.5 - self.valence_smooth) * valence_alpha;
            AudioFrame::zero_silent(capture_epoch_ms)
        } else {
            AudioFrame {
                bass,
                mid,
                high,
                energy: self.energy_smooth.clamp(0.0, 1.0),
                beat: self.beat_value.clamp(0.0, 1.0),
                arousal: self.arousal_smooth.clamp(0.0, 1.0),
                valence: self.valence_smooth.clamp(0.0, 1.0),
                is_silent: false,
                capture_epoch_ms,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audio::format::Decimator;
    use std::f32::consts::PI;

    fn sine_wave(freq_hz: f32, sample_rate: u32, duration_secs: f32, amp: f32) -> Vec<f32> {
        let n = (sample_rate as f32 * duration_secs).round() as usize;
        (0..n)
            .map(|i| amp * (2.0 * PI * freq_hz * (i as f32) / (sample_rate as f32)).sin())
            .collect()
    }

    #[test]
    fn audio_frame_serde_uses_camel_case() {
        let frame = AudioFrame::zero_silent(1234.5);
        let json = serde_json::to_string(&frame).expect("serialize AudioFrame");
        assert!(json.contains("\"isSilent\":true"), "json: {json}");
        assert!(json.contains("\"captureEpochMs\":1234.5"), "json: {json}");
        let back: AudioFrame = serde_json::from_str(&json).expect("deserialize AudioFrame");
        assert_eq!(back, frame);
    }

    #[test]
    fn analyzer_40hz_sine_across_44100_48000_96000() {
        for &rate in &[44_100u32, 48_000u32, 96_000u32] {
            let raw = sine_wave(40.0, rate, 0.6, 0.5);
            let mut dec = Decimator::new(rate);
            let mut mono = Vec::new();
            dec.push(&raw, &mut mono);

            let mut analyzer = AudioAnalyzer::new(dec.effective_sample_rate());
            let frames = analyzer.push_samples(&mono);
            let last = frames.last().expect("expected frames for 0.6s audio");
            assert!(
                last.bass > 0.6 && last.high < 0.15,
                "40Hz @ {rate}Hz failed: bass={}, mid={}, high={}",
                last.bass,
                last.mid,
                last.high
            );
        }
    }

    #[test]
    fn analyzer_100hz_1khz_6khz_band_separation_at_48khz() {
        // 100 Hz -> Bass
        let mut a_bass = AudioAnalyzer::new(48_000);
        let frames_bass = a_bass.push_samples(&sine_wave(100.0, 48_000, 0.5, 0.5));
        let last_bass = frames_bass.last().expect("100Hz frames");
        assert!(
            last_bass.bass > 0.6 && last_bass.high < 0.15,
            "100Hz: bass={}, mid={}, high={}",
            last_bass.bass,
            last_bass.mid,
            last_bass.high
        );

        // 1 kHz -> Mid
        let mut a_mid = AudioAnalyzer::new(48_000);
        let frames_mid = a_mid.push_samples(&sine_wave(1000.0, 48_000, 0.5, 0.5));
        let last_mid = frames_mid.last().expect("1kHz frames");
        assert!(
            last_mid.mid > 0.6 && last_mid.bass < 0.15 && last_mid.high < 0.15,
            "1kHz: bass={}, mid={}, high={}",
            last_mid.bass,
            last_mid.mid,
            last_mid.high
        );

        // 6 kHz -> High
        let mut a_high = AudioAnalyzer::new(48_000);
        let frames_high = a_high.push_samples(&sine_wave(6000.0, 48_000, 0.5, 0.5));
        let last_high = frames_high.last().expect("6kHz frames");
        assert!(
            last_high.high > 0.6 && last_high.bass < 0.15,
            "6kHz: bass={}, mid={}, high={}",
            last_high.bass,
            last_high.mid,
            last_high.high
        );
    }

    #[test]
    fn analyzer_handles_multi_hop_and_sub_hop_packets() {
        let mut a1 = AudioAnalyzer::new(48_000);
        let chunk_2400 = vec![0.1f32; 2400];
        let frames_2400 = a1.push_samples(&chunk_2400);
        assert_eq!(frames_2400.len(), 3, "2400 samples @ 48kHz => 3 hops");

        let mut a2 = AudioAnalyzer::new(48_000);
        let mut total_frames = 0usize;
        let chunk_160 = vec![0.1f32; 160];
        for _ in 0..10 {
            total_frames += a2.push_samples(&chunk_160).len();
        }
        assert_eq!(total_frames, 2, "10x160=1600 samples @ 48kHz => 2 hops");
    }

    #[test]
    fn analyzer_impulse_train_beat_and_refractory_cooldown() {
        let rate = 48_000usize;
        let mut analyzer = AudioAnalyzer::new(rate as u32);
        // 2.0 seconds of audio with impulses every 500 ms (at 0.2s, 0.7s, 1.2s, 1.7s)
        // plus an extra close impulse at 0.3s (100 ms after 0.2s, inside 180 ms cooldown)
        let mut samples = vec![0.0f32; rate * 2];
        for &t in &[0.2f32, 0.3, 0.7, 1.2, 1.7] {
            let idx = (t * rate as f32) as usize;
            for j in 0..32 {
                if idx + j < samples.len() {
                    samples[idx + j] = 0.9 * (1.0 - j as f32 / 32.0);
                }
            }
        }

        let frames = analyzer.push_samples(&samples);
        assert!(!frames.is_empty());

        // Check beat triggers (beat >= 0.8) on the 500 ms pulses and NOT within 180 ms cooldown
        let hop_ms = 800.0 / 48.0; // ~16.667 ms per frame
        let trigger_times_ms: Vec<f32> = frames
            .iter()
            .enumerate()
            .filter(|(_, f)| f.beat >= 0.99)
            .map(|(i, _)| (i as f32 + 1.0) * hop_ms)
            .collect();

        assert!(
            trigger_times_ms.len() >= 4,
            "expected at least 4 beat triggers for 4 spaced impulses, got {trigger_times_ms:?}"
        );

        for pair in trigger_times_ms.windows(2) {
            let delta = pair[1] - pair[0];
            assert!(
                delta >= 170.0,
                "cooldown violated between {} ms and {} ms (delta={delta} ms)",
                pair[0],
                pair[1]
            );
        }
    }

    #[test]
    fn analyzer_silence_8_seconds_and_immediate_recovery() {
        let rate = 48_000u32;
        let mut analyzer = AudioAnalyzer::new(rate);

        // Start with active audio
        let active = sine_wave(200.0, rate, 0.2, 0.4);
        let active_frames = analyzer.push_samples(&active);
        assert!(!active_frames.last().unwrap().is_silent);

        // Push 7.5 seconds of zeros -> not yet silent
        let silence_7_5 = vec![0.0f32; (rate as usize) * 7 + (rate as usize) / 2];
        let frames_7_5 = analyzer.push_samples(&silence_7_5);
        assert!(
            !frames_7_5.last().unwrap().is_silent,
            "should not be silent before 8.0 seconds"
        );

        // Push 0.6 more seconds of zeros (total 8.1 seconds) -> now silent
        let silence_0_6 = vec![0.0f32; (rate as usize) * 6 / 10];
        let frames_8_1 = analyzer.push_samples(&silence_0_6);
        assert!(
            frames_8_1.last().unwrap().is_silent,
            "should be silent after 8.1 seconds"
        );

        // Immediate recovery on first non-silent frame
        let recovery = sine_wave(440.0, rate, 0.05, 0.5);
        let rec_frames = analyzer.push_samples(&recovery);
        assert!(!rec_frames.is_empty());
        assert!(
            !rec_frames.last().unwrap().is_silent,
            "should clear is_silent immediately on signal recovery"
        );
    }

    #[test]
    fn analyzer_192khz_decimation_preserves_50hz_and_1khz_bands() {
        let mut dec50 = Decimator::new(192_000);
        assert_eq!(dec50.effective_sample_rate(), 48_000);
        let mut mono50 = Vec::new();
        dec50.push(&sine_wave(50.0, 192_000, 0.5, 0.5), &mut mono50);
        let mut an50 = AudioAnalyzer::new(dec50.effective_sample_rate());
        let f50 = an50.push_samples(&mono50);
        let last50 = f50.last().expect("expected 50Hz frames");
        assert!(last50.bass > 0.6 && last50.high < 0.15);

        let mut dec1k = Decimator::new(192_000);
        let mut mono1k = Vec::new();
        dec1k.push(&sine_wave(1000.0, 192_000, 0.5, 0.5), &mut mono1k);
        let mut an1k = AudioAnalyzer::new(dec1k.effective_sample_rate());
        let f1k = an1k.push_samples(&mono1k);
        let last1k = f1k.last().expect("expected 1kHz frames");
        assert!(last1k.mid > 0.6 && last1k.bass < 0.15 && last1k.high < 0.15);
    }

    #[test]
    fn analyzer_silence_55_dbfs_boundary_and_rapid_recovery() {
        let rate = 48_000u32;

        // Just below -55 dBFS (threshold = 0.00178 RMS) -> becomes silent after 8s
        let mut an_below = AudioAnalyzer::new(rate);
        let below_samples = vec![0.00175f32; (rate as usize) * 8 + 1600];
        let frames_below = an_below.push_samples(&below_samples);
        assert!(frames_below.last().unwrap().is_silent);

        // Just above -55 dBFS -> stays active
        let mut an_above = AudioAnalyzer::new(rate);
        let above_samples = sine_wave(440.0, rate, 8.5, 0.00182 * std::f32::consts::SQRT_2);
        let frames_above = an_above.push_samples(&above_samples);
        assert!(!frames_above.last().unwrap().is_silent);

        // Rapid silent <-> loud recovery across multiple cycles
        let mut an_cycle = AudioAnalyzer::new(rate);
        for cycle in 0..3 {
            let sil = vec![0.0f32; (rate as usize) * 8 + 1600];
            assert!(an_cycle.push_samples(&sil).last().unwrap().is_silent);

            let loud = sine_wave(440.0, rate, 0.05, 0.6);
            let lf = an_cycle.push_samples(&loud);
            let last_loud = lf.last().unwrap();
            assert!(!last_loud.is_silent, "cycle {cycle} did not recover");
            assert!(last_loud.energy > 0.1, "cycle {cycle} energy too low");
        }
    }

    #[test]
    fn analyzer_handles_low_sample_rate_without_panic() {
        let mut an_zero = AudioAnalyzer::new(0);
        let _ = an_zero.push_samples(&vec![0.1f32; 2048]);

        let mut an_4k = AudioAnalyzer::new(4000);
        let frames = an_4k.push_samples(&vec![0.1f32; 2048]);
        assert!(!frames.is_empty());
    }

    #[test]
    fn analyzer_mood_distinguishes_calm_warm_from_energetic_bright() {
        let rate = 48_000u32;

        // Calm, warm, low-frequency drone (120 Hz, no beats, low steady level)
        let mut an_calm = AudioAnalyzer::new(rate);
        let warm = sine_wave(120.0, rate, 4.0, 0.02);
        let calm_frames = an_calm.push_samples(&warm);
        let calm_last = calm_frames.last().expect("calm frames");

        // Energetic, bright, rhythmic signal (3.5 kHz + 4 Hz beat impulses)
        let mut an_bright = AudioAnalyzer::new(rate);
        let mut bright = sine_wave(3500.0, rate, 4.0, 0.6);
        let step = (rate as usize) / 4;
        for pulse_start in (0..bright.len()).step_by(step) {
            for j in 0..48 {
                if pulse_start + j < bright.len() {
                    bright[pulse_start + j] = (bright[pulse_start + j] + 0.35).clamp(-1.0, 1.0);
                }
            }
        }
        let bright_frames = an_bright.push_samples(&bright);
        let bright_last = bright_frames.last().expect("bright frames");

        assert!(
            bright_last.arousal > calm_last.arousal + 0.12,
            "expected higher arousal for energetic rhythmic audio: bright={}, calm={}",
            bright_last.arousal,
            calm_last.arousal
        );
        assert!(
            bright_last.valence > calm_last.valence + 0.35,
            "expected higher valence/brightness for 3.5kHz vs 120Hz: bright={}, calm={}",
            bright_last.valence,
            calm_last.valence
        );
    }
}
