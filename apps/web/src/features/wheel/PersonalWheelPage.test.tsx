import type { WheelFillResponse } from "@boh/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { fillCount, parseWheel, readWheel, WHEEL_STORAGE_KEY, writeWheel } from "./storage.ts";

/** The page is lazy-loaded: on a busy machine its first render takes more than a second. */
const LAZY = { timeout: 8000 };

const R1 = "11111111-1111-4111-8111-111111111111";
const R2 = "22222222-2222-4222-8222-222222222222";

const FILL: WheelFillResponse = {
  personal: false,
  items: [
    { recipeId: R1, slug: "pasta-al-pesto", title: "Pasta al pesto", category: "primi", reason: "Ti era piaciuta", dietary: null },
    { recipeId: R2, slug: "hummus", title: "Hummus", category: "antipasti", reason: null, dietary: { status: "unverified", contains: [], notes: [] } },
  ],
};

const ACCOUNT_ME = {
  principalId: "55555555-5555-4555-8555-555555555555",
  kind: "account",
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  account: { provider: "pocketid", email: "persona@example.com" },
  preferences: { locale: "it-IT", theme: "system", version: 0 },
};

function renderWheel(opts: { signedIn?: boolean } = {}) {
  const calls: Array<{ url: string; body: unknown }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
      if (url.endsWith("/meta")) return json({ name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } });
      if (url.endsWith("/me")) return opts.signedIn ? json(ACCOUNT_ME) : json({ error: { code: "SESSION_REQUIRED", message: "x", fieldErrors: {}, retryable: true, requestId: "r" } }, 401);
      // Since the fill, the person added an allergy: the recipe is checked again when it wins.
      if (url.endsWith(`/recipes/${R1}`)) return json({ id: R1, dietary: { status: "incompatible", contains: ["frutta a guscio"], notes: [] } });
      if (url.endsWith("/wheel-fill")) {
        calls.push({ url, body: JSON.parse(String(init?.body)) });
        return json(FILL);
      }
      return json({}, 404);
    }),
  );
  const router = createMemoryRouter(routes, { initialEntries: ["/ruota"] });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { calls };
}

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("personal wheel storage", () => {
  it("keeps only valid entries, at most 12, no duplicate ids", () => {
    expect(parseWheel(null)).toEqual([]);
    expect(parseWheel("{not json")).toEqual([]);
    expect(parseWheel(JSON.stringify({ id: "a" }))).toEqual([]);
    const raw = JSON.stringify([
      { id: "a", label: " Kebab ", note: "ti era piaciuta", recipe: { id: R1, slug: "kebab" } },
      { id: "a", label: "Doppione" },
      { id: "b", label: "" },
      { id: "c", label: "x".repeat(81) },
      { id: "d", label: "Sushi", recipe: { id: 3 } },
      { id: "e", label: "Ramen", recipe: { id: "non-un-uuid", slug: "ramen" } },
      ...Array.from({ length: 20 }, (_, i) => ({ id: `n${i}`, label: `Idea ${i}` })),
    ]);
    const parsed = parseWheel(raw);
    expect(parsed).toHaveLength(12);
    expect(parsed[0]).toEqual({ id: "a", label: "Kebab", note: "ti era piaciuta", recipe: { id: R1, slug: "kebab" } });
    expect(parsed[1]).toEqual({ id: "d", label: "Sushi" });
    expect(parsed[2]).toEqual({ id: "e", label: "Ramen" });
  });

  it("round-trips through localStorage and forgets an empty wheel", () => {
    writeWheel([{ id: "a", label: "Kebab" }]);
    expect(readWheel()).toEqual([{ id: "a", label: "Kebab" }]);
    writeWheel([]);
    expect(window.localStorage.getItem(WHEEL_STORAGE_KEY)).toBeNull();
  });

  it("fills up to eight entries, then up to twelve", () => {
    expect(fillCount(0)).toBe(8);
    expect(fillCount(3)).toBe(5);
    expect(fillCount(8)).toBe(4);
    expect(fillCount(12)).toBe(0);
  });
});

