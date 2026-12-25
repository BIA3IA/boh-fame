// Runs the page in Chromium: commands heard, memory added by listening (summed PSS), CPU, requests that leave the site.
// node misura.cjs <url of a folder with pagina.html, worker.js, vosk.js, vosk.wasm, model/, fin/> <the same folder on disk> <name> [tag]
// PACE=1 real time, 0 flat out; MARKS=1 pauses while the site reads; MIC=<48 kHz wav> SEC=<n> goes through getUserMedia instead.
// Needs playwright. Run it alone: two Chromiums share memory pages and the PSS comes out too low.
const { chromium } = require("playwright");
const fs = require("fs"), { execSync } = require("child_process");
const [, , url, dir, name, tag = ""] = process.argv, { MIC, MARKS } = process.env, pace = +(process.env.PACE ?? 0);
const kids = (p) => { try { return execSync(`pgrep -P ${p}`).toString().trim().split("\n").flatMap((c) => [c, ...kids(c)]); } catch { return []; } };
const one = (f, p) => { try { return /headless_shell|chrome/.test(fs.readFileSync(`/proc/${p}/cmdline`, "utf8")) ? f(p) : 0; } catch { return 0; } };
const each = (f) => kids(process.pid).reduce((s, p) => s + one(f, p), 0);
const pss = () => each((p) => +/^Pss:\s+(\d+)/m.exec(fs.readFileSync(`/proc/${p}/smaps_rollup`, "utf8"))[1] / 1024);
const cpu = () => each((p) => { const f = fs.readFileSync(`/proc/${p}/stat`, "utf8").split(") ")[1].split(" "); return (+f[11] + +f[12]) / 100; });
(async () => {
  const args = MIC ? ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${MIC}`] : [];
  const browser = await chromium.launch({ args }), page = await browser.newPage(), outside = [];
  page.on("request", (r) => { if (!/^(blob|data):/.test(r.url()) && !r.url().startsWith(url)) outside.push(r.url()); });
  await page.goto(`${url}/pagina.html`);
  await page.waitForTimeout(1500);
  const base = pss(), series = [];
  let peak = 0, tick = 0;
  const timer = setInterval(() => { const m = pss() - base; peak = Math.max(peak, m); if (tick++ % 60 === 0) series.push(Math.round(m)); }, 1000);
  const loadMs = await page.evaluate((g) => window.load("model/", g), JSON.parse(fs.readFileSync(`${dir}/grammar.json`, "utf8")));
  const file = `${dir}/fin/${name}`, marks = MARKS ? JSON.parse(fs.readFileSync(`${file}.ev.json`, "utf8")).marks : [];
  const seconds = MIC ? +process.env.SEC : fs.statSync(`${file}.pcm`).size / 32000, before = cpu();
  const res = MIC ? await page.evaluate((s) => window.mic(s, false), seconds) : await page.evaluate(([u, p, m]) => window.feed(u, p, m), [`fin/${name}.pcm`, pace, marks]);
  console.log({ name, seconds, commands: res.out.length, loadMs, peakMB: peak, afterMB: pss() - base, perMinuteMB: series.join(" "), cpuPercent: ((cpu() - before) / seconds) * 100, outside });
  clearInterval(timer);
  fs.writeFileSync(`${file}${tag}.out.json`, JSON.stringify(res));
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
