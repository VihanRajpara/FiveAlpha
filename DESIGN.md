# FiveAlpha — design system

A screener for every listed Indian equity, designed to **feel native on iOS**: Apple's type, system colours, glass materials, capsule controls, large titles, sheets and springs. On a laptop the same language reads like a Mac app. It is an instrument, read for numbers quickly and many times a day, so colour always means something (blue = you, green/red = the market).

All values live in two files. Use the tokens, never raw values:
- `src/themes/themes.css`: colour roles, one block per `[data-theme]`. `:root` is the FiveAlpha (iOS light) block.
- `src/index.css` `:root`: type, spacing, radii, elevation, glass, motion.

## Colour

Two themes, nothing to customise: **Light** (`fivealpha-light`) and **Dark** (`fivealpha-dark`). The person picks **System**, Light or Dark; System follows the device. A saved id from the old theme catalogue keeps its scheme (`RETIRED_DARK` in `src/themes/index.ts`).

| Role | Light | Dark | Use |
|---|---|---|---|
| `--canvas` | #f2f2f7 | #000000 | Page (systemGroupedBackground) |
| `--surface` | #ffffff | #1c1c1e | Panels, table, cards, fields |
| `--surface-2` | #eeeef0 | #2c2c2e | Opaque wells |
| `--surface-3` | #ffffff | #1c1c1e | What floats: sheets, menus (as glass) |
| `--raised` | #ffffff | #636366 | The segmented-control thumb |
| `--outline` / `-faint` / `--rule` | #d1d1d6 / #e5e5ea / #c6c6c8 | separator grey at 65 / 36 / 85% | Hairlines |
| `--on-surface` / `-variant` / `-faint` | #000 / #545459 / #6c6c70 | #fff / #aeaeb2 / #939397 | Label, secondary, tertiary |
| `--primary` | #0068da | #2b94ff | The tint: selection, focus, links, the active tab |
| `--btn-bg` | #0071e3 | #0071e3 | Filled buttons (white text) |
| `--up` / `--down` | #207c37 / #d70015 | #30d158 / #ff594f | Market direction only |
| `--warn` | #ad6500 | #ff9f0a | Stale data, partial reads |
| `--brand-hi` / `--brand-lo` | #cf8818 / #9a5c06 | #ffcc78 / #f2aa45 | The logo only: a top-to-bottom gold, from the bar on the app icon. Never UI state |

Derived in `index.css`, so they follow any theme:
- `--fill` / `--fill-strong`: iOS's translucent grey (tertiary/secondary system fill). Used for search fields, segmented tracks, grey buttons, pull-downs and pressed cells.
- `--glass-bg`, `--glass-filter`, `--glass-edge`, `--glass-shadow`: the material for anything floating (tab bar, pager, sticky sort bar, menus, chart tools). It's frosted, with a lit top edge and a 0.5px hairline.

Rules:
- Each system colour is moved only as far in lightness as needed to clear 4.5:1 as text. `npm run check:contrast` enforces this; run it after any colour change.
- A new role goes in both blocks. `data-theme` on any element re-scopes the tokens beneath it (the appearance previews use this).

## Type

The system face: `-apple-system` (SF Pro, which switches between Text and Display by size on its own), then the platform UI font elsewhere. There are no webfonts in the house style. Figures are tabular via `.num`.

- **Display** (`--font-display`, `--fw-display: 700`): large titles, big prices, stat values.
- **Phone (≤700px), iOS text styles:** caption 11/12, footnote 13 (`--fs-sm`), subheadline 15 (`--fs-base`), callout 16, body 17 (`--fs-lg`), title 20/22, Title 1 28 (`--fs-3xl`) for the screen titles.
- **Laptop:** the denser Mac scale (base 13).
- Labels are sentence case. Inputs are ≥16px under touch, so iOS never zooms.

## Shape

| Token | px | Use |
|---|---|---|
| `--r-xs` | 6 | Tags |
| `--r-sm` | 8 | Small chips, change pills |
| `--r-md` | 12 | Fields, menu rows |
| `--r-lg` | 18 | Panels, phone cards, menus |
| `--r-xl` | 28 | Sheets |
| `--r-full` | capsule | Buttons, segmented controls, search, pull-downs, tab bar, pager, icon buttons |

Controls are capsules. Containers are rounded rectangles, ranked by size.

## Elevation

Colour steps first (grey page, white panels). Shadows only for what floats: `--elev-2` for menus and the pager, `--elev-3` for sheets and the tab bar. Glass surfaces add `--glass-shadow` (hairline and lit edge). Buttons are flat.

## Motion

- Sheets rise on iOS's spring curve: `--ease-ios` over `--dur-sheet` (460ms).
- Segmented controls and the tab bar use one sliding thumb (`[data-pill]`, `src/lib/motion.ts`).
- Press: buttons dim to 0.72 and give 3%; icon buttons dim; phone cells grey under the finger.
- The one unprompted moment is the sign-in price line drawing itself once. Travel is removed under `prefers-reduced-motion`, while fades stay.

## Components

