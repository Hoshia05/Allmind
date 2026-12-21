# tools/dev

Developer tools and tests that run against the mock stack (`up.sh` / `down.sh`, mock OBS / Chzzk / VTS). Nothing here touches real OBS or real Chzzk.

## Browser and stack tests (`test-*-ui.mjs`, `test-ravensnest-ui.mjs`, smoke)

These are not part of `npm test` and need three things the repo does not declare as dependencies (on purpose: no new runtime or dev dependency):

1. **Node 22+** and `npm ci` in the repo root.
2. **Playwright**, installed temporarily (it is not saved to `package.json`):
   ```sh
   npm install --no-save playwright
   npx playwright install chromium
   ```
   `npm ci` removes it again; run the two lines again after every `npm ci`.
3. **A POSIX `sh` on PATH**, because `up.sh` / `down.sh` are shell scripts. On Windows that is **Git Bash** (run the tests from a Git Bash terminal, or put `C:/Program Files/Git/bin` on PATH). Plain PowerShell/cmd without `sh`, and WSL's `sh`, are not supported.

`test-ravensnest-ui.mjs` checks 2 and 3 first and stops with a message naming the missing one.

## Raven's Nest

```sh
node --test tools/dev/test-ravensnest-contract.mjs tools/dev/test-ravensnest-votes.mjs tools/dev/test-ravensnest-engine.mjs tools/dev/test-ravensnest-privacy.mjs  # in-process (no browser)
node --test tools/dev/test-ravensnest-ui.mjs         # browser: own stack .dev-ravensnest/ on ports 8181/4556/9323/9434
```

The UI test starts and stops its own stack. Screenshots and logs go to `.dev-ravensnest/shots/`.
The golden wire fixtures in `tools/dev/fixtures/ravensnest/` are shared byte for byte with the RavensNest repo (`.gitattributes` keeps checkouts from rewriting their line endings); never edit one, replace it from the other repo.

## Poker UI tests

`test-poker-ui.mjs`, `test-poker-sounds.mjs` and `test-poker-qr-fairness-ui.mjs` share the default stack (`sh tools/dev/up.sh`, port 8080). Run them one at a time: `node --test --test-concurrency=1 tools/dev/test-poker-ui.mjs tools/dev/test-poker-sounds.mjs tools/dev/test-poker-qr-fairness-ui.mjs`.

`test-poker-fx.mjs` (in-process, no browser) covers the overlay effects (효과 끔 / 보통 / 화려). `node tools/dev/measure-poker-fx.mjs [outDir]` plays a scripted hand at 1920x1080 in headless Chromium and writes frame-time numbers, keyframes and a WebM (needs Playwright, see above).
