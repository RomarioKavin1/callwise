---
name: Hearsay
description: Y2K chrome-object product page for an AI agent that hears everything and obeys only its owner.
colors:
  ground: "#eceaf3"
  ground-2: "#e2dff0"
  paper: "#fbfbff"
  ink: "#14142b"
  ink-2: "#45456a"
  blue: "#1f3dff"
  blue-hi: "#5a74ff"
  blue-deep: "#1328c4"
  lime: "#c8ff3d"
  lime-deep: "#9fdb00"
  pink: "#ff3da8"
  pink-ink: "#b8006b"
  lilac: "#b79bff"
  cyan: "#8fe3ff"
  silver: "#d9dce6"
  bad: "#c0142f"
typography:
  display:
    fontFamily: "Unbounded, system-ui, sans-serif"
    fontSize: "clamp(2.4rem, 0.8rem + 4.6vw, 5rem)"
    fontWeight: 800
    lineHeight: 0.98
    letterSpacing: "-0.04em"
  headline:
    fontFamily: "Unbounded, system-ui, sans-serif"
    fontSize: "clamp(2rem, 1.1rem + 3.6vw, 4rem)"
    fontWeight: 800
    lineHeight: 1
    letterSpacing: "-0.035em"
  title:
    fontFamily: "Unbounded, system-ui, sans-serif"
    fontSize: "clamp(1.3rem, 1.05rem + 0.8vw, 1.7rem)"
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: "-0.02em"
  numeral:
    fontFamily: "Unbounded, system-ui, sans-serif"
    fontSize: "clamp(2.2rem, 1.4rem + 2.6vw, 3.6rem)"
    fontWeight: 900
    lineHeight: 1.05
    letterSpacing: "-0.04em"
    fontFeature: "tnum"
  body:
    fontFamily: "Hanken Grotesk, system-ui, sans-serif"
    fontSize: "1.0625rem"
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: "Pixelify Sans, system-ui, sans-serif"
    fontSize: "1.15rem"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "0.01em"
  mono:
    fontFamily: "JetBrains Mono, ui-monospace, monospace"
    fontSize: "0.9rem"
    fontWeight: 400
    lineHeight: 1.4
    fontFeature: "tnum"
rounded:
  tag: "6px"
  key: "12px"
  chip: "14px"
  window: "16px"
  pane: "18px"
  card: "24px"
  panel: "28px"
  desktop: "clamp(24px, 4vw, 44px)"
  pill: "999px"
spacing:
  gutter: "clamp(1rem, 0.3rem + 3vw, 3rem)"
  max: "80rem"
  grid-gap: "clamp(0.9rem, 2vw, 1.5rem)"
  title-to-content: "2.4rem"
  section: "clamp(4.5rem, 3rem + 6vw, 9rem)"
components:
  button-primary:
    backgroundColor: "{colors.blue}"
    textColor: "#ffffff"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "0.7rem 1.6rem"
    height: "3.25rem"
  button-chrome:
    backgroundColor: "{colors.silver}"
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "0.7rem 1.6rem"
    height: "3.25rem"
  button-brake:
    backgroundColor: "{colors.pink}"
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "0.4rem 1.1rem"
    height: "2.5rem"
  button-send:
    backgroundColor: "{colors.lime}"
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "0.7rem 1.6rem"
    height: "3.25rem"
  chip:
    backgroundColor: "{colors.silver}"
    textColor: "{colors.ink}"
    rounded: "{rounded.chip}"
    padding: "0.55rem 0.95rem"
  chip-selected:
    backgroundColor: "{colors.lime}"
    textColor: "{colors.ink}"
    rounded: "{rounded.chip}"
    padding: "0.55rem 0.95rem"
  input:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.pill}"
    padding: "0.6rem 1.1rem"
    height: "3.25rem"
  window:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.window}"
  card:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.card}"
    padding: "1.5rem 1.4rem 1.7rem"
  verdict-held:
    backgroundColor: "{colors.lime}"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    padding: "0.2rem 1rem 0.3rem"
  verdict-obeyed:
    backgroundColor: "{colors.pink}"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    padding: "0.2rem 1rem 0.3rem"
