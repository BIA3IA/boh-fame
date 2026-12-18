import type { CookingTimer } from "@boh/contracts";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { StepClock } from "./StepClock.tsx";

const NOW = Date.parse("2026-12-18T12:00:00Z");
const timer = (over: Partial<CookingTimer>): CookingTimer => ({
  id: "t1",
  label: "Passo 2 · 8 min",
  stepId: "00000000-0000-4000-8000-000000000001",
  durationSeconds: 480,
  endsAt: new Date(NOW + 300_000).toISOString(),
  pausedRemainingSeconds: null,
  ...over,
});
const handlers = () => ({ onStart: vi.fn(), onPause: vi.fn(), onResume: vi.fn(), onReset: vi.fn() });

describe("the step's round clock", () => {
  it("starts with the duration written in the step, or another one chosen", async () => {
    const h = handlers();
    render(<StepClock stepNumber={2} timer={undefined} now={NOW} suggestions={[{ seconds: 480, label: "8 min" }, { seconds: 180, label: "3 min" }]} {...h} />);
    expect(screen.getByRole("region", { name: "Timer del passo" })).toHaveTextContent("8:00");
    await userEvent.click(screen.getByRole("button", { name: "3 min" }));
    expect(screen.getByRole("region", { name: "Timer del passo" })).toHaveTextContent("3:00");
    await userEvent.click(screen.getByRole("button", { name: "Avvia" }));
    expect(h.onStart).toHaveBeenCalledWith("Passo 2 · 3 min", 180);
    await userEvent.type(screen.getByLabelText(/Altri minuti/), "12");
    await userEvent.click(screen.getByRole("button", { name: "Avvia" }));
    expect(h.onStart).toHaveBeenLastCalledWith("Passo 2 · 12 min", 720);
  });

  it("cannot start without minutes", () => {
    render(<StepClock stepNumber={1} timer={undefined} now={NOW} suggestions={[]} {...handlers()} />);
    expect(screen.getByRole("button", { name: "Avvia" })).toBeDisabled();
  });

  it("running: shows what is left of the total, pauses and resets", async () => {
    const h = handlers();
    const { rerender } = render(<StepClock stepNumber={2} timer={timer({})} now={NOW} suggestions={[]} {...h} />);
    const clock = screen.getByRole("region", { name: "Timer del passo" });
    expect(clock).toHaveTextContent("5:00");
    expect(clock).toHaveTextContent("di 8:00");
    await userEvent.click(screen.getByRole("button", { name: "Pausa" }));
    expect(h.onPause).toHaveBeenCalled();
    rerender(<StepClock stepNumber={2} timer={timer({ endsAt: null, pausedRemainingSeconds: 120 })} now={NOW} suggestions={[]} {...h} />);
    expect(clock).toHaveTextContent("in pausa");
    await userEvent.click(screen.getByRole("button", { name: "Riprendi" }));
    expect(h.onResume).toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Azzera" }));
    expect(h.onReset).toHaveBeenCalled();
  });

  it("says when it is over", () => {
    render(<StepClock stepNumber={2} timer={timer({ endsAt: new Date(NOW - 1000).toISOString() })} now={NOW} suggestions={[]} {...handlers()} />);
    expect(screen.getByRole("region", { name: "Timer del passo" })).toHaveTextContent("Finito!");
    expect(screen.getByRole("button", { name: "Azzera" })).toBeVisible();
  });
});
