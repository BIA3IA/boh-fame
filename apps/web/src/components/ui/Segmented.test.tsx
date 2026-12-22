import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { Choice, Segmented } from "./Segmented.tsx";

const names = (...labels: string[]) => labels.map((label, i) => ({ value: String(i), label }));

function Picker({ labels }: { labels: string[] }) {
  const [value, setValue] = useState("0");
  return <Choice label="Dove" value={value} onChange={setValue} options={names(...labels)} />;
}

describe("Choice", () => {
  it("poche voci corte: segmenti, con le frecce come ogni gruppo di radio", async () => {
    const user = userEvent.setup();
    render(<Picker labels={["Lista nuova", "Spesa di sabato"]} />);
    expect(screen.getByRole("radiogroup", { name: "Dove" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Lista nuova" })).toBeChecked();
    await user.tab();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("radio", { name: "Spesa di sabato" })).toBeChecked();
  });

  it.each([
    ["più di tre voci", ["Per me", "Casa", "Mare", "Monti"]],
    ["nomi lunghi", ["Per me", "Casa dei nonni in montagna"]],
  ])("%s: il select comune", async (_, labels) => {
    const user = userEvent.setup();
    render(<Picker labels={labels} />);
    expect(screen.queryByRole("radio")).toBeNull();
    await user.click(screen.getByRole("button", { name: /Dove$/ }));
    await user.click(await screen.findByRole("option", { name: labels.at(-1)! }));
    expect(screen.getByRole("button", { name: /Dove$/ })).toHaveTextContent(labels.at(-1)!);
  });
});

describe("Segmented", () => {
  const options = [
    { value: "again", label: "Rifarei" },
    { value: "never", label: "Non rifarei" },
  ] as const;

  it("la risposta data ha la spunta, e ripremuta si toglie", async () => {
    const user = userEvent.setup();
    const [onChange, onClear] = [vi.fn(), vi.fn()];
    render(<Segmented label="Com'è andata" value="again" onChange={onChange} onClear={onClear} options={options} />);
    const yes = screen.getByRole("button", { name: "Rifarei" });
    expect(yes).toHaveAttribute("aria-pressed", "true");
    expect(yes.querySelector("svg")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Non rifarei" }).querySelector("svg")).toBeNull();
    await user.click(yes);
    expect(onClear).toHaveBeenCalledOnce();
    expect(onChange).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Non rifarei" }));
    expect(onChange).toHaveBeenLastCalledWith("never");
  });

  it("larga quanto il suo spazio, a colonne uguali o a parole, e su più righe", () => {
    const { rerender } = render(<Segmented label="Vista" value="again" onChange={vi.fn()} options={options} fill />);
    const row = () => screen.getByRole("group", { name: "Vista" });
    expect(row()).toHaveAttribute("data-fill", "");
    rerender(<Segmented label="Vista" value="again" onChange={vi.fn()} options={options} fill="words" />);
    expect(row()).toHaveAttribute("data-fill", "words");
    rerender(<Segmented label="Vista" value="again" onChange={vi.fn()} options={options} wrap />);
    expect(row()).not.toHaveAttribute("data-fill");
    expect(row()).toHaveAttribute("data-wrap", "true");
  });

  it("senza «togli» ripremere quella scelta non fa niente", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Segmented label="Com'è andata" value="again" onChange={onChange} options={options} />);
    await user.click(screen.getByRole("button", { name: "Rifarei" }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("mentre salva tiene il fuoco e non risponde", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Segmented label="Com'è andata" value={null} onChange={onChange} options={options} pending />);
    const yes = screen.getByRole("button", { name: "Rifarei" });
    await user.click(yes);
    expect(yes).toHaveFocus();
    expect(onChange).not.toHaveBeenCalled();
  });
});