- **Navigation bar (phone):** row 1 is the toolbar, with the brand mark at the left and 40px round buttons at the right (grey; Sign out a grey capsule), all on one line down to 320px. Row 2 is the large title (the section name) at full width. Then the count as a footnote, then a capsule search field.
- **App bar (laptop):** lockup, capsule search with a `/` hint, appearance button. Prices arrive on their own (the Upstox live feed, or a one-minute read), so there is no manual reload. The status bar's Live | Every minute segmented control picks which.
- **Tab bar (phone):** a glass capsule with one equal column per section (Screener, Watchlists, Indices). The selected tab is the tint (icon and label) on a grey capsule.
- **Segmented controls:** a grey capsule track with a raised thumb.
- **Buttons:** filled tint capsule for the one action; grey buttons (fill and tint text) for the rest; no outlines.
- **Lists (phone):** iOS's inset-grouped list: one rounded panel, rows divided by hairlines that start at the text inset, and grey on press. Each row follows iOS Stocks: symbol over company on the left, and price over a filled change pill on the right (`--up`/`--down` with `--surface` text). Under that come the signal on one line (side, signal price, move since, age, score; the age drops below 360px) and four fixed columns: MAPO with its meter, RSI, ROCE and market cap. The row whose sheet is open gets a 2px tint ring. The sort bar is glass, and the pager is a glass capsule above the tab bar.
- **Summary:** a panel of six figures (label, figure, caption) with a breadth line along its foot. One row of six on a laptop; two rows of three below 1024px and on phones, all in view and aligned in columns.
- **Indices:** one table in the Screener's style (#, Symbol, Index, LTP, Chg, Chg %, then Signal, At, Gap and MAPO in the signal bracket), sortable by its headers, and paged by the Screener's pager (`src/components/Pager.tsx`, 50 rows a page). The summary panel sits above it, counting the indices in view, and its tiles filter the table as on the Screener. A Main | All segmented control in the screen bar opens on Main: the indices with futures and options (NIFTY, BANKNIFTY, FINNIFTY, MIDCPNIFTY, SENSEX…). Below 1024px #, Index, Chg and At drop. A phone row stacks like a share row: symbol over name, price over its filled change pill, then the signal on one line with MAPO and its meter at the right edge (the age drops below 360px). Each row carries the watchlist star and opens the stock sheet: the chart, the day and the signal, without a share's classification, listing, volume or fundamentals. An index's chart adds a candle-size control (15 min | Hourly | Daily, from Upstox) before the period control, whose periods follow the size: 1D, 5D, 1M at 15 minutes (opens on 5D); 5D, 1M, 3M hourly (1M); 1M, 6M, 1Y, 5Y daily (1Y). Windows count trading sessions, so 1D starts at the 09:15 open. A starred index sits in the watchlist like a share (an INDEX badge), and its flips are pushed to the list's owner. The search box matches symbol or name.
- **Sheets:** filters, stock detail and appearance. Top radius 28, the iOS grabber (36×5), round grey close button, and a sticky footer for actions.
- **Menus:** glass, radius 18, 12px rows.
- **Appearance:** iOS Settings → Display & Brightness. A round grey button wears the current choice's icon (monitor, sun, moon) and opens one panel: a sheet on phones (swipe down to close), a popover on laptops. It sits on the grouped background with one inset card. The card holds two phone previews drawn by each theme's own tokens, iOS selection circles (a filled `--btn-bg` circle with a white tick), and an **Automatic** row with an iOS switch. The switch is on in the tint, never green, because green means the market. Picking Light or Dark turns Automatic off. Changes apply live and the panel stays open.
- **Loading:** shapes where the content will land, never a message in an empty card. Placeholders (`src/components/Skeleton.tsx`, `.sk`) are `--fill` grey with one soft sheen sweeping left to right, shared across the screen (`background-attachment: fixed`). The stock list's placeholders are the grouped rows on phones and table lines on laptops, with a one-line caption saying what is being fetched. The summary figures, the stock sheet's signal and fundamentals (in the same `.facts` grid), and alerts each get their own. Short or indeterminate waits use iOS's 8-spoke activity indicator (`.spinner`, `.spinner-sm`, `currentColor`). It's used in the chart's footprint, the screen bar, and the sign-in button. The launch screen (gold mark and indicator) is in `index.html`'s `#root`, so it shows from the first paint.
- **Failure:** say what failed and what to do, never the browser's raw text (`describeError` in `src/lib/format.ts` turns a dropped connection into "No connection to the server. Check your internet, then try again."). The equity list, the index list and the chart each offer **Try again**, and each list fails on its own. A list that failed to load shows no summary (a row of zeros is not a reading). Push not yet asked for is a grey note with **Turn on notifications**, not a warning.
- **Sign-in:** a brand panel in the current appearance with a self-drawing line, then the form on the grouped page with white fields and a capsule button. Side by side from 960px, stacked on phones.

## Responsive

| Width | Changes |
|---|---|
| ≤ 700px | iOS text styles, large title, glass tab bar, grouped list rows, 3×2 summary, glass pager, sheets for detail and filters |
| < 900px | Filters move into the sheet (`COMPACT_QUERY`) |
| ≥ 960px | Sign-in goes side by side |

**On-screen keyboard.** The viewport uses `interactive-widget=resizes-content`, so on Android the page and its `dvh` sheets shrink above the keyboard. On phones, while a text field has focus, the tab bar and pager slide away. Every field states its return key (`enterKeyHint`) and the key does what it says. Ticker fields turn off autocorrect, auto-capitalisation and spellcheck.

Verify at 390, 820 and 1440, in light and dark, with no horizontal overflow.

## Don'ts

- No raw hex in components. Add a role, or derive from one.
- No webfonts in the house style; the system face is the point.
- No outlines on controls (use fills), no bevels on buttons, no shadows on things that don't float.
- No colour without meaning: blue is the user's state; green and red are the market; gold is the brand mark and nothing else.
- Never change logic for a visual reason. Styling hooks (a class, an `aria-hidden` decoration) are fine; state, data, props and routing are not.
