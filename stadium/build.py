#!/usr/bin/env python3
"""Build the live 3D Matchroom demo and the standalone stadium generator.

    python3 stadium/build.py

Writes stadium/dist/heaveball-live.html (a live match from matchroom/src/match.js in a generated stadium,
with the animation library's players) and stadium/dist/stadium-generator.html (the generator on its own).
Edit stadium/src/ and stadium/assets/, never stadium/dist/ by hand.

Inputs:
  stadium/src/live-shell.html       page head, styles and controls of the live demo
  stadium/src/generator-shell.html  the standalone generator page (generator inserted at /*GENERATOR*/)
  stadium/src/stadium.js            the procedural stadium generator (ES module)
  stadium/src/runtime.js            the live runtime: engine stepping, motions, cameras, UI
  stadium/assets/field.webp         the field texture
  stadium/vendor/hb-motion-lib.js   the animation library bundle (window.HBLib, 168 motions) from the handoff preview
  stadium/vendor/motion-keys.json   key frame per motion (contact, catch, release) measured from the library
  matchroom/src/match.js            the match engine, used as is
  matchroom/assets/crests/*.webp    club crests for centre field
  stadium/vendor/player-model.glb  the player model from the animation preview (merged into one skinned mesh at load)
"""
import base64, json, pathlib, re

ROOT = pathlib.Path(__file__).resolve().parent.parent
S = ROOT / 'stadium'

def generator_body():
    src = (S / 'src/stadium.js').read_text()
    body = re.sub(r'^export ', '', src.replace("import * as THREE from 'three';\n", ''), flags=re.M)
    end = '\n  return st;\n}\n'
    return body[:body.rindex(end) + len(end)], body

def main():
    gen_trim, gen = generator_body()
    engine = (ROOT / 'matchroom/src/match.js').read_text()
    lib = (S / 'vendor/hb-motion-lib.js').read_text()
    keys = (S / 'vendor/motion-keys.json').read_text().strip()
    runtime = (S / 'src/runtime.js').read_text().replace('/*MOTION_KEYS*/{}', keys)
    model = '<script id="model-data" type="application/octet-stream">' + base64.b64encode((S / 'vendor/player-model.glb').read_bytes()).decode() + '</script>'
    field = "const FIELD_IMG = 'data:image/webp;base64," + base64.b64encode((S / 'assets/field.webp').read_bytes()).decode() + "';"
    crests = {f.stem: 'data:image/webp;base64,' + base64.b64encode(f.read_bytes()).decode()
              for f in sorted((ROOT / 'matchroom/assets/crests').glob('*.webp'))}
    field += '\nconst CRESTS = ' + json.dumps(crests) + ';'
    for name, txt in [('engine', engine), ('lib', lib), ('gen', gen), ('runtime', runtime)]:
        assert '</script' not in txt.lower(), name
    shell = (S / 'src/live-shell.html').read_text()
    scripts = ('\n<!-- Match engine: matchroom/src/match.js, unmodified -->\n<script>\n' + engine + '\n</script>\n'
               '<!-- Player animation library and model: heaveball-animation-preview-handoff.zip (168 motions) -->\n<script>' + lib + '</script>\n'
               + model + '\n'
               '<script type="module">\n'
               "import * as THREE from 'three';\nimport { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';\nimport { OrbitControls } from 'three/addons/controls/OrbitControls.js';\n"
               + gen + '\n' + field + '\n' + runtime + '\n</script>')
    marker = '\n<!--BUILD: scripts are inserted here by stadium/build.py-->'
    live = shell.replace(marker, scripts)
    out = S / 'dist'; out.mkdir(exist_ok=True)
    (out / 'heaveball-live.html').write_text(live)
    g = (S / 'src/generator-shell.html').read_text().replace('/*GENERATOR*/', gen_trim)
    (out / 'stadium-generator.html').write_text(g)
    print('built', out / 'heaveball-live.html', len(live), '|', out / 'stadium-generator.html', len(g))

if __name__ == '__main__':
    main()
