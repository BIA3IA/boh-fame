import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { Chip, Stepper } from "./Controls.tsx";

function Harness({ min = 1, max = 20, initial = 4, spy }: { min?: number; max?: number; initial?: number; spy?: (v: number) => void }) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <Stepper
        label="Quante persone?"
        value={value}
        min={min}
        max={max}
        onChange={(v) => {
          spy?.(v);
          setValue(v);
        }}
      />
      <output data-testid="value">{value}</output>
      <button type="button">Fuori</button>
    </>
  );
}

describe("Stepper", () => {
  it("lets you clear the field and type a number that starts below the minimum", async () => {
    const user = userEvent.setup();
    const spy = vi.fn();
    render(<Harness min={2} max={50} spy={spy} />);
    const input = screen.getByLabelText("Quante persone?");
    await user.clear(input);
    expect(input).toHaveValue("");
    await user.type(input, "12");
    expect(input).toHaveValue("12");
    expect(screen.getByTestId("value")).toHaveTextContent("12");
    // «1» on the way to «12» was below the minimum: never sent as 2.
    expect(spy).not.toHaveBeenCalledWith(2);
  });

  it("clamps on blur and on Enter, and puts the value back when left empty", async () => {
    const user = userEvent.setup();
    render(<Harness min={1} max={20} />);
    const input = screen.getByLabelText("Quante persone?");
    await user.clear(input);
    await user.type(input, "35");
    expect(input).toHaveValue("35");
    await user.keyboard("{Enter}");
    expect(input).toHaveValue("20");
    expect(screen.getByTestId("value")).toHaveTextContent("20");

    await user.clear(input);
    await user.click(screen.getByRole("button", { name: "Fuori" }));
    expect(input).toHaveValue("20");

    await user.clear(input);
    await user.type(input, "0");
    await user.tab();
    expect(input).toHaveValue("1");
    expect(screen.getByTestId("value")).toHaveTextContent("1");
  });
});

describe("Stepper in a form", () => {
  it("Enter on a value already in use submits the form; one still to clamp is fixed first", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn((e: { preventDefault: () => void }) => e.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <Harness min={1} max={5} initial={1} />
      </form>,
    );
    const input = screen.getByLabelText("Quante persone?");
    await user.clear(input);
    await user.type(input, "3{Enter}");
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("value")).toHaveTextContent("3");

    await user.clear(input);
    await user.type(input, "9{Enter}");
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(input).toHaveValue("5");
    // Untouched field: Enter submits as usual.
    await user.keyboard("{Enter}");
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });
});

describe("Chip", () => {
  it("keeps focus while pending: aria-disabled, and the click is ignored", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <Chip pressed={false} pending onClick={onClick}>
        Rifarei
      </Chip>,
    );
    const chip = screen.getByRole("button", { name: "Rifarei" });
    await user.click(chip);
    expect(onClick).not.toHaveBeenCalled();
    expect(chip).toHaveAttribute("aria-disabled", "true");
    expect(chip).not.toBeDisabled();
    expect(chip).toHaveFocus();
  });
});
