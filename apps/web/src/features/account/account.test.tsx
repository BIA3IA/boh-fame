import type { Me } from "@boh/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { currentReturnTo, signInHref } from "./account.ts";

const ACCOUNT_ME: Me = {
  principalId: "55555555-5555-4555-8555-555555555555",
  kind: "account",
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  account: { provider: "pocketid", email: "persona@example.com" },
  preferences: { locale: "it-IT", theme: "system", version: 0 },
};

function renderAt(path: string, opts: { enabled: boolean; name?: string; me: Me | null }) {
  let me = opts.me;
  const calls: Array<{ url: string; method: string }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push({ url, method });
      const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
      const unauthorized = () => json({ error: { code: "SESSION_REQUIRED", message: "x", fieldErrors: {}, retryable: true, requestId: "r" } }, 401);
      if (url.endsWith("/meta")) return json({ name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: opts.enabled, name: opts.name ?? "PocketID" } });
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
    expect(signInHref("/impostazioni")).toBe("/api/v1/auth/oidc/start?returnTo=%2Fimpostazioni");
    expect(currentReturnTo({ pathname: "/importa", search: "?lotto=abc&accesso=ok" })).toBe("/importa?lotto=abc");
  });
});

describe("account in Settings", () => {
  it("says plainly when sign-in is not configured", async () => {
    renderAt("/impostazioni", { enabled: false, me: null });
    expect(await screen.findByText(/L'accesso con PocketID non è attivo su questo servizio/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Accedi con PocketID" })).toBeNull();
  });

  it("offers «Accedi con PocketID» with a one-line explanation, returning to the same page", async () => {
    renderAt("/impostazioni", { enabled: true, me: null });
    const link = await screen.findByRole("link", { name: "Accedi con PocketID" });
    expect(link).toHaveAttribute("href", "/api/v1/auth/oidc/start?returnTo=%2Fimpostazioni");
    expect(screen.getByText(/ritrovare dispense, preferiti e ricette su tutti i tuoi dispositivi/)).toBeInTheDocument();
  });

  it("shows who is signed in and logs out with a POST, back to guest", async () => {
    const { calls } = renderAt("/impostazioni", { enabled: true, me: ACCOUNT_ME });
    expect(await screen.findByText("persona@example.com")).toBeInTheDocument();
    expect(screen.getByText("Accesso come")).toBeInTheDocument();
    expect(screen.getByText(/legati al tuo account PocketID/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Esci" }));
    expect(calls.some((c) => c.url.endsWith("/auth/logout") && c.method === "POST")).toBe(true);
    const signIn = await screen.findByRole("link", { name: "Accedi con PocketID" });
    expect(screen.queryByText("persona@example.com")).toBeNull();
    await waitFor(() => expect(signIn).toHaveFocus());
  });
});

describe("account without a verified email", () => {
  it("names the provider instead of an address", async () => {
    renderAt("/impostazioni", { enabled: true, me: { ...ACCOUNT_ME, account: { provider: "pocketid", email: null } } });
    expect(await screen.findByText("account PocketID")).toBeInTheDocument();
  });
});

describe("account in the header menu", () => {
  it("uses the provider name the server configured", async () => {
    renderAt("/", { enabled: true, name: "Casa ID", me: null });
    await screen.findByRole("heading", { level: 1 });
    await userEvent.click(screen.getByRole("button", { name: "Altro" }));
    expect(await screen.findByRole("link", { name: "Accedi con Casa ID" })).toHaveAttribute("href", "/api/v1/auth/oidc/start?returnTo=%2F");
  });

  it("puts sign-in on top of «Altro»", async () => {
    renderAt("/", { enabled: true, me: null });
    await screen.findByRole("heading", { level: 1 });
    await userEvent.click(screen.getByRole("button", { name: "Altro" }));
    expect(await screen.findByRole("link", { name: "Accedi con PocketID" })).toHaveAttribute("href", "/api/v1/auth/oidc/start?returnTo=%2F");
  });

  it("shows the signed-in email and «Esci»", async () => {
    renderAt("/", { enabled: true, me: ACCOUNT_ME });
    await screen.findByRole("heading", { level: 1 });
    await userEvent.click(screen.getByRole("button", { name: "Altro" }));
    expect(await screen.findByText("persona@example.com")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Esci" })).toBeInTheDocument();
  });
});

describe("sign-in outcome", () => {
  it("explains a refusal in plain Italian and cleans the address", async () => {
    const { router } = renderAt("/impostazioni?accesso=non-ammesso", { enabled: true, me: null });
    expect(await screen.findByRole("alert")).toHaveTextContent("non è tra quelli ammessi");
    await waitFor(() => expect(router.state.location.search).toBe(""));
  });

  it("confirms a successful sign-in", async () => {
    renderAt("/impostazioni?accesso=ok", { enabled: true, me: ACCOUNT_ME });
    expect(await screen.findByRole("status", { name: "" })).toHaveTextContent("sei dentro");
  });

  it("treats an unknown outcome as a generic error", async () => {
    renderAt("/?accesso=boh", { enabled: true, me: null });
    expect(await screen.findByRole("alert")).toHaveTextContent("Non siamo riusciti a completare l'accesso");
  });
});
