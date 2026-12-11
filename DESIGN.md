# TruckeeVibes design rules (DESIGN.md)

**Revision**: 3 (brand refresh build S1, 2026-12-02) · **Tokens**: `src/styles/tokens.json` version 2 (sha in `tokens.test.ts`) · **Status**: approved look; the UI still runs revision 1 until the redesign ships through Plan → Spec.

This file is the rulebook for how truckeevibes.com looks. It does not change any UI by itself.

## Where the truth lives
| Layer | Source | What it holds |
|---|---|---|
| 1. Tokens (code truth) | `src/styles/tokens.json` → `node scripts/build-tokens.mjs` → `src/styles/tokens.css` | Every color (both themes), type style, space, radius, shadow. `tokens.test.ts` checks contrast, derivations and the file's sha256. |
| 2. Rules | this `DESIGN.md` | How tokens are used, component specs, do and don't. |
| 3. Visual reference | the published Brand Kit page (source in the owner's vault: `10 - Projects/P-TruckeeVibes/Assets/brand-kit-v2/brand-kit.html`, generated from `tokens.json`) | What each token and component looks like, in both themes. |
| 4. Story and voice | owner's vault: `10 - Projects/P-TruckeeVibes/Plans/Plan_Brand_TruckeeVibes.md` | Audience, promise, voice, imagery rules. |

When they disagree, the lower number wins: fix the others to match `tokens.json`. The October 2026 Design System artifact is superseded by this revision.

## How a token changes
1. The owner approves the change (a picked mockup, or plain words).
2. Edit `tokens.json` only; run `node scripts/build-tokens.mjs`; update `DS_TOKENS_SHA256` in `src/styles/tokens.test.ts`; add contrast or derivation tests for the new pairs.
3. Regenerate the Brand Kit page and bump the revision and changelog here.

## The approved look (revision 2)
The live layout (header, dated eyebrow, hero and proof, list index, finder, rail, day-grouped rows, footer) with:
- **A's search bar**: squared 4 px search field and When buttons, no card around the finder, a hairline below it.
- **B's menu and list index**: a header with a hairline and a Menu button; the lists as a ruled "Pick a list" grid with big condensed tabular counts and 2.2 px icons; selected = `wash` fill + 3 px `river` underline.
- **D's color on dates and icons only**: a date chip on each day head, and each list's icon in its own ink (on its tint on desktop rows).
- **Phone finder**: full-width search, then When and Filters. When opens the date and quick-filter bands.

## Color
Daylight is the default and the brand's face; After dark follows `prefers-color-scheme`. All values below are generated into `tokens.css`.

| Token | Daylight | After dark | Use |
|---|---|---|---|
| `ground` | `#f3f2ee` | `#0e1a2b` | Page background. Daylight is Donner Summit granite (a warm pale gray, not cream); After dark is the TruckeeLights night navy, so the two sister sites read as one family at night. |
| `surface` | `#ffffff` | `#172740` | Cards, event rows, sheets and the filter rail. Snow in Daylight. |
| `surface-raised` | `#e4e2db` | `#1f3250` | Date chips, unselected pills, the venue block inside a sheet. Sits on surface or ground. |
| `line` | `#c9c6bc` | `#33496a` | Decorative hairlines only: card edges, group dividers. Carries no meaning, so it is below 3:1 on purpose. |
| `line-strong` | `#7e7a6f` | `#6b82a3` | Borders that mean something: unselected pill and chip outlines, the ghost button, the toggle track. 3.3:1 or better on ground, surface and surface-raised in both themes. |
| `ink` | `#182420` | `#f4f2ec` | All body text, titles and the wordmark on ground, surface and surface-raised (12:1 or better in both themes). Pine-black in Daylight. |
| `ink-muted` | `#4f5a55` | `#afbdcf` | Meta lines (time, town), eyebrows, the land acknowledgement, the Pacific-time note. On ground, surface and surface-raised: 5.5:1 or better in both themes. |
| `river` | `#176b86` | `#7cc4e0` | The working accent: links, selected When pills and filter chips, the primary button fill, the focus ring. Truckee River and Donner Lake blue. As text on ground and surface: 5.4:1 Daylight, 7.7:1 After dark; on surface-raised 4.65:1 Daylight. |
| `on-river` | `#ffffff` | `#0e1a2b` | Text and icons on a river fill (selected pill, primary button). 6:1 Daylight, 9:1 After dark. |
| `alpenglow` | `#ec6a3c` | `#ff8c66` | The one loud color: the Vibes half of the wordmark, the Share button, the Our-pick mark and the share-card stripe. Use it as a fill with on-alpenglow text, never alone as a small meaning-carrying mark in Daylight (2.8:1 on ground). |
| `on-alpenglow` | `#182420` | `#0e1a2b` | Text on an alpenglow fill. 5.1:1 Daylight, 7.7:1 After dark. |
| `alpenglow-ink` | `#b5401a` | `#ff9a78` | Alpenglow as text: the Vibes half of the wordmark, an Our-pick label. On ground and surface only (5.05:1 and 5.7:1 Daylight; 7.2:1 or better After dark); on surface-raised it is 4.36:1 in Daylight, so use ink there. |
| `pine` | `#2f6a4b` | `#7fd6a0` | The Free tag text and outline, success notices. On ground and surface 5.7:1 Daylight, 8.6:1 After dark. Pine and alpenglow differ in lightness as well as hue, so they stay distinct for color-blind readers; the tag always carries the word too. |
| `aspen` | `#c9951a` | `#f2c14e` | Our-pick fill and the featured-row edge. Aspen gold in fall; After dark it is the TruckeeLights gold. Always with on-aspen text; never as text itself in Daylight. |
| `on-aspen` | `#182420` | `#0e1a2b` | Text on an aspen fill. 5.9:1 Daylight, 10:1 After dark. |
| `danger` | `#a8321f` | `#ff8a80` | Cancelled events and error text on ground and surface. Carries the word Cancelled or the error message, never color alone. |
| `scrim` | `#18242099` | `#04091199` | Behind a bottom sheet on phones. |
| `wash` | `#e6eef1` | `#223953` | Hover and selected fill for list chips, When buttons and the Menu button (B menu, Brand Kit v2). A tint of river, never its own hue: color-mix(in oklab, river 11%, surface) in Daylight, river 13% into surface After dark. Selected always adds the river outline or 3 px underline, so the fill never carries meaning alone. Derived: Daylight `color-mix(in oklab, river 11%, surface)`, After dark `color-mix(in oklab, river 13%, surface)`. |
| `band-lists` | `#dbe6eb` | `#21384b` | Phone header B, When open: the band behind the Pick a list row, with its label in river (4.74:1 Daylight, 6.25:1 After dark). Chips stay surface; their line-strong outline is 3.37:1 / 3.09:1 on the band. Owner 2026-12-01: shading stays within the palette, so it is river mixed into surface (Daylight) or ground (After dark). Derived: Daylight `color-mix(in oklab, river 16%, surface)`, After dark `color-mix(in oklab, river 20%, ground)`. |
| `band-dates` | `#e4e2db` | `#2d3236` | Phone header B, When open: the band behind the When date buttons, label in ink-muted (5.54:1 / 6.79:1). Daylight it is surface-raised itself (the date-chip sand); After dark it is aspen mixed into ground, so the three bands stay apart at night. line-strong on it 3.31:1 / 3.30:1. Derived: Daylight `surface-raised`, After dark `color-mix(in oklab, aspen 16%, ground)`. |
| `band-filters` | `#dde6e0` | `#213b42` | Phone header B, When open: the band behind Quick filters (Free, Kids, towns), label in pine (5.01:1 / 6.80:1). Pine mixed into surface (Daylight) or ground (After dark). line-strong on it 3.36:1 / 3.02:1. Derived: Daylight `color-mix(in oklab, pine 16%, surface)`, After dark `color-mix(in oklab, pine 20%, ground)`. |
| `lupine` | `#5e4b7a` | `#c9b3ec` | List color for Art (D accent, owner-approved combo 2026-11-30): the Art icon in the list index and on event rows. Icon color only, on surface or tint-art (5.96:1 Daylight, 7.18:1 After dark). |
| `lake` | `#3f6e8a` | `#a6c8e2` | List color for Family friendly (D accent): its icon, on surface or tint-family (4.36:1 / 7.19:1). |
| `cocoa` | `#7a4a2a` | `#e6b993` | List color for Food & drink (D accent): its icon, on surface or tint-food (5.78:1 / 7.47:1). |
| `aspen-ink` | `#8a6410` | `#f2c14e` | List color for Kids (D accent): aspen dark enough to draw with. Icon color only, on surface or tint-kids (4.41:1 / 7.55:1). After dark it equals aspen. |
| `tint-art` | `#e8e1f0` | `#2e2a4c` | Desktop row icon tile behind the Art icon (lupine on it). Decorative fill; the icon carries the meaning, and the row title always names the event. |
| `tint-music` | `#dce9ef` | `#173a52` | Row icon tile behind the Music icon (river on it, 4.86:1 / 6.14:1). |
| `tint-21` | `#f8ded3` | `#40272a` | Row icon tile behind the 21+ icon (alpenglow-ink on it, 4.41:1 / 6.58:1). |
| `tint-kids` | `#f4e8cb` | `#3a3220` | Row icon tile behind the Kids icon (aspen-ink on it, 4.41:1 / 7.55:1). |
| `tint-family` | `#dde6ec` | `#1f3450` | Row icon tile behind the Family friendly icon (lake on it, 4.36:1 / 7.19:1). |
| `tint-outdoors` | `#dceadf` | `#1b3a33` | Row icon tile behind the Outdoors icon (pine on it, 5.14:1 / 7.08:1). |
| `tint-food` | `#efe1d6` | `#3a2c27` | Row icon tile behind the Food & drink icon (cocoa on it, 5.78:1 / 7.47:1). |

### Color rules
- **No new hex.** A new shade is a palette token or `color-mix(in oklab, <token> N%, <token>)`, registered in `tokens.json` with a `derivation` (the test recomputes it). Owner rule, 2026-12-01: shading stays within the palette.
- **Alpenglow is rationed**: the Vibes half of the wordmark (`alpenglow-ink`), Today's date chip, the Share button, the hero rule, the share-card stripe. Nothing else.
- **River is the working accent**: links, the selected control, the primary button, the focus ring (3 px, 2 px offset).
- **List colors** (`lupine`, `river`, `alpenglow-ink`, `aspen-ink`, `lake`, `pine`, `cocoa`, and their `tint-*`) appear only on list icons, desktop row icon tiles and nothing else. A tag always carries its word; color never carries meaning alone.
- **AA gates** (tested): every text pair ≥ 4.5:1 in both themes; meaning-carrying borders ≥ 3:1 (`line-strong` on ground, surface, surface-raised and every band); list icons ≥ 4.3:1 on their tint and ≥ 4.5:1 on surface and ground. `line` is decorative and below 3:1 on purpose.

| List | Icon ink | Desktop tile |
|---|---|---|
| All | `river` | `wash` |
| Art | `lupine` | `tint-art` |
| Music | `river` | `tint-music` |
| 21+ | `alpenglow-ink` | `tint-21` |
| Kids | `aspen-ink` | `tint-kids` |
| Family friendly | `lake` | `tint-family` |
| Outdoors | `pine` | `tint-outdoors` |
| Food & drink | `cocoa` | `tint-food` |
| Other / no list | `ink` | `surface-raised` |

## Type
Display **Bricolage Grotesque** (OFL; opsz 12–96, wdth 75–100, wght 200–800) for the wordmark, hero, titles, day heads and big counts. Text **Atkinson Hyperlegible Next** (OFL) for everything else. Both self-hosted (see Learnings: never fetch Google css2 at build). Counts and times always use `font-variant-numeric: tabular-nums`.

| Style | Size / line | Weight | Notes |
|---|---|---|---|
| wordmark | 24 phone, 26 desktop header (40 large) | 800 | width 90, −0.02em |
| hero | 36/38 phone, 44/46 desktop | 800 | −0.02em, `text-wrap: balance` |
| h1 / h2 | 32/36 · 24/28 | 800 · 700 | display |
| date day | 22/22 desktop, 18/18 phone | 800 | display, tabular |
| day head | 18 phone, 20/24 desktop | 700 | display, 2 px `ink` rule below |
| list count | 20 phone, 25 desktop | 600 | display, wdth 75, opsz 24, tabular, `ink-muted` (river when selected) |
| body | 16/24 | 400 | measure about 65 ch |
| row title | 16/20 | 700 | wraps, never truncates |
| meta | 13.5/18 | 400 | `ink-muted`, tabular |
| control | 15/20 | 700 | buttons, chips, links in nav |
| eyebrow | 13/16 | 700 | caps, 0.12em, `ink-muted` |
| band label | 12/16 | 700 | caps, 0.12em, the band's label color |
| tag | 11.5/17 | 700 | caps, 0.04em |

## Space, radius, shadow, motion
- Space: `space-1` 4 … `space-12` 48 (multiples of 4); `space-row` 6 px between event rows in a day group. Tight inside groups, generous between sections. Page max 1120 px, 16 px gutter. Breakpoints 760 (desktop type, finder row, row time column) and 1024 (rail).
- Radius: `radius-sm` 4 for the search field, When buttons, quick-filter chips, phone list chips and tags; `radius-chip-sm` 8 for the phone date chip; `radius-md` 10 for rows, date chips, notices; `radius-lg` 16 for the rail and cards; `radius-pill` for buttons and the Menu button; `radius-sheet` for sheets.
- Shadow: rows and cards use a line, never a shadow. `shadow-sheet` for sheets, `shadow-float` for the one floating phone control.
- Motion: 180 ms `cubic-bezier(0,0,.2,1)`; row hover 120 ms; the menu and sheets slide; nothing loops; `prefers-reduced-motion` removes every transition.

## Components
| Component | Spec |
|---|---|
| Lock-up | Ridge badge (white disc, ink ring, river ridge, alpenglow sun) + wordmark; 30 px badge phone, 34 px desktop; 10 px gap; min 44 px tall link. Badge alone for favicon (≥ 16 px). |
| Header | `ground` background, 1 px `line-strong` bottom. Desktop 88 px tall with text links (Sources, About; 15/700, underline 2 px on hover). Phone 70 px with a Menu button (pill, 1 px `line-strong`, menu mark); its panel is `surface` with a `line-strong` edge. |
| List index (desktop and phone ≥ 760) | "Pick a list" (15/700). Ruled grid: 4 columns desktop (64 px rows); below 760 the phone header B swipe row replaces it, `line-strong` rules, no card. Icon 23/19 px in the list ink; count right-aligned. Hover `wash`; pressed `surface-raised`; selected `wash` + inset 3 px `river` underline + river text and count. |
| Search bar | 44 px, `surface`, 1.5 px `line-strong`, `radius-sm`, 20 px search icon, text 16 px (iOS Safari zooms on focus below 16 px; the hidden Pick-a-date input is 16 px for the same reason), placeholder "Search 210 events" (live count) in `ink-muted`. The X button inside a filled field clears the search, with a 44 px tap target and accessible name "Clear search". Hover river outline; focus ring river. No card around the finder; 1 px `line` below it. |
| When buttons | Today (count), Tonight, This weekend / Weekend (count), Next 7 days (count), Pick a date. 44 px, `radius-sm`, `surface`, 1.5 px `line-strong`; count 400 tabular `ink-muted`. Pressed: `river` fill, `on-river` text. Desktop one row; phone wraps. |
| Quick filters (phone) | Free, Kids, then towns with counts; same chip as When; a sideways row. Desktop uses the Free / Kids OK switches and the rail. |
| Finder actions below 1024 px | On phone, the full-width search sits above the When and Filters buttons. On tablet, Filters sits beside the Free only and Kids OK switches. Filters opens the Area, Kind and Options sheet directly. All action buttons are at least 44 px tall. |
| Active filters | Removable labels below the finder for Free only, Kids OK, area and kind selections. On desktop, date shortcuts show the active state on their own buttons. Tomorrow and picked dates retain removable labels. On phone, every selected date stays visible below the finder when When is closed. Each label is a 44 px minimum tap target with a `river` outline and text, `wash` fill, `radius-sm`, and an X icon. |
| Filter rail and phone sheet | Area, Kind and Options open independently, with the active selections in each heading. Open Area first, or Kind on an area page. Counts reflect the current route and the other groups’ filters. Order options by descending count with source order for ties and hide known zeros. A selected zero-count option gets a Remove action. The rail uses a thin divider and the sheet shows the result count in its action button. |
| Phone header B, When open | When toggle: `wash` fill, `river` outline and text, chevron up. Three full-bleed bands, 8/16/12 px padding, each with a 12 px caps label: **Pick a list** on `band-lists` (label `river`), **When** on `band-dates` (label `ink-muted`), **Quick filters** on `band-filters` (label `pine`). Chips stay `surface`. |
| Hero head | Fixed height (Amendment H1, PR #142): the head cell (title + proof or lede) is as tall as the tallest list head at each width, the other lists' heads sit as hidden `aria-hidden` copies in the same grid cell, so switching lists never moves the tiles or the list below. Shorter heads leave blank space under their text; no line clamp, no fixed pixel height. |
| Date chip | 48 px (40 phone), `radius-md` (8 phone). Month 11 px caps `river`; day 22 px display 800, tabular. Today: `alpenglow` fill, `on-alpenglow` month and day. Other days: `surface-raised`. |
| Day group head | Date chip + "Today · Mon Nov 30" (day head) + count in `ink-muted`; 2 px `ink` rule below. |
| Event row | `surface`, 1 px `line`, `radius-md`, 56 px min, 6 px apart; hover `line-strong` edge (120 ms). Desktop: 96 px tabular time column that never wraps mid-range, title + meta (venue · town), the event's own glyph on its tint at right (36 px circle), in the ink of its first list in the order Kids, 21+, Art, Music, Outdoors, Food & drink, Family friendly (`ROW_TONE_ORDER`); when one list is picked and the event matches it, that list's ink; an event in none of them gets the neutral Other tile. Phone: time · town line above the title, venue below, chevron at right. Tags (Free in `pine`, 21+, Cancelled in `danger`) always as words. Organizer-listed prices appear inline in the metadata. |
| Buttons | Primary: `river` fill, `on-river`, pill, one per view. Ghost: `line-strong` outline ("Show the rest (179 more)"). Share: `alpenglow` fill with `on-alpenglow`, the only alpenglow button. All 44 px min. |
| Empty state | A sentence in voice on `surface` with a `line` edge: "Nothing on these days matches. Try another list or clear the search." |
| Loading | Row-shaped skeletons (`surface-raised` → `surface` shimmer); static under reduced motion. |
| Footer | 1 px `line` top; lock-up; Sources, About, Add your calendar, Our bot; ElevityX credit; sister sites line; the land acknowledgement. |
| Share card | 1200 × 630, always Daylight: `ground`, 24 px alpenglow stripe on top, 2× date chip, title 56 px Bricolage, when-and-town 28 px, wordmark bottom-left, truckeevibes.com bottom-right, 64 px safe margin. Title `{Event} · {Thu Dec 3} · {Town} \| TruckeeVibes`. |

## Icons
List icons: 24 px box, 2.2 px stroke, round caps and joins, `currentColor` in the list ink (All, Art, Music, 21+, Kids, Family friendly, Outdoors, Food & drink). Interface icons (search, calendar, chevron, menu): 2 px, `ink` or `ink-muted`.

## Voice on screen
Neighborly, plain-spoken, lively. Sentence case, facts first, under 20 words, no superlatives, no emoji. Labels: "Pick a list", "Where", "What kind", "Today · Mon Nov 30", "3 things". Proof with live numbers: "210 events through Mar 8."

## Do and don't
- Do keep taps ≥ 44 × 44 and no sideways page scroll at 390 and 360 px.
- Do keep hairlines and rules; cards only for rows, the rail and sheets.
- Don't add gradients, glows, or a colored left border on a card.
- Don't truncate titles.
- Don't use stock or AI imagery or landmarks drawn from memory; photos come from the shot list with permission.

## Changelog
| Date | Rev | Change |
|---|---|---|
| 2026-12-02 | 3 | Owner-approved ("iPhone ok, brand ok"): desktop row icons use the event's own glyph, colored by its first list in the order Kids, 21+, Art, Music, Outdoors, Food & drink, Family friendly; phone "When n" hint shows the active filter count (search excluded) when the panel is closed; hero head fixed height (Amendment H1, PR #142). List index row: "2 columns below 760" replaced by the phone swipe row. Approved sizes moved into tokens.json: row-title 16/20, date-day 22/800 (display), date-day-sm 18, list-count 25 / list-count-sm 20, group-head-sm 18/22, band-label 12/16, space-row 6 px, radius-chip-sm 8. New sha. Event-sheet numeral 42 → 44 px. |
| 2026-12-01 | 2 | Brand Kit v2. Approved combo + phone header B. New tokens: `wash`, `band-lists`, `band-dates`, `band-filters` (palette mixes), `lupine`, `lake`, `cocoa`, `aspen-ink`, seven `tint-*`. D's calendar sand mapped to `surface-raised`. No UI change in this revision. |
| 2026-10-17 | 1 | Baseline: Daylight / After dark palette, Bricolage + Atkinson, logo B (ridge badge). |
