# FiveAlpha — design system

A screener for every listed Indian equity. The interface is an **instrument**: it is read for numbers, quickly, many times a day. Calm surfaces, one family of type, one accent, and colour that means something (gold = you, green/red = the market).

All values live in two files. Use the tokens, never raw values:
- `src/themes/themes.css`: colour roles, one block per `[data-theme]`. `:root` is the FiveAlpha light block.
- `src/index.css` `:root`: type, spacing, radii, elevation, motion.

## Colour

Two house themes: **FiveAlpha** (porcelain) and **FiveAlpha Night** (navy and gold). Auto follows the device between them. The other themes in the picker reuse the same roles.

| Role | Light | Night | Use |
|---|---|---|---|
| `--canvas` | #f3f5f9 | #070b14 | Page floor |
| `--surface` | #ffffff | #0c1220 | Panels, table, cards |
| `--surface-2` | #eef1f6 | #141c2f | Segmented-control tracks, wells |
| `--surface-3` | #ffffff | #101829 | Floating things: tab bar, pager, sheets |
| `--outline` / `-faint` / `--rule` | #dde2ec / #ebeef4 / #cfd6e3 | blue-grey at 14 / 8 / 20% | Borders, inner dividers, strong rules |
| `--on-surface` / `-variant` / `-faint` | #0a1326 / #3b465e / #5c6782 | #edf1fa / #aeb8d0 / #8590ab | Text, three steps |
| `--primary` | #92650f (gold) | #e9b949 (gold) | Your state: selection, focus, active filter, links |
| `--btn-bg` | #0f1b33 (navy) | #e9b949 (gold) | The one primary action on a screen |
| `--up` / `--down` | #0e7e3f / #d2193f | #3dd68c / #ff6b81 | Market direction only, never decoration |
| `--warn` | #b36205 | #fb923c | Stale data, partial reads |

Rules:
- Gold marks the user's choices. Green and red belong to the market. Never use either pair outside its meaning.
- Every text/ground pair clears 4.5:1. `npm run check:contrast` enforces this; run it after any colour change.
- A new theme supplies every role in its own `[data-theme='id']` block. Character tokens (radii, display font) go in a separate prefix block, such as `[data-theme^='clay']`, so the checker and `:root` stay clean.

## Type

**Archivo**, one variable family on two axes (self-hosted `public/fonts/archivo.woff2`, weight 400–750, width 100–125%, with a ₹-only companion file). It is also used for numbers: tabular lining figures via `.num`, with no monospace.

- **Display** (`--font-display`, `--fw-display: 600`, `font-stretch: var(--display-stretch)` = 116%): headings, big prices, stat values. The expanded width is the brand's voice; set `font-stretch` on every display rule.
- **Body/UI**: Archivo at 100% width, 400 for text and 500–600 for labels and buttons.
- **Scale**: `--fs-micro` 10 · `xs` 11 · `sm` 12 · `base` 13 · `md` 14 · `lg` 16 · `xl` 17–20 · `2xl` 21–28 · `3xl` 28–40 (fluid). Phones raise micro and xs by 1px. Inputs stay at ≥16px so iOS doesn't zoom.
- Labels are sentence case at normal tracking. No all-caps eyebrows; the only uppercase is the small `.lcard-badge`.
- Display letter-spacing is negative (−0.01 to −0.03em) and gets tighter as the size grows.

## Space, size, shape

- Spacing on a 4px base: `--sp-1` 4 … `--sp-16` 64. Gutters come from `--gutter`.
- Control heights: `--ctl-sm` 28 · `--ctl` 36 · `--ctl-lg` 44. Coarse pointers get 44px targets.
- Radii by rank, so hierarchy is visible:

