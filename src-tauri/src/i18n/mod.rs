//! UI localisation shared with the frontend: the same UTF-8 JSON string tables
//! (`src/locales/*.json`) are embedded here for the tray menu and window titles.

use crate::config::LanguageSetting;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::OnceLock;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum Locale {
    #[serde(rename = "en")]
    En,
    #[serde(rename = "zh-TW")]
    ZhTw,
    #[serde(rename = "zh-CN")]
    ZhCn,
}

type Table = HashMap<String, String>;

fn parse_table(json: &str) -> Table {
    serde_json::from_str(json).expect("locale JSON must be a flat string map")
}

fn table(locale: Locale) -> &'static Table {
    static EN: OnceLock<Table> = OnceLock::new();
    static ZH_TW: OnceLock<Table> = OnceLock::new();
    static ZH_CN: OnceLock<Table> = OnceLock::new();
    match locale {
        Locale::En => EN.get_or_init(|| parse_table(include_str!("../../../src/locales/en.json"))),
        Locale::ZhTw => {
            ZH_TW.get_or_init(|| parse_table(include_str!("../../../src/locales/zh-TW.json")))
        }
        Locale::ZhCn => {
            ZH_CN.get_or_init(|| parse_table(include_str!("../../../src/locales/zh-CN.json")))
        }
    }
}

/// Looks up `key` in `locale`, falling back to English, then to the key itself.
pub fn t(locale: Locale, key: &str) -> String {
    table(locale)
        .get(key)
        .or_else(|| table(Locale::En).get(key))
        .cloned()
        .unwrap_or_else(|| key.to_string())
}

/// Maps a BCP-47 language tag (e.g. `zh-TW`, `zh-Hant-HK`, `en-US`) to a supported locale.
/// Traditional-script regions (TW, HK, MO) and `Hant` use zh-TW; other Chinese uses zh-CN.
pub fn locale_from_tag(tag: &str) -> Locale {
    let lower = tag.trim().replace('_', "-").to_ascii_lowercase();
    let mut parts = lower.split('-');
    if parts.next() != Some("zh") {
        return Locale::En;
    }
    let rest: Vec<&str> = parts.collect();
    if rest.contains(&"hant") {
        return Locale::ZhTw;
    }
    if rest.contains(&"hans") {
        return Locale::ZhCn;
    }
    if rest.iter().any(|p| matches!(*p, "tw" | "hk" | "mo")) {
        return Locale::ZhTw;
    }
    Locale::ZhCn
}

/// The supported locale matching the user's Windows display language (English if unknown).
pub fn system_locale() -> Locale {
    sys_locale::get_locale()
        .map(|tag| locale_from_tag(&tag))
        .unwrap_or(Locale::En)
}

pub fn resolve(setting: LanguageSetting, system: Locale) -> Locale {
    match setting {
        LanguageSetting::Auto => system,
        LanguageSetting::En => Locale::En,
        LanguageSetting::ZhTw => Locale::ZhTw,
        LanguageSetting::ZhCn => Locale::ZhCn,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_language_tags_to_locales() {
        for tag in ["zh-TW", "zh-HK", "zh-MO", "zh-Hant", "zh-Hant-HK", "zh_TW", "ZH-tw"] {
            assert_eq!(locale_from_tag(tag), Locale::ZhTw, "{tag}");
        }
        for tag in ["zh-CN", "zh-SG", "zh", "zh-Hans", "zh-Hans-HK", "zh-Hans-CN"] {
            assert_eq!(locale_from_tag(tag), Locale::ZhCn, "{tag}");
        }
        for tag in ["en-US", "en", "ja-JP", "fr-FR", "", "zhx"] {
            assert_eq!(locale_from_tag(tag), Locale::En, "{tag}");
        }
    }

    #[test]
    fn explicit_language_setting_overrides_system() {
        assert_eq!(resolve(LanguageSetting::Auto, Locale::ZhTw), Locale::ZhTw);
        assert_eq!(resolve(LanguageSetting::En, Locale::ZhTw), Locale::En);
        assert_eq!(resolve(LanguageSetting::ZhCn, Locale::En), Locale::ZhCn);
        assert_eq!(resolve(LanguageSetting::ZhTw, Locale::ZhCn), Locale::ZhTw);
    }

    #[test]
    fn all_locales_share_the_same_keys() {
        let mut en: Vec<_> = table(Locale::En).keys().collect();
        en.sort();
        for locale in [Locale::ZhTw, Locale::ZhCn] {
            let mut other: Vec<_> = table(locale).keys().collect();
            other.sort();
            assert_eq!(en, other, "{locale:?} keys differ from en");
        }
    }

    #[test]
    fn translates_with_fallback() {
        assert_eq!(t(Locale::ZhTw, "tray.quit"), "結束");
        assert_eq!(t(Locale::ZhCn, "tray.quit"), "退出");
        assert_eq!(t(Locale::En, "tray.quit"), "Quit");
        assert_eq!(t(Locale::ZhCn, "no.such.key"), "no.such.key");
    }
}
