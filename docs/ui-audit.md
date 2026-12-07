# UI audit

A read-only audit of Erudent's UI against `erudent-design/DESIGN-SYSTEM.md`. Nothing in `src/` was changed. Each section below covers one slice of the app and lists its findings in the same format.

## Method

Files read: `erudent-design/DESIGN-SYSTEM.md`, `src/app/tokens.css`, `erudent-design/tokens.css`, `src/app/globals.css`, `src/app/layout.tsx`, `src/components/SiteHeader.tsx`, `src/components/SiteFooter.tsx`, `src/components/ui.ts`, `src/components/Mark.tsx`, `src/components/StatusPage.tsx` and `src/components/AuthShell.tsx` (as a shared shell only).

Greps run across those files: `shadow`, `gradient`, `blur`, `font-mono`, `rounded-full`, `text-center`, raw hex and `rgb(`, emoji, and the words unlock, supercharge and level up. Both themes were considered by reading the dark and light blocks of `tokens.css`. Nothing was run in a browser.

Checklist. Every finding ties to one of these or to a named design-system rule:

- Soft shadows on non-floating elements.
- Icon + title + blurb grids.
- Coloured-dot pills.
- Gradient or glow text.
- Emoji.
- Centered-everything layouts.
- Mono numbers (any mono face).
- Filler stats.
- Generic copy (unlock, supercharge, level up).
- Token hygiene: raw colours, old names, values that differ from the spec.

Rank scale:

- **high:** breaks a "Not vibecoded" or Principles rule visibly on many pages.
- **medium:** a visible off-system choice on one surface.
- **low:** token or naming hygiene with no visible change.

Finding format. Later sections reuse it. Each finding is a `### <id>. <short title>` heading (`S` for Shared; later sections pick their own letter), followed by exactly these bullets:

- `**Rank:**` high, medium or low.
- `**Where:**` backticked repo paths, optionally with `:line`.
- `**Rule:**` the design-system rule it breaks.
- `**Fix:**` a concrete fix in tokens and token utilities only. No raw colours.

An area that conforms keeps a block, ranked low, with Fix "None needed".

## Shared

The shared surface is the token files, the root layout, the site header and footer, the shared class strings in `ui.ts`, the Σ mark and the status page. Checked and clean: no emoji, no icon + title + blurb grid, no coloured-dot pill, no gradient or glow text, no filler stats and no generic copy in these files.

### Pages covered

Routes that render the shared header, the footer or the layout shell. #100 and #101 add page-specific findings in their own `## ` sections.

- `/` (layout shell only; the landing has its own header)
- `/login` (layout shell, AuthShell)
- `/onboarding` (layout shell, AuthShell)
- `/onboarding/rename` (layout shell, AuthShell)
- `/rules` (header, footer)
- `/rankings` (header, footer)
- `/play` (footer)
- `/practice` (footer)
- `/sprint` (footer)
- `/sprint/history` (footer)
- `/settings` (footer)
- `/match/[id]` (header view, footer)
- `/u/[username]` (header, footer, through ProfileView)
- The 404 and error pages (StatusPage)

### S1. Two token sets, and the old one is the live one

- **Rank:** medium
- **Where:** `src/app/tokens.css:5-103`, `src/app/globals.css:8-43`, `erudent-design/tokens.css`
- **Rule:** The spec names `paper`, `ink`, `ink-muted`, `pencil`, `hairline` and `r-md`. `src/app/tokens.css` defines those names only as aliases of an older set (`bg`, `text`, `text-muted`, `accent`, `line`). `globals.css` exposes both sets as Tailwind colours, plus `background`, `foreground`, `muted` and `line`. Its header comment says the file is copied from `erudent-design/tokens.css`, but the two files no longer match.
- **Fix:** Make the spec names the source values in `src/app/tokens.css`. Then move `bg-bg`, `text-text`, `text-text-muted` and `bg-accent` to `bg-paper`, `text-ink`, `text-ink-muted` and `text-pencil`. Drop the `background`, `foreground`, `muted` and `line` colour names once unused.

### S2. Radius values differ from the spec

- **Rank:** medium
- **Where:** `src/app/tokens.css:88-98`
- **Rule:** "Buttons, inputs and cards use `r-md` (16px)... `r-sm` (10px) only for a control nested inside an `r-md` frame." Here `--r-md` is 8px and `--r-sm` points at the 10px card radius. Every shared button, input and card is 8px, not 16px. The `radius-sm`, `radius-lg` and `radius-xl` steps have no counterpart in the spec.
- **Fix:** Set `r-md` to 16px and `r-sm` to 10px. Use `r-md` and `r-pill` for buttons, inputs, cards and chips. Remove `radius-sm`, `radius-lg` and `radius-xl`. Keep `radius-full` for avatars.

### S3. Wrong font family, and a mono face is loaded

- **Rank:** high
- **Where:** `src/app/layout.tsx:2-15`, `src/app/tokens.css:100-102`, `src/app/globals.css:40-42`
- **Rule:** "One family: Archivo... No serif, no mono, no second face." The app loads Geist and Geist Mono, with `system-ui` in the fallback stack, and exposes a `font-mono` utility. "Inter, Geist or system-ui as the main face" is on the never-ship list. This reaches every page.
- **Fix:** Load Archivo (400, 600, 700, 800) with `next/font` in `layout.tsx` and point `font-ui` and the body at it. Remove the mono variable and the `font-mono` utility. Use `tabular-nums` where figures need to align.

### S4. Header: no hairline rule, extra link