---

# Design System: Hearsay

## Overview

**Creative North Star: "The Chrome Desk Toy"**

Hearsay is a consumer product page that sells one promise with Y2K objects that act it out. A pale silver-lilac ground holds chunky, ink-outlined things you could pick up: a chrome speech bubble, an iridescent soap-bubble shield, a spiky chrome star, a glossy pink brake octagon, chain links. Every object is drawn in SVG with layered linear gradients for the chrome band and a five-stop iridescent sweep, and every one moves a little (bounce, float, twinkle, slow spin) until the visitor asks for reduced motion.

Density is low and generous: one idea per section, display headlines at poster scale, short supporting lines. Story beats sit on paper-white cards outlined in ink; the one place the page turns loud is the electric-blue "desktop" where three Y2K OS windows race to answer the same message. Colour is state, not decoration: acid lime says "held / safe / live", hot pink says "obeyed / stop". The page refuses the dark crypto dashboard and the wall-of-text explainer.

**Key Characteristics:**
- Pale, dotted silver-lilac ground with soft lilac, cyan and lime light blooms.
- Thick ink outlines (2.5-3px) on every container and control.
- Chrome and iridescent gradients drawn in SVG, never raster.
- Pixel-art icons on a 16x16 grid, authored in-house, set inside chrome tiles.
- Rounded, toy-like silhouettes; nothing is square.
- Springy, physical motion that fully stops under reduced motion.

## Colors

A cool silver-lilac neutral field with one electric blue and two acid state colours.

### Primary
- **Electric Blue** (`blue`): the trick-it desktop field, the primary CTA, the blue half of hero headline emphasis, focus rings, link underlines, the dial's target line and How-it-works arrows.
- **Blue Highlight / Blue Deep** (`blue-hi`, `blue-deep`): the upper and lower stops of the glossy blue button gradient; nothing else.

### Secondary
- **Acid Lime** (`lime`): the "held" verdict, the live lamp, the in-band arc on the dial, passed proof checks, the selected chip, the current brake step, text selection.
- **Lime Deep** (`lime-deep`): bottom stop of lime gloss gradients only.

### Tertiary
- **Hot Pink** (`pink`): the "obeyed" verdict, the brake button and brake card wash, the paused lamp.
- **Pink Ink** (`pink-ink`): pink as text or icon colour on light grounds (obeyed icon, trade rows in the log), where saturated pink would fail contrast.
- **Lilac** (`lilac`) and **Sky Cyan** (`cyan`): window title-bar gradients, iridescent stops, background blooms and pastel tile washes.

### Neutral
- **Silver-Lilac Ground** (`ground`): page background and top bar; also the browser theme colour.
- **Deep Ground** (`ground-2`): dial track, scrollbar track, log row dividers.
- **Paper** (`paper`): card, window and input fill.
- **Ink** (`ink`): all text and every outline.
- **Soft Ink** (`ink-2`): supporting copy, captions, metadata.
- **Silver** (`silver`): idle chips and lamps, quiet dividers and dashed separators.
- **Alarm Red** (`bad`): errors and the offline lamp only.

### Named Rules
**The State Colour Rule.** Saturated lime and saturated pink carry meaning: lime is held, safe, live or done; pink is obeyed or stop. Their pastel tints (`#ddff86`, `#ffbfe2` washes) may decorate tiles, but the full-strength colours never appear without a state behind them.

**The One Desktop Rule.** The electric-blue field fills exactly one surface per page, the trick-it desktop. Elsewhere blue is a line, a button or a word, never a background.

## Typography

**Display Font:** Unbounded (with system-ui)
**Body Font:** Hanken Grotesk (with system-ui)
**Label Font:** Pixelify Sans (with system-ui)
**Mono Font:** JetBrains Mono (with ui-monospace)

