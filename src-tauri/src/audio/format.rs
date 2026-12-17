use std::f64::consts::PI;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SampleFormat {
    Float32,
    Int16,
    Int32 { valid_bits: u16 },
}

pub fn decode_to_mono_f32(bytes: &[u8], channels: usize, fmt: SampleFormat) -> Vec<f32> {
    let mut out = Vec::new();
    decode_to_mono_f32_into(bytes, channels, fmt, &mut out);
    out
}

pub fn decode_to_mono_f32_into(
    bytes: &[u8],
    channels: usize,
    fmt: SampleFormat,
    out: &mut Vec<f32>,
) {
    out.clear();
    if channels == 0 {
        return;
    }

    let sample_bytes = match fmt {
        SampleFormat::Float32 => 4,
        SampleFormat::Int16 => 2,
        SampleFormat::Int32 { .. } => 4,
    };

    let Some(frame_bytes) = channels.checked_mul(sample_bytes) else {
        return;
    };
    if frame_bytes == 0 || bytes.len() < frame_bytes {
        return;
    }

    let inv_channels = 1.0f32 / (channels as f32);
    out.reserve(bytes.len() / frame_bytes);

    match fmt {
        SampleFormat::Float32 => {
            for frame in bytes.chunks_exact(frame_bytes) {
                let mut sum = 0.0f32;
                for ch in frame.chunks_exact(4) {
                    let s = f32::from_le_bytes([ch[0], ch[1], ch[2], ch[3]]);
                    sum += if s.is_finite() { s } else { 0.0 };
                }
                out.push(sum * inv_channels);
            }
        }
        SampleFormat::Int16 => {
            for frame in bytes.chunks_exact(frame_bytes) {
                let mut sum = 0.0f32;
                for ch in frame.chunks_exact(2) {
                    let s = i16::from_le_bytes([ch[0], ch[1]]);
                    sum += (s as f32) / 32_768.0;
                }
                out.push(sum * inv_channels);
            }
        }
        SampleFormat::Int32 { valid_bits } => {
            if valid_bits == 24 {
                for frame in bytes.chunks_exact(frame_bytes) {
                    let mut sum = 0.0f32;
                    for ch in frame.chunks_exact(4) {
                        let s = i32::from_le_bytes([ch[0], ch[1], ch[2], ch[3]]);
                        sum += ((s >> 8) as f32) / 8_388_608.0;
                    }
                    out.push(sum * inv_channels);
                }
            } else if valid_bits > 0 && valid_bits < 32 {
                let shift = 32 - valid_bits;
                let denom = (1u64 << (valid_bits - 1)) as f32;
                for frame in bytes.chunks_exact(frame_bytes) {
                    let mut sum = 0.0f32;
                    for ch in frame.chunks_exact(4) {
                        let s = i32::from_le_bytes([ch[0], ch[1], ch[2], ch[3]]);
                        sum += ((s >> shift) as f32) / denom;
                    }
                    out.push(sum * inv_channels);
                }
            } else {
                for frame in bytes.chunks_exact(frame_bytes) {
                    let mut sum = 0.0f32;
                    for ch in frame.chunks_exact(4) {
                        let s = i32::from_le_bytes([ch[0], ch[1], ch[2], ch[3]]);
                        sum += (s as f32) / 2_147_483_648.0;
                    }
                    out.push(sum * inv_channels);
                }
            }
        }
    }
}

const FIR_TAPS: usize = 31;

pub struct Decimator {
    factor: usize,
    effective_rate: u32,
    coeffs: [f32; FIR_TAPS],
    ring: [f32; FIR_TAPS],
    ring_pos: usize,
    phase: usize,
}

impl Decimator {
    pub fn new(input_sample_rate: u32) -> Self {
        let safe_rate = input_sample_rate.max(1);
        let factor = ((safe_rate as f32) / 48_000.0).ceil().max(1.0) as usize;
        let effective_rate = (safe_rate / (factor as u32)).max(1);

        let mut coeffs = [0.0f32; FIR_TAPS];
        if factor > 1 {
            let fc = 0.42 / (factor as f64);
            let half = (FIR_TAPS - 1) / 2;
            let denom_n = (FIR_TAPS - 1) as f64;
            let mut raw = [0.0f64; FIR_TAPS];
            let mut sum = 0.0f64;

            for (n, slot) in raw.iter_mut().enumerate() {
                let w = 0.42 - 0.5 * (2.0 * PI * (n as f64) / denom_n).cos()
                    + 0.08 * (4.0 * PI * (n as f64) / denom_n).cos();
                let k = n as isize - half as isize;
                let sinc = if k == 0 {
                    2.0 * fc
                } else {
                    (2.0 * PI * fc * (k as f64)).sin() / (PI * (k as f64))
                };
                let v = sinc * w;
                *slot = v;
                sum += v;
            }

            let inv_sum = if sum.abs() > 1e-12 { 1.0 / sum } else { 1.0 };
            for (dst, src) in coeffs.iter_mut().zip(raw.iter()) {
                *dst = (*src * inv_sum) as f32;
            }
        } else {
            coeffs[0] = 1.0;
        }

        Self {
            factor,
            effective_rate,
            coeffs,
            ring: [0.0; FIR_TAPS],
            ring_pos: 0,
            phase: 0,
        }
    }

