import { act } from "@testing-library/react";
import { voiceKey } from "@boh/domain";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fakeSpeech, ITALIAN } from "./fake-speech.ts";
import { createPersonalReader } from "./personal-reader.ts";
import { createDeviceReader, type Reader } from "./reader.ts";
import { createRecordings, type Recordings } from "./recordings.ts";

/** An `<audio>` for the tests: the test says when a file starts, ends or breaks. */
class FakeAudio {
  static last: FakeAudio | null = null;
  static made = 0;
  static refuse = false;
  src = "";
  paused = true;
  ended = false;
  onplaying: (() => void) | null = null;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onpause: (() => void) | null = null;
  constructor() {
    FakeAudio.last = this;
    FakeAudio.made++;
  }
  play() {
    if (FakeAudio.refuse) return Promise.reject(new DOMException("no", "NotAllowedError"));
    this.paused = this.ended = false;
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
  removeAttribute(name: "src") {
    this[name] = "";
  }
  load() {}
}
const audio = () => FakeAudio.last!;
/** What is playing now, by the text of its file. */
let playing = "";
const start = () => audio().onplaying?.();
const end = () => {
  audio().paused = audio().ended = true;
  audio().onpause?.();
  audio().onended?.();
};
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));

let speech: ReturnType<typeof fakeSpeech>;
let leave: () => void;
beforeEach(() => {
  speech = fakeSpeech([ITALIAN]);
  FakeAudio.last = null;
  FakeAudio.made = 0;
  FakeAudio.refuse = false;
  playing = "";
  vi.stubGlobal("Audio", FakeAudio);
  URL.createObjectURL = vi.fn((b: Blob | MediaSource) => (playing = (b as File).name));
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  leave();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Recordings for every piece but `missing`. */
const recordings = (missing: string[] = []): Recordings => ({
  clips: (pieces) => (pieces.some((p) => missing.includes(p)) ? null : Promise.resolve(pieces.map((p) => new File([p], p)))),
});
function reader(source: Recordings | null): Reader {
  const r = createPersonalReader(createDeviceReader(), () => source);
  leave = r.subscribe(() => {});
  return r;
}

it("plays the whole step with the recordings, and the device stays silent", async () => {
  const r = reader(recordings());
  const heard: number[] = [];
  r.read(["Passo 1.", "Cuoci."], (i) => heard.push(i));
  await settle();
  expect(playing).toBe("Passo 1.");
  expect(r.snapshot().reading).toBe(false);
  start();
  expect(r.snapshot().reading).toBe(true);
  end();
  expect([playing, heard]).toEqual(["Cuoci.", [0]]);
  start();
  end();
  expect(heard).toEqual([0, 1]);
  expect(r.snapshot().reading).toBe(false);
  expect(speech.texts()).toEqual([]);
  // The same element for every file: Safari allowed that one.
  expect(FakeAudio.made).toBe(1);
});

it("without recordings the device speaks at once, as if they did not exist", () => {
  reader(null).read(["Passo 1.", "Cuoci."]);
  expect(speech.speaking()).toBe("Passo 1.");
});

it("one missing piece leaves the whole step to the device", () => {
  reader(recordings(["Cuoci."])).read(["Passo 1.", "Cuoci."]);
  expect(speech.speaking()).toBe("Passo 1.");
  expect(FakeAudio.made).toBe(0);
});

it("a file that breaks halfway: the device reads the step from the start", async () => {
  const r = reader(recordings());
  r.read(["Passo 1.", "Cuoci."]);
  await settle();
  start();
  end();
  audio().onerror?.();
  speech.finish();
  expect(speech.texts()).toEqual(["Passo 1.", "Cuoci."]);
  expect(r.snapshot()).toEqual({ voice: "ready", reading: false, problem: null });
});

it("a browser that refuses to play: the device reads", async () => {
  FakeAudio.refuse = true;
  reader(recordings()).read(["Passo 1."]);
  await settle();
  expect(speech.speaking()).toBe("Passo 1.");
});

it("files that do not come in two seconds: the device reads, and a late answer changes nothing", async () => {
  vi.useFakeTimers();
  let answer: (files: Blob[]) => void = () => {};
  reader({ clips: () => new Promise((r) => (answer = r)) }).read(["Passo 1."]);
  await vi.advanceTimersByTimeAsync(1_900);
  expect(speech.texts()).toEqual([]);
  await vi.advanceTimersByTimeAsync(200);
  expect(speech.texts()).toEqual(["Passo 1."]);
  answer([new File(["x"], "x")]);
  await vi.advanceTimersByTimeAsync(0);
  expect(FakeAudio.made).toBe(0);
});

it("a file that never starts: the device reads", async () => {
  vi.useFakeTimers();
  reader(recordings()).read(["Passo 1."]);
  await vi.advanceTimersByTimeAsync(4_100);
  expect(speech.texts()).toEqual(["Passo 1."]);
});

it("another step cuts the first; «Ferma» and a pause from outside are silence", async () => {
  const r = reader(recordings());
  r.read(["Uno."]);
  await settle();
  start();
  r.read(["Due."]);
  expect(r.snapshot().reading).toBe(false);
  await settle();
  expect(playing).toBe("Due.");
  start();
  r.stop();
  expect(audio().paused).toBe(true);
  expect(r.snapshot().reading).toBe(false);

  r.read(["Tre."]);
  await settle();
  start();
  audio().paused = true;
  audio().onpause?.();
  expect(r.snapshot().reading).toBe(false);
  expect(speech.texts()).toEqual([]);
});

it("the name of a timer waits for the recording, then the device says it", async () => {
  const r = reader(recordings());
  r.read(["Passo 1."]);
  r.announce(["Timer finito: pasta."], "a");
  r.announce(["Timer finito: sugo."], "b");
  r.forget("b");
  await settle();
  start();
  expect(speech.texts()).toEqual([]);
  end();
  speech.finish();
  expect(speech.texts()).toEqual(["Timer finito: pasta."]);
});

it("a name cut by a new step is said after it, one already said is not", async () => {
  const r = reader(recordings());
  r.announce(["Timer finito: pasta."], "a");
  speech.finish();
  r.announce(["Timer finito: sugo."], "b");
  speech.start();
  r.read(["Passo 2."]);
  await settle();
  start();
  end();
  speech.finish();
  expect(speech.texts()).toEqual(["Timer finito: pasta.", "Timer finito: sugo.", "Timer finito: sugo."]);
});

it("a hidden page goes quiet and stays quiet", async () => {
  const r = reader(recordings());
  r.read(["Passo 1."]);
  await settle();
  start();
  const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  document.dispatchEvent(new Event("visibilitychange"));
  hidden.mockRestore();
  document.dispatchEvent(new Event("visibilitychange"));
  expect(audio().paused).toBe(true);
  expect(r.snapshot().reading).toBe(false);
  expect(speech.texts()).toEqual([]);
});

/** The two paths of the site, with a call count. */
function site(answer: () => Response | Promise<Response>, file: (key: string) => Response = (key) => new Response(key)) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    calls.push(url.replace("/api/v1/recipes/r/voice", ""));
    return url.endsWith("/voice") ? answer() : file(url.slice(-64));
  });
  return calls;
}
const list = (...voices: Array<{ version: string; keys: string[] }>) => new Response(JSON.stringify({ voices }));

