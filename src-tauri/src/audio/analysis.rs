use serde::{Deserialize, Serialize};
use std::f32::consts::PI;
use std::time::{SystemTime, UNIX_EPOCH};

const FFT_SIZE: usize = 2048;
const HALF_FFT: usize = FFT_SIZE / 2;

/// Compact in-place radix-2 Cooley-Tukey complex FFT + real-to-complex unpacker.
/// Computes the first `HALF_FFT` (1024) positive-frequency bins of a 2048-point real FFT
/// in half the time and memory of a full complex 2048-point FFT, with zero external crates.
struct RealFft2048 {
    bit_rev: [u16; HALF_FFT],
    tw_re: [f32; HALF_FFT / 2],
    tw_im: [f32; HALF_FFT / 2],
    unpack_re: [f32; HALF_FFT / 2],
    unpack_im: [f32; HALF_FFT / 2],
}

impl RealFft2048 {
    fn new() -> Self {
        let mut bit_rev = [0u16; HALF_FFT];
        let bits = HALF_FFT.trailing_zeros();
        for (i, slot) in bit_rev.iter_mut().enumerate() {
            *slot = (i as u16).reverse_bits() >> (16 - bits);
        }

        let mut tw_re = [0.0f32; HALF_FFT / 2];
        let mut tw_im = [0.0f32; HALF_FFT / 2];
        for k in 0..(HALF_FFT / 2) {
            let angle = -2.0 * PI * (k as f32) / (HALF_FFT as f32);
            tw_re[k] = angle.cos();
            tw_im[k] = angle.sin();
        }

        let mut unpack_re = [0.0f32; HALF_FFT / 2];
        let mut unpack_im = [0.0f32; HALF_FFT / 2];
        for k in 0..(HALF_FFT / 2) {
            let angle = -2.0 * PI * (k as f32) / (FFT_SIZE as f32);
            unpack_re[k] = angle.cos();
            unpack_im[k] = angle.sin();
        }

        Self {
            bit_rev,
            tw_re,
            tw_im,
            unpack_re,
            unpack_im,
        }
    }

