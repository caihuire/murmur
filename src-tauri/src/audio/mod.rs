pub mod analysis;
pub mod capture;
pub mod format;

use serde::{Deserialize, Serialize};

pub use capture::start_audio_thread;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AudioState {
    Listening,
    Silent,
    NoDevice,
    Error,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioStatus {
    pub state: AudioState,
    pub device_name: Option<String>,
    pub detail: Option<String>,
}

impl Default for AudioStatus {
    fn default() -> Self {
        Self {
            state: AudioState::NoDevice,
            device_name: None,
            detail: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn audio_status_serde_uses_camel_case_and_snake_case_state() {
        let listening = AudioStatus {
            state: AudioState::Listening,
            device_name: Some("Speakers (Realtek)".to_string()),
            detail: None,
        };
        let json = serde_json::to_string(&listening).expect("serialize AudioStatus");
        assert!(json.contains("\"state\":\"listening\""), "json: {json}");
        assert!(
            json.contains("\"deviceName\":\"Speakers (Realtek)\""),
            "json: {json}"
        );
        assert!(json.contains("\"detail\":null"), "json: {json}");
        let back: AudioStatus = serde_json::from_str(&json).expect("deserialize AudioStatus");
        assert_eq!(back, listening);

        let no_dev = AudioStatus::default();
        let no_dev_json = serde_json::to_string(&no_dev).expect("serialize default AudioStatus");
        assert!(
            no_dev_json.contains("\"state\":\"no_device\""),
            "json: {no_dev_json}"
        );
    }
}
