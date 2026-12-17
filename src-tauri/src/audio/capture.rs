use std::sync::{Arc, Mutex};
use tauri::AppHandle;

use crate::audio::format::SampleFormat;
use crate::audio::AudioStatus;

const WAVE_FORMAT_PCM_TAG: u16 = 0x0001;
const WAVE_FORMAT_IEEE_FLOAT_TAG: u16 = 0x0003;
const WAVE_FORMAT_EXTENSIBLE_TAG: u16 = 0xFFFE;

// KSDATAFORMAT_SUBTYPE_PCM & KSDATAFORMAT_SUBTYPE_IEEE_FLOAT
const SUBTYPE_PCM_U128: u128 = 0x00000001_0000_0010_8000_00aa00389b71;
const SUBTYPE_IEEE_FLOAT_U128: u128 = 0x00000003_0000_0010_8000_00aa00389b71;

/// Pure classifier mapping WAVEFORMATEX / WAVEFORMATEXTENSIBLE fields to `SampleFormat`.
pub fn classify_wave_format_parts(
    format_tag: u16,
    bits_per_sample: u16,
    valid_bits_per_sample: u16,
    subformat: Option<u128>,
) -> Result<SampleFormat, String> {
    match format_tag {
        WAVE_FORMAT_IEEE_FLOAT_TAG => {
            if bits_per_sample == 32 {
                Ok(SampleFormat::Float32)
            } else {
                Err(format!(
                    "Unsupported IEEE float bit depth: {bits_per_sample}"
                ))
            }
        }
        WAVE_FORMAT_PCM_TAG => match bits_per_sample {
            16 => Ok(SampleFormat::Int16),
            32 => Ok(SampleFormat::Int32 { valid_bits: 32 }),
            other => Err(format!("Unsupported PCM bit depth: {other}")),
        },
        WAVE_FORMAT_EXTENSIBLE_TAG => {
            let guid = subformat.ok_or_else(|| {
                "WAVE_FORMAT_EXTENSIBLE missing SubFormat GUID".to_string()
            })?;
            if guid == SUBTYPE_IEEE_FLOAT_U128 {
                if bits_per_sample == 32 {
                    Ok(SampleFormat::Float32)
                } else {
                    Err(format!(
                        "Unsupported extensible IEEE float bit depth: {bits_per_sample}"
                    ))
                }
            } else if guid == SUBTYPE_PCM_U128 {
                match bits_per_sample {
                    16 => Ok(SampleFormat::Int16),
                    32 => {
                        let effective_valid = if valid_bits_per_sample == 0 {
                            32
                        } else {
                            valid_bits_per_sample
                        };
                        if effective_valid <= 32 {
                            Ok(SampleFormat::Int32 {
                                valid_bits: effective_valid,
                            })
                        } else {
                            Err(format!(
                                "Invalid wValidBitsPerSample={effective_valid} for 32-bit PCM"
                            ))
                        }
                    }
                    other => Err(format!("Unsupported extensible PCM bit depth: {other}")),
                }
            } else {
                Err(format!(
                    "Unsupported WAVEFORMATEXTENSIBLE SubFormat GUID: {guid:#034x}"
                ))
            }
        }
        other => Err(format!("Unsupported WAVEFORMATEX wFormatTag: {other:#06x}")),
    }
}

pub fn start_audio_thread(app: AppHandle, status_state: Arc<Mutex<AudioStatus>>) {
    #[cfg(windows)]
    {
        let thread_status = Arc::clone(&status_state);
        if let Err(err) = std::thread::Builder::new()
            .name("wasapi-loopback".to_string())
            .spawn(move || {
                win::run_capture_loop(app, thread_status);
            })
        {
            let err_status = AudioStatus {
                state: crate::audio::AudioState::Error,
                device_name: None,
                detail: Some(format!("Failed to spawn audio thread: {err}")),
            };
            if let Ok(mut guard) = status_state.lock() {
                *guard = err_status;
            }
        }
    }

    #[cfg(not(windows))]
    {
        let _ = (app, status_state);
    }
}

