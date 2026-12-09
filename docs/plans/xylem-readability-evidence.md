# Xylem readability mock evidence

Baseline: 12ec7ef30c861db07f893657f709fe21719c5986. No real OBS or device checks.

- Test-first red: phone Layout body text was 14 px and shell selection lacked aria-current; both are green.
- Additional red: dimmed muted text measured 3.20:1; increased opacity now yields 5.93:1 over the page background. Green felt translucent badge/live estimates were 3.76:1 and 3.69:1; darkened backgrounds now yield 12.16:1 and 12.30:1 under the tested bright-background composite.
- Green: Layout contract suite 55/55, isolated shell race 1/1, readability suite 5/5, full Poker mock browser suite 4/4. Poker suite was rerun after the badge change. The mock was stopped afterward.
- Contrast composite estimates for badge/live respectively: burgundy 12.37/12.88, midnight 12.38/12.67, charcoal 12.32/12.67, green 12.16/12.30. They use the bright end of the felt/section gradient and the actual CSS RGBA background values; these representative calculations are not an exhaustive audit of all pixels and states.
- Captures: temporary clone `captures/`, with baseline under `captures/before/`. Draw and Poker include embedded and CSS zoom 200% images; Layout has a real iframe shell capture `layout-embedded.png` against the isolated contract fixture. Text and Roulette are captured at 320 px.
- Keyboard/coarse pointer: isolated Chromium tests cover shell navigation and focus preservation; Layout keyboard selection, numeric edit and touch selection; Text keyboard send; Roulette touch navigation and skip; Draw and Poker focus visibility, 44 px targets and touch actions. This is a representative walkthrough, not a substitute for actual iPad/Safari or phone testing.
- Pending: off-air OBS and physical iPad/phone checks in the vault checklist.

## Cross-family review fixes

- Test-first red reproduced: opened pack menu outside the 320 px viewport, lost summary focus on changed poll; Layout names did not wrap and repeated row actions lost focus; Draw winners followed OBS setup; a Poker voting event removed focus; Roulette tables had no confined scroll region. Targeted isolated tests pass after fixes.
- Shell fixture now uses 12 real navigation entries, a changed pack poll and hash selection. Draw receives a changed winner state; Poker receives a changed vote event and six No-Limit action choices. The narrow embedded Poker frame is 320 px. Layout tests exercise repeated row and inspector keyboard actions. Roulette editing tables scroll within their own container.
- 200% reflow evidence uses a reduced 640 CSS px viewport, rather than `body.style.zoom`. Current screenshots remain in the clone's `captures/`; historical baseline captures remain in `captures/before/`. To reproduce baseline captures use `XYLEM_BASELINE_DIR` pointing to a separately prepared baseline public directory; tests do not execute Git.
- The fixed-port full Poker suite passed 4/4 on the previous candidate; it was not rerun for these latest changes because the image team owns the ports. The isolated live-panel checks cover the changed Poker rendering and vote update; real OBS and physical device checks remain pending.
