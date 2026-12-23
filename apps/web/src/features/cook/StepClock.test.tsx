import type { CookingTimer } from "@boh/contracts";
import { render, screen, within } from "@testing-library/react";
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

  it("without a duration asks for the minutes, with no empty clock, and cannot start before", () => {
    render(<StepClock stepNumber={1} timer={undefined} now={NOW} suggestions={[]} {...handlers()} />);
    expect(screen.getByRole("region", { name: "Timer del passo" })).not.toHaveTextContent(/:|pronto/);
    expect(screen.getByRole("button", { name: "Avvia" })).toBeDisabled();
  });

  it("starts with quick minutes or with typed ones, never both", async () => {
    const h = handlers();
    render(<StepClock stepNumber={1} timer={undefined} now={NOW} suggestions={[]} {...h} />);
    const ten = within(screen.getByRole("group", { name: "Quanti minuti?" })).getByRole("button", { name: "10" });
    await userEvent.click(ten);
    expect(ten).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(screen.getByRole("button", { name: "Avvia" }));
    expect(h.onStart).toHaveBeenLastCalledWith("Passo 1 · 10 min", 600);
    const field = screen.getByLabelText(/Altri minuti/);
    await userEvent.type(field, "12");
    expect(ten).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(screen.getByRole("button", { name: "Avvia" }));
    expect(h.onStart).toHaveBeenLastCalledWith("Passo 1 · 12 min", 720);
    await userEvent.click(ten);
    expect(field).toHaveValue("");
    expect(ten).toHaveAttribute("aria-pressed", "true");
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

  it("fills the bar with the time that has passed", () => {
    const props = { stepNumber: 2, now: NOW, suggestions: [{ seconds: 480, label: "8 min" }], ...handlers() };
    const { container, rerender } = render(<StepClock {...props} timer={undefined} />);
    const bar = () => container.querySelector<HTMLElement>("[data-state][aria-hidden]")!;
    const fill = () => (bar().firstElementChild as HTMLElement).style.transform;
    expect(fill()).toBe("translateX(-100%)");
    // 5 of 8 minutes left; paused with 2 left; over.
    rerender(<StepClock {...props} timer={timer({})} />);
    expect(bar()).toHaveAttribute("data-state", "running");
    expect(fill()).toBe("translateX(-62.5%)");
    rerender(<StepClock {...props} timer={timer({ endsAt: null, pausedRemainingSeconds: 120 })} />);
    expect(bar()).toHaveAttribute("data-state", "paused");
    expect(fill()).toBe("translateX(-25%)");
    rerender(<StepClock {...props} timer={timer({ endsAt: new Date(NOW - 1000).toISOString() })} />);
    expect(bar()).toHaveAttribute("data-state", "done");
    expect(fill()).toBe("translateX(0%)");
  });

  it("says when it is over", () => {
    render(<StepClock stepNumber={2} timer={timer({ endsAt: new Date(NOW - 1000).toISOString() })} now={NOW} suggestions={[]} {...handlers()} />);
    expect(screen.getByRole("region", { name: "Timer del passo" })).toHaveTextContent("Finito!");
    expect(screen.getByRole("button", { name: "Azzera" })).toBeVisible();
  });

  it("refuses minutes it cannot use instead of starting the step's own duration", async () => {
    const h = handlers();
    render(<StepClock stepNumber={2} timer={undefined} now={NOW} suggestions={[{ seconds: 480, label: "8 min" }]} {...h} />);
    const field = screen.getByLabelText(/Altri minuti/);
    for (const bad of ["700", "0", "abc"]) {
      await userEvent.clear(field);
      await userEvent.type(field, `${bad}{Enter}`);
      expect(screen.getByRole("button", { name: "Avvia" })).toBeDisabled();
      expect(field).toHaveAttribute("aria-invalid", "true");
      expect(field).toHaveAccessibleDescription("Da 1 a 600 minuti");
      // No time is not zero minutes.
      expect(screen.getByRole("region", { name: "Timer del passo" })).toHaveTextContent("–:––");
      expect(screen.getByRole("region", { name: "Timer del passo" })).not.toHaveTextContent("pronto");
    }
    expect(h.onStart).not.toHaveBeenCalled();
    // Emptied, the step's duration is back.
    await userEvent.clear(field);
    expect(screen.queryByText("Da 1 a 600 minuti")).toBeNull();
    expect(screen.getByRole("button", { name: "Avvia" })).toBeEnabled();
  });

  it("moves focus to the control that takes the pressed one's place", async () => {
    const h = handlers();
    const props = { stepNumber: 2, now: NOW, suggestions: [{ seconds: 480, label: "8 min" }], ...h };
    const { rerender } = render(<StepClock {...props} timer={undefined} />);
    await userEvent.click(screen.getByRole("button", { name: "Avvia" }));
    rerender(<StepClock {...props} timer={timer({})} />);
    expect(screen.getByRole("button", { name: "Pausa" })).toHaveFocus();
    await userEvent.click(screen.getByRole("button", { name: "Azzera" }));
    rerender(<StepClock {...props} timer={undefined} />);
    expect(screen.getByRole("button", { name: "Avvia" })).toHaveFocus();
  });

  it("makes hours smaller so they fit in the ring", () => {
    const { rerender } = render(<StepClock stepNumber={1} timer={timer({ durationSeconds: 5400, endsAt: new Date(NOW + 5_400_000).toISOString() })} now={NOW} suggestions={[]} {...handlers()} />);
    const time = () => within(screen.getByRole("region", { name: "Timer del passo" })).getByText(/^\d/);
    expect(time()).toHaveTextContent("1:30:00");
    expect(time()).toHaveAttribute("data-size", "hours");
    rerender(<StepClock stepNumber={1} timer={timer({ durationSeconds: 36_000, endsAt: new Date(NOW + 36_000_000).toISOString() })} now={NOW} suggestions={[]} {...handlers()} />);
    expect(time()).toHaveTextContent("10:00:00");
    expect(time()).toHaveAttribute("data-size", "hours-long");
  });
});
