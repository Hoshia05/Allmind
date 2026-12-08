import { chromium } from "playwright";
import { readFile, mkdir, writeFile } from "node:fs/promises";
const dir = ".dev/poker-logs/sounds";
await mkdir(dir, { recursive: true });
const browser = await chromium.launch({
  headless: true,
  args: ["--autoplay-policy=no-user-gesture-required"],
});
try {
  const page = await browser.newPage();
  await page.route("http://poker.test/**", async (r) =>
    r.fulfill({
      contentType: "text/javascript",
      headers: { "access-control-allow-origin": "*" },
      body: await readFile("public/xylem/poker-sounds.js"),
    }),
  );
  const sounds = await page.evaluate(async () => {
    const m = await import("http://poker.test/poker-sounds.js");
    const result = {};
    for (const n of m.SOUND_NAMES)
      result[n] = Array.from(await m.renderSound(n));
    return result;
  });
  for (const [name, data] of Object.entries(sounds)) {
    const b = Buffer.alloc(44 + data.length * 2);
    b.write("RIFF", 0);
    b.writeUInt32LE(b.length - 8, 4);
    b.write("WAVEfmt ", 8);
    b.writeUInt32LE(16, 16);
    b.writeUInt16LE(1, 20);
    b.writeUInt16LE(1, 22);
    b.writeUInt32LE(44100, 24);
    b.writeUInt32LE(88200, 28);
    b.writeUInt16LE(2, 32);
    b.writeUInt16LE(16, 34);
    b.write("data", 36);
    b.writeUInt32LE(data.length * 2, 40);
    data.forEach((x, i) =>
      b.writeInt16LE(
        Math.round(Math.max(-1, Math.min(1, x)) * 32767),
        44 + i * 2,
      ),
    );
    await writeFile(`${dir}/${name}.wav`, b);
  }
  const entries = Object.keys(sounds)
    .map(
      (n) =>
        `<p>${n} <audio controls preload="none" src="${n}.wav"></audio></p>`,
    )
    .join("\n");
  await writeFile(
    `${dir}/index.html`,
    `<!doctype html><meta charset="utf-8"><title>Poker sounds</title><h1>Poker sounds</h1><button id="hand">Play a sample hand</button>${entries}<script>document.querySelector('#hand').onclick=async()=>{for(const n of ['deal','check','call','flip','raise','call','flip','showdown','winChat']){await new Promise(r=>{const a=new Audio(n+'.wav');a.onended=r;a.onerror=r;a.play().catch(r)})}}</script>`,
  );
  console.log(
    `Exported ${Object.keys(sounds).length} WAV files and index.html to ${dir}`,
  );
} finally {
  await browser.close();
}
