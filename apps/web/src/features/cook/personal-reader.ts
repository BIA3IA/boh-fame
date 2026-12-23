import { type Reader, type ReaderState, touched } from "./reader.ts";
import type { Recordings } from "./recordings.ts";

/** A recording not here after this long: the device reads, and who is cooking does not wait. */
const FILES_WAIT_MS = 2_000;
/** Asked to play and still silent after this long. */
const START_WAIT_MS = 4_000;

/** A step being said with recordings, or waiting for them. */
interface Job {
  pieces: string[];
  onHeard?: (piece: number) => void;
}

/**
 * Reads the steps with the recordings when there is one for every piece, otherwise hands the whole
 * step to the device's reader: a step never changes voice halfway. The names of the timers are
 * always the device's (docs/algoritmi/voce-cucina.md).
 *
 * `voice` and `problem` stay the device's: recordings need a device that can read Italian too,
 * because at any step it may have to. `recordings` is asked at each step, and null means none.
 */
export function createPersonalReader(device: Reader, recordings: () => Recordings | null): Reader {
  let state: ReaderState = device.snapshot();
  const listeners = new Set<() => void>();
  let job: Job | null = null;
  let playing = false;
  /** A recording has started after the device's last problem: the page has nothing to explain any more. */
  let solved = false;
  let timer: number | undefined;
  /** One element for every file: Safari lets it play without a new tap once it has played after one. */
  let audio: HTMLAudioElement | null = null;
  let url: string | null = null;
  /** Names of timers waiting for the recording to end. */
  let held = new Map<string, string[]>();
  /** Those the device has and has not finished: silencing it for a recording must not lose them. */
  const handed = new Map<string, string[]>();
  let disconnect = () => {};

  const update = () => {
    const { voice, ...theirs } = device.snapshot();
    const reading = playing || theirs.reading;
    const problem = solved ? null : theirs.problem;
    if (state.voice === voice && state.problem === problem && state.reading === reading) return;
    state = { voice, reading, problem };
    for (const l of listeners) l();
  };
  let last = device.snapshot();
  const onDevice = () => {
    const { reading, problem } = device.snapshot();
    if (problem !== last.problem) solved = false;
    // Finished or silenced: either way it has nothing left to say.
    if ((last.reading && !reading) || problem) handed.clear();
    last = device.snapshot();
    update();
  };

  /** Stops the recording. The names of the timers are the caller's business. */
  const cut = () => {
    job = null;
    window.clearTimeout(timer);
    if (audio) {
      audio.onplaying = audio.onended = audio.onerror = audio.onpause = null;
      audio.pause();
      // Left loaded, the play button of the headphones would start it again behind the page's back.
      audio.removeAttribute("src");
      audio.load();
    }
    if (url) URL.revokeObjectURL(url);
    url = null;
    playing = false;
  };
  const silence = () => {
    cut();
    held.clear();
    handed.clear();
    device.stop();
    update();
  };

  const canSpeak = () => listeners.size > 0 && device.snapshot().voice === "ready" && document.visibilityState !== "hidden" && touched();
  const hand = (pieces: string[], id: string) => {
    if (canSpeak()) handed.set(id, pieces);
    device.announce(pieces, id, (piece) => piece === pieces.length - 1 && handed.delete(id));
  };
  const handHeld = () => {
    const waiting = held;
    held = new Map();
    for (const [id, pieces] of waiting) hand(pieces, id);
  };
  const toDevice = ({ pieces, onHeard }: Job) => {
    cut();
    device.read(pieces, onHeard);
    handHeld();
    update();
  };

  const play = (mine: Job, files: Blob[], piece: number) => {
    const file = files[piece];
    if (!file) {
      cut();
      handHeld();
      update();
      return;
    }
    audio ??= new Audio();
    if (url) URL.revokeObjectURL(url);
    url = URL.createObjectURL(file);
    const giveUp = () => job === mine && toDevice(mine);
    audio.onplaying = () => {
      window.clearTimeout(timer);
      playing = true;
      solved = true;
      update();
    };
    audio.onended = () => {
      mine.onHeard?.(piece);
      play(mine, files, piece + 1);
    };
    audio.onerror = giveUp;
    // Paused from outside, by a phone call or the buttons of the headphones. A file that ends pauses too.
    audio.onpause = () => audio!.paused && !audio!.ended && silence();
    audio.src = url;
    window.clearTimeout(timer);
    timer = window.setTimeout(giveUp, START_WAIT_MS);
    audio.play().catch(giveUp);
  };

  // As the device's reader: a hidden page goes quiet and stays quiet.
  const onHidden = () => document.visibilityState === "hidden" && silence();

  return {
    read(pieces, onHeard) {
      const mine: Job = { pieces, onHeard };
      const files = canSpeak() ? (recordings()?.clips(pieces) ?? null) : null;
      if (!files) return toDevice(mine);
      cut();
      held = new Map([...handed, ...held]);
      handed.clear();
      device.stop();
      job = mine;
      update();
      timer = window.setTimeout(() => job === mine && toDevice(mine), FILES_WAIT_MS);
      void files.then((found) => {
        if (job !== mine) return;
        if (found) play(mine, found, 0);
        else toDevice(mine);
      });
    },
    announce(pieces, id) {
      if (job) held.set(id, pieces);
      else hand(pieces, id);
    },
    forget(id) {
      held.delete(id);
      handed.delete(id);
      device.forget(id);
    },
    stop: silence,
    subscribe(onChange) {
      listeners.add(onChange);
      if (listeners.size === 1) {
        const leave = device.subscribe(onDevice);
        document.addEventListener("visibilitychange", onHidden);
        window.addEventListener("pagehide", silence);
        disconnect = () => {
          silence();
          leave();
          document.removeEventListener("visibilitychange", onHidden);
          window.removeEventListener("pagehide", silence);
        };
        onDevice();
      }
      return () => {
        listeners.delete(onChange);
        if (listeners.size === 0) disconnect();
      };
    },
    snapshot: () => state,
  };
}
