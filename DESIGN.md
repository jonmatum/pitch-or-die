---
name: Pitch or Die
description: Retro arcade game-show interface for a real-time voice negotiation game.
colors:
  background: "#0B1020"
  surface: "#232F3E"
  primary: "#FF9900"
  success: "#39FF88"
  warning: "#FFD400"
  destructive: "#FF3B4E"
  info: "#35C8FF"
  text: "#F5F1E6"
  text-muted: "#9AA4B5"
typography:
  display:
    fontFamily: "'Press Start 2P', monospace"
  body:
    fontFamily: "'VT323', monospace"
    fontSize: 22px
rounded:
  none: 0px
spacing:
  unit: 8px
---

# Design

Pitch or Die looks like a 1980s arcade cabinet hosting a game show. The goal is readability from across a room, a clear game state at all times, and a style that can be built in minutes with plain HTML and CSS.

## Source of the palette

The deep navy and orange are an assumption based on the common AWS color pairing. They are not taken from official re:Invent 2026 brand guidelines, which were not found. Replace the tokens above if official guidance is adopted.

## Principles

- One screen, no menus. Everything the player and audience need is visible at once.
- Pixel look: square corners, thick 4px borders, hard drop shadows, no gradients or blur.
- Large type. Timer and offer are the biggest elements.
- Motion carries state: numbers count, the meter fills in steps, the screen flashes on a crisis.

## Color tokens

| Token | Use |
| --- | --- |
| background | Page background, with a faint CRT scanline overlay |
| surface | Panels and buttons |
| primary | Title, borders, call-to-action |
| success | Rising offer, deal closed, hot interest |
| warning | Timer under 20 seconds, medium interest |
| destructive | Crisis banner, timer under 10 seconds, no deal |
| info | Investor captions and avatar glow |
| text, text-muted | Primary and secondary text |

All text and background pairs must meet WCAG AA contrast (4.5:1 for body text). Do not rely on color alone: pair color with labels or icons.

## Typography

- Display (Press Start 2P): title, timer, offer, banners. Use sparingly and large.
- Body (VT323): captions and labels, minimum 22px.
- Fonts are loaded from Google Fonts with a monospace fallback.

## Layout

```
+--------------------------------------------------+
| PITCH OR DIE                           [ LIVE ]  |
+--------------------------------------------------+
| YOUR STARTUP:  UBER FOR GHOSTS                   |
| Transportation for the afterlife                 |
+---------------+----------------+-----------------+
| TIME          | OFFER          | INTEREST        |
| 00:24         | $350,000       | [#####-----]    |
+---------------+----------------+-----------------+
| (investor avatar)  "How do you charge a ghost?"  |
+--------------------------------------------------+
| [ NEW STARTUP ]              [ TRIGGER CRISIS ]  |
+--------------------------------------------------+
```

## Components

- Panel: surface background, 4px primary border, 4px hard shadow.
- Timer: display font, success then warning then destructive as time drops, blinks in the last 5 seconds.
- Offer: counts toward the new value in steps of 8 frames; flashes success on increase and destructive on decrease.
- Interest meter: 10 blocks, filled in steps. Cold blocks use info, warm use warning, hot use success.
- Investor avatar: a pixel-art face drawn with CSS or a small sprite. States: idle, talking (mouth animates while audio plays), impressed, angry (shakes).
- Captions: investor transcript in a speech box with a typewriter reveal.
- Crisis banner: full-width destructive bar reading "BREAKING NEWS - MARKET CRISIS" with the event text, slides in, screen flashes twice.
- Buttons: surface with primary border; pressed state moves 4px down and removes the shadow. Crisis button is destructive.

## Sound

Short 8-bit effects generated in the browser with the Web Audio API, so no files or licenses are needed.

| Event | Sound |
| --- | --- |
| Round start | Rising coin chime |
| Last 10 seconds | Tick each second |
| Offer increases | Coin sound |
| Crisis | Siren sweep |
| Deal | Victory jingle |
| No deal | Low buzzer |

Effects stay quieter than the investor voice. A mute toggle is required.

## End screens

- Deal: "DEAL!" in success, final amount, pixel confetti.
- No deal: "GAME OVER" in destructive with a "Press start to try again" prompt.

## Accessibility

- Respect `prefers-reduced-motion`: disable shake, flash and scanlines.
- Live captions mirror everything the investor says.
- Crisis button is keyboard reachable and has a visible focus ring.
