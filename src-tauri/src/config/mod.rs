use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum VisualMode {
    Starlings,
    Luminous,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LayerSetting {
    Desktop,
    Topmost,
    Stage,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum StageTheme {
    DuskMarsh,
    TwilightLake,
    GoldenEstuary,
    /// Seeded palette generated per Stage session on the frontend; only the choice is persisted.
    Random,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StarlingTint {
    Dark,
    Light,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SilenceBehavior {
    Fade,
    Glide,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum LanguageSetting {
    /// Follow the Windows display language.
    #[serde(rename = "auto")]
    Auto,
    #[serde(rename = "en")]
    En,
    #[serde(rename = "zh-TW")]
    ZhTw,
    #[serde(rename = "zh-CN")]
    ZhCn,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AppConfig {
    pub paused: bool,
    pub visual_mode: VisualMode,
    pub layer_mode: LayerSetting,
    pub stage_theme: StageTheme,
    pub starling_tint: StarlingTint,
    pub opacity: f32,
    pub flock_size: u32,
    pub bird_scale: f32,
    pub dynamic_flock_size: bool,
    pub cursor_interact: bool,
    pub show_hud: bool,
    pub sensitivity: f32,
    pub silence_behavior: SilenceBehavior,
    pub language: LanguageSetting,
    pub display_id: Option<String>,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            paused: false,
            visual_mode: VisualMode::Starlings,
            layer_mode: LayerSetting::Desktop,
            stage_theme: StageTheme::DuskMarsh,
            starling_tint: StarlingTint::Dark,
            opacity: 0.92,
            flock_size: 6000,
            bird_scale: 0.42,
            dynamic_flock_size: true,
            cursor_interact: true,
            show_hud: false,
            sensitivity: 1.0,
            silence_behavior: SilenceBehavior::Fade,
            language: LanguageSetting::Auto,
            display_id: None,
        }
    }
}

impl AppConfig {
    pub fn clamp(&mut self) {
        self.opacity = if !self.opacity.is_finite() {
            0.92
        } else {
            self.opacity.clamp(0.2, 1.0)
        };
        self.flock_size = self.flock_size.clamp(300, 12000);
        self.bird_scale = if !self.bird_scale.is_finite() {
            0.42
        } else {
            self.bird_scale.clamp(0.25, 1.20)
        };
        self.sensitivity = if !self.sensitivity.is_finite() {
            1.0
        } else {
            self.sensitivity.clamp(0.3, 2.5)
        };
    }

    pub fn load() -> Self {
        load()
    }

    pub fn save(&self) -> Result<(), String> {
        save(self)
    }

    pub fn save_with_fallback(&self, last_overlay_layer: LayerSetting) -> Result<(), String> {
        let path = config_path()
            .ok_or_else(|| "could not resolve user config directory".to_string())?;
        save_to_with_fallback(&path, self, last_overlay_layer)
    }

    pub fn load_from(path: &Path) -> Self {
        load_from(path)
    }

    pub fn save_to(&self, path: &Path) -> Result<(), String> {
        save_to(path, self)
    }
}

pub fn config_path() -> Option<PathBuf> {
    dirs::config_dir().map(|dir| dir.join("murmuration-visualizer").join("config.json"))
}

pub fn load_from(path: &Path) -> AppConfig {
    let mut cfg = match fs::read_to_string(path) {
        Ok(contents) => serde_json::from_str::<AppConfig>(&contents).unwrap_or_default(),
        Err(_) => AppConfig::default(),
    };
    cfg.clamp();
    if cfg.layer_mode == LayerSetting::Stage {
        cfg.layer_mode = LayerSetting::Desktop;
    }
    cfg
}

pub fn save_to_with_fallback(
    path: &Path,
    cfg: &AppConfig,
    last_overlay_layer: LayerSetting,
) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("failed to create config directory {}: {e}", parent.display()))?;
    }
    let mut sanitized = cfg.clone();
    sanitized.clamp();
    if sanitized.layer_mode == LayerSetting::Stage {
        sanitized.layer_mode = match last_overlay_layer {
            LayerSetting::Topmost => LayerSetting::Topmost,
            LayerSetting::Desktop | LayerSetting::Stage => LayerSetting::Desktop,
        };
    }
    let json = serde_json::to_string_pretty(&sanitized)
        .map_err(|e| format!("failed to serialize config: {e}"))?;
    fs::write(path, json)
        .map_err(|e| format!("failed to write config file {}: {e}", path.display()))
}

pub fn save_to(path: &Path, cfg: &AppConfig) -> Result<(), String> {
    save_to_with_fallback(path, cfg, LayerSetting::Desktop)
}

pub fn load() -> AppConfig {
    match config_path() {
        Some(path) => load_from(&path),
        None => AppConfig::default(),
    }
}

pub fn save(cfg: &AppConfig) -> Result<(), String> {
    let path = config_path()
        .ok_or_else(|| "could not resolve user config directory".to_string())?;
    save_to(&path, cfg)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_config_matches_spec() {
        let cfg = AppConfig::default();
        assert!(!cfg.paused);
        assert_eq!(cfg.visual_mode, VisualMode::Starlings);
        assert_eq!(cfg.layer_mode, LayerSetting::Desktop);
        assert_eq!(cfg.starling_tint, StarlingTint::Dark);
        assert!((cfg.opacity - 0.92).abs() < 1e-6);
        assert_eq!(cfg.flock_size, 6000);
        assert!((cfg.bird_scale - 0.42).abs() < 1e-6);
        assert!(cfg.dynamic_flock_size);
        assert!(cfg.cursor_interact);
        assert!(!cfg.show_hud);
        assert!((cfg.sensitivity - 1.0).abs() < 1e-6);
        assert_eq!(cfg.silence_behavior, SilenceBehavior::Fade);
        assert_eq!(cfg.language, LanguageSetting::Auto);
    }

    #[test]
    fn language_setting_round_trips_and_defaults_when_missing() {
        let cfg = AppConfig {
            language: LanguageSetting::ZhTw,
            ..Default::default()
        };
        let json = serde_json::to_string(&cfg).unwrap();
        assert!(json.contains("\"language\":\"zh-TW\""), "json: {json}");
        let back: AppConfig = serde_json::from_str(&json).unwrap();
        assert_eq!(back.language, LanguageSetting::ZhTw);

        let legacy: AppConfig = serde_json::from_str("{\"paused\":true}").unwrap();
        assert_eq!(legacy.language, LanguageSetting::Auto);
        assert!(legacy.paused);
    }

    #[test]
    fn clamp_enforces_spec_bounds() {
        let mut cfg = AppConfig {
            opacity: 5.0,
            flock_size: 99999,
            bird_scale: 4.0,
            sensitivity: -2.0,
            ..Default::default()
        };
        cfg.clamp();
        assert_eq!(cfg.opacity, 1.0);
        assert_eq!(cfg.flock_size, 12000);
        assert!((cfg.bird_scale - 1.20).abs() < 1e-6);
        assert_eq!(cfg.sensitivity, 0.3);

        let mut low = AppConfig {
            opacity: 0.0,
            flock_size: 10,
            bird_scale: 0.01,
            sensitivity: 10.0,
            ..Default::default()
        };
        low.clamp();
        assert_eq!(low.opacity, 0.2);
        assert_eq!(low.flock_size, 300);
        assert!((low.bird_scale - 0.25).abs() < 1e-6);
        assert_eq!(low.sensitivity, 2.5);

        let mut non_finite = AppConfig {
            opacity: f32::NAN,
            bird_scale: f32::NAN,
            sensitivity: f32::INFINITY,
            ..Default::default()
        };
        non_finite.clamp();
        assert!((non_finite.opacity - 0.92).abs() < 1e-6);
        assert!((non_finite.bird_scale - 0.42).abs() < 1e-6);
        assert!((non_finite.sensitivity - 1.0).abs() < 1e-6);

        let mut neg_inf = AppConfig {
            opacity: f32::NEG_INFINITY,
            sensitivity: f32::NAN,
            ..Default::default()
        };
        neg_inf.clamp();
        assert!((neg_inf.opacity - 0.92).abs() < 1e-6);
        assert!((neg_inf.sensitivity - 1.0).abs() < 1e-6);
    }

    #[test]
    fn json_round_trip_uses_camel_case() {
        let cfg = AppConfig::default();
        let json = serde_json::to_string(&cfg).unwrap();
        assert!(json.contains("\"visualMode\":\"starlings\""));
        assert!(json.contains("\"layerMode\":\"desktop\""));
        assert!(json.contains("\"starlingTint\":\"dark\""));
        assert!(json.contains("\"flockSize\":6000"));
        assert!(json.contains("\"birdScale\":0.42"));
        assert!(json.contains("\"dynamicFlockSize\":true"));
        assert!(json.contains("\"cursorInteract\":true"));
        assert!(json.contains("\"showHud\":false"));
        assert!(json.contains("\"silenceBehavior\":\"fade\""));
        let decoded: AppConfig = serde_json::from_str(&json).unwrap();
        assert_eq!(decoded, cfg);
    }

    #[test]
    fn load_save_temp_file_round_trip() {
        let dir = std::env::temp_dir().join(format!(
            "murmuration_config_test_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        let path = dir.join("nested").join("config.json");

        // Missing file falls back to default
        assert_eq!(load_from(&path), AppConfig::default());

        // Save non-default config and reload
        let cfg = AppConfig {
            paused: true,
            visual_mode: VisualMode::Luminous,
            layer_mode: LayerSetting::Topmost,
            stage_theme: StageTheme::DuskMarsh,
            starling_tint: StarlingTint::Light,
            opacity: 0.55,
            flock_size: 2400,
            bird_scale: 0.65,
            dynamic_flock_size: false,
            cursor_interact: false,
            show_hud: true,
            sensitivity: 1.75,
            silence_behavior: SilenceBehavior::Glide,
            language: LanguageSetting::ZhCn,
            display_id: Some(r"\\.\DISPLAY2".to_string()),
        };
        save_to(&path, &cfg).expect("save_to should succeed");
        let loaded = load_from(&path);
        assert_eq!(loaded, cfg);

        // Unclamped JSON on disk is clamped on load_from
        fs::write(
            &path,
            r#"{"opacity": 9.9, "flockSize": 50, "sensitivity": 0.01}"#,
        )
        .unwrap();
        let clamped = load_from(&path);
        assert_eq!(clamped.opacity, 1.0);
        assert_eq!(clamped.flock_size, 300);
        assert_eq!(clamped.sensitivity, 0.3);

        // Corrupt JSON falls back cleanly to default
        fs::write(&path, "{not valid json!!!").unwrap();
        assert_eq!(load_from(&path), AppConfig::default());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn serde_defaults_missing_fields_and_all_enum_variants() {
        let empty: AppConfig = serde_json::from_str("{}").unwrap();
        assert_eq!(empty, AppConfig::default());

        let partial: AppConfig =
            serde_json::from_str(r#"{"paused": true, "flockSize": 2000}"#).unwrap();
        assert!(partial.paused);
        assert_eq!(partial.flock_size, 2000);
        assert_eq!(partial.visual_mode, VisualMode::Starlings);
        assert_eq!(partial.layer_mode, LayerSetting::Desktop);
        assert_eq!(partial.starling_tint, StarlingTint::Dark);
        assert!((partial.opacity - 0.92).abs() < 1e-6);
        assert!((partial.sensitivity - 1.0).abs() < 1e-6);
        assert_eq!(partial.silence_behavior, SilenceBehavior::Fade);

        let full = AppConfig {
            paused: true,
            visual_mode: VisualMode::Luminous,
            layer_mode: LayerSetting::Topmost,
            stage_theme: StageTheme::DuskMarsh,
            starling_tint: StarlingTint::Light,
            opacity: 0.75,
            flock_size: 300,
            bird_scale: 0.35,
            dynamic_flock_size: false,
            cursor_interact: false,
            show_hud: true,
            sensitivity: 2.5,
            silence_behavior: SilenceBehavior::Glide,
            language: LanguageSetting::ZhTw,
            display_id: Some(r"\\.\DISPLAY2".to_string()),
        };
        let val = serde_json::to_value(&full).unwrap();
        let obj = val.as_object().unwrap();
        assert_eq!(obj.len(), 15);
        assert_eq!(obj.get("displayId").unwrap(), r"\\.\DISPLAY2");
        assert_eq!(obj.get("language").unwrap(), "zh-TW");
        assert_eq!(obj.get("stageTheme").unwrap(), "dusk-marsh");
        assert_eq!(obj.get("paused").unwrap(), true);
        assert_eq!(obj.get("visualMode").unwrap(), "luminous");
        assert_eq!(obj.get("layerMode").unwrap(), "topmost");
        assert_eq!(obj.get("starlingTint").unwrap(), "light");
        assert_eq!(obj.get("flockSize").unwrap(), 300);
        assert_eq!(obj.get("dynamicFlockSize").unwrap(), false);
        assert_eq!(obj.get("cursorInteract").unwrap(), false);
        assert_eq!(obj.get("showHud").unwrap(), true);
        assert_eq!(obj.get("silenceBehavior").unwrap(), "glide");
    }

    #[test]
    fn stage_layer_and_theme_serde_round_trip() {
        let cfg = AppConfig {
            layer_mode: LayerSetting::Stage,
            stage_theme: StageTheme::GoldenEstuary,
            ..Default::default()
        };
        let json = serde_json::to_string(&cfg).unwrap();
        assert!(json.contains("\"layerMode\":\"stage\""));
        assert!(json.contains("\"stageTheme\":\"golden-estuary\""));

        let decoded: AppConfig = serde_json::from_str(&json).unwrap();
        assert_eq!(decoded.layer_mode, LayerSetting::Stage);
        assert_eq!(decoded.stage_theme, StageTheme::GoldenEstuary);

        let lake: StageTheme = serde_json::from_str("\"twilight-lake\"").unwrap();
        assert_eq!(lake, StageTheme::TwilightLake);
        let marsh: StageTheme = serde_json::from_str("\"dusk-marsh\"").unwrap();
        assert_eq!(marsh, StageTheme::DuskMarsh);
        let random: StageTheme = serde_json::from_str("\"random\"").unwrap();
        assert_eq!(random, StageTheme::Random);
        assert_eq!(serde_json::to_string(&StageTheme::Random).unwrap(), "\"random\"");
    }

    #[test]
    fn legacy_v1_config_without_stage_theme_deserializes_cleanly() {
        let legacy_json = r#"{
            "paused": false,
            "visualMode": "starlings",
            "layerMode": "topmost",
            "starlingTint": "dark",
            "opacity": 0.9,
            "flockSize": 5000,
            "birdScale": 0.5,
            "dynamicFlockSize": true,
            "cursorInteract": true,
            "showHud": false,
            "sensitivity": 1.0,
            "silenceBehavior": "fade"
        }"#;
        let decoded: AppConfig = serde_json::from_str(legacy_json).unwrap();
        assert_eq!(decoded.layer_mode, LayerSetting::Topmost);
        assert_eq!(decoded.stage_theme, StageTheme::DuskMarsh);
    }

    #[test]
    fn save_in_stage_persists_last_overlay_layer_and_load_sanitizes_stage() {
        let dir = std::env::temp_dir().join(format!(
            "murmuration_stage_persist_test_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        let path = dir.join("config.json");

        let stage_cfg = AppConfig {
            layer_mode: LayerSetting::Stage,
            stage_theme: StageTheme::TwilightLake,
            ..Default::default()
        };
        save_to_with_fallback(&path, &stage_cfg, LayerSetting::Topmost)
            .expect("save_to_with_fallback should succeed");

        let raw = fs::read_to_string(&path).unwrap();
        assert!(raw.contains("\"layerMode\": \"topmost\""));
        assert!(raw.contains("\"stageTheme\": \"twilight-lake\""));

        let reloaded = load_from(&path);
        assert_eq!(reloaded.layer_mode, LayerSetting::Topmost);
        assert_eq!(reloaded.stage_theme, StageTheme::TwilightLake);

        // Even if config.json is manually edited to "stage", load_from resets to Desktop
        fs::write(&path, r#"{"layerMode": "stage", "stageTheme": "golden-estuary"}"#).unwrap();
        let sanitized = load_from(&path);
        assert_eq!(sanitized.layer_mode, LayerSetting::Desktop);
        assert_eq!(sanitized.stage_theme, StageTheme::GoldenEstuary);

        // Defensive fallback: if last_overlay_layer is somehow Stage, serialize Desktop
        save_to_with_fallback(&path, &stage_cfg, LayerSetting::Stage)
            .expect("defensive Stage fallback should succeed");
        let fallback_raw = fs::read_to_string(&path).unwrap();
        assert!(fallback_raw.contains("\"layerMode\": \"desktop\""));

        let _ = fs::remove_dir_all(&dir);
    }
}