    /// Computes forward real-to-complex FFT of `real_in` (length 2048) and writes
    /// complex bins `0..1024` into `out_re` and `out_im` (each length 1024).
    fn process(&self, real_in: &[f32; FFT_SIZE], out_re: &mut [f32; HALF_FFT], out_im: &mut [f32; HALF_FFT]) {
        // Pack x[2k] + i * x[2k+1] in bit-reversed order
        for k in 0..HALF_FFT {
            let rev = self.bit_rev[k] as usize;
            out_re[rev] = real_in[2 * k];
            out_im[rev] = real_in[2 * k + 1];
        }

        // Iterative radix-2 DIF/DIT butterflies on N/2 = 1024 complex points
        let mut half_step = 1usize;
        while half_step < HALF_FFT {
            let step = half_step << 1;
            let tw_stride = HALF_FFT / step;
            let mut base = 0;
            while base < HALF_FFT {
                for j in 0..half_step {
                    let tw_idx = j * tw_stride;
                    let wr = self.tw_re[tw_idx];
                    let wi = self.tw_im[tw_idx];
                    let u = base + j;
                    let v = u + half_step;
                    let vr = out_re[v];
                    let vi = out_im[v];
                    let tr = vr * wr - vi * wi;
                    let ti = vr * wi + vi * wr;
                    out_re[v] = out_re[u] - tr;
                    out_im[v] = out_im[u] - ti;
                    out_re[u] += tr;
                    out_im[u] += ti;
                }
                base += step;
            }
            half_step = step;
        }

        // Unpack N/2 complex DFT into positive bins 0..N/2 of the N-point real DFT
        let z0_re = out_re[0];
        let z0_im = out_im[0];
        out_re[0] = z0_re + z0_im;
        out_im[0] = 0.0;

        let quarter = HALF_FFT / 2;
        out_im[quarter] = -out_im[quarter];

        for k in 1..quarter {
            let nk = HALF_FFT - k;
            let ar = out_re[k];
            let ai = out_im[k];
            let br = out_re[nk];
            let bi = out_im[nk];

            let even_r = 0.5 * (ar + br);
            let even_i = 0.5 * (ai - bi);
            let odd_r = 0.5 * (ai + bi);
            let odd_i = 0.5 * (br - ar);

            let wr = self.unpack_re[k];
            let wi = self.unpack_im[k];
            let tw_odd_r = odd_r * wr - odd_i * wi;
            let tw_odd_i = odd_r * wi + odd_i * wr;

            out_re[k] = even_r + tw_odd_r;
            out_im[k] = even_i + tw_odd_i;
            out_re[nk] = even_r - tw_odd_r;
            out_im[nk] = -(even_i - tw_odd_i);
        }
    }
}
const SILENCE_RMS_THRESHOLD: f32 = 0.00178; // -55 dBFS
const SILENCE_DURATION_SECS: f64 = 8.0;
const BEAT_COOLDOWN_SECS: f64 = 0.180;
const AGC_ATTACK: f32 = 0.35;
const AGC_DECAY: f32 = 0.994;
const AGC_FLOOR: f32 = 0.002;
const ONSET_HISTORY_LEN: usize = 300; // ~5.0 seconds at 60 Hz hop rate
const BPM_UPDATE_INTERVAL_HOPS: usize = 15; // ~4 Hz BPM re-estimation
const BPM_MIN: usize = 60;
const BPM_MAX: usize = 180;
const BPM_HIST_BINS: usize = BPM_MAX - BPM_MIN + 1;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioFrame {
    pub bass: f32,
    pub mid: f32,
    pub high: f32,
    pub energy: f32,
    pub beat: f32,
    #[serde(default)]
    pub pulse: f32,
    #[serde(default)]
    pub bpm: f32,
    #[serde(default)]
    pub bpm_confidence: f32,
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
            pulse: 0.0,
            bpm: 0.0,
            bpm_confidence: 0.0,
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
    fft: RealFft2048,
    windowed_buf: [f32; FFT_SIZE],
    fft_re: [f32; HALF_FFT],
    fft_im: [f32; HALF_FFT],
    mag_buf: [f32; HALF_FFT],
    prev_log_mag: [f32; HALF_FFT],
    bass_bins: (usize, usize),
    mid_bins: (usize, usize),
    high_bins: (usize, usize),
    agc_peak: f32,
    energy_smooth: f32,
    beat_value: f32,
    pulse_env: f32,
    beat_rate_smooth: f32,
    arousal_smooth: f32,
    valence_smooth: f32,
    flux_mean: f32,
    onset_history: [f32; ONSET_HISTORY_LEN],
    onset_pos: usize,
    onset_filled: usize,
    hops_since_bpm: usize,
    bpm_hist: [f32; BPM_HIST_BINS],
    bpm_smooth: f32,
    bpm_confidence: f32,
    bpm_switch_streak: u8,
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

        let fft = RealFft2048::new();

        let bin_hz = (safe_rate as f32) / (FFT_SIZE as f32);
        let nyquist_bins = HALF_FFT;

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
            windowed_buf: [0.0; FFT_SIZE],
            fft_re: [0.0; HALF_FFT],
            fft_im: [0.0; HALF_FFT],
            mag_buf: [0.0; HALF_FFT],
            prev_log_mag: [0.0; HALF_FFT],
            bass_bins: (bass_start, bass_end),
            mid_bins: (mid_start, mid_end),
            high_bins: (high_start, high_end),
            agc_peak: AGC_FLOOR,
            energy_smooth: 0.0,
            beat_value: 0.0,
            pulse_env: 0.0,
            beat_rate_smooth: 0.0,
            arousal_smooth: 0.0,
            valence_smooth: 0.5,
            flux_mean: 0.0,
            onset_history: [0.0; ONSET_HISTORY_LEN],
            onset_pos: 0,
            onset_filled: 0,
            hops_since_bpm: 0,
            bpm_hist: [0.0; BPM_HIST_BINS],
            bpm_smooth: 0.0,
            bpm_confidence: 0.0,
            bpm_switch_streak: 0,
            cooldown_samples: 0,
            silence_samples: 0,
            is_silent: false,
        }
    }

    pub fn is_settled_silent(&self) -> bool {
        self.is_silent
            && self.energy_smooth < 1e-4
            && self.beat_value < 1e-4
            && self.pulse_env < 1e-4
    }

    pub fn push_samples(&mut self, mono: &[f32]) -> Vec<AudioFrame> {
        self.push_samples_at(mono, current_epoch_ms())
    }

    pub fn push_samples_at(&mut self, mono: &[f32], capture_epoch_ms: f64) -> Vec<AudioFrame> {
        let mut frames = Vec::with_capacity(mono.len() / self.hop_size + 1);
        self.push_samples_at_into(mono, capture_epoch_ms, &mut frames);
        frames
    }

    pub fn push_samples_at_into(
        &mut self,
        mono: &[f32],
        capture_epoch_ms: f64,
        frames: &mut Vec<AudioFrame>,
    ) {
        frames.clear();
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
    }

    fn analyze_hop(&mut self, capture_epoch_ms: f64) -> AudioFrame {
        let mut sum_sq = 0.0f32;
        for i in 0..FFT_SIZE {
            let x = self.ring[(self.ring_pos + i) % FFT_SIZE];
            sum_sq += x * x;
            self.windowed_buf[i] = x * self.hann[i];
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

        // Fast-path: once fully settled in silence, skip FFT, spectral flux, and BPM work
        if rms < SILENCE_RMS_THRESHOLD && self.is_settled_silent() {
            self.prev_log_mag.fill(0.0);
            return AudioFrame::zero_silent(capture_epoch_ms);
        }

        self.fft
            .process(&self.windowed_buf, &mut self.fft_re, &mut self.fft_im);

        let mag_norm = 4.0 / (FFT_SIZE as f32);
        for k in 0..HALF_FFT {
            let re = self.fft_re[k];
            let im = self.fft_im[k];
            self.mag_buf[k] = (re * re + im * im).sqrt() * mag_norm;
        }

        // Parseval band RMS normalized to match sine amplitude regardless of bin count
        let parseval_scale = 1.0 / ((FFT_SIZE as f32) * (0.375f32 / 4.0).sqrt());
        let band_rms = |range: (usize, usize), re: &[f32; HALF_FFT], im: &[f32; HALF_FFT]| -> f32 {
            let (start, end) = range;
            if start >= end {
                return 0.0;
            }
            let mut power = 0.0f32;
            for k in start..end {
                power += re[k] * re[k] + im[k] * im[k];
            }
            power.sqrt() * parseval_scale
        };

        let bass_raw = band_rms(self.bass_bins, &self.fft_re, &self.fft_im);
        let mid_raw = band_rms(self.mid_bins, &self.fft_re, &self.fft_im) * 1.15;
        let high_raw = band_rms(self.high_bins, &self.fft_re, &self.fft_im) * 1.45;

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

        // Dual-band log-compressed positive spectral flux (catches both drums & soft acoustic plucks)
        // Cooldown tracked strictly in sample/hop audio time
        self.cooldown_samples = self.cooldown_samples.saturating_sub(self.hop_size);
        let dt_secs = (self.hop_size as f32) / (self.sample_rate as f32);
        self.beat_value *= (-dt_secs / 0.12).exp();

        let mut low_flux = 0.0f32;
        let mut mid_flux = 0.0f32;
        let log_gain = 12.0 / denom;
        for k in self.bass_bins.0..self.mid_bins.1 {
            let log_m = (1.0 + self.mag_buf[k] * log_gain).ln();
            let diff = log_m - self.prev_log_mag[k];
            if diff > 0.0 {
                if k < self.bass_bins.1 {
                    low_flux += diff;
                } else {
                    mid_flux += diff;
                }
            }
            self.prev_log_mag[k] = log_m;
        }

        // Normalize by bin count so percussive bass and harmonic mid contribute balanced onset strength
        let low_bins = (self.bass_bins.1.saturating_sub(self.bass_bins.0)).max(1) as f32;
        let mid_bins = (self.mid_bins.1.saturating_sub(self.mid_bins.0)).max(1) as f32;
        let norm_flux = (low_flux / low_bins) * 1.65 + (mid_flux / mid_bins) * 1.15;

        let onset_strength = if rms >= SILENCE_RMS_THRESHOLD {
            (norm_flux - self.flux_mean * 0.85).max(0.0)
        } else {
            0.0
        };
        self.onset_history[self.onset_pos] = onset_strength;
        self.onset_pos = (self.onset_pos + 1) % ONSET_HISTORY_LEN;
        if self.onset_filled < ONSET_HISTORY_LEN {
            self.onset_filled += 1;
        }

        // Continuous Groove / Pulse envelope follower (15ms fast attack, 180ms smooth release)
        // Gives silky-smooth rhythmic surges on every genre without binary beat jitter.
        let pulse_target = if rms >= SILENCE_RMS_THRESHOLD {
            ((onset_strength * 3.2) + (bass * 0.35 + mid * 0.20) * self.energy_smooth).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let pulse_tau = if pulse_target > self.pulse_env {
            0.015
        } else {
            0.180
        };
        let pulse_alpha = 1.0 - (-dt_secs / pulse_tau).exp();
        self.pulse_env += pulse_alpha * (pulse_target - self.pulse_env);

        let flux_threshold = self.flux_mean * 1.48 + 0.085;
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

        // Autocorrelation BPM estimator over continuous onset envelope (works on drums & acoustic tracks)
        self.hops_since_bpm += 1;
        if self.hops_since_bpm >= BPM_UPDATE_INTERVAL_HOPS {
            self.hops_since_bpm = 0;
            self.update_bpm_estimate();
        }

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
            self.pulse_env = 0.0;
            self.bpm_confidence *= (-dt_secs / 1.5).exp();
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
                pulse: self.pulse_env.clamp(0.0, 1.0),
                bpm: if self.bpm_confidence > 0.22 {
                    self.bpm_smooth.clamp(BPM_MIN as f32, BPM_MAX as f32)
                } else {
                    0.0
                },
                bpm_confidence: self.bpm_confidence.clamp(0.0, 1.0),
                arousal: self.arousal_smooth.clamp(0.0, 1.0),
                valence: self.valence_smooth.clamp(0.0, 1.0),
                is_silent: false,
                capture_epoch_ms,
            }
        }
    }

    fn update_bpm_estimate(&mut self) {
        let len = self.onset_filled;
        let hop_rate = (self.sample_rate as f32) / (self.hop_size as f32);
        let lag_min = ((hop_rate * 60.0 / (BPM_MAX as f32)).round() as usize).max(4);
        let lag_max = ((hop_rate * 60.0 / (BPM_MIN as f32)).round() as usize).min(ONSET_HISTORY_LEN / 2);

        // Gently decay rolling tempo histogram
        for bin in &mut self.bpm_hist {
            *bin *= 0.90;
        }

        if len < lag_max + 20 || lag_min >= lag_max {
            self.bpm_confidence *= 0.85;
            return;
        }

        // Zero-mean AC energy so steady drones produce zero autocorrelation
        let mut mean = 0.0f32;
        for i in 0..len {
            let idx = (self.onset_pos + ONSET_HISTORY_LEN - len + i) % ONSET_HISTORY_LEN;
            mean += self.onset_history[idx];
        }
        mean /= len as f32;

        let mut energy0 = 0.0f32;
        let mut centered = [0.0f32; ONSET_HISTORY_LEN];
        for i in 0..len {
            let idx = (self.onset_pos + ONSET_HISTORY_LEN - len + i) % ONSET_HISTORY_LEN;
            let v = self.onset_history[idx] - mean;
            centered[i] = v;
            energy0 += v * v;
        }
        if energy0 < 0.002 {
            self.bpm_confidence *= 0.65;
            return;
        }

        // Compute normalized autocorrelation across full range [lag_min/2 .. min(2*lag_max, len-20)]
        // so harmonic comb summation can check both 2*lag (half-time) and lag/2 (double-time).
        let corr_min = (lag_min / 2).max(2);
        let corr_max = (lag_max * 2).min(len.saturating_sub(20)).min(ONSET_HISTORY_LEN - 1);
        let mut corr_vals = [0.0f32; ONSET_HISTORY_LEN];

        for lag in corr_min..=corr_max {
            let mut sum = 0.0f32;
            let count = len - lag;
            for i in 0..count {
                sum += centered[i] * centered[i + lag];
            }
            corr_vals[lag] = (sum / energy0).max(0.0) * ((len as f32) / (count as f32)).sqrt();
        }

        // Harmonic comb summation + gentle musical prior (centered ~118 BPM)
        let mut best_lag = lag_min;
        let mut best_comb = 0.0f32;
        let mut best_raw = 0.0f32;

        for lag in lag_min..=lag_max {
            let r1 = corr_vals[lag];
            let r_double = if lag * 2 <= corr_max { corr_vals[lag * 2] } else { 0.0 };
            let r_half = if lag / 2 >= corr_min { corr_vals[lag / 2] } else { 0.0 };
            let comb = r1 + 0.45 * r_double + 0.25 * r_half;

            let bpm_cand = hop_rate * 60.0 / (lag as f32);
            let prior = (-0.5 * ((bpm_cand - 118.0) / 52.0).powi(2)).exp();
            let weighted = comb * (0.76 + 0.24 * prior);

            if weighted > best_comb {
                best_comb = weighted;
                best_raw = r1;
                best_lag = lag;
            }
        }

        // Parabolic sub-lag refinement
        let refined_lag = if best_lag > lag_min && best_lag < lag_max {
            let y0 = corr_vals[best_lag - 1];
            let y1 = corr_vals[best_lag];
            let y2 = corr_vals[best_lag + 1];
            let denom = y0 - 2.0 * y1 + y2;
            if denom.abs() > 1e-6 {
                let offset = (0.5 * (y0 - y2) / denom).clamp(-0.5, 0.5);
                (best_lag as f32) + offset
            } else {
                best_lag as f32
            }
        } else {
            best_lag as f32
        };

        let mut est_bpm = (hop_rate * 60.0 / refined_lag).clamp(BPM_MIN as f32, BPM_MAX as f32);
        let conf_target = ((best_raw - 0.14) / 0.48).clamp(0.0, 1.0);
        self.bpm_confidence += (conf_target - self.bpm_confidence) * 0.30;

        if conf_target <= 0.16 {
            return;
        }

        // Octave-fold onto currently locked BPM if est_bpm is a 2x or 0.5x harmonic jump
        if self.bpm_smooth >= BPM_MIN as f32 {
            let ratio = est_bpm / self.bpm_smooth;
            if (ratio - 2.0).abs() < 0.08 && est_bpm * 0.5 >= BPM_MIN as f32 {
                est_bpm *= 0.5;
            } else if (ratio - 0.5).abs() < 0.05 && est_bpm * 2.0 <= BPM_MAX as f32 {
                est_bpm *= 2.0;
            }
        }

        // Accumulate vote into rolling tempo histogram with +-2 BPM Gaussian kernel
        let center_idx = (est_bpm.round() as isize) - (BPM_MIN as isize);
        for d in -2isize..=2isize {
            let idx = center_idx + d;
            if idx >= 0 && (idx as usize) < BPM_HIST_BINS {
                let w = match d.abs() {
                    0 => 1.0,
                    1 => 0.55,
                    _ => 0.20,
                };
                self.bpm_hist[idx as usize] += conf_target * w;
            }
        }

        // Find dominant histogram peak
        let mut hist_best_idx = 0usize;
        let mut hist_best_val = 0.0f32;
        for (i, &val) in self.bpm_hist.iter().enumerate() {
            if val > hist_best_val {
                hist_best_val = val;
                hist_best_idx = i;
            }
        }
        let hist_bpm = (BPM_MIN + hist_best_idx) as f32;

        // Hysteresis lock: track small drifts smoothly; only jump to a new tempo if it wins consistently
        if self.bpm_smooth < BPM_MIN as f32 {
            self.bpm_smooth = est_bpm;
            self.bpm_switch_streak = 0;
        } else if (hist_bpm - self.bpm_smooth).abs() <= 4.5 {
            self.bpm_smooth += (est_bpm - self.bpm_smooth) * 0.14;
            self.bpm_switch_streak = 0;
        } else {
            let cur_idx = ((self.bpm_smooth.round() as usize).saturating_sub(BPM_MIN))
                .min(BPM_HIST_BINS - 1);
            let cur_val = self.bpm_hist[cur_idx];
            if hist_best_val > cur_val * 1.35 {
                self.bpm_switch_streak = self.bpm_switch_streak.saturating_add(1);
                if self.bpm_switch_streak >= 6 {
                    self.bpm_smooth = hist_bpm;
                    self.bpm_switch_streak = 0;
                }
            } else {
                self.bpm_switch_streak = 0;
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

    #[test]
    fn analyzer_acoustic_soft_pluck_bpm_detection_and_drone_rejection() {
        let rate = 48_000u32;

        // 1. Soft, drumless acoustic-style 90 BPM harmonic plucks (every 0.6667s, 440Hz + 660Hz, low amp)
        let duration_secs = 5.5f32;
        let n = (rate as f32 * duration_secs) as usize;
        let beat_period = 60.0 / 90.0; // 0.6667 s
        let mut acoustic = vec![0.0f32; n];
        for (i, slot) in acoustic.iter_mut().enumerate() {
            let t = i as f32 / rate as f32;
            let phase_in_beat = t % beat_period;
            // Soft guitar/piano-like envelope: 8ms attack, 180ms exponential decay
            let env = if phase_in_beat < 0.008 {
                phase_in_beat / 0.008
            } else {
                (-(phase_in_beat - 0.008) / 0.18).exp()
            };
            let chord = (2.0 * PI * 440.0 * t).sin() * 0.65 + (2.0 * PI * 660.0 * t).sin() * 0.35;
            *slot = 0.08 * env * chord;
        }

        let mut an_acoustic = AudioAnalyzer::new(rate);
        let frames = an_acoustic.push_samples(&acoustic);
        let last = frames.last().expect("acoustic frames");
        assert!(
            last.bpm_confidence > 0.25,
            "expected rhythmic confidence on 90 BPM acoustic plucks, got {}",
            last.bpm_confidence
        );
        assert!(
            (last.bpm - 90.0).abs() < 8.0,
            "expected ~90 BPM on acoustic plucks, got {} BPM (conf={})",
            last.bpm,
            last.bpm_confidence
        );

        // 2. Beatless steady drone -> low BPM confidence
        let mut an_drone = AudioAnalyzer::new(rate);
        let drone = sine_wave(220.0, rate, 5.5, 0.25);
        let drone_frames = an_drone.push_samples(&drone);
        let drone_last = drone_frames.last().expect("drone frames");
        assert!(
            drone_last.bpm_confidence < 0.25,
            "expected low BPM confidence on beatless drone, got {}",
            drone_last.bpm_confidence
        );
    }
}
