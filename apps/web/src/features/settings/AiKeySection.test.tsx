import type { AiKeyInfo, AiKeyStatus } from "@boh/contracts";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiError, type Handler, json, renderUi, stubApi } from "../../test-utils.tsx";
import { AiKeySection } from "./AiKeySection.tsx";

const KEY = "sk-ant-finta-0123456789-abcd";
const meta = { name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } };
const me = {
  principalId: "99999999-9999-4999-8999-999999999999",
  kind: "account",
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  account: { provider: "pocketid", email: null },
  preferences: { locale: "it-IT", theme: "system", version: 0 },
};
const none: AiKeyStatus = { available: true, key: null };
const saved = (over: Partial<AiKeyInfo> = {}): AiKeyStatus => ({ available: true, key: { provider: "anthropic", last4: "abcd", savedAt: "2026-12-22T10:00:00.000Z", state: "ok", ...over } });
const api = (handlers: Record<string, Handler>, who: unknown = me) => stubApi({ "GET /meta": () => json(meta), "GET /me": () => json(who), ...handlers });
const slow = { timeout: 5000 };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("«Chiave AI» in Settings", () => {
  it("says what it is for, who pays and where to get one, and saves it without keeping it", async () => {
    const user = userEvent.setup();
    const fetched = api({ "GET /me/ai-key": () => json(none), "PUT /me/ai-key": () => json(saved()) });
    const { client } = renderUi(<AiKeySection />);
    await user.click(await screen.findByRole("button", { name: "Aggiungi la chiave" }, slow));
    const field = screen.getByLabelText("La tua chiave");
    expect(field).toHaveFocus();
    expect(field).toHaveAttribute("type", "password");
    expect(field).toHaveAttribute("autocomplete", "off");
    expect(screen.getByText(/importare le ricette dai video TikTok/)).toHaveTextContent("sul tuo conto Anthropic");
    expect(screen.getByRole("link", { name: "Apri la console di Anthropic" })).toHaveAttribute("href", "https://platform.claude.com/settings/keys");
    expect(screen.getByRole("button", { name: "Salva la chiave" })).toBeDisabled();
    await user.type(field, `  ${KEY} `);
    await user.click(screen.getByRole("button", { name: "Salva la chiave" }));
    const answer = await screen.findByText("Chiave salvata, finisce con …abcd");
    expect(answer).toHaveFocus();
    expect(JSON.parse(String(fetched.mock.calls.find(([, i]) => i?.method === "PUT")![1]!.body))).toEqual({ provider: "anthropic", key: KEY });
    expect(screen.queryByLabelText("La tua chiave")).toBeNull();
    // Not in the page, nor in what the page remembers.
    expect(document.body.innerHTML).not.toContain(KEY);
    await waitFor(() => expect(JSON.stringify(client.getMutationCache().getAll().map((m) => m.state))).not.toContain(KEY));
    expect(JSON.stringify(client.getQueryCache().getAll().map((q) => q.state))).not.toContain(KEY);
  });

  it("says next to the field why a key is not accepted, and keeps it there to fix", async () => {
    const user = userEvent.setup();
    const why = "Anthropic non accetta questa chiave: controlla di averla copiata tutta e che sia ancora attiva.";
    api({
      "GET /me/ai-key": () => json(none),
      "PUT /me/ai-key": () => json({ error: { code: "VALIDATION_FAILED", message: "Controlla i dati.", fieldErrors: { key: [why] }, retryable: false, requestId: "r" } }, 422),
    });
    renderUi(<AiKeySection />);
    await user.click(await screen.findByRole("button", { name: "Aggiungi la chiave" }, slow));
    const field = screen.getByLabelText("La tua chiave");
    await user.type(field, KEY);
    await user.click(screen.getByRole("button", { name: "Salva la chiave" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(why);
    expect(field).toHaveAccessibleDescription(expect.stringContaining(why));
    expect(field).toHaveValue(KEY);
    expect(field).toHaveFocus();
    await user.type(field, "x");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("«Sostituisci» opens the field, «Annulla» leaves the old key as it was", async () => {
    const user = userEvent.setup();
    const fetched = api({ "GET /me/ai-key": () => json(saved()) });
    renderUi(<AiKeySection />);
    await user.click(await screen.findByRole("button", { name: "Sostituisci" }, slow));
    expect(screen.getByLabelText("La chiave nuova")).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Annulla" }));
    expect(screen.queryByLabelText("La chiave nuova")).toBeNull();
    expect(screen.getByText("Chiave salvata, finisce con …abcd")).toBeInTheDocument();
    expect(fetched.mock.calls.every(([, i]) => (i?.method ?? "GET") === "GET")).toBe(true);
  });

  it("«Togli» asks first, then says it is gone and offers to add one again", async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    const fetched = api({ "GET /me/ai-key": () => json(saved()), "DELETE /me/ai-key": () => json(none) });
    renderUi(<AiKeySection />);
    const remove = await screen.findByRole("button", { name: "Togli" }, slow);
    await user.click(remove);
    expect(fetched.mock.calls.some(([, i]) => i?.method === "DELETE")).toBe(false);
    await user.click(remove);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(await screen.findByText(/^Chiave tolta/)).toHaveFocus();
    expect(screen.getByRole("button", { name: "Aggiungi la chiave" })).toBeInTheDocument();
  });

  it("the field is closed until asked for, open for who comes from «Aggiungi la chiave» elsewhere", async () => {
    const user = userEvent.setup();
    api({ "GET /me/ai-key": () => json(none) });
    const first = renderUi(<AiKeySection />);
    const add = await screen.findByRole("button", { name: "Aggiungi la chiave" }, slow);
    expect(screen.queryByLabelText("La tua chiave")).toBeNull();
    await user.click(add);
    await user.click(screen.getByRole("button", { name: "Annulla" }));
    expect(screen.queryByLabelText("La tua chiave")).toBeNull();
    expect(screen.getByRole("button", { name: "Aggiungi la chiave" })).toHaveFocus();
    first.unmount();
    renderUi(<AiKeySection />, { path: "/impostazioni#chiave-ai" });
    expect(await screen.findByLabelText("La tua chiave", {}, slow)).toBeInTheDocument();
  });

  it("a refused key says so with «Sostituisci»; one the server cannot read asks for it again", async () => {
    api({ "GET /me/ai-key": () => json(saved({ state: "refused" })) });
    const first = renderUi(<AiKeySection />);
    expect(await screen.findByText(/Anthropic l'ha rifiutata/, {}, slow)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sostituisci" })).toBeInTheDocument();
    first.unmount();
    api({ "GET /me/ai-key": () => json(saved({ state: "unreadable" })) });
    renderUi(<AiKeySection />);
    expect(await screen.findByText(/Non riusciamo più a leggerla/, {}, slow)).toBeInTheDocument();
    expect(screen.getByLabelText("La tua chiave")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Sostituisci" })).toBeNull();
  });

  it("shows no field where the server cannot keep keys, nor to guests", async () => {
    api({ "GET /me/ai-key": () => json({ available: false, key: null }) });
    const first = renderUi(<AiKeySection />);
    expect(await screen.findByText(/Per ora le chiavi non si possono usare/, {}, slow)).toBeInTheDocument();
    expect(document.querySelector("input")).toBeNull();
    first.unmount();
    const asked = api({ "GET /me/ai-key": () => json(none) }, { ...me, kind: "guest", account: null });
    renderUi(<AiKeySection />);
    expect(await screen.findByText(/serve prima un account/, {}, slow)).toBeInTheDocument();
    expect(document.querySelector("input")).toBeNull();
    expect(asked.mock.calls.some(([u]) => u.includes("ai-key"))).toBe(false);
  });

  it("an error reading or removing it is said, not swallowed", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    api({ "GET /me/ai-key": () => json(saved()), "DELETE /me/ai-key": () => apiError(500, "INTERNAL", "Qualcosa è andato storto.") });
    renderUi(<AiKeySection />);
    fireEvent.click(await screen.findByRole("button", { name: "Togli" }, slow));
    expect(await screen.findByText(/Qualcosa è andato storto/)).toBeInTheDocument();
    expect(screen.getByText("Chiave salvata, finisce con …abcd")).toBeInTheDocument();
  });
});
