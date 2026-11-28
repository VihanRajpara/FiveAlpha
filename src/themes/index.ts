/**
 * The two themes: the house style's light and dark blocks in `./themes.css`.
 * The person picks System, Light or Dark (src/lib/theme.ts); nothing else is
 * offered and nothing is customised.
 *
 * Keep in step with index.html's pre-paint script, which names the same ids
 * and the same retired-dark list.
 */

export type Scheme = 'light' | 'dark';

/** The `data-theme` value for each scheme. */
export const THEME: Readonly<Record<Scheme, string>> = {
  light: 'fivealpha-light',
  dark: 'fivealpha-dark',
};

/**
 * Every theme id this app has ever saved that was a dark theme. The catalogue
 * was cut to the house pair; a saved id keeps its scheme — one of these becomes
 * Dark, any other old id becomes Light — so nobody's screen flips on update.
 */
export const RETIRED_DARK: readonly string[] = [
  'fivealpha-dark',
  'clay-dark',
  'geist-dark',
  'indigo',
  'chart-dark',
  'primer-dimmed',
  'catppuccin-mocha',
  'tokyo-night',
  'nord',
  'terminal-amber',
  'graphite',
  'ink',
  'terminal',
  'midnight',
  'fjord',
  'forest',
  'dusk',
];
