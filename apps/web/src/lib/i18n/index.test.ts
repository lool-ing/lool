// Authored for lool. Not ported from upstream.
//
// Unit tests for the i18n bootstrap. Verifies:
// - The Swedish default resolves on first import: no flash of English).
// - setLocale flips the resolver and mirrors to the tweaks store + localStorage.
// - Every sv key has an en counterpart (catalog parity is the export-quality
//   guarantee promises).
//

import { describe, it, expect, beforeEach } from 'vitest';
import sv from './sv.json' with { type: 'json' };
import en from './en.json' with { type: 'json' };

// Warm the i18n modules during collection. The first dynamic import inside a
// test pays the cold Vite transform (index.ts, tweaks store, i18next, both
// catalogs) and counts against the per-test timeout, which a machine under
// heavy load (all packages' tests in parallel) can blow past 10s. Importing
// here runs outside any test timeout; the imports in the tests then hit the
// module cache.
await import('./index.ts');
await import('./sv.json');
await import('./en.json');

beforeEach(() => {
  localStorage.clear();
});

describe('@lool-ing/web i18n bootstrap', () => {
  it('renders the Swedish home.new label by default', async () => {
    // Fresh import each test — vitest module isolation is per-file, so we
    // use `await import()` and trust the first call to hit the sync init.
    const mod = await import('./index.ts');
    expect(mod.t('home.new')).toBe('Ny tävling');
  });

  it('switches to English when setLocale("en") is called', async () => {
    const mod = await import('./index.ts');
    mod.setLocale('en');
    expect(mod.t('home.new')).toBe('New competition');
    expect(mod.currentLocale()).toBe('en');
  });

  it('persists the chosen locale to localStorage', async () => {
    const mod = await import('./index.ts');
    mod.setLocale('en');
    const raw = localStorage.getItem('lool.tweaks.v1');
    expect(raw).not.toBeNull();
    const parsed = JSON.parse(raw!);
    expect(parsed.locale).toBe('en');
  });

  it('has full sv ↔ en parity (every key in sv exists in en and vice versa)', () => {
    const svKeys = Object.keys(sv).sort();
    const enKeys = Object.keys(en).sort();
    expect(enKeys).toEqual(svKeys);
  });

  it('calls entry at the event "Direktanmälan" (MeOS), never "walk-up"', () => {
    const walkUp = (catalog: Record<string, string>) =>
      Object.entries(catalog).filter(([, text]) => /walk.?up/i.test(text));
    expect(walkUp(sv)).toEqual([]);
    expect(walkUp(en)).toEqual([]);
    expect(sv['walk.title']).toBe('Direktanmälan');
    expect(en['walk.title']).toBe('Entry on the day');
  });
});
