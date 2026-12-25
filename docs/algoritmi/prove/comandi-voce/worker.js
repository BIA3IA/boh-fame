// Voice commands, all on the device: audio comes in as 16 kHz Float32Array blocks, only the command goes out.
// Nothing is stored: no IndexedDB, no cache of ours, no request after the model has been loaded.
importScripts("vosk.js");
const WAKE = "dispensa";
const COMMANDS = ["avanti", "indietro", "ripeti"];
const RATE = 16000, BLOCK = 3200;
const GAP = 0.6, BEFORE = 0.2, AFTER = 0.3; // seconds
// The recognizer drops words it can't make out in noise, so "nothing before, nothing after" is also checked on the sound:
// in the 0.35 s around the pair the voice band must be at least QUIETER dB below the pair itself.
const QUIETER = 10, NEAR_EDGE = 0.05, FAR_EDGE = 0.4;
const FRAME = 320, KEEP = 3000; // 20 ms levels (numbers, not sound), last 60 s
const BAND = [[0.020083365564211236, 0.04016673112842247, 0.020083365564211236, 1.0, -1.5889069408064525, 0.6758018949807975], [1.0, -2.0, 1.0, 1.0, -1.9472227961211857, 0.9490229944912879]]; // 100-900 Hz, Butterworth
let vosk, model, recognizer, grammar, ptr, heard = 0, words = [], paused = false;
let levels = [], dropped = 0, sum = 0, count = 0, state = BAND.map(() => [0, 0]);

async function load(base, files) {
  vosk = await LoadVosk({ locateFile: (f) => new URL(f, location.href).href });
  vosk.SetLogLevel(-1);
  for (const f of files) {
    const res = await fetch(new URL(base + f, location.href));
    if (!res.ok) throw new Error(`${f}: ${res.status}`);
    const at = "/m/" + f, dir = at.slice(0, at.lastIndexOf("/"));
    vosk.FS.mkdirTree(dir);
    // The file system keeps this very array: no second copy.
    vosk.FS.createDataFile(dir, at.slice(dir.length + 1), new Uint8Array(await res.arrayBuffer()), true, true, true);
  }
  model = new vosk.Model("/m");
  for (const f of files) vosk.FS.unlink("/m/" + f);
  ptr = vosk._malloc(BLOCK * 4);
  start();
}
/** A new recognizer forgets everything heard so far. */
function start() {
  recognizer?.delete();
  recognizer = new vosk.Recognizer(model, RATE, JSON.stringify(grammar));
  recognizer.SetWords(1);
  heard = 0;
  words = [];
  levels = []; dropped = 0; sum = 0; count = 0; state = BAND.map(() => [0, 0]);
}
function listenLevel(block) {
  const [[a0, a1, a2, , a3, a4], [b0, b1, b2, , b3, b4]] = BAND, [p, q] = state;
  let p0 = p[0], p1 = p[1], q0 = q[0], q1 = q[1];
  for (let i = 0; i < block.length; i++) {
    const x = block[i], y = a0 * x + p0, z = b0 * y + q0;
    p0 = a1 * x - a3 * y + p1; p1 = a2 * x - a4 * y;
    q0 = b1 * y - b3 * z + q1; q1 = b2 * y - b4 * z;
    sum += z * z;
    if (++count === FRAME) { levels.push(10 * Math.log10(sum / FRAME + 1)); sum = 0; count = 0; }
  }
  p[0] = p0; p[1] = p1; q[0] = q0; q[1] = q1;
  if (levels.length > 2 * KEEP) { dropped += levels.length - KEEP; levels = levels.slice(-KEEP); }
}
/** Level (dB) that a share `p` of the 20 ms frames between two times stays under. */
function level(from, to, p) {
  const at = (t) => Math.max(0, Math.min(levels.length - 1, Math.round((t * RATE) / FRAME) - dropped));
  const v = levels.slice(at(from), Math.max(at(to), at(from) + 1)).sort((a, b) => a - b), i = p * (v.length - 1), j = Math.floor(i);
  return v[j] + (i - j) * ((v[j + 1] ?? v[j]) - v[j]);
}
function alone(start, end) {
  const around = Math.max(level(start - FAR_EDGE, start - NEAR_EDGE, 0.85), level(end + NEAR_EDGE, end + FAR_EDGE, 0.85));
  return level(start, end, 0.8) - around >= QUIETER;
}
function take(result) {
  const now = heard / RATE;
  if (!result) return;
  words.push(...result.map((w) => ({ word: w.word, start: w.start, end: w.end })));
  for (let i = Math.max(1, words.length - result.length); i < words.length; i++) {
    const [before, wake, cmd, after] = [words[i - 2], words[i - 1], words[i], words[i + 1]];
    if (wake.word !== WAKE || !COMMANDS.includes(cmd.word) || cmd.start - wake.end > GAP) continue;
    if (before && wake.start - before.end < BEFORE) continue;
    if ((after ? after.start : now) - cmd.end < AFTER) continue;
    if (!alone(wake.start, cmd.end)) continue;
    postMessage({ command: cmd.word, end: cmd.end, at: now });
  }
  words = words.slice(-3);
}
onmessage = async ({ data }) => {
  if (data.load) {
    try { grammar = data.grammar; await load(data.load, data.files); postMessage({ ready: true }); }
    catch (e) { postMessage({ error: String(e?.message ?? e) }); }
  } else if ("pause" in data) {
    if (data.pause === false && paused) start();
    paused = data.pause;
  } else if (data.end) { take(JSON.parse(recognizer.FinalResult()).result); postMessage({ done: true }); }
  else if (data.audio) {
    if (!paused) for (let i = 0; i < data.audio.length; i += BLOCK) {
      const b = data.audio.subarray(i, i + BLOCK);
      vosk.HEAPF32.set(b, ptr / 4);
      heard += b.length;
      listenLevel(b);
      if (recognizer.AcceptWaveform(ptr, b.length)) take(JSON.parse(recognizer.Result()).result);
    }
    postMessage({ fed: data.audio.length });
  }
};