it("asks the list once, takes one version for the whole step, downloads each file once", async () => {
  leave = () => {};
  const k = (text: string, version: string) => voiceKey(text, version);
  const calls = site(() => list({ version: "v2", keys: [k("Uno.", "v2")] }, { version: "v1", keys: [k("Uno.", "v1"), k("Due.", "v1")] }));
  const r = createRecordings("r");
  expect(await Promise.all((await r.clips(["Uno.", "Due."]))!.map((b) => b.text()))).toEqual([k("Uno.", "v1"), k("Due.", "v1")]);
  expect(await Promise.all((await r.clips(["Uno."]))!.map((b) => b.text()))).toEqual([k("Uno.", "v2")]);
  await r.clips(["Uno.", "Due."]);
  expect(calls).toHaveLength(4);
  // Known to be missing: no promise, so the device starts at once.
  expect(r.clips(["Tre."])).toBeNull();
});

it("a 404 means never again on this page; a dead connection means at the next step", async () => {
  leave = () => {};
  const refused = site(() => new Response(JSON.stringify({ error: { code: "NOT_FOUND", message: "" } }), { status: 404 }));
  const a = createRecordings("r");
  expect(await a.clips(["Uno."])).toBeNull();
  expect(a.clips(["Uno."])).toBeNull();
  expect(refused).toHaveLength(1);

  const dead = site(() => Promise.reject(new TypeError("network")));
  const b = createRecordings("r");
  expect(await b.clips(["Uno."])).toBeNull();
  expect(await b.clips(["Uno."])).toBeNull();
  expect(dead).toHaveLength(2);
});

it("offline it does not even try", () => {
  leave = () => {};
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const calls = site(() => list());
  expect(createRecordings("r").clips(["Uno."])).toBeNull();
  expect(calls).toEqual([]);
});
