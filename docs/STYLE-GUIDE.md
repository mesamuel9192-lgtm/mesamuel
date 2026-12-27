# SkiledJob style guide

These are the rules for the public website. The values are set once, in the "SkiledJob design system" block at the end of `site/styles.css`. When something looks different from the rules below, change that block, not one page.

## Colour

| Use | Colour | Token |
|---|---|---|
| The one action colour: buttons, links, highlights | Green `#2E6B3F` | `--brand` |
| Hover on green | Dark green `#22522F` | `--brand-dark` |
| Soft background for icons, tags and hover | Pale green `#E8F3EA` | `--brand-soft` |
| Text | `#1C231E` | `--ink` |
| Secondary text | `#596058` | `--soft` |
| Lines and card borders | `#E4E1D6` | `--line` |
| Page backgrounds | White, or warm off-white `#F7F6F1` | |

- Orange is not used for buttons. It appears only in the logo's star, and in the safety-tip box as a warning tint.
- The logo keeps its own colours: the name is navy `#14256B` ("Skiled") and blue `#2563EB` ("Job"). Do not use these colours for buttons.
- Text must have a contrast of at least 4.5:1 against its background. Never put grey text on a photo.

## Fonts

- **Outfit** for headings and the logo name.
- **Inter** for everything else.
- No other downloaded fonts. The only exception is the tagline under the logo, which uses the device's own Georgia italic, as in the brand artwork (nothing extra is downloaded).

## Headings

| Element | Size |
|---|---|
| Page headline (h1) | 40–68 px. Always the biggest text on the page. |
| Section heading (h2) | 26–34 px |
| Card title (h3) | 18–20 px |
| Line under a section heading | 17 px, secondary text colour |
| Body text | 16 px |

Use one h1 per page.

## Buttons

There is one button shape: a pill, 48 px tall, bold text.

| Kind | Look | When |
|---|---|---|
| Primary (`.btn.main`) | Green with white text | The main action of a section |
| Secondary (`.btn.line`) | White with a green outline | Any other action |
| On dark or green backgrounds | White with green text | Same role as primary |
| Small (`.btn.sm`) | 40 px tall | Inside cards only |

Give each section one primary button:

- "Find Jobs" for job seekers
- "Post a job" (or "Post a job — free") for employers

## Corners and spacing

- **Corners:**
  - buttons and chips: fully round
  - cards and boxes: 16 px (`--r-card`)
  - input fields: 12 px (`--r-field`)
- **Spacing:** multiples of 8 px: 8, 16, 24, 32, 48, 64 (`--sp-1` … `--sp-8`).
- **Sections:** 64 px top and bottom padding on desktop, 40–48 px on phones.

## Header

- White background.
- On the left: the road mark (`site/images/logo-road.webp`, 10 KB, transparent background; the original artwork is in `docs/brand/`), 48 px tall on desktop and 34 px on phones. Next to it is the name "SkiledJob" and, under the name, the tagline "Don’t fear the road you cannot see". On screens narrower than 481 px the tagline is hidden.
- On desktop: the links Find Jobs, Care Jobs, Safety and Sign in, then one green "Post a job" button.
- On phones (860 px wide or less): the same links behind the menu button.

## Images

- **Format:** WebP, saved at no more than twice the width at which they are shown.
- **Loading:** every image below the first screen has `loading="lazy"`, plus `width` and `height` attributes so the page does not jump while loading.
- **First screen:** no photos, so it loads fast.
- **Link preview image:** `site/images/og-skiledjob.jpg` (1200 × 630).

## Trust and honesty on job cards

- **"Checked listing"** appears only on jobs that an admin approved in Job moderation before they went live.
- **"Verified"** appears only for businesses whose verification was approved.
- **Every card shows:**
  - when the job was posted
  - where the listing comes from
- **Never show** a badge, a number or a button that the data does not support.

## Accessibility

- Every form field has a visible label.
- Keyboard focus shows a 3 px blue outline.
- Tap targets are at least 44 px tall.
- Movement stops for visitors who ask their device for reduced motion.
