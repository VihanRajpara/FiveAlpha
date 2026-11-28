import { flushSync } from 'react-dom';
import { RETIRED_DARK, THEME, type Scheme } from '../themes';
import { reducedMotion } from './motion';

/**
 * Appearance: System, Light or Dark — as a tiny store outside React, so System
 * keeps following the device even on screens with no picker mounted, and the
 * picker is just a view of it.
 *
 * The first paint is not done here. index.html's inline script reads the same
 * keys and sets `data-theme` before the stylesheet is applied, so there is
 * never a frame in the wrong theme. `installTheme` then takes over.
 */

export type ThemePref = 'auto' | Scheme;

export interface ThemeState {
  pref: ThemePref;
  /** What is on screen — System resolved against the device. */
  resolved: Scheme;
}

// Shared with the inline script in index.html — keep the names in step.
const PREF_KEY = 'nse.theme';
const COLOR_KEY = 'nse.theme-color';
/** Retired with the custom accent; cleared so no stale value lingers. */
const ACCENT_KEY = 'nse.accent';

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null; // private mode: the choice lasts for the tab
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else if (localStorage.getItem(key) !== value) localStorage.setItem(key, value);
  } catch {
    // Not persisted; still applied.
  }
}

/** A saved value, including any theme id from before the catalogue was cut. */
function readPref(): ThemePref {
  const raw = read(PREF_KEY);
  if (raw === null || raw === 'auto' || raw === 'system') return 'auto';
  if (raw === 'light' || raw === 'dark') return raw;
  return RETIRED_DARK.includes(raw) ? 'dark' : 'light';
}

const darkQuery = matchMedia('(prefers-color-scheme: dark)');
const resolve = (p: ThemePref): Scheme => (p === 'auto' ? (darkQuery.matches ? 'dark' : 'light') : p);

let pref = readPref();
let snapshot: ThemeState = { pref, resolved: resolve(pref) };
const listeners = new Set<() => void>();

export const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
export const getSnapshot = () => snapshot;

function paint() {
  const root = document.documentElement;
  const scheme = resolve(pref);
  root.setAttribute('data-theme', THEME[scheme]);

  // The browser chrome follows the page's own ground.
  const canvas = getComputedStyle(root).getPropertyValue('--canvas').trim();
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
    meta.setAttribute('content', canvas);
  }
  // System leaves this to the media-keyed meta tags in index.html.
  write(COLOR_KEY, pref === 'auto' ? null : canvas);

  snapshot = { pref, resolved: scheme };
  // Synchronous, so the picker's own check mark is in the snapshot the view
  // transition takes, rather than snapping a frame after it.
  flushSync(() => listeners.forEach((fn) => fn()));
}

/**
 * Swap the whole page in one composited crossfade (index.css,
 * `[data-vt='theme']`) — a colour change with no layout or movement in it.
 * Instant where view transitions are missing or motion is reduced.
 */
function withCrossfade(update: () => void) {
  const root = document.documentElement;
  if (!document.startViewTransition || reducedMotion()) {
    update();
    return;
  }
  root.dataset.vt = 'theme';
  document.startViewTransition(update).finished.finally(() => delete root.dataset.vt);
}

export function setThemePref(next: ThemePref) {
  if (next === pref) return;
  pref = next;
  write(PREF_KEY, next);
  withCrossfade(paint);
}

export function installTheme() {
  write(ACCENT_KEY, null);
  // Reconcile with what the pre-paint script did, and save a migrated id in
  // its new form.
  write(PREF_KEY, pref);
  paint();

  darkQuery.addEventListener('change', () => {
    if (pref === 'auto') withCrossfade(paint);
  });

  // Another tab changed it.
  window.addEventListener('storage', (e) => {
    if (e.key !== PREF_KEY) return;
    const next = readPref();
    if (next === pref) return;
    pref = next;
    paint();
  });
}
