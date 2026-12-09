# Xylem readability mock evidence

Baseline: 12ec7ef30c861db07f893657f709fe21719c5986. No real OBS or device checks.

- Test-first red: phone Layout body text was 14 px and shell selection lacked aria-current; both are green.
- Additional red: dimmed muted text measured 3.20:1; increased opacity now yields 5.93:1 over the page background. Green felt translucent badge/live estimates were 3.76:1 and 3.69:1; darkened backgrounds now yield 12.16:1 and 12.30:1 under the tested bright-background composite.
- Green: Layout contract suite 55/55, isolated shell race 1/1, readability suite 5/5, full Poker mock browser suite 4/4. Poker suite was rerun after the badge change. The mock was stopped afterward.
- Contrast composite estimates for badge/live respectively: burgundy 12.37/12.88, midnight 12.38/12.67, charcoal 12.32/12.67, green 12.16/12.30. They use the bright end of the felt/section gradient and the actual CSS RGBA background values; these representative calculations are not an exhaustive audit of all pixels and states.
- Captures: temporary clone `captures/`, with baseline under `captures/before/`. Draw and Poker include embedded and CSS zoom 200% images; Layout has a real iframe shell capture `layout-embedded.png` against the isolated contract fixture. Text and Roulette are captured at 320 px.
- Keyboard/coarse pointer: isolated Chromium tests cover shell navigation and focus preservation; Layout keyboard selection, numeric edit and touch selection; Text keyboard send; Roulette touch navigation and skip; Draw and Poker focus visibility, 44 px targets and touch actions. This is a representative walkthrough, not a substitute for actual iPad/Safari or phone testing.
- Pending: off-air OBS and physical iPad/phone checks in the vault checklist.
