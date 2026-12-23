import type { CookingProgress, CookingTimer, Me, RecipeDetail } from "@boh/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { ENGLISH, fakeSpeech, ITALIAN } from "./fake-speech.ts";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const RECIPE = id(1);
const VERSION = id(2);
const STEPS = [id(11), id(12), id(13)];

const ACCOUNT_ME: Me = {
  principalId: id(5),
  kind: "account",
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  account: { provider: "pocketid", email: "persona@example.com" },
  preferences: { locale: "it-IT", theme: "system", version: 0 },
  personalVoice: false,
};

const versionRef = { id: VERSION, revision: 1, createdAt: "2026-12-18T10:00:00.000Z" };
const recipe = {
  id: RECIPE,
  slug: "pasta-al-forno",
  title: "Pasta al forno",
  description: null,
  visibility: "public",
  status: "ready",
  isOwn: false,
  isFavorite: false,
  attribution: { sourceKey: "own", sourceName: "Boh, fame.", author: null, url: null },
  imageUrl: null,
  imageAlt: null,
  categories: ["primi"],
  difficulty: "easy",
  times: { prepMinutes: 10, cookMinutes: 30, restMinutes: null, activeMinutes: null, totalMinutes: 40, totalIsDerived: false },
  yield: { raw: "2 persone", kind: "servings", value: "2" },
  version: 0,
  currentVersion: versionRef,
  shownVersion: versionRef,
  versions: [versionRef],
  occasions: [],
  attributes: [],
  ingredients: [],
  steps: STEPS.map((stepId, i) => ({ id: stepId, section: null, text: `Passaggio numero ${i + 1}.`, timerSeconds: null })),
  capabilities: { canEdit: false, canScale: false, canShowInstructions: true, canShowImage: false },
} as unknown as RecipeDetail;

const timer = (over: Partial<CookingTimer>): CookingTimer => ({
  id: "t1",
  label: "Passo 1 · 20 min",
  stepId: STEPS[0]!,
  durationSeconds: 1200,
  endsAt: new Date(Date.now() + 600_000).toISOString(),
  pausedRemainingSeconds: null,
  ...over,
});

let view: ReturnType<typeof render>;

/** The API double: an account on the last step, with the timers given. */
function renderCook(timers: CookingTimer[], saving?: Promise<void>, lastStep?: string) {
  const shown = lastStep ? { ...recipe, steps: recipe.steps!.map((st, i) => (i === 2 ? { ...st, text: lastStep } : st)) } : recipe;
  const records: unknown[] = [];
  const progress: CookingProgress = { recipeVersionId: VERSION, stepIndex: 2, timers, version: 0, updatedAt: "2026-12-18T10:00:00.000Z" };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
      if (url.endsWith("/meta")) return json({ name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } });
      if (url.endsWith("/me") || url.endsWith("/sessions/guest")) return json(ACCOUNT_ME);
      if (url.endsWith(`/recipes/${RECIPE}`)) return json(shown);
      if (url.includes("/cooking-progress/")) return json(progress);
      if (url.endsWith("/pantries")) return json([]);
      if (url.includes("/sales-contexts")) return json({ items: [] });
      if (url.endsWith("/cooking-records") && method === "POST") {
        const body = JSON.parse(String(init?.body)) as { feedback: string | null; note: string | null };
        records.push(body);
        await saving;
        return json(
          {
            record: { id: id(90 + records.length), recipeId: RECIPE, recipeVersionId: VERSION, title: recipe.title, recipe: null, servings: null, cookedAt: "2026-12-18T12:00:00.000Z", feedback: body.feedback, note: body.note, consumption: null, version: 0 },
            replayed: false,
            pantry: null,
          },
          201,
        );
      }
      return json({}, 404);
    }),
  );
  view = render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: [`/cucina/${RECIPE}`] })} />
    </QueryClientProvider>,
  );
  return records;
}

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "wakeLock");
  sessionStorage.clear();
  localStorage.clear();
});