- **Rank:** medium
- **Where:** `src/components/SiteHeader.tsx:40-43`, `src/components/SiteHeader.tsx:61-69`
- **Rule:** "Header: lockup left, two text links and the primary button right, a `hairline` rule beneath." Lockup, Rules and Rankings are right, and the wordmark is live 800 text beside the mark. Two gaps: there is no `hairline` rule under the header, and signed-in players on desktop get a third text link (Settings). The action button is deliberately a secondary style, which conforms.
- **Fix:** Add `border-b border-hairline` to the header. Move Settings out of the header, or record the third link in the design system.

### S5. Footer

- **Rank:** low
- **Where:** `src/components/SiteFooter.tsx:5-15`
- **Rule:** "Separate with `hairline` rules and space"; caption is 13px, `ink-muted`. The footer uses `border-hairline`, `text-ink-muted` and 13px text, with no shadow, emoji or filler. It conforms.
- **Fix:** None needed.

### S6. Buttons and fields: mono labels, raw hex, old names

- **Rank:** high
- **Where:** `src/components/ui.ts:11`, `src/components/ui.ts:16`, `src/components/ui.ts:19`, `src/components/StatusPage.tsx:9`, `src/components/StatusPage.tsx:13`
- **Rule:** "No mono." `authLabel` is `font-mono`, 11px, tracked 0.14em, where kickers are 13px, 600, tracking 0.08em. The status code in `StatusPage` is mono too. `authField` uses raw hex for its border and placeholder instead of tokens. `authPrimary` and the status button use `bg-text`/`text-bg` where the spec says `ink` fill and `on-ink` text, at 46px height and an 8px radius. The `secondary` string (700, `border-rule`, `r-md`) matches the spec.
- **Fix:** Rewrite `authLabel` as the kicker: `text-[13px] font-semibold tracking-[0.08em] uppercase text-ink-muted`. In `authField` use `border-rule`, `placeholder:text-ink-muted` and `bg-sunken`. In `authPrimary` and `StatusPage` use `bg-ink text-on-ink rounded-(--r-md) font-bold`. In `StatusPage` drop `font-mono` and add `tabular-nums`.

### S7. Cards: blur, glass and a gradient pool on the auth panel

- **Rank:** medium
- **Where:** `src/components/AuthShell.tsx:35-39`, `src/components/AuthShell.tsx:64`
- **Rule:** "No gradients, glass, glow or blur on UI." and "Depth is for floating things only." The auth panel has `backdrop-blur-sm`, a translucent fill, `shadow-(--lift)` and a radial gradient pool behind it. The panel floats over a photograph, so the shadow token is defensible. The blur, the translucent fill and the pool are glass and glow. The panel and the step bar also use raw hex and `rgba()`. The scrims over the mountain photo are image treatment, not UI, and are left alone.
- **Fix:** Make the panel `bg-surface border border-hairline rounded-(--r-md) shadow-(--shadow-float)` with no blur and no pool. Use `bg-hairline` for unfilled step segments and `bg-ink` for filled ones, and make them square.

### S8. Layout shell: centered status page, mixed gutters

- **Rank:** medium
- **Where:** `src/components/StatusPage.tsx:7`, `src/components/AuthShell.tsx:32`, `src/components/SiteHeader.tsx:7`
- **Rule:** "Centered-everything layouts (a centered hero is fine; the rest of the page aligns to the grid)." `StatusPage` centers the mark, code, line and button. These are one-screen pages, so this is the mildest case. The header, `AuthShell` and the footer use three different gutters (`clamp(20px,4vw,56px)`, `px-4 md:px-12`), where the spec says `space-4` on mobile and `space-16` on desktop within a 1200px grid. `src/app/layout.tsx` sets `data-theme="dark"` as the default and keeps the theme script, which conforms.
- **Fix:** Left-align `StatusPage` in columns 1-7. Use one gutter constant of `space-4` and `space-16` for header, footer and both shells.

### S9. Type scale: shared strings are off-scale

- **Rank:** low
- **Where:** `src/components/ui.ts:13`, `src/components/ui.ts:21`, `src/components/ui.ts:23`, `src/components/StatusPage.tsx:10`
- **Rule:** Card title is 28px 800; label 15px 600; caption 13px 400 `ink-muted`; negative tracking only at display sizes. `authTitle` is 30px, 600, tracking -0.045em, and the status heading is 22px with -0.03em tracking, so both use display tracking below display size. `authError` is 14px medium, which is not a scale step. `authNote` duplicates `caption`.
- **Fix:** Set `authTitle` to the card title (28px, 800, tracking -0.02em). Set `authError` to the 15px 600 label in `text-pencil`. Replace `authNote` with `caption`. Set the status line as the 19/29 lede with no negative tracking.

### S10. Mark

- **Rank:** low
- **Where:** `src/components/Mark.tsx:16-17`
- **Rule:** "The mark is Σ: four even strokes, with the bottom bar in the red accent"; it takes the text color and follows the theme. `Mark` fills the glyph with `currentColor` and the bar with the accent red. It is not rotated, outlined or recoloured, and has no effects. It conforms.
- **Fix:** None needed.

## Summary

| Id  | Rank   | Area                      |
| --- | ------ | ------------------------- |
| S1  | medium | Tokens                    |
| S2  | medium | Tokens (radius)           |
| S3  | high   | Type (font family)        |
| S4  | medium | Header                    |
| S5  | low    | Footer                    |
| S6  | high   | Buttons and form controls |
| S7  | medium | Cards                     |
| S8  | medium | Layout shell              |
| S9  | low    | Type (scale)              |
| S10 | low    | Mark                      |