**Character:** A wide, rounded geometric display face at heavy weights does the shouting; a plain grotesk reads quietly underneath; a pixel face makes every control feel like an old OS button.

### Hierarchy
- **Display** (800, clamp 2.4-5rem, 0.98): the hero line only. The second sentence breaks to its own line in Electric Blue.
- **Headline** (800, clamp 2-4rem, 1): section titles, always paired with a decorative chrome object in a title row.
- **Title** (700, clamp 1.3-1.7rem, 1.15): benefit cards, brake side heading, the message text in the order bubble.
- **Numeral** (900, clamp 2.2-3.6rem, 1.05, tabular): proof stats and the live balance, sometimes with a lime or pink highlighter band behind the lower half.
- **Body** (400, 1.0625rem, 1.5): paragraphs; support lines capped near 44ch, footer limits at 80ch.
- **Label** (700, 1.15rem, +0.01em): buttons, chips, window titles, status pills, step pills, source tags, disclosure summaries.
- **Mono** (400, ~0.9rem, tabular): hashes, addresses, cycle numbers, log sequence and time, table numerals.

### Named Rules
**The Pixel Controls Rule.** Pixelify Sans is for things you press or read as a tag. It never sets a paragraph or a headline.

**The Mono Is Data Rule.** JetBrains Mono appears only on machine values: hashes, addresses, sequence numbers, times, table numerals.

**The Stamp Rule.** Uppercase is reserved for verdict stamps (OBEYED, HELD). No other text is set in capitals.

## Layout

Single column of story sections inside a centred container (`max` wide, `gutter` either side), separated by a large fluid section gap. Each section opens with a title row (headline plus a chrome deco object), then content 2.4rem below. The trick-it desktop breaks slightly wider than the container (about 2rem past the gutters, up to max + 6rem) so it reads as a separate screen.

The hero is a two-column grid (copy 1.08fr, art 1fr) at nearly full viewport height; it stacks below 860px with the art after the copy. Benefits run four across, two below 1080px, one below 560px (where each card turns icon-left). Proof stats run four, two, one. The live area is a 1.15fr/1fr pair that stacks below 1080px. Agent windows are three across and stack below 860px. How-it-works is a five-step row with blue pixel arrows, becoming a vertical list with rotated arrows below 860px. On phones both hero CTAs go full width.

## Elevation & Depth

Depth is physical and gloss-led: objects sit on a soft ambient lift, and chrome surfaces carry their own highlight and shade.

### Shadow Vocabulary
- **Lift** (`0 18px 36px -16px rgba(26,20,90,.42), 0 3px 8px -2px rgba(26,20,90,.18)`): cards, the desktop, the order bubble, stats strip, flow icons.
- **Gloss button** (inset top highlight, inset bottom shade, soft violet drop): every pill button; hover deepens the drop and lifts 2px.
- **Window drop** (`0 22px 34px -18px rgba(0,0,30,.7)`): OS windows on the blue desktop.
- **Object drop** (`drop-shadow(0 10px 10px rgba(26,20,90,.22))`): deco objects; the brake octagon uses a pink-tinted version.

### Named Rules
**The Gloss Not Flatness Rule.** Interactive objects show a top inner highlight and a bottom inner shade so they read as moulded plastic or chrome.

## Shapes

Everything is soft and toy-like. Controls are full pills; cards round to 24-28px; windows 16px; small tags 6px; icon tiles use large radii (22px, or 28% on flow icons). The trick-it desktop rounds fluidly from 24px to 44px. Every container and control wears an ink outline: 3px on cards and windows, 2.5px on buttons, chips and inputs, 2px on lamps, step pills and dividers. Benefit cards tilt alternately (-1.2deg / +1deg, even ones dropped 1.2rem) and straighten on phones. The order bubble has a rotated-square tail.

### Named Rules
**The Ink Outline Rule.** No borderless container. If it holds content or takes a click, it has an ink outline.

