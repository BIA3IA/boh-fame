import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";

const meta = { name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } };
const later = new Date(Date.now() + 86_400_000).toISOString();
const room = (id: string, name: string, state: string, expiresAt = later) => ({ id, name, mode: "vote", state, role: "host", memberCount: 2, expiresAt });

function renderWith(rooms: unknown[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.endsWith("/meta")) return new Response(JSON.stringify(meta), { status: 200 });
      if (url.endsWith("/rooms")) return new Response(JSON.stringify({ items: rooms }), { status: 200 });
      return new Response("{}", { status: 404 });
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: ["/gruppi"] })} />
    </QueryClientProvider>,
  );
}

beforeEach(() => vi.unstubAllGlobals());
afterEach(() => vi.unstubAllGlobals());

describe("/gruppi rooms list", () => {
  it("lists only the rooms still open, not the closed or expired ones", async () => {
    renderWith([
      room("11111111-1111-4111-8111-111111111111", "Cena aperta", "lobby"),
      room("22222222-2222-4222-8222-222222222222", "Cena chiusa", "closed"),
      room("33333333-3333-4333-8333-333333333333", "Cena scaduta", "expired"),
      room("44444444-4444-4444-8444-444444444444", "Scaduta adesso", "voting", new Date(Date.now() - 1000).toISOString()),
    ]);
    expect(await screen.findByRole("heading", { name: "La tua stanza aperta" }, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Cena aperta" })).toBeInTheDocument();
    for (const name of ["Cena chiusa", "Cena scaduta", "Scaduta adesso"]) expect(screen.queryByRole("link", { name })).toBeNull();
  });

  it("says «stanze» with more than one, and nothing at all with none open", async () => {
    renderWith([room("11111111-1111-4111-8111-111111111111", "Una", "lobby"), room("22222222-2222-4222-8222-222222222222", "Due", "voting")]);
    expect(await screen.findByRole("heading", { name: "Le tue stanze aperte" }, { timeout: 3000 })).toBeInTheDocument();
  });

  it("shows no rooms section when none is open", async () => {
    renderWith([room("22222222-2222-4222-8222-222222222222", "Cena chiusa", "closed")]);
    await screen.findByRole("heading", { level: 1, name: "Boh, decidiamo insieme" }, { timeout: 3000 });
    expect(screen.queryByRole("heading", { name: /stanz[ae] apert/ })).toBeNull();
  });
});

describe("/gruppi «Ti hanno invitato?»", () => {
  it("announces a wrong code, and forgets the error as soon as you type again", async () => {
    const user = userEvent.setup();
    renderWith([]);
    const field = await screen.findByLabelText("Link o codice dell'invito", {}, { timeout: 5000 });
    await user.type(field, "boh");
    await user.click(screen.getByRole("button", { name: "Apri l'invito" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Questo non sembra un invito");
    expect(field).toHaveAttribute("aria-invalid", "true");
    await user.type(field, "x");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(field).not.toHaveAttribute("aria-invalid");
  });
});
