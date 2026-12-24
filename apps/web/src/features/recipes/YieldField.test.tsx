import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { YieldField } from "./YieldField.tsx";

function open(text: string, error?: string) {
  const onChange = vi.fn();
  function Field() {
    const [value, setValue] = useState(text);
    return (
      <YieldField
        value={value}
        error={error}
        onChange={(v) => {
          onChange(v);
          setValue(v);
        }}
      />
    );
  }
  render(<Field />);
  return { onChange, last: () => onChange.mock.lastCall?.[0] as string | undefined };
}
const chosen = () => screen.getAllByRole<HTMLInputElement>("radio").filter((r) => r.checked).map((r) => r.parentElement!.textContent);
const choose = (name: string) => userEvent.click(screen.getByRole("radio", { name }));

describe("YieldField", () => {
  it.each([
    ["", "Persone", "Quante persone", ""],
    ["4 persone", "Persone", "Quante persone", "4"],
    ["Dosi per 4 persone", "Persone", "Quante persone", "4"],
    ["6 porzioni", "Persone", "Quante persone", "6"],
    ["12 Biscotti", "Pezzi", "Quanti pezzi", "12"],
    ["1,5 kg", "Peso", "Quanto pesa", "1,5"],
    ["500 grammi", "Peso", "Quanto pesa", "500"],
    // What the boxes would not show whole stays as written.
    ["una teglia", "Altro", "Dosi a parole", "una teglia"],
    ["4-6 persone", "Altro", "Dosi a parole", "4-6 persone"],
    ["circa 12 biscotti", "Altro", "Dosi a parole", "circa 12 biscotti"],
    ["1 kg di pane", "Altro", "Dosi a parole", "1 kg di pane"],
    ["1200 biscotti", "Altro", "Dosi a parole", "1200 biscotti"],
    ["1 teglia da 24 cm", "Altro", "Dosi a parole", "1 teglia da 24 cm"],
  ])("opens «%s» under %s without touching it, and gives it back the same", async (text, kind, label, shown) => {
    const { onChange, last } = open(text);
    expect(chosen()[0]).toBe(kind);
    expect(screen.getByLabelText(label)).toHaveValue(shown);
    expect(onChange).not.toHaveBeenCalled();
    await choose(kind === "Pezzi" ? "Persone" : "Pezzi");
    await choose(kind);
    expect(last() ?? "").toBe(text);
    expect(screen.getByLabelText(label)).toHaveValue(shown);
  });

  it.each([
    ["Persone", "Quante persone", "32 persone"],
    ["Pezzi", "Quanti pezzi", "32 pezzi"],
    ["Peso", "Quanto pesa", "32 g"],
  ])("a number that never said of what: one tap on %s carries it, and going back gives it as it was", async (kind, label, text) => {
    const { onChange, last } = open("32");
    expect(chosen()[0]).toBe("Altro");
    expect(screen.getByLabelText("Dosi a parole")).toHaveValue("32");
    expect(screen.getByLabelText("Dosi a parole")).toHaveAccessibleDescription("32 cosa? Scegli Persone, Pezzi o Peso.");
    expect(onChange).not.toHaveBeenCalled();
    await choose(kind);
    expect(last()).toBe(text);
    expect(screen.getByLabelText(label)).toHaveValue("32");
    // The wrong tap costs one more.
    await choose(kind === "Pezzi" ? "Persone" : "Pezzi");
    expect(last()).toBe(kind === "Pezzi" ? "32 persone" : "32 pezzi");
    await choose("Altro");
    expect(last()).toBe("32");
  });

  it("a small number alone is still people", () => {
    open("6");
    expect(chosen()[0]).toBe("Persone");
    expect(screen.getByLabelText("Quante persone")).toHaveValue("6");
  });

  it("pieces: the name as written, − and +, and a number without a name is not of people", async () => {
    const { last } = open("12 Biscotti");
    const name = screen.getByLabelText("Che pezzi sono");
    expect(name).toHaveValue("Biscotti");
    await userEvent.click(screen.getByRole("button", { name: "Un pezzo in più" }));
    expect(last()).toBe("13 Biscotti");
    await userEvent.clear(name);
    expect(last()).toBe("13 pezzi");
    await userEvent.clear(screen.getByLabelText("Quanti pezzi"));
    await userEvent.type(screen.getByLabelText("Quanti pezzi"), "1");
    expect(last()).toBe("1 pezzo");
    await userEvent.type(screen.getByLabelText("Quanti pezzi"), "3");
    await userEvent.type(name, "panini dolci");
    expect(last()).toBe("13 panini dolci");
    await userEvent.clear(screen.getByLabelText("Quanti pezzi"));
    expect(last()).toBe("panini dolci");
    expect(screen.getByLabelText("Quanti pezzi")).toHaveAccessibleDescription(/Scrivi anche quanti/);
    expect(chosen()).toEqual(["Pezzi"]);
  });

  it("weight: a comma, a unit that keeps the number, a dot for thousands said aloud, no letters", async () => {
    const { last } = open("500 g");
    const field = screen.getByLabelText("Quanto pesa");
    await userEvent.clear(field);
    await userEvent.type(field, "0,");
    expect(field).toHaveValue("0,");
    await userEvent.type(field, "7x5");
    expect(last()).toBe("0,75 g");
    await choose("kg");
    expect(last()).toBe("0,75 kg");
    expect(field).not.toHaveAccessibleDescription();
    await userEvent.clear(field);
    expect(last()).toBe("");
    await userEvent.type(field, "1.500");
    expect(field).toHaveAccessibleDescription("Vale 1500 kg. Per i decimali usa la virgola.");
    await userEvent.clear(field);
    await userEvent.type(field, "0.500");
    expect(field).toHaveAccessibleDescription("Vale 500 kg. Per i decimali usa la virgola.");
  });

  it("a whole text pasted in the number goes under its choice, and the focus stays", async () => {
    const { last } = open("4 persone");
    await userEvent.click(screen.getByLabelText("Quante persone"));
    await userEvent.paste("12 biscotti");
    expect(chosen()).toEqual(["Pezzi"]);
    expect(last()).toBe("12 biscotti");
    expect(screen.getByLabelText("Quanti pezzi")).toHaveFocus();
    await choose("Persone");
    expect(last()).toBe("4 persone");
  });

  it("the choice moves with the arrows, and the focus stays on it", async () => {
    open("4 persone");
    screen.getByRole("radio", { name: "Persone" }).focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByRole("radio", { name: "Pezzi" })).toHaveFocus();
    expect(chosen()).toEqual(["Pezzi"]);
  });

  it("an error is read with the box", () => {
    open("una teglia", "Troppo lunga.");
    expect(screen.getByLabelText("Dosi a parole")).toBeInvalid();
    expect(screen.getByLabelText("Dosi a parole")).toHaveAccessibleDescription("Troppo lunga.");
  });
});