#[cfg(windows)]
mod win {
    use super::{classify_wave_format_parts, WAVE_FORMAT_EXTENSIBLE_TAG};
    use crate::audio::analysis::{AudioAnalyzer, AudioFrame};
    use crate::audio::format::{decode_to_mono_f32_into, Decimator, SampleFormat};
    use crate::audio::{AudioState, AudioStatus};
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::{Instant, SystemTime, UNIX_EPOCH};
    use tauri::{AppHandle, Emitter};
    use windows::core::{implement, Result as WinResult, BSTR, HRESULT, PCWSTR, PROPVARIANT};
    use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
    use windows::Win32::Foundation::{
        CloseHandle, ERROR_NOT_FOUND, HANDLE, WAIT_EVENT, WAIT_OBJECT_0,
    };
    use windows::Win32::Media::Audio::{
        eConsole, eRender, EDataFlow, ERole, IAudioCaptureClient, IAudioClient, IMMDevice,
        IMMDeviceEnumerator, IMMNotificationClient, IMMNotificationClient_Impl,
        MMDeviceEnumerator, AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_E_DEVICE_INVALIDATED,
        AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
        AUDCLNT_STREAMFLAGS_LOOPBACK, DEVICE_STATE, WAVEFORMATEX, WAVEFORMATEXTENSIBLE,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
        COINIT_MULTITHREADED, STGM_READ,
    };
    use windows::Win32::System::Threading::{
        CreateEventW, SetEvent, WaitForMultipleObjects, WaitForSingleObject, INFINITE,
    };
    use windows::Win32::UI::Shell::PropertiesSystem::PROPERTYKEY;

