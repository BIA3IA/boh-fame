import { type Reader, type ReaderState, touched } from "./reader.ts";
import type { Recordings } from "./recordings.ts";

/** A recording not here after this long: the device reads, and who is cooking does not wait. Without a device, the page says so. */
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
 * `voice` stays the device's, and recordings do not need it: when it cannot read Italian and a
 * recording is not there either, `problem` says why. If its voice comes later, it reads that step.
 * `recordings` is asked at each step, and null means none.
 */
export function createPersonalReader(device: Reader, recordings: () => Recordings | null): Reader {
  let state: ReaderState = device.snapshot();
  const listeners = new Set<() => void>();
  let job: Job | null = null;
  let playing = false;
  /** A recording has started after the device's last problem: the page has nothing to explain any more. */
  let solved = false;
  /** Why nothing is heard, when the device cannot step in. Always null while it can. */
  let told: ReaderState["problem"] = null;
  /** The step the recordings could not say, until the device has said it: the device may get its voice late, or lose it. */
  let left: { job: Job; why: NonNullable<ReaderState["problem"]> } | null = null;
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
    // Until the device knows its voices, it may still read: only the missing tap is worth saying.
    const mine = voice === "waiting" && told !== "gesture" ? null : told;
    const problem = mine ?? (solved ? null : theirs.problem);
    if (state.voice === voice && state.problem === problem && state.reading === reading) return;
    state = { voice, reading, problem };
    for (const l of listeners) l();
  };
  let last = device.snapshot();
  const onDevice = () => {
    const { voice, reading, problem } = device.snapshot();
    const lost = last.voice === "ready" && voice !== "ready";
    if (problem !== last.problem) solved = false;
    // Finished or silenced: either way it has nothing left to say.
    if ((last.reading && !reading) || problem) handed.clear();
    // The device was heard to stop, or the page already says that it did not start: that step is not owed any more.
    if (voice === "ready" && ((last.reading && !reading) || (problem && problem !== last.problem))) left = null;
    last = device.snapshot();
    // The late file was given up when the device took the step: it is not coming any more.
    if (lost && left) told = left.why === "late" ? "failed" : left.why;
    if (voice === "ready" && told) {
      told = null;
      if (left) return toDevice(left.job);
    }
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
    left = null;
    if (told === "late") told = null;
    held.clear();
    handed.clear();
    device.stop();
    update();
  };

  const deviceReady = () => device.snapshot().voice === "ready";
  const present = () => listeners.size > 0 && document.visibilityState !== "hidden";
  const canSpeak = () => present() && deviceReady() && touched();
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
    device.read(pieces, (piece) => {
      if (piece === pieces.length - 1) left = null;
      onHeard?.(piece);
    });
    handHeld();
    update();
  };
  /** No recording for this step: the device reads it, or the page says why nobody does. */
  const giveUp = (mine: Job, why: NonNullable<ReaderState["problem"]>) => {
    if (job !== mine) return;
    left = { job: mine, why };
    if (deviceReady()) return toDevice(mine);
    // A late file is still welcome: nobody else can read.
    if (why !== "late") cut();
    told = why;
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
    if (!touched()) return giveUp(mine, "gesture");
    audio ??= new Audio();
    if (url) URL.revokeObjectURL(url);
    url = URL.createObjectURL(file);
    audio.onplaying = () => {
      window.clearTimeout(timer);
      playing = true;
      solved = true;
      told = null;
      left = null;
      update();
    };
    audio.onended = () => {
      mine.onHeard?.(piece);
      play(mine, files, piece + 1);
    };
    audio.onerror = () => giveUp(mine, "failed");
    // Paused from outside, by a phone call or the buttons of the headphones. A file that ends pauses too.
    audio.onpause = () => audio!.paused && !audio!.ended && silence();
    audio.src = url;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => giveUp(mine, "failed"), START_WAIT_MS);
    audio.play().catch((err: unknown) => giveUp(mine, err instanceof DOMException && err.name === "NotAllowedError" ? "gesture" : "failed"));
  };

  // As the device's reader: a hidden page goes quiet and stays quiet.
  const onHidden = () => document.visibilityState === "hidden" && silence();
  // The tap that was missing: the page reads its step when `problem` goes.
  const onGesture = () => {
    if (told !== "gesture" || !touched()) return;
    told = null;
    update();
  };

  return {
    read(pieces, onHeard) {
      const mine: Job = { pieces, onHeard };
      if (!present()) return silence();
      cut();
      left = null;
      // The device asks for the tap itself. Without it the files come first, to know if a tap is of any use.
      const files = deviceReady() && !touched() ? "missing" : (recordings()?.clips(pieces) ?? "missing");
      if (typeof files === "string") {
        job = mine;
        return giveUp(mine, files);
      }
      told = null;
      held = new Map([...handed, ...held]);
      handed.clear();
      device.stop();
      job = mine;
      update();
      timer = window.setTimeout(() => giveUp(mine, "late"), FILES_WAIT_MS);
      void files.then((found) => {
        if (job !== mine) return;
        if (typeof found === "string") giveUp(mine, found);
        else play(mine, found, 0);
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
        window.addEventListener("click", onGesture);
        window.addEventListener("keydown", onGesture);
        disconnect = () => {
          silence();
          leave();
          document.removeEventListener("visibilitychange", onHidden);
          window.removeEventListener("pagehide", silence);
          window.removeEventListener("click", onGesture);
          window.removeEventListener("keydown", onGesture);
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
