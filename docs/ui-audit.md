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

## Lobby (`/play`)

Read `src/app/play/page.tsx`, `src/components/Lobby.tsx`, `LobbyBanner.tsx`, `QueueWarmup.tsx`, `EnterCodeLink.tsx` and `SprintLobby.tsx`. Clean: no emoji, no filler stats, no generic copy, and `QueueWarmup.tsx` and `EnterCodeLink.tsx` have no hits on any grep. S3 (font family) and S6 (mono labels, raw hex) apply here, as do S2 (radius) and S4 and S5 (header and footer).

### L1. Mono labels and a coloured-dot status pill

- **Rank:** high
- **Where:** `src/app/play/page.tsx:18`, `src/app/play/page.tsx:54`, `src/app/play/page.tsx:108`, `src/components/Lobby.tsx:23`, `src/components/Lobby.tsx:153-156`, `src/components/Lobby.tsx:171`, `src/components/Lobby.tsx:197`, `src/components/SprintLobby.tsx:192-195`
- **Rule:** "No mono." One family, Archivo. The lobby sets labels, the queue status, the invite code and the code input in `font-mono`. The searching state is a bordered pill with a red dot (`size-[7px] rounded-full bg-accent`) and all-caps text, which is the coloured-dot pill on the checklist.
- **Fix:** Set labels to the 13px 600 kicker in `text-ink-muted`. Show queue status as a plain `caption` line in `text-ink-muted` with no dot. Use `tabular-nums` for the clock and the code, and drop `font-mono`.

### L2. Raw hex and rgba in the lobby banner and controls

- **Rank:** medium
- **Where:** `src/components/LobbyBanner.tsx:60-73`, `src/components/LobbyBanner.tsx:100`, `src/components/Lobby.tsx:19`, `src/components/Lobby.tsx:153`, `src/app/play/page.tsx:53`
- **Rule:** Token hygiene: no raw colours. Borders use a literal grey, muted text uses literal greys, and the banner scrims use literal `rgba` channels. The scrims are image treatment and can stay, but the literals in text and borders are UI.
- **Fix:** Use `border-rule`, `text-ink-muted` and `text-ink` for borders and text. Express the scrim stops with a token colour and `color-mix`, not literal channels.

### L3. Banner heading and layout

- **Rank:** low
- **Where:** `src/components/LobbyBanner.tsx:139-210`
- **Rule:** Banner text is left-aligned over art and uses no glow or gradient text. The only hits are mono labels, covered by L1, and the rank ring (`rounded-full`), which is an avatar-style ring and conforms.
- **Fix:** None needed.

## Duel (`/match/[id]`)

Read `src/app/match/[id]/page.tsx`, `src/components/MatchRoom.tsx`, `QuestionCanvas.tsx`, `Workspace.tsx` and `QuestionReport.tsx`. Clean: the `blur` hits in `MatchRoom.tsx` are `window` blur listeners for the anti-cheat check, not CSS, and there are no shadows, emoji or generic copy. `QuestionReport.tsx` has no hits. S3 and S6 apply, as do S2 and S8 (gutters, centered blocks).

### D1. Mono face throughout the duel room

- **Rank:** high
- **Where:** `src/components/MatchRoom.tsx:35`, `src/components/MatchRoom.tsx:284`, `src/components/MatchRoom.tsx:314`, `src/components/MatchRoom.tsx:739-860`, `src/components/QuestionCanvas.tsx:28`, `src/components/QuestionCanvas.tsx:84`, `src/components/Workspace.tsx:30`
- **Rule:** "No mono." One family, Archivo. The timer, scores, round labels, question labels and the workspace toolbar are all `font-mono`.
- **Fix:** Use `tabular-nums` on Archivo for the timer and scores, and the 13px kicker for labels. Remove every `font-mono` in these three files.

### D2. Literal greys and gradients in the duel room

