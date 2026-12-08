import { chromium } from "playwright";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
const browser = await chromium.launch({
  headless: true,
  args: ["--autoplay-policy=no-user-gesture-required"],
});
try {
  const page = await browser.newPage();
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
      closed = 0;
    class FakeContext extends AudioContext {
      constructor() {
        super();
        created++;
      }
      createBufferSource() {
        const source = super.createBufferSource(),
          stop = source.stop.bind(source);
        source.stop = (...args) => {
          stopped++;
          return stop(...args);
        };
        return source;
      }
      close() {
        closed++;
        return super.close();
      }
    }
    const s = m.createPokerSynth({ AudioContextCtor: FakeContext });
    s.play("unknown", 1);
    if (created) throw Error("unknown created context");
    s.play("deal", 1);
    if (created !== 1) throw Error("not lazy");
    s.stopAll();
    if (stopped !== 1) throw Error("stopAll");
    s.play("raise", 1);
    await s.close();
    if (stopped !== 2) throw Error("close did not stop");
    s.play("deal", 1);
    if (created !== 1 || closed !== 1) throw Error("close");
    return stats;
  });
  console.log("PASS", JSON.stringify(result));
} finally {
  await browser.close();
}
