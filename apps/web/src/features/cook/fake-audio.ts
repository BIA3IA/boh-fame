import { act } from "@testing-library/react";
import { vi } from "vitest";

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

/** Puts it in place of the browser's. A file is recognised by its name. */
export function fakeAudio() {
  FakeAudio.last = null;
  FakeAudio.made = 0;
  FakeAudio.refuse = false;
  let playing = "";
  vi.stubGlobal("Audio", FakeAudio);
  URL.createObjectURL = vi.fn((b: Blob | MediaSource) => (playing = (b as File).name));
  URL.revokeObjectURL = vi.fn();
  const audio = () => FakeAudio.last!;
  return {
    audio,
    made: () => FakeAudio.made,
    /** From now on the browser wants a tap before any sound. */
    refuse: (refuse = true) => (FakeAudio.refuse = refuse),
    /** What is playing now, by the name of its file. */
    playing: () => playing,
    start: () => act(() => audio().onplaying?.()),
    end: () =>
      act(() => {
        audio().paused = audio().ended = true;
        audio().onpause?.();
        audio().onended?.();
      }),
  };
}
