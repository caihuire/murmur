import { invoke } from '@tauri-apps/api/core';
import en from '../locales/en.json';
import zhCN from '../locales/zh-CN.json';
import zhTW from '../locales/zh-TW.json';

/** Supported UI locales. String tables live in `src/locales/*.json` (UTF-8, shared with Rust). */
export type Locale = 'en' | 'zh-TW' | 'zh-CN';
/** Persisted language choice: follow the system, or force a locale. */
export type LanguageSetting = 'auto' | Locale;

type Table = Record<string, string>;

const TABLES: Record<Locale, Table> = { en, 'zh-TW': zhTW, 'zh-CN': zhCN };

/** BCP-47 tags for `<html lang>` so fonts and line-breaking pick the right regional forms. */
export const HTML_LANG: Record<Locale, string> = {
  en: 'en',
  'zh-TW': 'zh-Hant-TW',
  'zh-CN': 'zh-Hans-CN',
};

let current: Locale = 'en';

export function isLanguageSetting(value: unknown): value is LanguageSetting {
  return value === 'auto' || value === 'en' || value === 'zh-TW' || value === 'zh-CN';
}

/**
 * Maps a language tag (e.g. `zh-TW`, `zh-Hant-HK`, `en-US`) to a supported locale.
 * Mirrors `locale_from_tag` in `src-tauri/src/i18n/mod.rs`.
 */
export function localeFromTag(tag: string): Locale {
  const parts = tag.trim().replace(/_/g, '-').toLowerCase().split('-');
  if (parts[0] !== 'zh') return 'en';
  const rest = parts.slice(1);
  if (rest.includes('hant')) return 'zh-TW';
  if (rest.includes('hans')) return 'zh-CN';
  if (rest.some((p) => p === 'tw' || p === 'hk' || p === 'mo')) return 'zh-TW';
  return 'zh-CN';
}

export function resolveLocale(setting: LanguageSetting, system: Locale): Locale {
  return setting === 'auto' ? system : setting;
}

/** The system UI language: from Rust in the app, from the browser in the dev preview. */
export async function detectSystemLocale(): Promise<Locale> {
  try {
    const locale = await invoke<string>('get_system_locale');
    if (locale === 'en' || locale === 'zh-TW' || locale === 'zh-CN') return locale;
  } catch {
    // Non-Tauri browser preview fallback
  }
  return localeFromTag(typeof navigator !== 'undefined' ? navigator.language ?? '' : '');
}

export function getLocale(): Locale {
  return current;
}

/** Translates `key`, replacing `{name}` placeholders. Falls back to English, then the key. */
export function t(key: string, params?: Record<string, string>): string {
  let text = TABLES[current][key] ?? TABLES.en[key] ?? key;
  if (params) {
    for (const [name, value] of Object.entries(params)) {
      text = text.split(`{${name}}`).join(value);
    }
  }
  return text;
}

/**
 * Fills static markup: `data-i18n` sets text, `data-i18n-title` / `data-i18n-aria-label`
 * set those attributes.
 */
export function applyTranslations(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => {
    el.textContent = t(el.dataset.i18n ?? '');
  });
  root.querySelectorAll<HTMLElement>('[data-i18n-title]').forEach((el) => {
    el.title = t(el.dataset.i18nTitle ?? '');
  });
  root.querySelectorAll<HTMLElement>('[data-i18n-aria-label]').forEach((el) => {
    el.setAttribute('aria-label', t(el.dataset.i18nAriaLabel ?? ''));
  });
}

/** Switches the active locale and re-translates the document. Returns true if it changed. */
export function setLocale(locale: Locale): boolean {
  const changed = locale !== current;
  current = locale;
  if (typeof document !== 'undefined') {
    document.documentElement.lang = HTML_LANG[locale];
    applyTranslations(document);
  }
  return changed;
}
