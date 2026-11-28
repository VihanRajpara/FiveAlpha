import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTheme } from "../hooks/useTheme";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { useClosing } from "../hooks/useClosing";
import { useBackClose } from "../hooks/useBackClose";
import { useFocusTrap } from "../hooks/useFocusTrap";
import { useSheetDrag } from "../hooks/useSheetDrag";
import { THEME, type Scheme } from "../themes";
import { PopMenu } from "./PopMenu";
import { Icon } from "./Icon";

/**
 * Appearance, as iOS Settings → Display & Brightness shows it: two phones, one
 * in each theme, with a selection circle under each, and an Automatic switch
 * that hands the choice to the device. A sheet on a phone, a popover on a
 * laptop. Choosing applies at once and leaves the panel open, as Settings does,
 * so the change is seen on the panel itself.
 */

const SCHEMES: readonly { scheme: Scheme; label: string }[] = [
  { scheme: "light", label: "Light" },
  { scheme: "dark", label: "Dark" },
];

/** The app in miniature, drawn by the theme's own tokens: `data-theme` on the
 *  frame re-scopes them, so this is the stylesheet and not a copy of it. */
function Phone({ scheme }: { scheme: Scheme }) {
  return (
    <span className="appear-phone" data-theme={THEME[scheme]} aria-hidden>
      <i className="ap-title" />
      <i className="ap-search" />
      <i className="ap-row">
        <b />
        <b className="ap-up" />
      </i>
      <i className="ap-row">
        <b />
        <b className="ap-down" />
      </i>
      <i className="ap-row">
        <b />
        <b className="ap-up" />
      </i>
      <i className="ap-tabs">
        <b />
      </i>
    </span>
  );
}

function Appearance() {
  const { pref, resolved, setPref } = useTheme();
  const auto = pref === "auto";

  // Two radios: either arrow moves to the other one and selects it.
  function onKeyDown(e: React.KeyboardEvent<HTMLElement>) {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key))
      return;
    e.preventDefault();
    const next: Scheme = resolved === "light" ? "dark" : "light";
    setPref(next);
    e.currentTarget
      .querySelector<HTMLElement>(`[data-scheme='${next}']`)
      ?.focus();
  }

  return (
    <div className="appear">
      <div className="appear-card">
        <div
          className="appear-opts"
          role="radiogroup"
          aria-label="Appearance"
          onKeyDown={onKeyDown}
        >
          {SCHEMES.map(({ scheme, label }) => {
            const on = resolved === scheme;
            return (
              <button
                key={scheme}
                type="button"
                role="radio"
                aria-checked={on}
                tabIndex={on ? 0 : -1}
                data-scheme={scheme}
                className="appear-opt"
                onClick={() => setPref(scheme)}
              >
                <Phone scheme={scheme} />
                <span className="appear-label">{label}</span>
                <span className="appear-radio" aria-hidden>
                  {on && <Icon name="check" size={13} weight={3} />}
                </span>
              </button>
            );
          })}
        </div>
        <label className="appear-row">
          <span>Automatic</span>
          <input
            type="checkbox"
            role="switch"
            className="ios-switch"
            checked={auto}
            // Off keeps what is on screen, so turning it off changes nothing.
            onChange={(e) => setPref(e.target.checked ? "auto" : resolved)}
          />
        </label>
      </div>
      <p className="appear-note">
        {auto
          ? "Follows your device’s setting."
          : "Turn on to follow your device’s setting."}
      </p>
    </div>
  );
}

/** Head plus card plus note, for placing the popover before it renders. */
const POP_HEIGHT = 400;

function Sheet({ onClose }: { onClose: () => void }) {
  const sheet = useRef<HTMLDivElement>(null);
  const scrim = useRef<HTMLDivElement>(null);
  const { closing, close } = useClosing(true, onClose);
  useFocusTrap(sheet, true);
  useBackClose(true, close);
  const drag = useSheetDrag(sheet, scrim, onClose, true);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    // Without this the page behind the sheet scrolls under the finger on iOS.
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = previous;
    };
  }, [close]);

  return createPortal(
    <>
      <div
        ref={scrim}
        className="sheet-scrim"
        data-closing={closing || undefined}
        onClick={close}
      />
      <div
        ref={sheet}
        className="sheet appear-sheet"
        data-closing={closing || undefined}
        role="dialog"
        aria-modal="true"
        aria-labelledby="appear-title"
        tabIndex={-1}
      >
        <div className="sheet-head" {...drag}>
          <h3 id="appear-title">Appearance</h3>
          <button
            type="button"
            className="icon-btn"
            onClick={close}
            aria-label="Close"
          >
            <Icon name="close" size={20} />
          </button>
        </div>
        <Appearance />
      </div>
    </>,
    document.body,
  );
}

export function ThemePicker() {
  const { pref, resolved } = useTheme();
  const phone = useMediaQuery("(max-width: 700px)");
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useCallback((refocus = false) => {
    setOpen(false);
    if (refocus) trigger.current?.focus();
  }, []);
  const hide = useCallback(() => setOpen(false), []);

  const current =
    pref === "auto"
      ? `Automatic (${resolved === "dark" ? "Dark" : "Light"})`
      : pref === "dark"
        ? "Dark"
        : "Light";
  const icon = pref === "auto" ? "monitor" : pref === "dark" ? "moon" : "sun";

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="icon-btn theme-btn"
        data-open={open}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Appearance: ${current}`}
        title={`Appearance — ${current}`}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon name={icon} size={19} />
      </button>
      {open &&
        (phone ? (
          <Sheet onClose={hide} />
        ) : (
          <PopMenu
            trigger={trigger}
            role="dialog"
            rows={0}
            chrome={POP_HEIGHT}
            maxHeight={POP_HEIGHT + 40}
            width={Math.min(320, window.innerWidth - 16)}
            ariaLabel="Appearance"
            className="appear-pop"
            onClose={close}
          >
            <p className="appear-head">Appearance</p>
            <Appearance />
          </PopMenu>
        ))}
    </>
  );
}
