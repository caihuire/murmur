/// <reference types="vite/client" />
import { afterEach, describe, expect, it } from 'vitest';
import type { MoodLabel } from '../../overlay/sim/flock.ts';
import type { FormationLabel } from '../../overlay/sim/attractors.ts';
import { type Locale, localeFromTag, resolveLocale, setLocale, t } from '../i18n.ts';
import { clampConfig } from '../types.ts';
import enRaw from '../../locales/en.json?raw';
import zhCNRaw from '../../locales/zh-CN.json?raw';
import zhTWRaw from '../../locales/zh-TW.json?raw';

const LOCALES: Locale[] = ['en', 'zh-TW', 'zh-CN'];

const RAW: Record<Locale, string> = { en: enRaw, 'zh-TW': zhTWRaw, 'zh-CN': zhCNRaw };

function localeTable(locale: Locale): Record<string, string> {
  return JSON.parse(RAW[locale]) as Record<string, string>;
}

// Exhaustive (compile-checked) lists of labels the HUD translates at runtime.
const MOODS: Record<MoodLabel, true> = {
  Silent: true, Melancholic: true, Calm: true, Serene: true, Moody: true,
  Flowing: true, Uplifting: true, Intense: true, Energetic: true, Euphoric: true,
};
const FORMATIONS: Record<FormationLabel, true> = {
  'Orbital Drift': true, 'Figure-8 Ribbon': true, 'Swooping Wave': true, 'Rising Helix': true,
  'Torus Ring': true, 'Dual Vortex': true, 'Triple Cluster': true,
};

describe('locale files', () => {
  it('are valid UTF-8 without a BOM', () => {
    // Files are read as UTF-8: a BOM survives as U+FEFF, invalid bytes become U+FFFD.
    for (const locale of LOCALES) {
      expect(RAW[locale].charCodeAt(0), locale).not.toBe(0xfeff);
      expect(RAW[locale].includes('�'), locale).toBe(false);
    }
  });

  it('all define the same keys with non-empty strings', () => {
    const enKeys = Object.keys(localeTable('en')).sort();
    for (const locale of LOCALES) {
      const table = localeTable(locale);
      expect(Object.keys(table).sort(), locale).toEqual(enKeys);
      for (const [key, value] of Object.entries(table)) {
        expect(typeof value === 'string' && value.trim().length > 0, `${locale} ${key}`).toBe(true);
      }
    }
  });

  it('cover every HUD mood and formation label', () => {
    const en = localeTable('en');
    for (const mood of Object.keys(MOODS)) expect(en[`mood.${mood}`], mood).toBeDefined();
    for (const f of Object.keys(FORMATIONS)) expect(en[`formation.${f}`], f).toBeDefined();
  });

  it('keep {placeholders} consistent across languages', () => {
    const en = localeTable('en');
    for (const locale of LOCALES) {
      const table = localeTable(locale);
      for (const key of Object.keys(en)) {
        const want = (en[key].match(/\{\w+\}/g) ?? []).sort();
        const got = (table[key].match(/\{\w+\}/g) ?? []).sort();
        expect(got, `${locale} ${key}`).toEqual(want);
      }
    }
  });
});

describe('locale resolution', () => {
  it('maps system language tags like the Rust side', () => {
    for (const tag of ['zh-TW', 'zh-HK', 'zh-MO', 'zh-Hant', 'zh-Hant-HK', 'zh_TW', 'ZH-tw']) {
      expect(localeFromTag(tag), tag).toBe('zh-TW');
    }
    for (const tag of ['zh-CN', 'zh-SG', 'zh', 'zh-Hans', 'zh-Hans-HK', 'zh-Hans-CN']) {
      expect(localeFromTag(tag), tag).toBe('zh-CN');
    }
    for (const tag of ['en-US', 'en', 'ja-JP', 'fr-FR', '', 'zhx']) {
      expect(localeFromTag(tag), tag).toBe('en');
    }
  });

  it('lets an explicit language override the system language', () => {
    expect(resolveLocale('auto', 'zh-TW')).toBe('zh-TW');
    expect(resolveLocale('en', 'zh-TW')).toBe('en');
    expect(resolveLocale('zh-CN', 'en')).toBe('zh-CN');
  });

  it('clamps unknown language settings to auto', () => {
    expect(clampConfig({}).language).toBe('auto');
    expect(clampConfig({ language: 'zh-TW' }).language).toBe('zh-TW');
    expect(clampConfig({ language: 'fr' as never }).language).toBe('auto');
  });
});

describe('t()', () => {
  afterEach(() => {
    setLocale('en');
  });

  it('translates, fills placeholders and falls back to the key', () => {
    setLocale('zh-TW');
    expect(t('status.listeningDevice', { device: 'Speakers' })).toBe('聆聽中（Speakers）');
    expect(t('theme.random')).toBe('隨緣');
    setLocale('zh-CN');
    expect(t('tray.quit')).toBe('退出');
    expect(t('mood.Euphoric')).toBe('欢腾');
    setLocale('en');
    expect(t('app.name')).toBe('Murmur');
    expect(t('no.such.key')).toBe('no.such.key');
  });
});
