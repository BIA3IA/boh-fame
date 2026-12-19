import type { RecipeSummary } from "@boh/contracts";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { apiError, json, renderRoutes, stubApi } from "../../test-utils.tsx";

const meta = { name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } };

const summary = (n: number, title: string): RecipeSummary => ({
  id: `8888888${n}-8888-4888-8888-888888888888`,
  slug: `ricetta-${n}`,
  title,
  description: null,
  visibility: "public",
  status: "ready",
  isOwn: false,
  isFavorite: false,
  attribution: { sourceKey: "manual", sourceName: "Prova", author: null, url: null },
  imageUrl: null,
  imageAlt: null,
  categories: ["primi"],
  difficulty: "easy",
  times: { prepMinutes: 10, cookMinutes: 20, restMinutes: null, activeMinutes: null, totalMinutes: 30, totalIsDerived: false },
  yield: { raw: "4 persone", kind: "servings", value: "4" },
  ingredientCount: 3,
  dietary: null,
});

const ALL = [summary(1, "Pasta al pesto"), summary(2, "Pasta e ceci"), summary(3, "Torta di mele")];

function renderCatalog(path: string) {
  const fetchMock = stubApi({
    "GET /meta": () => json(meta),
    "GET /me": () => apiError(401, "SESSION_REQUIRED"),
    "GET /recipes": (_init, url) => {
      const q = new URL(url, "http://x").searchParams.get("q") ?? "";
      return json({ items: ALL.filter((r) => r.title.toLowerCase().includes(q.toLowerCase())), nextCursor: null });
    },
  });
  return { ...renderRoutes(routes, path), fetchMock };
}

const search = () => screen.getByRole("searchbox", { name: "Cerca ricette" });

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

describe("«Boh, tutte le ricette» search box", { timeout: 20_000 }, () => {
  it("follows the URL when it changes from outside: the link clears it, back brings it back", async () => {
    const user = userEvent.setup();
    const { router } = renderCatalog("/ricette?q=pasta");
    await waitFor(() => expect(search()).toHaveValue("pasta"), { timeout: 8000 });
    expect(await screen.findByText("Pasta e ceci")).toBeInTheDocument();

    // What the header's «Boh, tutte le ricette» does.
    await act(() => router.navigate("/ricette"));
    expect(search()).toHaveValue("");
    // Past the 300 ms debounce, the old text is not written back.
    await act(() => new Promise((r) => setTimeout(r, 450)));
    expect(search()).toHaveValue("");
    expect(router.state.location.search).toBe("");
    expect(await screen.findByText("Torta di mele")).toBeInTheDocument();

    await act(() => router.navigate(-1));
    expect(search()).toHaveValue("pasta");
    await act(() => new Promise((r) => setTimeout(r, 450)));
    expect(new URLSearchParams(router.state.location.search).get("q")).toBe("pasta");

    // Typing still goes to the URL once the debounce settles.
    await user.clear(search());
    await user.type(search(), "torta");
    await waitFor(() => expect(new URLSearchParams(router.state.location.search).get("q")).toBe("torta"));
    expect(search()).toHaveValue("torta");
  });

  it("tells screen readers how many recipes in one short line", async () => {
    renderCatalog("/ricette?q=pasta");
    const status = await screen.findByText("2 ricette", {}, { timeout: 8000 });
    expect(status).toHaveAttribute("role", "status");
  });
});