    fn current_epoch_ms() -> f64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs_f64() * 1000.0)
            .unwrap_or(0.0)
    }

    struct ComGuard(bool);

    impl ComGuard {
        fn init_mta() -> Result<Self, String> {
            let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
            if hr.is_ok() {
                Ok(Self(true))
            } else {
                Err(format!("CoInitializeEx(COINIT_MULTITHREADED) failed: {hr:?}"))
            }
        }
    }

    impl Drop for ComGuard {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }

    #[derive(Clone, Copy)]
    struct SendHandle(HANDLE);
    unsafe impl Send for SendHandle {}
    unsafe impl Sync for SendHandle {}

    struct EventGuard(HANDLE);

    impl EventGuard {
        fn create_auto_reset() -> WinResult<Self> {
            let h = unsafe { CreateEventW(None, false, false, None)? };
            Ok(Self(h))
        }

        fn handle(&self) -> HANDLE {
            self.0
        }
    }

    impl Drop for EventGuard {
        fn drop(&mut self) {
            if !self.0.is_invalid() {
                unsafe {
                    let _ = CloseHandle(self.0);
                }
            }
        }
    }

    struct CoTaskMemGuard<T>(*mut T);

    impl<T> Drop for CoTaskMemGuard<T> {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    CoTaskMemFree(Some(self.0 as *const c_void));
                }
            }
        }
    }

    struct AudioClientStopGuard<'a>(&'a IAudioClient);

    impl Drop for AudioClientStopGuard<'_> {
        fn drop(&mut self) {
            unsafe {
                let _ = self.0.Stop();
            }
        }
    }

    struct NotificationRegGuard<'a> {
        enumerator: &'a IMMDeviceEnumerator,
        client: &'a IMMNotificationClient,
    }

    impl Drop for NotificationRegGuard<'_> {
        fn drop(&mut self) {
            unsafe {
                let _ = self
                    .enumerator
                    .UnregisterEndpointNotificationCallback(self.client);
            }
        }
    }

    #[implement(IMMNotificationClient)]
    struct NotificationClient {
        device_changed: Arc<AtomicBool>,
        device_change_event: SendHandle,
    }

    impl IMMNotificationClient_Impl for NotificationClient_Impl {
        fn OnDeviceStateChanged(
            &self,
            _pwstrdeviceid: &PCWSTR,
            _dwnewstate: DEVICE_STATE,
        ) -> WinResult<()> {
            Ok(())
        }

        fn OnDeviceAdded(&self, _pwstrdeviceid: &PCWSTR) -> WinResult<()> {
            Ok(())
        }

        fn OnDeviceRemoved(&self, _pwstrdeviceid: &PCWSTR) -> WinResult<()> {
            Ok(())
        }

        fn OnDefaultDeviceChanged(
            &self,
            flow: EDataFlow,
            role: ERole,
            _pwstrdefaultdeviceid: &PCWSTR,
        ) -> WinResult<()> {
            if flow == eRender && role == eConsole {
                self.device_changed.store(true, Ordering::SeqCst);
                unsafe {
                    let _ = SetEvent(self.device_change_event.0);
                }
            }
            Ok(())
        }

        fn OnPropertyValueChanged(
            &self,
            _pwstrdeviceid: &PCWSTR,
            _key: &PROPERTYKEY,
        ) -> WinResult<()> {
            Ok(())
        }
    }

    fn publish_status(
        app: &AppHandle,
        status_state: &Arc<Mutex<AudioStatus>>,
        last_status: &mut Option<AudioStatus>,
        next: AudioStatus,
    ) {
        if let Ok(mut guard) = status_state.lock() {
            *guard = next.clone();
        }
        if last_status.as_ref() != Some(&next) {
            *last_status = Some(next.clone());
            let _ = app.emit("audio-status", &next);
        }
    }

    fn emit_loss_silence(
        app: &AppHandle,
        status_state: &Arc<Mutex<AudioStatus>>,
        last_status: &mut Option<AudioStatus>,
        next_status: AudioStatus,
    ) {
        let silent_frame = AudioFrame::zero_silent_now();
        let _ = app.emit_to("overlay", "audio-frame", &silent_frame);
        publish_status(app, status_state, last_status, next_status);
    }

    fn emit_analyzed_frames(
        app: &AppHandle,
        status_state: &Arc<Mutex<AudioStatus>>,
        last_status: &mut Option<AudioStatus>,
        device_name: &str,
        frames: &[AudioFrame],
        last_emitted_silent: &mut bool,
    ) {
        for frame in frames {
            let fully_silent = frame.is_silent && frame.energy < 0.001 && frame.beat < 0.001;
            if !(fully_silent && *last_emitted_silent) {
                let _ = app.emit_to("overlay", "audio-frame", frame);
                *last_emitted_silent = fully_silent;
            }
            let next_state = if frame.is_silent {
                AudioState::Silent
            } else {
                AudioState::Listening
            };
            let status_unchanged = last_status.as_ref().is_some_and(|prev| {
                prev.state == next_state
                    && prev.detail.is_none()
                    && prev.device_name.as_deref() == Some(device_name)
            });
            if !status_unchanged {
                publish_status(
                    app,
                    status_state,
                    last_status,
                    AudioStatus {
                        state: next_state,
                        device_name: Some(device_name.to_string()),
                        detail: None,
                    },
                );
            }
        }
    }

    fn read_friendly_name(device: &IMMDevice) -> String {
        unsafe {
            let Ok(store) = device.OpenPropertyStore(STGM_READ) else {
                return "Default Audio Device".to_string();
            };
            let Ok(val): WinResult<PROPVARIANT> = store.GetValue(&PKEY_Device_FriendlyName) else {
                return "Default Audio Device".to_string();
            };
            if let Ok(bstr) = BSTR::try_from(&val) {
                let s = bstr.to_string();
                if !s.is_empty() {
                    return s;
                }
            }
            "Default Audio Device".to_string()
        }
    }

    fn inspect_mix_format(wfx_ptr: *const WAVEFORMATEX) -> Result<(usize, u32, SampleFormat), String> {
        if wfx_ptr.is_null() {
            return Err("GetMixFormat returned null pointer".to_string());
        }
        let wfx = unsafe { std::ptr::read_unaligned(wfx_ptr) };
        let channels = wfx.nChannels as usize;
        let sample_rate = wfx.nSamplesPerSec;
        if channels == 0 || sample_rate == 0 {
            return Err(format!(
                "Invalid mix format geometry: channels={channels}, sample_rate={sample_rate}"
            ));
        }

        let (valid_bits, subformat) =
            if wfx.wFormatTag == WAVE_FORMAT_EXTENSIBLE_TAG && wfx.cbSize >= 22 {
                let ext = unsafe { std::ptr::read_unaligned(wfx_ptr as *const WAVEFORMATEXTENSIBLE) };
                let valid = unsafe { ext.Samples.wValidBitsPerSample };
                let subformat = ext.SubFormat;
                (valid, Some(subformat.to_u128()))
            } else {
                (wfx.wBitsPerSample, None)
            };

        let sample_fmt = classify_wave_format_parts(
            wfx.wFormatTag,
            wfx.wBitsPerSample,
            valid_bits,
            subformat,
        )?;
        Ok((channels, sample_rate, sample_fmt))
    }

    fn is_no_device_hr(hr: HRESULT) -> bool {
        hr == HRESULT::from_win32(ERROR_NOT_FOUND.0)
    }

    enum LoopExit {
        DeviceChanged,
        DeviceInvalidated(String),
        Error(String),
    }

    struct CaptureSession {
        device_name: String,
        channels: usize,
        sample_rate: u32,
        sample_fmt: SampleFormat,
        audio_client: IAudioClient,
        capture_client: IAudioCaptureClient,
    }

    fn open_capture_session(
        enumerator: &IMMDeviceEnumerator,
        audio_ready_event: HANDLE,
    ) -> Result<CaptureSession, (AudioState, String)> {
        unsafe {
            let device = enumerator
                .GetDefaultAudioEndpoint(eRender, eConsole)
                .map_err(|e| {
                    let state = if is_no_device_hr(e.code()) {
                        AudioState::NoDevice
                    } else {
                        AudioState::Error
                    };
                    (state, format!("No default playback endpoint: {e}"))
                })?;

            let device_name = read_friendly_name(&device);
            let audio_client: IAudioClient = device
                .Activate(CLSCTX_ALL, None)
                .map_err(|e| (AudioState::Error, format!("Activate IAudioClient failed: {e}")))?;

            let mix_ptr = audio_client
                .GetMixFormat()
                .map_err(|e| (AudioState::Error, format!("GetMixFormat failed: {e}")))?;
            let _mix_guard = CoTaskMemGuard(mix_ptr);

            let (channels, sample_rate, sample_fmt) = inspect_mix_format(mix_ptr)
                .map_err(|e| (AudioState::Error, e))?;

            audio_client
                .Initialize(
                    AUDCLNT_SHAREMODE_SHARED,
                    AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
                    0,
                    0,
                    mix_ptr,
                    None,
                )
                .map_err(|e| (AudioState::Error, format!("IAudioClient::Initialize failed: {e}")))?;

            audio_client
                .SetEventHandle(audio_ready_event)
                .map_err(|e| (AudioState::Error, format!("SetEventHandle failed: {e}")))?;

            let capture_client: IAudioCaptureClient = audio_client
                .GetService()
                .map_err(|e| (AudioState::Error, format!("GetService(IAudioCaptureClient) failed: {e}")))?;

            audio_client
                .Start()
                .map_err(|e| (AudioState::Error, format!("IAudioClient::Start failed: {e}")))?;

            Ok(CaptureSession {
                device_name,
                channels,
                sample_rate,
                sample_fmt,
                audio_client,
                capture_client,
            })
        }
    }

    fn run_session(
        app: &AppHandle,
        status_state: &Arc<Mutex<AudioStatus>>,
        last_status: &mut Option<AudioStatus>,
        session: &CaptureSession,
        audio_ready_event: HANDLE,
        device_change_event: HANDLE,
        device_changed: &AtomicBool,
    ) -> LoopExit {
        let _stop_guard = AudioClientStopGuard(&session.audio_client);

        publish_status(
            app,
            status_state,
            last_status,
            AudioStatus {
                state: AudioState::Listening,
                device_name: Some(session.device_name.clone()),
                detail: None,
            },
        );

        let sample_bytes = match session.sample_fmt {
            SampleFormat::Float32 => 4usize,
            SampleFormat::Int16 => 2usize,
            SampleFormat::Int32 { .. } => 4usize,
        };
        let mut decimator = Decimator::new(session.sample_rate);
        let mut analyzer = AudioAnalyzer::new(decimator.effective_sample_rate());
        let mut mono_buf = Vec::<f32>::with_capacity(4096);
        let mut decimated_buf = Vec::<f32>::with_capacity(4096);
        let mut silent_input_buf = Vec::<f32>::with_capacity(2048);
        let mut frames_buf = Vec::<AudioFrame>::with_capacity(8);
        let mut last_activity = Instant::now();
        let mut last_emitted_silent = false;

        let wait_handles = [audio_ready_event, device_change_event];

        loop {
            if device_changed.load(Ordering::Acquire) {
                return LoopExit::DeviceChanged;
            }

            // Once settled in silence with no WASAPI packets, sleep indefinitely until
            // Windows signals audio_ready_event or device_change_event (0 CPU wakeups/sec).
            let wait_timeout = if analyzer.is_settled_silent() && last_emitted_silent {
                INFINITE
            } else {
                20
            };
            let wait_res: WAIT_EVENT =
                unsafe { WaitForMultipleObjects(&wait_handles, false, wait_timeout) };
            if device_changed.load(Ordering::Acquire) || wait_res.0 == WAIT_OBJECT_0.0 + 1 {
                return LoopExit::DeviceChanged;
            }

            let mut drained_any = false;
            loop {
                if device_changed.load(Ordering::Acquire) {
                    return LoopExit::DeviceChanged;
                }

                let packet_frames = match unsafe { session.capture_client.GetNextPacketSize() } {
                    Ok(n) => n,
                    Err(e) => {
                        if e.code() == AUDCLNT_E_DEVICE_INVALIDATED {
                            return LoopExit::DeviceInvalidated(
                                "Audio endpoint invalidated".to_string(),
                            );
                        }
                        return LoopExit::Error(format!("GetNextPacketSize failed: {e}"));
                    }
                };

                if packet_frames == 0 {
                    break;
                }

                drained_any = true;
                let mut data_ptr: *mut u8 = std::ptr::null_mut();
                let mut num_frames: u32 = 0;
                let mut flags: u32 = 0;

                if let Err(e) = unsafe {
                    session.capture_client.GetBuffer(
                        &mut data_ptr,
                        &mut num_frames,
                        &mut flags,
                        None,
                        None,
                    )
                } {
                    if e.code() == AUDCLNT_E_DEVICE_INVALIDATED {
                        return LoopExit::DeviceInvalidated(
                            "Audio endpoint invalidated".to_string(),
                        );
                    }
                    return LoopExit::Error(format!("GetBuffer failed: {e}"));
                }

                let capture_epoch_ms = current_epoch_ms();
                decimated_buf.clear();

                let is_silent_flag = (flags & (AUDCLNT_BUFFERFLAGS_SILENT.0 as u32)) != 0;
                if num_frames > 0 {
                    if is_silent_flag || data_ptr.is_null() {
                        let count = num_frames as usize;
                        silent_input_buf.resize(count, 0.0);
                        decimator.push(&silent_input_buf[..count], &mut decimated_buf);
                    } else {
                        let byte_len = (num_frames as usize)
                            .saturating_mul(session.channels)
                            .saturating_mul(sample_bytes);
                        let bytes = unsafe { std::slice::from_raw_parts(data_ptr, byte_len) };
                        decode_to_mono_f32_into(bytes, session.channels, session.sample_fmt, &mut mono_buf);
                        decimator.push(&mono_buf, &mut decimated_buf);
                    }
                }

                if let Err(e) = unsafe { session.capture_client.ReleaseBuffer(num_frames) } {
                    if e.code() == AUDCLNT_E_DEVICE_INVALIDATED {
                        return LoopExit::DeviceInvalidated(
                            "Audio endpoint invalidated".to_string(),
                        );
                    }
                    return LoopExit::Error(format!("ReleaseBuffer failed: {e}"));
                }

                if !decimated_buf.is_empty() {
                    analyzer.push_samples_at_into(&decimated_buf, capture_epoch_ms, &mut frames_buf);
                    emit_analyzed_frames(
                        app,
                        status_state,
                        last_status,
                        &session.device_name,
                        &frames_buf,
                        &mut last_emitted_silent,
                    );
                }
            }

            if drained_any {
                last_activity = Instant::now();
            } else if !(analyzer.is_settled_silent() && last_emitted_silent) {
                // Idle loopback: WASAPI sends no packets when no audio stream is playing.
                // Feed elapsed silent zeros through Decimator -> AudioAnalyzer so the 8.0s
                // sample-time silence detector transitions deterministically.
                let now = Instant::now();
                let elapsed_secs = now.duration_since(last_activity).as_secs_f64();
                if elapsed_secs >= 0.010 {
                    last_activity = now;
                    let zero_count = (elapsed_secs * (session.sample_rate as f64)).round() as usize;
                    let capped_count = zero_count.min((session.sample_rate as usize).max(1));
                    if capped_count > 0 {
                        silent_input_buf.resize(capped_count, 0.0);
                        decimated_buf.clear();
                        decimator.push(&silent_input_buf[..capped_count], &mut decimated_buf);
                        if !decimated_buf.is_empty() {
                            analyzer.push_samples_at_into(
                                &decimated_buf,
                                current_epoch_ms(),
                                &mut frames_buf,
                            );
                            emit_analyzed_frames(
                                app,
                                status_state,
                                last_status,
                                &session.device_name,
                                &frames_buf,
                                &mut last_emitted_silent,
                            );
                        }
                    }
                }
            }
        }
    }

    pub fn run_capture_loop(app: AppHandle, status_state: Arc<Mutex<AudioStatus>>) {
        let mut last_status: Option<AudioStatus> = None;

        let _com = match ComGuard::init_mta() {
            Ok(g) => g,
            Err(err) => {
                emit_loss_silence(
                    &app,
                    &status_state,
                    &mut last_status,
                    AudioStatus {
                        state: AudioState::Error,
                        device_name: None,
                        detail: Some(err),
                    },
                );
                return;
            }
        };

        let device_change_event = match EventGuard::create_auto_reset() {
            Ok(ev) => ev,
            Err(err) => {
                emit_loss_silence(
                    &app,
                    &status_state,
                    &mut last_status,
                    AudioStatus {
                        state: AudioState::Error,
                        device_name: None,
                        detail: Some(format!("CreateEventW(device_change) failed: {err}")),
                    },
                );
                return;
            }
        };

        let audio_ready_event = match EventGuard::create_auto_reset() {
            Ok(ev) => ev,
            Err(err) => {
                emit_loss_silence(
                    &app,
                    &status_state,
                    &mut last_status,
                    AudioStatus {
                        state: AudioState::Error,
                        device_name: None,
                        detail: Some(format!("CreateEventW(audio_ready) failed: {err}")),
                    },
                );
                return;
            }
        };

        let enumerator: IMMDeviceEnumerator =
            match unsafe { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL) } {
                Ok(e) => e,
                Err(err) => {
                    emit_loss_silence(
                        &app,
                        &status_state,
                        &mut last_status,
                        AudioStatus {
                            state: AudioState::Error,
                            device_name: None,
                            detail: Some(format!(
                                "CoCreateInstance(MMDeviceEnumerator) failed: {err}"
                            )),
                        },
                    );
                    return;
                }
            };

        let device_changed = Arc::new(AtomicBool::new(false));
        let client: IMMNotificationClient = NotificationClient {
            device_changed: Arc::clone(&device_changed),
            device_change_event: SendHandle(device_change_event.handle()),
        }
        .into();

        let _reg_guard = if unsafe {
            enumerator
                .RegisterEndpointNotificationCallback(&client)
                .is_ok()
        } {
            Some(NotificationRegGuard {
                enumerator: &enumerator,
                client: &client,
            })
        } else {
            None
        };

        let mut backoff_ms: u32 = 200;

        loop {
            device_changed.store(false, Ordering::SeqCst);

            match open_capture_session(&enumerator, audio_ready_event.handle()) {
                Ok(session) => {
                    backoff_ms = 200;
                    let exit = run_session(
                        &app,
                        &status_state,
                        &mut last_status,
                        &session,
                        audio_ready_event.handle(),
                        device_change_event.handle(),
                        &device_changed,
                    );

                    match exit {
                        LoopExit::DeviceChanged => {
                            emit_loss_silence(
                                &app,
                                &status_state,
                                &mut last_status,
                                AudioStatus {
                                    state: AudioState::Silent,
                                    device_name: Some(session.device_name),
                                    detail: Some("Switching audio device".to_string()),
                                },
                            );
                            backoff_ms = 200;
                            continue;
                        }
                        LoopExit::DeviceInvalidated(msg) => {
                            emit_loss_silence(
                                &app,
                                &status_state,
                                &mut last_status,
                                AudioStatus {
                                    state: AudioState::NoDevice,
                                    device_name: None,
                                    detail: Some(msg),
                                },
                            );
                        }
                        LoopExit::Error(msg) => {
                            emit_loss_silence(
                                &app,
                                &status_state,
                                &mut last_status,
                                AudioStatus {
                                    state: AudioState::Error,
                                    device_name: None,
                                    detail: Some(msg),
                                },
                            );
                        }
                    }
                }
                Err((state, msg)) => {
                    emit_loss_silence(
                        &app,
                        &status_state,
                        &mut last_status,
                        AudioStatus {
                            state,
                            device_name: None,
                            detail: Some(msg),
                        },
                    );
                }
            }

            if device_changed.load(Ordering::Acquire) {
                backoff_ms = 200;
                continue;
            }

            let wait_res = unsafe { WaitForSingleObject(device_change_event.handle(), backoff_ms) };
            if wait_res == WAIT_OBJECT_0 || device_changed.load(Ordering::Acquire) {
                backoff_ms = 200;
            } else {
                backoff_ms = (backoff_ms.saturating_mul(2)).min(2000);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classify_standard_wave_formats() {
        assert_eq!(
            classify_wave_format_parts(WAVE_FORMAT_IEEE_FLOAT_TAG, 32, 32, None),
            Ok(SampleFormat::Float32)
        );
        assert_eq!(
            classify_wave_format_parts(WAVE_FORMAT_PCM_TAG, 16, 16, None),
            Ok(SampleFormat::Int16)
        );
        assert_eq!(
            classify_wave_format_parts(WAVE_FORMAT_PCM_TAG, 32, 32, None),
            Ok(SampleFormat::Int32 { valid_bits: 32 })
        );
        assert!(classify_wave_format_parts(WAVE_FORMAT_PCM_TAG, 8, 8, None).is_err());
    }

    #[test]
    fn classify_wave_format_extensible_subformats() {
        assert_eq!(
            classify_wave_format_parts(
                WAVE_FORMAT_EXTENSIBLE_TAG,
                32,
                32,
                Some(SUBTYPE_IEEE_FLOAT_U128)
            ),
            Ok(SampleFormat::Float32)
        );
        assert_eq!(
            classify_wave_format_parts(
                WAVE_FORMAT_EXTENSIBLE_TAG,
                16,
                16,
                Some(SUBTYPE_PCM_U128)
            ),
            Ok(SampleFormat::Int16)
        );
        assert_eq!(
            classify_wave_format_parts(
                WAVE_FORMAT_EXTENSIBLE_TAG,
                32,
                32,
                Some(SUBTYPE_PCM_U128)
            ),
            Ok(SampleFormat::Int32 { valid_bits: 32 })
        );
        // 24-bit PCM packed in 32-bit container
        assert_eq!(
            classify_wave_format_parts(
                WAVE_FORMAT_EXTENSIBLE_TAG,
                32,
                24,
                Some(SUBTYPE_PCM_U128)
            ),
            Ok(SampleFormat::Int32 { valid_bits: 24 })
        );
        // Fallback when wValidBitsPerSample is 0 in 32-bit PCM
        assert_eq!(
            classify_wave_format_parts(
                WAVE_FORMAT_EXTENSIBLE_TAG,
                32,
                0,
                Some(SUBTYPE_PCM_U128)
            ),
            Ok(SampleFormat::Int32 { valid_bits: 32 })
        );
        assert!(classify_wave_format_parts(WAVE_FORMAT_EXTENSIBLE_TAG, 32, 32, None).is_err());
        assert!(
            classify_wave_format_parts(WAVE_FORMAT_EXTENSIBLE_TAG, 32, 32, Some(0x1234)).is_err()
        );
    }

    #[cfg(windows)]
    #[test]
    fn windows_sdk_guid_constants_match_classifier() {
        use windows::Win32::Media::KernelStreaming::{
            KSDATAFORMAT_SUBTYPE_PCM, WAVE_FORMAT_EXTENSIBLE,
        };
        use windows::Win32::Media::Multimedia::KSDATAFORMAT_SUBTYPE_IEEE_FLOAT;

        assert_eq!(
            WAVE_FORMAT_EXTENSIBLE as u16,
            WAVE_FORMAT_EXTENSIBLE_TAG
        );
        assert_eq!(
            KSDATAFORMAT_SUBTYPE_PCM.to_u128(),
            SUBTYPE_PCM_U128
        );
        assert_eq!(
            KSDATAFORMAT_SUBTYPE_IEEE_FLOAT.to_u128(),
            SUBTYPE_IEEE_FLOAT_U128
        );
    }
}