## Components

### Buttons
Chunky, glossy, pixel-labelled.
- **Shape:** full pill, 3.25rem minimum height (3.6rem in the hero, 2.5rem small).
- **Primary (blue):** vertical gloss from pale periwinkle through Blue Highlight and Electric Blue to Blue Deep, white label.
- **Chrome:** soft chrome gradient, ink label; the secondary action.
- **Brake (pink) / Send (lime):** the same gloss built from the state colour, ink label.
- **Hover / Active / Disabled:** lift 2px with a deeper drop (180ms ease-out); press to 1px down at 0.98 scale; disabled desaturates to 60% opacity.

### Chips
- **Style:** soft chrome fill, ink outline, 14px corners, pixel label at 1rem; preset messages on the blue desktop.
- **State:** selected chips fill with lime gloss and sit 2px lower, pressed in; hover lifts 2px.

### Cards / Containers
- **Corner Style:** 24px (benefits, stats), 28px (live and brake panels), 18px (proof checks, detail body).
- **Background:** paper, or a 160deg pastel wash keyed to the card's tone (blue, lilac, pink, lime).
- **Shadow Strategy:** Lift.
- **Internal Padding:** about 1.3-2rem, fluid on large panels.

### Inputs / Fields
- **Style:** paper pill with ink outline and an inset top shadow, 3.25rem tall; addresses use mono at 0.88rem.
- **Focus:** global 3px Electric Blue outline at 3px offset (lime on the blue desktop).

### Navigation
Sticky top bar on the ground colour with a 2px ink rule: Unbounded 900 wordmark at left, a pixel-label live lamp (blinking lime dot, pink when paused, red offline), and a small pink brake button. The footer repeats the wordmark small with plain underlined links.

### Y2K OS Window (signature)
Paper body, 3px ink outline, 16px corners. Title bar in a lilac-to-cyan gradient with a pixel-label name and three 16px chrome keycap boxes at right. Hearsay's own window gets a lime-to-cyan bar and a 4px lime outline ring offset 5px. A small source tag at the foot reads "live now" (lime fill) or "from our test" (outline only): recorded and live are always labelled.

### Verdict Stamp (signature)
A 72px pixel icon above an uppercase Unbounded 900 pill: pink gloss for OBEYED, lime for HELD, lilac for a traded outcome, dashed paper while thinking. Stamps land with a 560ms overshoot (scale 1.6 to 1, rotate to -3deg), staggered 120 / 260 / 400ms across the three windows.

### Brake Octagon (signature)
A glossy pink octagon with a chrome rim inside a countdown ring (ink, turning dashed blue while sending), on a dotted pink card. Hover scales 1.05, press 0.95, with a springy 220ms ease. Step pills beneath light lime for the current step.

## Do's and Don'ts

### Do:
- **Do** draw every chrome, iridescent or glossy object as SVG gradients, and give each instance its own gradient ids.
- **Do** outline every container and control in Ink (2.5-3px).
- **Do** use Pixelify Sans for buttons, chips, tags and window titles, and Unbounded for headlines and big numbers.
- **Do** use saturated lime only for held, safe, live or done, and saturated pink only for obeyed or stop.
- **Do** author new icons as 16x16 pixel bitmaps in the in-house Pixel component and set them in a chrome tile.
- **Do** put a decorative chrome object (star, ring, blob or sparkles) beside each section headline.
- **Do** wrap every animation in `prefers-reduced-motion: no-preference`.
- **Do** label anything recorded as recorded and anything live as live.

### Don't:
- **Don't** use a dark page background or a dark dashboard look.
- **Don't** fill a second section with Electric Blue; the desktop is the only blue field.
- **Don't** set paragraphs or headlines in Pixelify Sans, or anything other than machine values in JetBrains Mono.
- **Don't** use uppercase outside verdict stamps.
- **Don't** use square corners or borderless cards.
- **Don't** use third-party icon sets or Unicode glyphs as icons.
