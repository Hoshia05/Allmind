import { chromium } from "playwright";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
const browser = await chromium.launch({
  headless: true,
});
try {
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.route("http://poker.test/**", async (route) => {
    try {
      await route.fulfill({
        contentType: "text/javascript",
        headers: { "access-control-allow-origin": "*" },
        body: await readFile("public/xylem/poker-sounds.js"),
      });
    } catch {
      await route.fulfill({ status: 404 });
    }
  });
  await page.goto("about:blank");
  await page.setContent('<button id="unlock">unlock</button>');
  const result = await page.evaluate(async () => {
    const m = await import("http://poker.test/poker-sounds.js");
    const expected = [
      "deal",
      "flip",
      "check",
      "call",
      "raise",
      "fold",
      "tick",
      "tickLast",
      "showdown",
      "winChat",
      "winStan",
      "split",
    ];
    if (
      !Object.isFrozen(m.SOUND_NAMES) ||
      JSON.stringify(m.SOUND_NAMES) !== JSON.stringify(expected)
    )
      throw Error("names");
    const stats = [];
    for (const name of expected) {
      const a = await m.renderSound(name),
        b = await m.renderSound(name);
      if (
        !(a instanceof Float32Array) ||
        a.length !== b.length ||
        !a.every((x, i) => x === b[i])
      )
        throw Error(name + " deterministic");
      let peak = 0;
      for (const x of a) {
        if (!Number.isFinite(x)) throw Error(name + " nonfinite");
        peak = Math.max(peak, Math.abs(x));
      }
      if (!(peak >= (name.startsWith("tick") ? 0.25 : 0.37) && peak <= 0.43))
        throw Error(name + " peak " + peak);
      const max = name.startsWith("tick")
        ? 0.15
        : ["showdown", "winChat", "winStan", "split"].includes(name)
          ? 2
          : 1.2;
      if (a.length / 44100 > max) throw Error(name + " length");
      stats.push([name, peak, a.length]);
    }
    let created = 0,
      stopped = 0,
      closed = 0,
      sources = 0;
    class FakeContext {
      constructor() {
        created++;
        this.state = "suspended";
        this.sampleRate = 44100;
        this.destination = {};
      }
      createBufferSource() {
        sources++;
        return {
          connect() {}, disconnect() {}, start() {},
          stop() { stopped++; this.onended?.(); },
        };
      }
      createBuffer() { return { copyToChannel() {} }; }
      createGain() { return { gain: {}, connect() {}, disconnect() {} }; }
      resume() {
        if (window.userGesture) this.state = "running";
        return Promise.resolve();
      }
      close() {
        closed++;
        this.state = "closed";
        return Promise.resolve();
      }
    }
    const s = m.createPokerSynth({ AudioContextCtor: FakeContext });
    s.play("unknown", 1);
    if (created) throw Error("unknown created context");
    s.play("deal", 1);
    if (created !== 1) throw Error("not lazy");
    if (typeof s.unlock !== "function") throw Error("missing unlock");
    if (sources !== 0) throw Error("suspended play scheduled a source");
    s.play("flip");
    s.play("check");
    if (sources !== 0) throw Error("suspended plays scheduled sources");
    window.unlockResult = new Promise((resolve) => {
      document.querySelector("#unlock").addEventListener("click", async () => {
        window.userGesture = true;
        resolve(await s.unlock());
      }, { once: true });
    });
    window.synth = s;
    window.sourceCount = () => sources;
    window.stoppedCount = () => stopped;
    window.closedCount = () => closed;
    return stats;
  });
  await page.click("#unlock");
  if ((await page.evaluate(() => window.unlockResult)) !== true)
    throw Error("unlock did not resolve true");
  if ((await page.evaluate(() => window.sourceCount())) !== 0)
    throw Error("unlock played stale sounds");
  await page.evaluate(() => window.synth.play("deal", 1));
  if ((await page.evaluate(() => window.sourceCount())) !== 1)
    throw Error("post-unlock play did not schedule exactly one source");
  await page.evaluate(() => window.synth.stopAll());
  if ((await page.evaluate(() => window.stoppedCount())) !== 1)
    throw Error("stopAll");
  await page.evaluate(async () => {
    window.synth.play("raise", 1);
    await window.synth.close();
  });
  if ((await page.evaluate(() => window.stoppedCount())) !== 2)
    throw Error("close did not stop");
  if ((await page.evaluate(() => window.closedCount())) !== 1)
    throw Error("close");
  if ((await page.evaluate(() => window.synth.unlock())) !== false)
    throw Error("unlock after close");
  if ((await page.evaluate(() => window.sourceCount())) !== 2)
    throw Error("unlock after close scheduled a source");
  const rejectedResume = await page.evaluate(async () => {
    class RejectingContext {
      state = "suspended";
      resume() { return Promise.reject(new Error("resume rejected")); }
      close() { this.state = "closed"; return Promise.resolve(); }
    }
    const synth = (await import("http://poker.test/poker-sounds.js"))
      .createPokerSynth({ AudioContextCtor: RejectingContext });
    const unlocked = await synth.unlock();
    synth.play("deal");
    await new Promise((resolve) => setTimeout(resolve, 0));
    return unlocked;
  });
  if (rejectedResume !== false) throw Error("rejecting resume did not resolve false");
  if (pageErrors.length) throw Error("unhandled page error: " + pageErrors.join("; "));
  console.log("PASS", JSON.stringify(result));
} finally {
  await browser.close();
}