    pub fn effective_sample_rate(&self) -> u32 {
        self.effective_rate
    }

    pub fn push(&mut self, samples: &[f32], out: &mut Vec<f32>) {
        if self.factor <= 1 {
            out.extend_from_slice(samples);
            return;
        }

        out.reserve(samples.len() / self.factor + 1);
        for &s in samples {
            let clean = if s.is_finite() { s } else { 0.0 };
            self.ring[self.ring_pos] = clean;
            self.ring_pos = (self.ring_pos + 1) % FIR_TAPS;

            if self.phase == 0 {
                let mut acc = 0.0f32;
                for i in 0..FIR_TAPS {
                    acc += self.ring[(self.ring_pos + i) % FIR_TAPS] * self.coeffs[i];
                }
                out.push(acc);
            }

            self.phase = (self.phase + 1) % self.factor;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f32::consts::PI;

    #[test]
    fn decode_stereo_f32_averages_channels() {
        let samples: [f32; 4] = [0.5, -0.5, 0.8, 0.2];
        let bytes: Vec<u8> = samples.iter().flat_map(|s| s.to_le_bytes()).collect();
        let mono = decode_to_mono_f32(&bytes, 2, SampleFormat::Float32);
        assert_eq!(mono.len(), 2);
        assert!((mono[0] - 0.0).abs() < 1e-6);
        assert!((mono[1] - 0.5).abs() < 1e-6);
    }

    #[test]
    fn decode_stereo_i16_normalizes_and_averages() {
        let samples: [i16; 4] = [i16::MAX, i16::MAX, -16384, 16384];
        let bytes: Vec<u8> = samples.iter().flat_map(|s| s.to_le_bytes()).collect();
        let mono = decode_to_mono_f32(&bytes, 2, SampleFormat::Int16);
        assert_eq!(mono.len(), 2);
        assert!((mono[0] - (32767.0 / 32768.0)).abs() < 1e-5);
        assert!((mono[1] - 0.0).abs() < 1e-6);
    }

    #[test]
    fn decode_stereo_i32_full_32bit() {
        let samples: [i32; 4] = [i32::MAX, i32::MAX, i32::MIN, 0];
        let bytes: Vec<u8> = samples.iter().flat_map(|s| s.to_le_bytes()).collect();
        let mono = decode_to_mono_f32(&bytes, 2, SampleFormat::Int32 { valid_bits: 32 });
        assert_eq!(mono.len(), 2);
        assert!((mono[0] - 1.0).abs() < 1e-5);
        assert!((mono[1] - (-0.5)).abs() < 1e-5);
    }

    #[test]
    fn decode_stereo_24bit_packed_in_32bit() {
        let max_24_in_32 = 0x7FFF_FF00u32 as i32;
        let min_24_in_32 = 0x8000_0000u32 as i32;
        let samples: [i32; 4] = [max_24_in_32, max_24_in_32, min_24_in_32, 0];
        let bytes: Vec<u8> = samples.iter().flat_map(|s| s.to_le_bytes()).collect();
        let mono = decode_to_mono_f32(&bytes, 2, SampleFormat::Int32 { valid_bits: 24 });
        assert_eq!(mono.len(), 2);
        assert!((mono[0] - 1.0).abs() < 1e-5, "got {}", mono[0]);
        assert!((mono[1] - (-0.5)).abs() < 1e-5, "got {}", mono[1]);
    }

    #[test]
    fn decode_ignores_truncated_trailing_bytes_safely() {
        let mut bytes: Vec<u8> = [0.5f32, 0.5f32].iter().flat_map(|s| s.to_le_bytes()).collect();
        bytes.extend_from_slice(&[0xAA, 0xBB, 0xCC]); // incomplete frame
        let mono = decode_to_mono_f32(&bytes, 2, SampleFormat::Float32);
        assert_eq!(mono.len(), 1);
        assert!((mono[0] - 0.5).abs() < 1e-6);
        assert!(decode_to_mono_f32(&bytes, 0, SampleFormat::Float32).is_empty());
    }

    #[test]
    fn decimator_rates_and_factors() {
        let mut d48 = Decimator::new(48_000);
        assert_eq!(d48.effective_sample_rate(), 48_000);
        let mut out48 = Vec::new();
        d48.push(&vec![0.25; 480], &mut out48);
        assert_eq!(out48.len(), 480);

        let mut d96 = Decimator::new(96_000);
        assert_eq!(d96.effective_sample_rate(), 48_000);
        let mut out96 = Vec::new();
        d96.push(&vec![0.25; 960], &mut out96);
        assert_eq!(out96.len(), 480);

        let mut d192 = Decimator::new(192_000);
        assert_eq!(d192.effective_sample_rate(), 48_000);
        let mut out192 = Vec::new();
        d192.push(&vec![0.25; 1920], &mut out192);
        assert_eq!(out192.len(), 480);
    }

    #[test]
    fn decimator_anti_aliasing_attenuates_32khz_at_96khz() {
        let fs = 96_000.0f32;
        let f_tone = 32_000.0f32;
        let num_samples = 9_600; // 100 ms
        let input: Vec<f32> = (0..num_samples)
            .map(|n| (2.0 * PI * f_tone * (n as f32) / fs).sin())
            .collect();

        let mut dec = Decimator::new(96_000);
        let mut out = Vec::new();
        dec.push(&input, &mut out);
        assert_eq!(out.len(), num_samples / 2);

        // Skip initial 32-sample filter warm-up and measure steady-state RMS (>40 dB attenuation => RMS < 0.01)
        let steady = &out[32..];
        let rms = (steady.iter().map(|&x| x * x).sum::<f32>() / steady.len() as f32).sqrt();
        assert!(
            rms < 0.01,
            "expected >40 dB anti-aliasing attenuation (RMS < 0.01), got RMS = {rms}"
        );
    }

    #[test]
    fn decode_handles_zero_channels_odd_buffers_and_non_finite_f32() {
        for fmt in [
            SampleFormat::Float32,
            SampleFormat::Int16,
            SampleFormat::Int32 { valid_bits: 24 },
            SampleFormat::Int32 { valid_bits: 32 },
            SampleFormat::Int32 { valid_bits: 0 },
        ] {
            assert!(decode_to_mono_f32(&[1, 2, 3, 4, 5, 6, 7, 8], 0, fmt).is_empty());
            assert!(decode_to_mono_f32(&[], 2, fmt).is_empty());
            assert!(decode_to_mono_f32(&[0x11, 0x22, 0x33], 2, fmt).is_empty());
        }

        let mut nan_bytes = Vec::new();
        nan_bytes.extend_from_slice(&f32::NAN.to_le_bytes());
        nan_bytes.extend_from_slice(&0.5f32.to_le_bytes());
        nan_bytes.extend_from_slice(&f32::INFINITY.to_le_bytes());
        nan_bytes.extend_from_slice(&(-0.5f32).to_le_bytes());
        let mono = decode_to_mono_f32(&nan_bytes, 2, SampleFormat::Float32);
        assert_eq!(mono.len(), 2);
        assert!((mono[0] - 0.25).abs() < 1e-6);
        assert!((mono[1] - (-0.25)).abs() < 1e-6);
    }

    #[test]
    fn decimator_192khz_attenuates_80khz_above_40db() {
        let fs = 192_000.0f32;
        let f_tone = 80_000.0f32;
        let num_samples = 38_400; // 200 ms
        let input: Vec<f32> = (0..num_samples)
            .map(|n| (2.0 * PI * f_tone * (n as f32) / fs).sin())
            .collect();

        let mut dec = Decimator::new(192_000);
        assert_eq!(dec.effective_sample_rate(), 48_000);
        let mut out = Vec::new();
        dec.push(&input, &mut out);
        assert_eq!(out.len(), num_samples / 4);

        let steady = &out[32..];
        let rms = (steady.iter().map(|&x| x * x).sum::<f32>() / steady.len() as f32).sqrt();
        assert!(
            rms < 0.01,
            "expected >40 dB attenuation at 80 kHz @ 192 kHz (RMS < 0.01), got {rms}"
        );
    }
}