describe("«Boh, sceglie la ruota»", { timeout: 20_000 }, () => {
  it("adds and removes ideas by hand, refuses duplicates, and remembers them", async () => {
    renderWheel();
    const input = await screen.findByLabelText("Un'idea", {}, LAZY);
    fireEvent.change(input, { target: { value: "Kebab" } });
    fireEvent.click(screen.getByRole("button", { name: "Aggiungi" }));
    fireEvent.change(input, { target: { value: "  kebab " } });
    fireEvent.click(screen.getByRole("button", { name: "Aggiungi" }));
    expect(screen.getByText("«kebab» è già sulla ruota.")).toBeInTheDocument();
    fireEvent.change(input, { target: { value: "Sushi" } });
    fireEvent.click(screen.getByRole("button", { name: "Aggiungi" }));
    expect(readWheel().map((e) => e.label)).toEqual(["Kebab", "Sushi"]);
    fireEvent.click(screen.getByRole("button", { name: "Togli «Kebab» dalla ruota" }));
    expect(readWheel().map((e) => e.label)).toEqual(["Sushi"]);
    expect(screen.getByRole("button", { name: "Gira la ruota" })).toBeDisabled();
    expect(screen.getByText("Servono almeno due idee per girare.")).toBeInTheDocument();
  });

  it("fills with recipes, skipping those already there, and a recipe winner links to it", async () => {
    writeWheel([{ id: "x", label: "Hummus" }]);
    const { calls } = renderWheel();
    // Guests are told what an account adds.
    expect(await screen.findByText(/Con un account la riempiamo/, {}, LAZY)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Riempila con qualcosa che potrebbe piacermi/ }));
    await waitFor(() => expect(readWheel()).toHaveLength(2));
    expect(calls[0]!.body).toEqual({ count: 7, exclude: [] });
    // «Hummus» was already there by hand: only the pesto joins, with why.
    const legend = screen.getByRole("list", { name: "Piatti sulla ruota" });
    expect(legend).toHaveTextContent("Pasta al pesto");
    expect(legend).toHaveTextContent("ti era piaciuta");
    expect(screen.getByText("Aggiunta una ricetta.")).toBeInTheDocument();

    vi.useFakeTimers();
    vi.spyOn(crypto, "getRandomValues").mockImplementation((a) => {
      (a as Uint32Array)[0] = 2 ** 31 + 1; // [0.5, 1) of two entries: the second, the pesto
      return a;
    });
    fireEvent.click(screen.getByRole("button", { name: "Gira la ruota" }));
    expect(screen.getByRole("button", { name: "La ruota gira…" })).toBeDisabled();
    await act(async () => vi.advanceTimersByTime(7000));
    const winner = screen.getByRole("region", { name: "Pasta al pesto" });
    expect(within(winner).getByRole("link", { name: "Apri la ricetta" })).toHaveAttribute("href", `/ricette/${R1}/pasta-al-pesto`);
    expect(screen.getByRole("button", { name: "Rigira" })).toBeEnabled();
  });

  it("checks a recipe that won against today's allergies", async () => {
    writeWheel([
      { id: "a", label: "Pasta al pesto", recipe: { id: R1, slug: "pasta-al-pesto" } },
      { id: "b", label: "Kebab" },
    ]);
    renderWheel({ signedIn: true });
    await screen.findByText(/Come «Sorprendimi»/, {}, LAZY);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.spyOn(crypto, "getRandomValues").mockImplementation((a) => {
      (a as Uint32Array)[0] = 0; // the first slice, the pesto
      return a;
    });
    fireEvent.click(screen.getByRole("button", { name: "Gira la ruota" }));
    await act(async () => vi.advanceTimersByTime(7000));
    // Fake timers keep running with the clock (shouldAdvanceTime), so the recipe query settles.
    const winner = screen.getByRole("region", { name: "Pasta al pesto" });
    await waitFor(() => expect(winner).toHaveTextContent("Contiene: frutta a guscio"), LAZY);
  });
});
