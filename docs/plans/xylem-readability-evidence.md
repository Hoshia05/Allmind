# Xylem readability mock evidence

Baseline: 12ec7ef30c861db07f893657f709fe21719c5986. No real OBS or device checks.

- Red: phone Layout body text measured 14 px (expected >=16); shell selected item lacked aria-current.
- Green: `node --test tools/dev/test-xylem-readability.mjs` (2/2); `node --test tools/dev/test-scene-layout-editor.mjs` (53/53); `XYLEM_ISOLATED=1 node --test tools/dev/test-xylem-panel-race.mjs` (1/1).
- Captures are in the temporary clone's `captures/`, with baseline under `captures/before/`. Layout uses the existing contract harness; Draw and Poker use intercepted sample state. The latter two include embedded and CSS zoom 200% images. Layout screenshots use the panel harness, not the shell.
- Calculated solid color ratios: muted on panel 9.39:1; line on panel 3.36:1; focus on panel 13.70:1; poker gold and secondary text on #251b15 10.06:1 and 10.84:1. These do not cover every translucent or dimmed state.
- Still needed: real app mock poker regression suite, comprehensive contrast audit including translucent and dimmed states, Layout embedded capture, Text/Roulette spot checks, full touch/keyboard audit and device verification. Do not treat this candidate as ready for merge.