| Token | px | Use |
|---|---|---|
| `--r-xs` | 4 | Tiny tags |
| `--r-sm` | 6 | Chips, change pills, badges |
| `--r-md` | 10 | Buttons, inputs, segmented tracks (inner pill = `calc(var(--r-md) - 3px)`) |
| `--r-lg` | 14 | Panels: summary, table, cards |
| `--r-xl` | 20 | Sheets, sign-in card |
| `--r-full` | — | Floating capsules (phone tab bar, pager), avatars |

## Elevation

Depth comes from the surface steps first; shadows are for things that float.
- `--elev-1`: hairline lift. Panels and phone list cards.
- `--elev-2`: menus, popovers, the phone pager.
- `--elev-3`: sheets, drawers, the phone tab bar, the sign-in card.
- The primary button has a lit top edge (`inset 0 1px 0 rgb(255 255 255 / .14)`) plus a small drop. Nothing else gets decorative shadow.

## Motion

- Tokens: `--dur-fast` 120 · `--dur` 200 · `--dur-slow` 280ms; `--ease-out` for entrances and responses, `--ease-in-out` for travel.
- Segmented controls use one sliding pill (`[data-pill]` and `src/lib/motion.ts`) rather than swapping backgrounds.
- Motion answers an action (open, select, confirm). The one unprompted moment is the sign-in price line drawing itself once.
- Every travel animation is turned off under `prefers-reduced-motion`.

## Components

- **App bar**: lockup, search (with a `/` hint on desktop), theme button, one primary action.
- **Section tabs** (`.viewnav`): a pill track beside the filters on desktop. On phones it becomes a floating, frosted capsule at the bottom, with the active pill in `--primary-container`.
- **Filters**: inline segmented groups on wide screens. Below 900px (`COMPACT_QUERY`) they move into a bottom sheet with a sticky footer (Clear all and Show N).
- **Summary**: one panel of six figures separated by 1px gaps, with a 3px breadth line along the bottom (advancing / unchanged / declining, proportional). On phones it is a one-row swipe strip and the line stays pinned to the visible width.
- **Table**: quiet 500-weight header in `--on-surface-faint`; change values in `--r-sm` pills tinted by direction. On phones, rows become cards (`--elev-1`, gold ring when selected), with a frosted sticky sort bar and a floating capsule pager above the tab bar.
- **Detail**: a right drawer on desktop and a bottom sheet on phones (`--r-xl` top corners, grabber). Big price in display type, chart, then facts.
- **Sign-in**: a brand panel (always Night palette: lockup, headline, self-drawing line over its trailing stop) and the form standing on the page, no card. Side by side from 960px; stacked on phones, with the panel inset and rounded. Short phones drop the panel's paragraph; landscape phones drop the panel.
- **Empty and error states**: say what happened and what to do next, in the interface's voice.

## Responsive

| Width | Changes |
|---|---|
| ≤ 700px | Bottom capsule tab bar, card rows, swipe summary, floating pager, sheets for detail and filters |
| < 900px | Filters move into the sheet |
| ≥ 960px | Sign-in goes side by side |

**On-screen keyboard.** The viewport uses `interactive-widget=resizes-content`, so on Android the page and every `dvh` sheet shrink to the space above the keyboard instead of being covered by it. On phones, while a text field has focus, the floating tab bar and pager slide away and return on blur. Text fields are 16px under touch so iOS never zooms. Every field states its return key (`enterKeyHint`), and the key does what it says: Search dismisses the keyboard, Done commits. Ticker fields turn off autocorrect, auto-capitalisation and spellcheck.

Verify at 390, 820 and 1440, in light and dark, with no horizontal overflow.

## Don'ts

- No raw hex in components. Add a role, or use an existing one.
- No new font families. A heading that needs weight should use size and width first.
- No colour without meaning (no decorative gradients, no gold that isn't the user's state).
- No identical-card grids, mono data labels, all-caps eyebrows, or arrows appended to button text.
- Never change logic for a visual reason. Styling hooks (a class, an `aria-hidden` decoration) are fine; state, data, props and routing are not.