- **Rank:** medium
- **Where:** `src/components/MatchRoom.tsx:40`, `src/components/MatchRoom.tsx:410`, `src/components/MatchRoom.tsx:450`, `src/components/MatchRoom.tsx:468`, `src/components/MatchRoom.tsx:729`, `src/components/Workspace.tsx:30`, `src/components/Workspace.tsx:60-104`
- **Rule:** Token hygiene and "No gradients, glass, glow or blur on UI." Borders and text use literal hex greys, and gradients sit in the room and the workspace.
- **Fix:** Use `border-rule`, `text-ink`, `text-ink-muted` and `border-hairline`. Replace the gradients with a flat `bg-surface` and a `hairline` rule, unless they are image scrims.

### D3. Centered result and waiting states

- **Rank:** low
- **Where:** `src/components/MatchRoom.tsx:237`, `src/components/MatchRoom.tsx:282`, `src/components/MatchRoom.tsx:313`, `src/components/MatchRoom.tsx:792`, `src/components/MatchRoom.tsx:905`, `src/components/MatchRoom.tsx:1000`
- **Rule:** "Centered-everything layouts." Waiting, countdown and result blocks are centered. They are single-purpose states, so this is mild.
- **Fix:** Left-align result summaries on the grid and keep the countdown centered.

## Practice (`/practice`)

Read `src/app/practice/page.tsx` and `src/components/PracticeRoom.tsx`. The page file is clean. S3, S6 and S2 apply, as does S8 (gutters).

### P1. Mono labels, literal greys and an off-token error colour

- **Rank:** high
- **Where:** `src/components/PracticeRoom.tsx:288`, `src/components/PracticeRoom.tsx:308`, `src/components/PracticeRoom.tsx:352`, `src/components/PracticeRoom.tsx:357-375`, `src/components/PracticeRoom.tsx:432-510`
- **Rule:** "No mono." One family, Archivo. Labels, the streak, the timer and the stats are `font-mono`. Text and borders use literal hex greys, and one error uses a literal red.
- **Fix:** Use the kicker for labels, `tabular-nums` for figures, `text-ink-muted`, `text-ink`, `border-rule` and `border-hairline`. Use `text-pencil` for the error.

### P2. Round progress marks

- **Rank:** low
- **Where:** `src/components/PracticeRoom.tsx:295-298`, `src/components/PracticeRoom.tsx:485-486`
- **Rule:** The `rounded-full` marks sit on a progress track and a bar. They are progress indicators, not coloured-dot pills, and conform.
- **Fix:** None needed.

## Sprint (`/sprint`)

Read `src/app/sprint/page.tsx`, `src/components/SprintRoom.tsx` and `src/components/SprintResults.tsx`, covering both the in-run state and the results state. The page file has no hits. S3, S6 and S8 apply here.

### R1. Mono kicker and centered in-run layout

- **Rank:** medium
- **Where:** `src/components/SprintRoom.tsx:271`, `src/components/SprintRoom.tsx:322`, `src/components/SprintRoom.tsx:359`, `src/components/SprintRoom.tsx:365`
- **Rule:** "No mono." One family, Archivo. The header kicker is `font-mono` with 0.12em tracking, and the question, answer field and status are all centered.
- **Fix:** Use the 13px 600 kicker (tracking 0.08em). Left-align the status text. A single centered question and answer field is allowed, so the field may stay centered.

### R2. Sprint results are centered

- **Rank:** medium
- **Where:** `src/components/SprintResults.tsx:69`, `src/components/SprintResults.tsx:84`
- **Rule:** "Centered-everything layouts." The results state centers the heading, the line and the stats `dl`. The figures are the run's own data, not filler.
- **Fix:** Left-align the results block on the grid. Show the score as a card title (28px 800) and the stats as a `dl` with `caption` labels.

### R3. Progress track

- **Rank:** low
- **Where:** `src/components/SprintRoom.tsx:307`
- **Rule:** The `rounded-full` hit is a 4px progress track using `bg-surface-raised`. It conforms.
- **Fix:** None needed.

## Sprint history (`/sprint/history`)

Read `src/app/sprint/history/page.tsx` and `src/components/SprintHistory.tsx`. Both are clean on every grep, apart from a dash in a table cell. No mono, no raw colours, no emoji. S5 (footer), S8 and S2 apply.

### H1. Sprint history list

- **Rank:** low
- **Where:** `src/app/sprint/history/page.tsx:14`, `src/components/SprintHistory.tsx:49`
- **Rule:** No finding. The title uses an em dash in metadata and a score cell uses a dash for unscored runs, which is plain text, not emoji.
- **Fix:** None needed.

