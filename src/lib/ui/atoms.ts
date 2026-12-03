import { UiAtom } from '@effect/ui';
import { Layer, Redacted, Schema } from 'effect';
import { Atom, AtomRegistry } from 'effect/reactivity';

export const themes = ['system', 'light', 'dark'] as const;
export const Theme = Schema.Literals(themes);
export type Theme = typeof Theme.Type;

const themeStorageKey = 'token-tracker-theme';
const isTheme = (value: unknown): value is Theme => themes.some((t) => t === value);

export const readStoredTheme = (): Theme => {
  if (typeof window === 'undefined') return 'system';
  try {
    const stored = localStorage.getItem(themeStorageKey);
    return isTheme(stored) ? stored : 'system';
  } catch {
    return 'system';
  }
};

export const readSystemDark = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-color-scheme: dark)').matches;

export const applyThemePreference = (preference: Theme, persist: boolean) => {
  if (typeof window !== 'undefined' && persist) {
    try {
      localStorage.setItem(themeStorageKey, preference);
    } catch {
      /* Session preference still works. */
    }
  }
  if (typeof document === 'undefined') return;
  const dark = preference === 'dark' || (preference === 'system' && readSystemDark());
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
};

// One browser-tab AtomRegistry shared across mounted Effect UI roots.
const tabAtomRegistry = AtomRegistry.make();
export const TabAtomRegistryLayer = Layer.succeed(AtomRegistry.AtomRegistry, tabAtomRegistry);

// Single tab-scoped theme preference initialized once so session-only choices survive
// when localStorage is unavailable.
const themeAtom = Atom.make<Theme>(readStoredTheme()).pipe(Atom.keepAlive);
export const SharedTheme = UiAtom.share(themeAtom, { name: 'Theme', schema: Theme });

// Pairing secret typed in Settings -> Pricing or Devices. Redacted in memory and cleared when Settings closes.
const adminSecretAtom = Atom.make<Redacted.Redacted<string>>(Redacted.make('')).pipe(Atom.keepAlive);
export const SharedAdminSecret = UiAtom.share(adminSecretAtom, {
  name: 'AdminSecret',
  schema: Schema.Redacted(Schema.String),
});

export const clearSharedAdminSecret = () => {
  tabAtomRegistry.set(adminSecretAtom, Redacted.make(''));
};
