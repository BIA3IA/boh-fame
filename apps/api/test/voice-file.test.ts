import { describe, expect, it } from "vitest";
import { readVoiceFile } from "../src/voice/m4a.ts";
import { voiceFile } from "./voice-fixture.ts";

const reason = (data: Uint8Array) => {
  const r = readVoiceFile(data);
  return r.ok ? null : r.reason;
};

describe("the header of a recording (voce-cucina.md, «File e spazio»)", () => {
  it("counts how long a mono AAC file lasts", () => {
    const r = readVoiceFile(voiceFile({ seconds: 3 }));
    expect(r.ok && Math.abs(r.durationMs - 3000)).toBeLessThan(30);
    expect(readVoiceFile(voiceFile({ seconds: 119 })).ok).toBe(true);
  });

  it("refuses what is too long, even when only the header or only the audio says so", () => {
    expect(reason(voiceFile({ seconds: 121 }))).toMatch(/120 secondi/);
    expect(reason(voiceFile({ seconds: 121, declaredSeconds: 1 }))).toMatch(/120 secondi/);
    expect(reason(voiceFile({ seconds: 1, declaredSeconds: 500 }))).toMatch(/120 secondi/);
  });

  it("wants one mono AAC-LC track and nothing else", () => {
    expect(reason(voiceFile({ channels: 2 }))).toMatch(/mono/);
    expect(reason(voiceFile({ objectType: 5 }))).toMatch(/AAC-LC/);
    expect(reason(voiceFile({ handler: "vide" }))).toMatch(/non è audio/);
    expect(reason(voiceFile({ tracks: 2 }))).toMatch(/trak/);
  });

  it("refuses other files", () => {
    expect(reason(new Uint8Array(0))).toMatch(/MP4/);
    expect(reason(new TextEncoder().encode("ID3 questo non è un file mp4, è solo del testo"))).not.toBeNull();
    expect(reason(new Uint8Array(4096))).not.toBeNull();
  });

  it("never throws and never accepts a file cut anywhere", () => {
    const whole = voiceFile({ seconds: 0.2 });
    for (let length = 0; length < whole.length; length++) expect(reason(whole.subarray(0, length)), `${length} byte`).not.toBeNull();
  });

  it("survives any single damaged byte", () => {
    const whole = voiceFile({ seconds: 0.2 });
    for (let i = 0; i < whole.length; i++) {
      for (const value of [0, 1, 0x7f, 0xff]) {
        const damaged = whole.slice();
        damaged[i] = value;
        const r = readVoiceFile(damaged);
        if (r.ok) expect(r.durationMs).toBeLessThanOrEqual(120_000);
      }
    }
  });
});
