# Dhaka Traffic Chaos

[![CI](https://github.com/Azan-Ahmed/dhaka-traffic-chaos/actions/workflows/ci.yml/badge.svg)](https://github.com/Azan-Ahmed/dhaka-traffic-chaos/actions/workflows/ci.yml)

![Dhaka Traffic Chaos mid-drive, threading past rickshaws, a CNG and a car](docs/screenshot.png)

A small canvas driving game about surviving rush hour in Dhaka. Three lanes, no rules anyone follows: rickshaws drift and cut in, CNGs stop whenever they feel like it, and buses own whichever lane they are in. Thread past them as closely as you dare — near misses build a combo multiplier, and your horn is genuinely useful for once.

**Live demo:** https://azan-ahmed.github.io/dhaka-traffic-chaos/

## Features

- **Four kinds of traffic, each with its own behaviour**
  - *Rickshaws* — slow, drift between lanes, cut in front of you. Honk and they shuffle aside.
  - *CNGs* — cruise along, then stop dead at random (watch the brake light) before pulling away.
  - *Buses* — wide and long; they block a whole lane.
  - *Cars* — the only predictable thing on the road.
- **Near-miss combos** — shave past traffic to build a score multiplier (up to ×5), with floating score text and a combo timer bar.
- **A working horn** — Space or the on-screen button, with a cooldown. Nearby rickshaws ahead of you move out of the way.
- **HUD** — score, combo multiplier, distance and speed.
- **Rising difficulty** — traffic gets denser and rickshaws get bolder the longer you survive.
- **Game over screen** — final score, best score (saved in `localStorage`), distance and near-miss count.
- **Pause** with `P`, `Esc` or the on-screen button; the game also auto-pauses when the tab loses focus.
- **Sound** — horn, near-miss chime and crash generated with the WebAudio API (no audio files). Mutable with the ♪ button or `M`.
- **No images, no libraries, no build step** — every vehicle is drawn with canvas shapes, so the game works fully offline.

## Controls

| Action | Keyboard | Touch |
| --- | --- | --- |
| Steer | `←` `→` or `A` `D` | On-screen buttons or swipe on the road |
| Speed up / slow down | `↑` `↓` or `W` `S` | Swipe up / down on the road |
| Honk | `Space` | Honk button or tap the road |
| Pause / resume | `P` or `Esc` | Pause button |
| Mute | `M` | ♪ button |
| Start / restart | `Space` or `Enter` | Start / Drive again button |

## How to run

Open `index.html` in any modern browser — that's it. No server or install needed.

To host it on GitHub Pages: push this folder to a repository, then in the repo go to **Settings → Pages** and publish from the `main` branch (root folder).

## Tech

- Plain HTML, CSS and JavaScript — no dependencies or CDNs.
- `<canvas>` 2D rendering; all artwork is drawn in code.
- WebAudio oscillators for sound effects.
- `localStorage` for the best score and mute preference.
- Game logic is separated from the DOM code and exported for Node, so it can be unit-tested headlessly.

## Author

Tafsirul Ahmed Azan