## Rankings (`/rankings`)

Read `src/app/rankings/page.tsx` and `src/components/RankBadge.tsx`. `RankBadge.tsx` is clean. S3, S6 and S4 (the header link) apply.

### K1. Mono table and literal greys on the leaderboard

- **Rank:** high
- **Where:** `src/app/rankings/page.tsx:17`, `src/app/rankings/page.tsx:57`, `src/app/rankings/page.tsx:114`, `src/app/rankings/page.tsx:156-216`, `src/app/rankings/page.tsx:201`
- **Rule:** "No mono." One family, Archivo. Place, record, Elo and the YOU tag are `font-mono`. Rows use literal hex greys and a literal highlight fill.
- **Fix:** Use `tabular-nums` on Archivo for figures, the kicker for labels, `bg-sunken` for the highlighted row and `border-hairline` between rows.

### K2. Podium cards: gradient fade

- **Rank:** medium
- **Where:** `src/app/rankings/page.tsx:147`, `src/app/rankings/page.tsx:165`, `src/app/rankings/page.tsx:183`
- **Rule:** "No gradients, glass, glow or blur on UI." The podium card fades its art with a gradient into the surface. The round initial avatar is fine.
- **Fix:** Replace the fade with a flat `bg-surface` panel and a `hairline` rule under the art. Keep the round avatar.

### K3. Empty state is centered

- **Rank:** low
- **Where:** `src/app/rankings/page.tsx:69`
- **Rule:** "Centered-everything layouts." The empty message is centered in a bordered box with `radius-lg`.
- **Fix:** Left-align the message and use `rounded-(--r-md)` with `border-hairline`.

## Profile (`/u/[username]`)

Read `src/app/u/[username]/page.tsx`, `src/components/ProfileView.tsx`, `ProfileHeader.tsx`, `ProfileBanner.tsx`, `BannerImage.tsx`, `EloChart.tsx`, `MasteryMap.tsx`, `RecentDuels.tsx` and `Avatar.tsx`. Clean: `Avatar.tsx` (round on purpose, ink fill), `BannerImage.tsx` and the page file. S3, S6, S4 and S2 apply.

### U1. Mono stats, chart labels and mastery map

- **Rank:** high
- **Where:** `src/components/ProfileView.tsx:11`, `src/components/ProfileView.tsx:93`, `src/components/ProfileView.tsx:132`, `src/components/EloChart.tsx:7`, `src/components/MasteryMap.tsx:16`, `src/components/MasteryMap.tsx:40`, `src/components/RecentDuels.tsx:16`, `src/components/RecentDuels.tsx:62-109`, `src/components/ProfileHeader.tsx:79`, `src/components/ProfileHeader.tsx:157`
- **Rule:** "No mono." One family, Archivo. Every stat, chart axis, mastery row and duel row is `font-mono`, often in all caps with 0.12-0.14em tracking and 10-11px text.
- **Fix:** Use `tabular-nums` on Archivo for figures and the 13px kicker for labels. Remove 10px and 11px mono text.

### U2. Literal colours in profile surfaces

- **Rank:** medium
- **Where:** `src/components/ProfileHeader.tsx:14-16`, `src/components/ProfileHeader.tsx:87-88`, `src/components/RecentDuels.tsx:8-60`, `src/components/EloChart.tsx:60`, `src/components/ProfileView.tsx:142-144`
- **Rule:** Token hygiene. Borders and text use literal hex greys, and one `rgba` fill sits behind a button. The panel uses `radius-lg`, which is not in the spec.
- **Fix:** Use `border-rule`, `border-hairline`, `text-ink-muted`, `text-ink` and `bg-surface`. Use `rounded-(--r-md)` for panels.

### U3. Gradient scrims over the profile banner

- **Rank:** low
- **Where:** `src/components/ProfileView.tsx:75-76`
- **Rule:** Two linear gradients with `rgba` stops sit over the banner art. They are image treatment, as with the auth photo scrims in S7.
- **Fix:** None needed. Express the stops with a token colour via `color-mix` when S1 lands.

