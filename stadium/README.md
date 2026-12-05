# Live 3D Matchroom demo and stadium generator

`dist/heaveball-live.html` plays a live match from the Matchroom engine (`matchroom/src/match.js`, used as is) in a randomly generated small stadium, with the animation library's players and a TV-style camera director. `dist/stadium-generator.html` is the stadium generator on its own. Both open in Chrome straight from the file; the first load needs the internet for three.js and the fonts.

## Build

```bash
python3 stadium/build.py
```

Edit `src/`, `assets/` and `vendor/`, never `dist/` by hand, then rebuild and commit `dist/` with the change. The live page also picks up any change to `matchroom/src/match.js` and the club crests in `matchroom/assets/crests/`, so rebuild it after engine changes too.

## Files

| Path | What it is |
| --- | --- |
| `src/stadium.js` | The procedural stadium generator (ES module, three.js r170): layouts, stands, corners, terrain, scoreboards (some show the director's camera), lights, crowd, club branding |
| `src/runtime.js` | The live runtime: steps the engine 1.8 s ahead of the view, maps engine events to the 168 library motions, locomotion (with backpedal), referee signals, cameras and controls |
| `src/live-shell.html` | Page head, styles and controls of the live demo |
| `src/generator-shell.html` | The standalone generator page (the generator goes in at `/*GENERATOR*/`) |
| `assets/field.webp` | The field texture |
| `vendor/hb-motion-lib.js` | The animation library bundle (`window.HBLib`, 168 motions) from the animation handoff preview |
| `vendor/motion-keys.json` | The key frame of each motion (contact, catch, release, score), measured from the library |
| `vendor/player-model.glb` | The player model from the animation preview |

## Controls

Camera (Director, Broadcast, All-22, Skycam, Runway, Ring cam, Chase, Blimp, Free), speed (starts at 1×, up to 8×), Pause, New match, Random stadium, time of day, weather and Attendance (Abysmal 10%, Low 30%, Medium 60%, High 80%, Full 100%).
