import type { IngredientRef } from "@boh/contracts";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deferred, json, renderUi, stubApi } from "../../test-utils.tsx";
import { IngredientPicker } from "./IngredientPicker.tsx";

const PASTA = { id: "11111111-1111-4111-8111-111111111111", name: "pasta" };
const PANE = { id: "22222222-2222-4222-8222-222222222222", name: "pane" };

function Harness({ onPick, exclude }: { onPick: (v: IngredientRef | null) => void; exclude?: IngredientRef }) {
  const [value, setValue] = useState<IngredientRef | null>(null);
  return (
    <IngredientPicker
      label="Cerca un ingrediente"
      value={value}
      {...(exclude ? { exclude } : {})}
      onChange={(v) => {
        onPick(v);
        setValue(v);
      }}
    />
  );
}

/** Each query is answered by `answers[q]`: a list, or a deferred to hold it. */
function renderPicker(answers: Record<string, IngredientRef[] | ReturnType<typeof deferred<Response>>>, exclude?: IngredientRef) {
  stubApi({
    "GET /ingredients/suggest": (_init, url) => {
      const q = new URL(url, "http://x").searchParams.get("q") ?? "";
      const a = answers[q] ?? [];
      return Array.isArray(a) ? json({ items: a }) : a.promise;
    },
  });
  const onPick = vi.fn();
  renderUi(<Harness onPick={onPick} {...(exclude ? { exclude } : {})} />);
  return { onPick, input: screen.getByRole("combobox", { name: "Cerca un ingrediente" }) };
}

afterEach(() => vi.unstubAllGlobals());

describe("IngredientPicker", () => {
  it("Enter does not pick a suggestion left from the previous text", async () => {
    const user = userEvent.setup();
    const held = deferred<Response>();
    const { onPick, input } = renderPicker({ pa: [PASTA, PANE], pan: held });
    await user.type(input, "pa");
    expect(await screen.findByRole("option", { name: "pasta" })).toBeInTheDocument();

    await user.type(input, "n{Enter}");
    // «pasta» was the answer for «pa»: not chosen for «pan».
    expect(onPick).not.toHaveBeenCalledWith(PASTA);
    expect(input).toHaveValue("pan");
    expect(input).toHaveAttribute("aria-busy", "true");
    // Past the debounce the request for «pan» is in flight and «pasta» is still on screen
    // (kept as placeholder): Enter still doesn't pick it.
    await act(() => new Promise((r) => setTimeout(r, 300)));
    expect(screen.getByRole("option", { name: "pasta" })).toBeInTheDocument();
    await user.keyboard("{Enter}");
    expect(onPick).not.toHaveBeenCalledWith(PASTA);

    await act(async () => held.resolve(json({ items: [PANE] })));
    await waitFor(() => expect(screen.queryByRole("option", { name: "pasta" })).toBeNull());
    await user.keyboard("{Enter}");
    expect(onPick).toHaveBeenLastCalledWith(PANE);
  });

  it("says «Non conosciamo» only about the text on screen, once its answer is in", async () => {
    const user = userEvent.setup();
    const held = deferred<Response>();
    const { input } = renderPicker({ zz: [], zzz: held });
    await user.type(input, "zz");
    expect(await screen.findByText(/Non conosciamo «zz»/)).toBeInTheDocument();
    await user.type(input, "z");
    expect(screen.queryByText(/Non conosciamo/)).toBeNull();
    await new Promise((r) => setTimeout(r, 300));
    expect(screen.queryByText(/Non conosciamo/)).toBeNull();
    await act(async () => held.resolve(json({ items: [] })));
    expect(await screen.findByText(/Non conosciamo «zzz»/)).toBeInTheDocument();
  });

  it("never proposes the excluded food, and doesn't call it unknown", async () => {
    const user = userEvent.setup();
    const { onPick, input } = renderPicker({ pa: [PASTA, PANE], pas: [PASTA] }, PASTA);
    await user.type(input, "pa");
    expect(await screen.findByRole("option", { name: "pane" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "pasta" })).toBeNull();
    await user.type(input, "s");
    expect(await screen.findByText(/Con «pas» troviamo solo «pasta», che hai già scelto/)).toBeInTheDocument();
    await user.keyboard("{Enter}");
    expect(onPick).not.toHaveBeenCalledWith(PASTA);
  });

  it("ArrowDown before the suggestions arrive still leaves the first one active", async () => {
    const user = userEvent.setup();
    const { onPick, input } = renderPicker({ pa: [PASTA, PANE] });
    await user.type(input, "pa{ArrowDown}");
    const first = await screen.findByRole("option", { name: "pasta" });
    expect(first).toHaveAttribute("aria-selected", "true");
    expect(input).toHaveAttribute("aria-activedescendant", first.id);
    await user.keyboard("{Enter}");
    expect(onPick).toHaveBeenLastCalledWith(PASTA);
  });
});
