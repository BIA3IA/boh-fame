import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { createMemoryRouter, type RouteObject, RouterProvider } from "react-router";
import { vi } from "vitest";

/** Helpers for component tests: a fake API and a component rendered with its providers. */

export const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export const apiError = (status: number, code: string, message = "Errore finto.") =>
  json({ error: { code, message, fieldErrors: {}, retryable: false, requestId: "r" } }, status);

export type Handler = (init: RequestInit | undefined, url: string) => Response | Promise<Response>;

/** Answers `"METHOD /path"` (without /api/v1 and the query string); anything else is a 404. */
export function stubApi(handlers: Record<string, Handler>) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const path = url.replace(/^\/api\/v1/, "").replace(/\?.*$/, "");
    const handler = handlers[`${init?.method ?? "GET"} ${path}`];
    return handler ? handler(init, url) : apiError(404, "NOT_FOUND", "Non trovato.");
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/** A promise you settle from the test, to hold a request in flight. */
export function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Renders `ui` inside a query client and a memory router (so links and search params work). */
export function renderUi(ui: ReactNode, { path = "/" }: { path?: string } = {}) {
  return renderRoutes([{ path: "*", element: ui }], path);
}

/**
 * Renders the given routes (the app's, for a whole page) at `path`. `staleTime`: how long an answer
 * is good for; the app's is 30 s, and with 0 every page asks again and hides what is out of date.
 */
export function renderRoutes(routes: RouteObject[], path: string, { staleTime = 0 }: { staleTime?: number } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime }, mutations: { retry: false } } });
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const utils = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { ...utils, client, router };
}

/** The rows of the recipe form («Ingredienti», «Procedimento»), the empty last one included: their fields, and what they say. */
export const formRows = (group: "Ingredienti" | "Procedimento") => within(screen.getByRole("group", { name: group })).getAllByRole<HTMLTextAreaElement>("textbox");
export const formRowTexts = (group: "Ingredienti" | "Procedimento") => formRows(group).map((r) => r.value);

/** Something from the «⋯» of row `n` (from 1) of the recipe form: «Sposta su», «Togli»… */
export async function formRowMenu(group: "Ingredienti" | "Procedimento", n: number, action: string) {
  const row = formRows(group)[n - 1]!.closest("li")!;
  await userEvent.click(within(row).getByRole("button", { name: /^Altro, / }));
  await userEvent.click(await screen.findByRole("menuitem", { name: action }));
}
