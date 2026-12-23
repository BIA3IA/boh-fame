import { act } from "@testing-library/react";
import { voiceKey } from "@boh/domain";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeAudio } from "./fake-audio.ts";
import { ENGLISH, fakeSpeech, ITALIAN } from "./fake-speech.ts";
import { createPersonalReader } from "./personal-reader.ts";
import { createDeviceReader, type Reader } from "./reader.ts";
import { type Absence, createRecordings, type Recordings } from "./recordings.ts";

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));

let sound: ReturnType<typeof fakeAudio>;
let speech: ReturnType<typeof fakeSpeech>;
let leave: () => void;
beforeEach(() => {
  speech = fakeSpeech([ITALIAN]);
  sound = fakeAudio();
});
afterEach(() => {
  leave();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Recordings for every piece but `missing`. */
const recordings = (missing: string[] = []): Recordings => ({
  clips: (pieces) => (pieces.some((p) => missing.includes(p)) ? "missing" : Promise.resolve(pieces.map((p) => new File([p], p)))),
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
  expect(sound.playing()).toBe("Passo 1.");
  expect(r.snapshot().reading).toBe(false);
  sound.start();
  expect(r.snapshot().reading).toBe(true);
  sound.end();
  expect([sound.playing(), heard]).toEqual(["Cuoci.", [0]]);
  sound.start();
  sound.end();
  expect(heard).toEqual([0, 1]);
  expect(r.snapshot().reading).toBe(false);
  expect(speech.texts()).toEqual([]);
  // The same element for every file: Safari allowed that one.
  expect(sound.made()).toBe(1);
});

it("without recordings the device speaks at once, as if they did not exist", () => {
  reader(null).read(["Passo 1.", "Cuoci."]);
  expect(speech.speaking()).toBe("Passo 1.");
});

it("one missing piece leaves the whole step to the device", () => {
  reader(recordings(["Cuoci."])).read(["Passo 1.", "Cuoci."]);
  expect(speech.speaking()).toBe("Passo 1.");
  expect(sound.made()).toBe(0);
});

it("a file that breaks halfway: the device reads the step from the start", async () => {
  const r = reader(recordings());
  r.read(["Passo 1.", "Cuoci."]);
  await settle();
  sound.start();
  sound.end();
  sound.audio().onerror?.();
  speech.finish();
  expect(speech.texts()).toEqual(["Passo 1.", "Cuoci."]);
  expect(r.snapshot()).toEqual({ voice: "ready", reading: false, problem: null });
});

it("a browser that refuses to play: the device reads", async () => {
  sound.refuse();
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
  expect(sound.made()).toBe(0);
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
  sound.start();
  r.read(["Due."]);
  expect(r.snapshot().reading).toBe(false);
  await settle();
  expect(sound.playing()).toBe("Due.");
  sound.start();
  r.stop();
  expect(sound.audio().paused).toBe(true);
  expect(r.snapshot().reading).toBe(false);

  r.read(["Tre."]);
  await settle();
  sound.start();
  sound.audio().paused = true;
  sound.audio().onpause?.();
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
  sound.start();
  expect(speech.texts()).toEqual([]);
  sound.end();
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
  sound.start();
  sound.end();
  speech.finish();
  expect(speech.texts()).toEqual(["Timer finito: pasta.", "Timer finito: sugo.", "Timer finito: sugo."]);
});

it("a hidden page goes quiet and stays quiet", async () => {
  const r = reader(recordings());
  r.read(["Passo 1."]);
  await settle();
  sound.start();
  const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  document.dispatchEvent(new Event("visibilitychange"));
  hidden.mockRestore();
  document.dispatchEvent(new Event("visibilitychange"));
  expect(sound.audio().paused).toBe(true);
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
  expect(await Promise.all(((await r.clips(["Uno.", "Due."])) as Blob[]).map((b) => b.text()))).toEqual([k("Uno.", "v1"), k("Due.", "v1")]);
  expect(await Promise.all(((await r.clips(["Uno."])) as Blob[]).map((b) => b.text()))).toEqual([k("Uno.", "v2")]);
  await r.clips(["Uno.", "Due."]);
  expect(calls).toHaveLength(4);
  // Known to be missing: no promise, so the device starts at once.
  expect(r.clips(["Tre."])).toBe("missing");
});

it("asks again for what is missing, at most once a minute, and keeps what it has if that fails", async () => {
  leave = () => {};
  let now = 1_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const uno = voiceKey("Uno.", "v1");
  const first = site(() => list({ version: "v1", keys: [uno] }));
  const r = createRecordings("r");
  expect(await r.clips(["Uno."])).toHaveLength(1);
  expect(r.clips(["Due."])).toBe("missing");
  expect(first).toHaveLength(2);

  now += 60_000;
  const dead = site(() => Promise.reject(new TypeError("network")));
  expect(r.clips(["Due."])).toBe("missing");
  await settle();
  expect(dead).toHaveLength(1);
  expect(await r.clips(["Uno."])).toHaveLength(1);

  now += 60_000;
  const arrived = site(() => list({ version: "v1", keys: [uno, voiceKey("Due.", "v1")] }));
  expect(r.clips(["Due."])).toBe("missing");
  expect(r.clips(["Due."])).toBe("missing");
  await settle();
  expect(arrived).toHaveLength(1);
  expect(await r.clips(["Due."])).toHaveLength(1);
});

it("a 404 means never again on this page; a dead connection means at the next step", async () => {
  leave = () => {};
  const refused = site(() => new Response(JSON.stringify({ error: { code: "NOT_FOUND", message: "" } }), { status: 404 }));
  const a = createRecordings("r");
  expect(await a.clips(["Uno."])).toBe("refused");
  expect(a.clips(["Uno."])).toBe("refused");
  expect(refused).toHaveLength(1);

  const expired = site(() => new Response(JSON.stringify({ error: { code: "UNAUTHENTICATED", message: "" } }), { status: 401 }));
  const c = createRecordings("r");
  expect(await c.clips(["Uno."])).toBe("connection");
  expect(await c.clips(["Uno."])).toBe("connection");
  expect(expired).toHaveLength(2);

  const dead = site(() => Promise.reject(new TypeError("network")));
  const b = createRecordings("r");
  expect(await b.clips(["Uno."])).toBe("connection");
  expect(await b.clips(["Uno."])).toBe("connection");
  expect(dead).toHaveLength(2);
});

it("offline it does not even try", () => {
  leave = () => {};
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const calls = site(() => list());
  expect(createRecordings("r").clips(["Uno."])).toBe("connection");
  expect(calls).toEqual([]);
});

it("files already here play without a network", async () => {
  leave = () => {};
  site(() => list({ version: "v1", keys: [voiceKey("Uno.", "v1"), voiceKey("Due.", "v1")] }));
  const r = createRecordings("r");
  await r.clips(["Uno."]);
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  expect(await r.clips(["Uno."])).toHaveLength(1);
  expect(r.clips(["Due."])).toBe("connection");
});

it("a file that is gone is missing, one that breaks is the connection", async () => {
  leave = () => {};
  const keys = [voiceKey("Uno.", "v1")];
  site(() => list({ version: "v1", keys }), () => new Response(null, { status: 404 }));
  expect(await createRecordings("r").clips(["Uno."])).toBe("missing");
  site(() => list({ version: "v1", keys }), () => new Response(null, { status: 502 }));
  expect(await createRecordings("r").clips(["Uno."])).toBe("connection");
});

describe("where the device cannot read Italian", () => {
  beforeEach(() => {
    speech = fakeSpeech([ENGLISH]);
  });
  const later = () => {
    let answer: (files: Blob[] | Absence) => void = () => {};
    return { source: { clips: () => new Promise((r) => (answer = r)) } as Recordings, answer: (files: Blob[] | Absence) => answer(files) };
  };

  it("plays the recordings all the same", async () => {
    const r = reader(recordings());
    r.read(["Uno.", "Due."]);
    await settle();
    sound.start();
    expect(r.snapshot()).toEqual({ voice: "none", reading: true, problem: null });
    sound.end();
    expect(sound.playing()).toBe("Due.");
    sound.start();
    sound.end();
    expect(r.snapshot().reading).toBe(false);
  });

  it("says why there is no recording, until a step that has one", async () => {
    const r = reader(recordings(["Uno."]));
    r.read(["Uno."]);
    expect(r.snapshot().problem).toBe("missing");
    r.read(["Due."]);
    expect(r.snapshot().problem).toBeNull();
    await settle();
    sound.start();
    expect(r.snapshot()).toEqual({ voice: "none", reading: true, problem: null });
  });

  it("a late file is announced and still played", async () => {
    vi.useFakeTimers();
    const { source, answer } = later();
    const r = reader(source);
    r.read(["Uno."]);
    await vi.advanceTimersByTimeAsync(2_100);
    expect(r.snapshot().problem).toBe("late");
    answer([new File(["x"], "Uno.")]);
    await vi.advanceTimersByTimeAsync(0);
    sound.start();
    expect(r.snapshot()).toEqual({ voice: "none", reading: true, problem: null });
  });

  it("a late answer that is a no changes the reason; silence takes back «late»", async () => {
    vi.useFakeTimers();
    const { source, answer } = later();
    const r = reader(source);
    r.read(["Uno."]);
    await vi.advanceTimersByTimeAsync(2_100);
    answer("connection");
    await vi.advanceTimersByTimeAsync(0);
    expect(r.snapshot().problem).toBe("connection");
    r.read(["Due."]);
    await vi.advanceTimersByTimeAsync(2_100);
    r.stop();
    expect(r.snapshot().problem).toBeNull();
  });

  it("a file that breaks or never starts is never silent without a word", async () => {
    vi.useFakeTimers();
    const r = reader(recordings());
    r.read(["Uno."]);
    await vi.advanceTimersByTimeAsync(4_100);
    expect(r.snapshot().problem).toBe("failed");
    r.read(["Uno."]);
    await vi.advanceTimersByTimeAsync(0);
    sound.start();
    sound.audio().onerror?.();
    expect(r.snapshot()).toEqual({ voice: "none", reading: false, problem: "failed" });
  });

  it("a browser that wants a tap: the tap takes the problem away", async () => {
    sound.refuse();
    const r = reader(recordings());
    r.read(["Uno."]);
    await settle();
    expect(r.snapshot().problem).toBe("gesture");
    r.stop();
    expect(r.snapshot().problem).toBe("gesture");
    window.dispatchEvent(new Event("click"));
    expect(r.snapshot().problem).toBeNull();
  });

  it("before any tap it asks for one only if there is something to hear", async () => {
    vi.stubGlobal("navigator", { userActivation: { hasBeenActive: false }, onLine: true });
    const r = reader(recordings(["Due."]));
    r.read(["Uno."]);
    await settle();
    expect(r.snapshot().problem).toBe("gesture");
    expect(sound.made()).toBe(0);
    r.read(["Due."]);
    expect(r.snapshot().problem).toBe("missing");
  });

  it("a voice that arrives later reads the step nobody could, and takes over if it is lost again", () => {
    const r = reader(recordings(["Uno."]));
    r.read(["Uno."]);
    speech.voicesArrive([ITALIAN]);
    expect(speech.speaking()).toBe("Uno.");
    expect(r.snapshot().problem).toBeNull();
    speech.start();
    speech.voicesArrive([ENGLISH]);
    expect(r.snapshot()).toEqual({ voice: "none", reading: false, problem: "missing" });
  });

  it("a voice that takes a late step and is lost does not leave the page waiting for the file", async () => {
    vi.useFakeTimers();
    const { source, answer } = later();
    const r = reader(source);
    r.read(["Uno."]);
    await vi.advanceTimersByTimeAsync(2_100);
    speech.voicesArrive([ITALIAN]);
    speech.start();
    speech.voicesArrive([ENGLISH]);
    answer([new File(["x"], "Uno.")]);
    await vi.advanceTimersByTimeAsync(0);
    expect(r.snapshot()).toEqual({ voice: "none", reading: false, problem: "failed" });
  });

  it("a step the device failed to read does not start by itself when the voices change", () => {
    const r = reader(recordings(["Uno."]));
    r.read(["Uno."]);
    speech.voicesArrive([ITALIAN]);
    speech.start();
    speech.fail("synthesis-failed");
    speech.voicesArrive([ENGLISH]);
    speech.voicesArrive([ITALIAN]);
    expect(speech.texts()).toEqual(["Uno."]);
  });

  it("while the voices are not known yet it says nothing, then reads or explains", async () => {
    vi.useFakeTimers();
    speech = fakeSpeech([]);
    const r = reader(recordings(["Uno."]));
    r.read(["Uno."]);
    expect(r.snapshot()).toEqual({ voice: "waiting", reading: false, problem: null });
    await vi.advanceTimersByTimeAsync(3_100);
    expect(r.snapshot()).toEqual({ voice: "none", reading: false, problem: "missing" });
  });

  it("a hidden page cuts the recording and does not start again", async () => {
    const r = reader(recordings());
    r.read(["Uno."]);
    await settle();
    sound.start();
    const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    r.read(["Due."]);
    hidden.mockRestore();
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(sound.playing()).toBe("Uno.");
    expect(r.snapshot()).toEqual({ voice: "none", reading: false, problem: null });
  });
});
