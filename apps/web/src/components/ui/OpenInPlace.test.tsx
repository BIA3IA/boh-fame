import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Disclosure } from "./Disclosure.tsx";
import { OpenInPlace } from "./OpenInPlace.tsx";

describe("OpenInPlace", () => {
  it("opens the form on its first field, and «Annulla» gives the focus back to the button", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(
      <OpenInPlace label="Crea un'altra casa" onOpenChange={onOpenChange}>
        {(close) => (
          <form>
            <input aria-label="Nome" />
            <button type="button" onClick={close}>
              Annulla
            </button>
          </form>
        )}
      </OpenInPlace>,
    );
    expect(document.body).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Crea un'altra casa" }));
    expect(screen.getByRole("region", { name: "Crea un'altra casa" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Nome" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Annulla" }));
    expect(screen.getByRole("button", { name: "Crea un'altra casa" })).toHaveFocus();
    expect(onOpenChange.mock.calls).toEqual([[true], [false]]);
  });
});

describe("Disclosure", () => {
  it("does not take a nested disclosure's toggle for its own", () => {
    const onOpenChange = vi.fn();
    render(
      <Disclosure title="Fuori" open onOpenChange={onOpenChange}>
        <Disclosure title="Dentro">testo</Disclosure>
      </Disclosure>,
    );
    onOpenChange.mockClear();
    screen.getByText("Dentro").closest("details")!.dispatchEvent(new Event("toggle", { bubbles: true }));
    expect(onOpenChange).not.toHaveBeenCalled();
    screen.getByText("Fuori").closest("details")!.dispatchEvent(new Event("toggle"));
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(true);
  });
});