## Settings (`/settings`)

Read `src/app/settings/page.tsx`, `src/components/settings/Appearance.tsx` and `src/components/settings/ProfileSettings.tsx`. All three are clean on every grep: no mono, no raw colours, no gradient, no emoji, no generic copy. S1 (tokens), S2 (radius) and S6 (field styles) apply wherever shared strings are used.

### T1. Settings forms

- **Rank:** low
- **Where:** `src/app/settings/page.tsx:13`, `src/components/settings/Appearance.tsx`, `src/components/settings/ProfileSettings.tsx`
- **Rule:** Conforms to the checklist as read. The theme toggle and profile form use shared classes, so they inherit S6 and S2.
- **Fix:** None needed.

## Screenshots

Screenshots could not be captured: there is no browser in this environment. Nothing was run in a browser and no image files exist. TODO: capture each route at 1440 and 390 widths in dark and light themes, into `docs/ui-audit/` (create it then).

- TODO `/play`: `docs/ui-audit/play-1440-dark.png`, `docs/ui-audit/play-1440-light.png`, `docs/ui-audit/play-390-dark.png`, `docs/ui-audit/play-390-light.png`
- TODO `/match/[id]`: `docs/ui-audit/match-1440-dark.png`, `docs/ui-audit/match-1440-light.png`, `docs/ui-audit/match-390-dark.png`, `docs/ui-audit/match-390-light.png`
- TODO `/practice`: `docs/ui-audit/practice-1440-dark.png`, `docs/ui-audit/practice-1440-light.png`, `docs/ui-audit/practice-390-dark.png`, `docs/ui-audit/practice-390-light.png`
- TODO `/sprint`: `docs/ui-audit/sprint-1440-dark.png`, `docs/ui-audit/sprint-1440-light.png`, `docs/ui-audit/sprint-390-dark.png`, `docs/ui-audit/sprint-390-light.png`
- TODO `/sprint/history`: `docs/ui-audit/sprint-history-1440-dark.png`, `docs/ui-audit/sprint-history-1440-light.png`, `docs/ui-audit/sprint-history-390-dark.png`, `docs/ui-audit/sprint-history-390-light.png`
- TODO `/rankings`: `docs/ui-audit/rankings-1440-dark.png`, `docs/ui-audit/rankings-1440-light.png`, `docs/ui-audit/rankings-390-dark.png`, `docs/ui-audit/rankings-390-light.png`
- TODO `/u/[username]`: `docs/ui-audit/profile-1440-dark.png`, `docs/ui-audit/profile-1440-light.png`, `docs/ui-audit/profile-390-dark.png`, `docs/ui-audit/profile-390-light.png`
- TODO `/settings`: `docs/ui-audit/settings-1440-dark.png`, `docs/ui-audit/settings-1440-light.png`, `docs/ui-audit/settings-390-dark.png`, `docs/ui-audit/settings-390-light.png`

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
| L1  | high   | Lobby                     |
| L2  | medium | Lobby                     |
| L3  | low    | Lobby                     |
| D1  | high   | Duel                      |
| D2  | medium | Duel                      |
| D3  | low    | Duel                      |
| P1  | high   | Practice                  |
| P2  | low    | Practice                  |
| R1  | medium | Sprint                    |
| R2  | medium | Sprint results            |
| R3  | low    | Sprint                    |
| H1  | low    | Sprint history            |
| K1  | high   | Rankings                  |
| K2  | medium | Rankings                  |
| K3  | low    | Rankings                  |
| U1  | high   | Profile                   |
| U2  | medium | Profile                   |
| U3  | low    | Profile                   |
| T1  | low    | Settings                  |

## Coverage

- `/play`: section Lobby; findings L1, L2, L3.
- `/match/[id]`: section Duel; findings D1, D2, D3.
- `/practice`: section Practice; findings P1, P2.
- `/sprint`: section Sprint; findings R1, R2, R3.
- `/sprint/history`: section Sprint history; finding H1.
- `/rankings`: section Rankings; findings K1, K2, K3.
- `/u/[username]`: section Profile; findings U1, U2, U3.
- `/settings`: section Settings; finding T1.

Every page listed above is covered by its own section.