describe("«Com'è andata?» at the end of cooking", () => {
  it("keeps what was typed when going back to the steps, and saves once: no way back after", async () => {
    const records = renderCook([]);
    await userEvent.click(await screen.findByRole("button", { name: "Ho finito" }));
    const card = await screen.findByRole("region", { name: "Com'è andata?" });
    await userEvent.type(within(card).getByLabelText(/Nota privata/), "meno sale");

    // Back to the steps: the focus goes to the step's heading, the note waits.
    await userEvent.click(screen.getByRole("button", { name: "Torna ai passaggi" }));
    await waitFor(() => expect(screen.getByRole("heading", { name: /Passo 3 di 3/ })).toHaveFocus());
    await userEvent.click(screen.getByRole("button", { name: "Ho finito" }));
    expect(within(screen.getByRole("region", { name: "Com'è andata?" })).getByLabelText(/Nota privata/)).toHaveValue("meno sale");

    await userEvent.click(screen.getByRole("button", { name: "Salva" }));
    expect(await screen.findByRole("heading", { name: "Buon appetito!" })).toBeInTheDocument();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ note: "meno sale" });
    // Saved: the cooking is over, so no second record (and no second pantry deduction).
    expect(screen.queryByRole("button", { name: "Torna ai passaggi" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Ho finito" })).toBeNull();
  });

  it("shows the saved card again when the save ends after going back to the steps", async () => {
    let done = () => {};
    const records = renderCook([], new Promise<void>((resolve) => (done = resolve)));
    await userEvent.click(await screen.findByRole("button", { name: "Ho finito" }));
    await userEvent.click(await screen.findByRole("button", { name: "Salva" }));
    await waitFor(() => expect(records).toHaveLength(1));
    // Back to the steps while the save is on its way: once it lands, the cooking is over.
    await userEvent.click(screen.getByRole("button", { name: "Torna ai passaggi" }));
    done();
    expect(await screen.findByRole("heading", { name: "Buon appetito!" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Ho finito" })).toBeNull();
    expect(records).toHaveLength(1);
  });

  it("keeps running timers and the alarm of a finished one in sight", async () => {
    renderCook([timer({}), timer({ id: "t2", label: "Passo 2 · 5 min", stepId: STEPS[1]!, durationSeconds: 300, endsAt: new Date(Date.now() - 1000).toISOString() })]);
    await userEvent.click(await screen.findByRole("button", { name: "Ho finito" }));
    expect(await screen.findByRole("region", { name: "Com'è andata?" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Timer «Passo 2 · 5 min» finito!");
    const list = screen.getByRole("region", { name: "Timer" });
    expect(list).toHaveTextContent("Passo 1 · 20 min");
    expect(within(list).getByRole("button", { name: /Pausa/ })).toBeInTheDocument();
    // The steps are not here, so neither is the way to them from a timer.
    expect(within(list).queryByRole("button", { name: /Vai al passo/ })).toBeNull();
  });
});

describe("the step's timer, only when there is something to wait for", () => {
  it("shows the clock for a wait written in the step", async () => {
    renderCook([], undefined, "Infornate e cuocete per 20 minuti.");
    const clock = await screen.findByRole("region", { name: "Timer del passo" });
    expect(clock).toHaveTextContent("20:00");
    expect(screen.queryByRole("button", { name: "Aggiungi un timer" })).toBeNull();
  });

  it("has no clock for an action, but one tap gives it with the quick minutes focused", async () => {
    renderCook([], undefined, "Tritate i pistacchi in 2 minuti con il mixer.");
    await userEvent.click(await screen.findByRole("button", { name: "Aggiungi un timer" }));
    const clock = screen.getByRole("region", { name: "Timer del passo" });
    expect(within(clock).getByRole("button", { name: "5" })).toHaveFocus();
    expect(within(clock).getByRole("button", { name: "Avvia" })).toBeDisabled();
  });

  it("keeps the clock of a running timer on a step without a wait, and after «Azzera»", async () => {
    renderCook([timer({ stepId: STEPS[2]! })]);
    const clock = await screen.findByRole("region", { name: "Timer del passo" });
    expect(within(clock).getByRole("button", { name: /Pausa/ })).toBeInTheDocument();
    await userEvent.click(within(clock).getByRole("button", { name: "Azzera" }));
    const again = screen.getByRole("region", { name: "Timer del passo" });
    expect(within(again).getByRole("button", { name: "5" })).toHaveFocus();
  });

  it("is ready to start again after «Azzera» when the minutes were chosen here", async () => {
    renderCook([], undefined, "Tritate i pistacchi in 2 minuti con il mixer.");
    await userEvent.click(await screen.findByRole("button", { name: "Aggiungi un timer" }));
    await userEvent.click(screen.getByRole("button", { name: "10" }));
    await userEvent.click(screen.getByRole("button", { name: "Avvia" }));
    await userEvent.click(await screen.findByRole("button", { name: "Azzera" }));
    expect(screen.getByRole("button", { name: "10" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Avvia" })).toHaveFocus();
  });
});

describe("«Leggi i passi»", () => {
  const toggle = () => screen.findByRole("switch", { name: /Leggi i passi/ });

  it("is off at first and says nothing", async () => {
    const speech = fakeSpeech([ITALIAN]);
    renderCook([]);
    expect(await toggle()).not.toBeChecked();
    await userEvent.click(screen.getByRole("button", { name: "Indietro" }));
    expect(speech.spoken).toEqual([]);
    expect(screen.queryByRole("button", { name: "Rileggi" })).toBeNull();
  });

  it("reads the step at once, and a change of step stops it and reads the new one", async () => {
    const speech = fakeSpeech([ITALIAN]);
    renderCook([]);
    await userEvent.click(await toggle());
    expect(speech.spoken).toEqual([{ text: "Passo 3.", voice: "it-IT" }]);
    speech.start();
    expect(screen.getByRole("button", { name: "Ferma" })).toBeInTheDocument();

    // The focus is still on the switch: the arrows work from there too.
    await userEvent.keyboard("{ArrowLeft}");
    expect(speech.cancel).toHaveBeenCalled();
    expect(speech.speaking()).toBe("Passo 2.");
    speech.finish();
    expect(speech.texts()).toEqual(["Passo 3.", "Passo 2.", "Passaggio numero 2."]);

    // Over: «Rileggi» says it again, «Ferma» stops it.
    await userEvent.click(screen.getByRole("button", { name: "Rileggi" }));
    speech.start();
    await userEvent.click(screen.getByRole("button", { name: "Ferma" }));
    expect(speech.speaking()).toBeNull();
    expect(screen.getByRole("button", { name: "Rileggi" })).toBeInTheDocument();
  });

  it("stops when switched off, on «Ho finito» and when leaving the page", async () => {
    const speech = fakeSpeech([ITALIAN]);
    renderCook([]);
    await userEvent.click(await toggle());
    await userEvent.click(await toggle());
    expect(speech.speaking()).toBeNull();
    await userEvent.click(await toggle());
    expect(speech.speaking()).toBe("Passo 3.");
    await userEvent.click(screen.getByRole("button", { name: "Ho finito" }));
    expect(speech.speaking()).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Torna ai passaggi" }));
    expect(speech.speaking()).toBe("Passo 3.");
    view.unmount();
    expect(speech.speaking()).toBeNull();
  });

  it("says in words what the icon just did, for a moment", async () => {
    fakeSpeech([ITALIAN]);
    renderCook([]);
    await userEvent.click(await toggle());
    expect(screen.getByText("Leggo i passi")).toBeVisible();
    await userEvent.click(await toggle());
    expect(screen.getByText("Non leggo più i passi")).toBeVisible();
    await waitFor(() => expect(screen.queryByText("Non leggo più i passi")).toBeNull(), { timeout: 4000 });
  });

  it("shows the words of one switch at a time", async () => {
    fakeSpeech([ITALIAN]);
    const lock = () => Promise.resolve(Object.assign(new EventTarget(), { released: false, release: () => Promise.resolve() }));
    Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request: lock } });
    renderCook([]);
    await userEvent.click(await screen.findByRole("switch", { name: "Schermo acceso" }));
    expect(screen.getByText("Lo schermo resta acceso")).toBeVisible();
    await userEvent.click(await toggle());
    expect(screen.getByText("Leggo i passi")).toBeVisible();
    expect(screen.queryByText("Lo schermo resta acceso")).toBeNull();
  });

  it("remembers the choice and starts when the voices arrive late", async () => {
    localStorage.setItem("bohfame.cookVoice", "1");
    const speech = fakeSpeech([]);
    renderCook([]);
    expect(await toggle()).toBeChecked();
    expect(speech.spoken).toEqual([]);
    speech.voicesArrive([ENGLISH, ITALIAN]);
    expect(speech.spoken).toEqual([{ text: "Passo 3.", voice: "it-IT" }]);
  });

  it("never reads Italian with a foreign voice, and says why", async () => {
    const speech = fakeSpeech([ENGLISH]);
    renderCook([]);
    await userEvent.click(await toggle());
    expect(screen.getByText(/non c'è una voce italiana/)).toBeVisible();
    expect(screen.getByText(/non c'è una voce italiana/)).toHaveAttribute("role", "status");
    expect(await toggle()).toHaveAccessibleDescription(/voce italiana/);
    expect(screen.queryByRole("button", { name: "Rileggi" })).toBeNull();
    expect(speech.spoken).toEqual([]);
  });

  it("is disabled, with the reason, where the browser cannot speak", async () => {
    renderCook([]);
    expect(await toggle()).toBeDisabled();
    expect(await toggle()).toHaveAccessibleName(/Leggi i passi: non supportato/);
  });

  it("names a finished timer after the step", async () => {
    localStorage.setItem("bohfame.cookVoice", "1");
    const speech = fakeSpeech([ITALIAN]);
    renderCook([timer({ label: "Passo 1 · 5 min", endsAt: new Date(Date.now() - 1000).toISOString() })]);
    await screen.findByRole("alert");
    await new Promise((r) => setTimeout(r, 50));
    expect(speech.speaking()).toBe("Passo 3.");
    speech.finish();
    expect(speech.texts()).toEqual(["Passo 3.", "Passaggio numero 3.", "Timer finito: Passo 1, 5 minuti."]);
  });

  const finished = () => timer({ label: "Passo 1 · 5 min", endsAt: new Date(Date.now() - 1000).toISOString() });
  const pause = () => new Promise((r) => setTimeout(r, 50));

  it("names a timer that finished while the voices were loading, after the step", async () => {
    localStorage.setItem("bohfame.cookVoice", "1");
    const speech = fakeSpeech([]);
    renderCook([finished()]);
    await screen.findByRole("alert");
    await pause();
    speech.voicesArrive([ITALIAN]);
    speech.finish();
    expect(speech.texts()).toEqual(["Passo 3.", "Passaggio numero 3.", "Timer finito: Passo 1, 5 minuti."]);
  });

  it("does not name a timer after «Azzera», nor after «Ferma»", async () => {
    localStorage.setItem("bohfame.cookVoice", "1");
    const speech = fakeSpeech([ITALIAN]);
    renderCook([finished()]);
    await screen.findByRole("alert");
    await pause();
    await userEvent.click(screen.getByRole("button", { name: /Azzera/ }));
    speech.finish();
    expect(speech.texts()).toEqual(["Passo 3.", "Passaggio numero 3."]);
    view.unmount();

    sessionStorage.clear();
    const again = fakeSpeech([ITALIAN]);
    renderCook([finished()]);
    await screen.findByRole("alert");
    await pause();
    again.start();
    await userEvent.click(screen.getByRole("button", { name: "Ferma" }));
    await pause();
    expect(again.texts()).toEqual(["Passo 3."]);
  });

  it("says nothing more after «Ho finito», even if a timer ends", async () => {
    localStorage.setItem("bohfame.cookVoice", "1");
    const speech = fakeSpeech([ITALIAN]);
    renderCook([timer({ endsAt: new Date(Date.now() + 1500).toISOString() })]);
    await userEvent.click(await screen.findByRole("button", { name: "Ho finito" }));
    const before = speech.spoken.length;
    await screen.findByRole("alert", {}, { timeout: 5000 });
    await pause();
    expect(speech.spoken).toHaveLength(before);
  });
});
