import { useCallback, useRef, useState } from 'react';
import { useTheme } from '../hooks/useTheme';
import type { ThemePref } from '../lib/theme';
import { PopMenu } from './PopMenu';
import { Icon } from './Icon';

/**
 * The appearance button in the header, and its menu: System, Light or Dark —
 * the three choices the phone itself offers, and nothing to customise. The
 * button wears the current choice's icon; the menu marks it with a check, and
 * picking one applies it and closes, as an iOS menu does.
 */

const OPTIONS: readonly { pref: ThemePref; label: string; icon: 'monitor' | 'sun' | 'moon' }[] = [
  { pref: 'auto', label: 'System', icon: 'monitor' },
  { pref: 'light', label: 'Light', icon: 'sun' },
  { pref: 'dark', label: 'Dark', icon: 'moon' },
];

/** The list's own padding around three rows. */
const CHROME = 16;

export function ThemePicker() {
  const { pref, setPref } = useTheme();
  const [open, setOpen] = useState(false);
  // The highlighted row, for the arrow keys; starts on the current choice.
  const [active, setActive] = useState(0);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useCallback((refocus = false) => {
    setOpen(false);
    if (refocus) trigger.current?.focus();
  }, []);

  const current = OPTIONS.find((o) => o.pref === pref) ?? OPTIONS[0];

  function pick(next: ThemePref) {
    setPref(next);
    close(true);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    const n = OPTIONS.length;
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step !== undefined) {
      e.preventDefault();
      setActive((i) => (i + step + n) % n);
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      setActive(e.key === 'Home' ? 0 : n - 1);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      pick(OPTIONS[active].pref);
    } else if (e.key === 'Tab') {
      close();
    }
  }

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="icon-btn theme-btn"
        data-open={open}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Appearance: ${current.label}`}
        title={`Appearance — ${current.label}`}
        onClick={() => {
          setActive(OPTIONS.indexOf(current));
          setOpen((v) => !v);
        }}
      >
        <Icon name={current.icon} size={19} />
      </button>
      {open && (
        <PopMenu
          trigger={trigger}
          rows={OPTIONS.length}
          chrome={CHROME}
          width={200}
          ariaLabel="Appearance"
          onClose={close}
          onKeyDown={onKeyDown}
        >
          <div className="wl-menu-list">
            {OPTIONS.map((o, i) => (
              <button
                key={o.pref}
                type="button"
                role="menuitemradio"
                aria-checked={pref === o.pref}
                tabIndex={-1}
                className="wl-opt"
                data-active={i === active}
                onPointerEnter={() => setActive(i)}
                onClick={() => pick(o.pref)}
              >
                <Icon name={o.icon} size={17} />
                <span className="wl-opt-name">{o.label}</span>
                {pref === o.pref && <Icon name="check" size={16} weight={2.5} className="theme-check" />}
              </button>
            ))}
          </div>
        </PopMenu>
      )}
    </>
  );
}
