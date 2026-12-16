import type { Me } from "@boh/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { currentReturnTo, googleStartHref } from "./account.ts";

const ACCOUNT_ME: Me = {
  principalId: "55555555-5555-4555-8555-555555555555",
  kind: "account",
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  account: { provider: "google", email: "persona@example.com" },
  preferences: { locale: "it-IT", theme: "system", version: 0 },
};

function renderAt(path: string, opts: { google: boolean; me: Me | null }) {
  let me = opts.me;
  const calls: Array<{ url: string; method: string }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push({ url, method });
      const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
      const unauthorized = () => json({ error: { code: "SESSION_REQUIRED", message: "x", fieldErrors: {}, retryable: true, requestId: "r" } }, 401);
      if (url.endsWith("/meta")) return json({ name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { google: opts.google } });
      if (url.endsWith("/me")) return me ? json(me) : unauthorized();
      if (url.endsWith("/auth/logout") && method === "POST") {
        me = null;
        return new Response(null, { status: 204 });
      }
      if (url.endsWith("/pantries")) return me ? json({ items: [] }) : unauthorized();
      return json({}, 404);
    }),
  );
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router, calls };
}

afterEach(() => vi.unstubAllGlobals());

describe("sign-in helpers", () => {
  it("builds the start link with an encoded return path, dropping a stale outcome", () => {
    expect(googleStartHref("/impostazioni")).toBe("/api/v1/auth/google/start?returnTo=%2Fimpostazioni");
    expect(currentReturnTo({ pathname: "/importa", search: "?lotto=abc&accesso=ok" })).toBe("/importa?lotto=abc");
  });
});

describe("account in Settings", () => {
  it("says plainly when Google sign-in is not configured", async () => {
    renderAt("/impostazioni", { google: false, me: null });
    expect(await screen.findByText(/L'accesso con Google non è attivo su questo servizio/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Accedi con Google" })).toBeNull();
  });

  it("offers «Accedi con Google» with a one-line explanation, returning to the same page", async () => {
    renderAt("/impostazioni", { google: true, me: null });
    const link = await screen.findByRole("link", { name: "Accedi con Google" });
    expect(link).toHaveAttribute("href", "/api/v1/auth/google/start?returnTo=%2Fimpostazioni");
    expect(screen.getByText(/ritrovare dispense, preferiti e ricette su tutti i tuoi dispositivi/)).toBeInTheDocument();
  });

  it("shows who is signed in and logs out with a POST, back to guest", async () => {
    const { calls } = renderAt("/impostazioni", { google: true, me: ACCOUNT_ME });
    expect(await screen.findByText("persona@example.com")).toBeInTheDocument();
    expect(screen.getByText("Accesso come")).toBeInTheDocument();
    expect(screen.getByText(/legati al tuo account Google/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Esci" }));
    expect(calls.some((c) => c.url.endsWith("/auth/logout") && c.method === "POST")).toBe(true);
    const signIn = await screen.findByRole("link", { name: "Accedi con Google" });
    expect(screen.queryByText("persona@example.com")).toBeNull();
    await waitFor(() => expect(signIn).toHaveFocus());
  });
});

describe("account in the header menu", () => {
  it("puts sign-in on top of «Altro»", async () => {
    renderAt("/", { google: true, me: null });
    await screen.findByRole("heading", { level: 1 });
    await userEvent.click(screen.getByRole("button", { name: "Altro" }));
    expect(await screen.findByRole("link", { name: "Accedi con Google" })).toHaveAttribute("href", "/api/v1/auth/google/start?returnTo=%2F");
  });

  it("shows the signed-in email and «Esci»", async () => {
    renderAt("/", { google: true, me: ACCOUNT_ME });
    await screen.findByRole("heading", { level: 1 });
    await userEvent.click(screen.getByRole("button", { name: "Altro" }));
    expect(await screen.findByText("persona@example.com")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Esci" })).toBeInTheDocument();
  });
});

describe("sign-in outcome", () => {
  it("explains a refusal in plain Italian and cleans the address", async () => {
    const { router } = renderAt("/impostazioni?accesso=non-ammesso", { google: true, me: null });
    expect(await screen.findByRole("alert")).toHaveTextContent("non è tra quelli ammessi");
    await waitFor(() => expect(router.state.location.search).toBe(""));
  });

  it("confirms a successful sign-in", async () => {
    renderAt("/impostazioni?accesso=ok", { google: true, me: ACCOUNT_ME });
    expect(await screen.findByRole("status", { name: "" })).toHaveTextContent("sei dentro");
  });

  it("treats an unknown outcome as a generic error", async () => {
    renderAt("/?accesso=boh", { google: true, me: null });
    expect(await screen.findByRole("alert")).toHaveTextContent("Non siamo riusciti a completare l'accesso");
  });
});
