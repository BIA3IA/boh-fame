import { act, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiError, deferred, json, renderUi, stubApi } from "../../test-utils.tsx";
import { useIdeasPantry, usePantryInTime, usePantryOnPress } from "./data.ts";

const ME = {
  principalId: "55555555-5555-4555-8555-555555555555",
  kind: "account",
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  account: { provider: "pocketid", email: "persona@example.com" },
  preferences: { locale: "it-IT", theme: "system", version: 0 },
};
const PANTRY = { id: "p1", name: "Casa", version: 3 };

function Probe() {
  const ideas = useIdeasPantry();
  const home = usePantryInTime();
  const press = usePantryOnPress();
  const [asked, setAsked] = useState("—");
  const say = (x: { ready: boolean; pantry: { id: string } | null }) => (x.ready ? (x.pantry?.id ?? "nessuna") : "aspetta");
  return (
    <>
      <p>idee {say(ideas)}</p>
      <p>home {say(home)}</p>
      <button type="button" onClick={() => void press().then((p) => setAsked(p?.id ?? "nessuna"))}>
        Riempi
      </button>
      <p>ruota {asked}</p>
    </>
  );
}
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const press = () => act(async () => screen.getByRole("button", { name: "Riempi" }).click());

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the pantry of the ideas (home and wheel)", () => {
  it("the only one there is, when everything could be read", async () => {
    stubApi({ "GET /me": () => json(ME), "GET /pantries": () => json({ items: [PANTRY] }), "GET /houses": () => json({ items: [] }) });
    renderUi(<Probe />);
    await tick(50);
    expect(screen.getByText("idee p1")).toBeTruthy();
    expect(screen.getByText("home p1")).toBeTruthy();
    await press();
    expect(screen.getByText("ruota p1")).toBeTruthy();
  });

  it("none when the houses could not be read: there may be another", async () => {
    stubApi({ "GET /me": () => json(ME), "GET /pantries": () => json({ items: [PANTRY] }), "GET /houses": () => apiError(500, "INTERNAL") });
    renderUi(<Probe />);
    await tick(50);
    expect(screen.getByText("idee nessuna")).toBeTruthy();
    expect(screen.getByText("home nessuna")).toBeTruthy();
  });

  it("a slow answer: home goes on without after a second and stays so, the wheel waits from the press", async () => {
    const slow = deferred<Response>();
    stubApi({ "GET /me": () => json(ME), "GET /pantries": () => slow.promise, "GET /houses": () => json({ items: [] }) });
    renderUi(<Probe />);
    await tick(900);
    expect(screen.getByText("home aspetta")).toBeTruthy();
    await tick(200);
    expect(screen.getByText("home nessuna")).toBeTruthy();
    await press();
    await tick(500);
    expect(screen.getByText("ruota —")).toBeTruthy();
    slow.resolve(json({ items: [PANTRY] }));
    await tick(50);
    expect(screen.getByText("ruota p1")).toBeTruthy();
    expect(screen.getByText("idee p1")).toBeTruthy();
    expect(screen.getByText("home nessuna")).toBeTruthy();
  });

  it("and if it never comes, the wheel is filled without", async () => {
    stubApi({ "GET /me": () => json(ME), "GET /pantries": () => new Promise<Response>(() => {}), "GET /houses": () => json({ items: [] }) });
    renderUi(<Probe />);
    await press();
    await tick(900);
    expect(screen.getByText("ruota —")).toBeTruthy();
    await tick(200);
    expect(screen.getByText("ruota nessuna")).toBeTruthy();
  });
});
