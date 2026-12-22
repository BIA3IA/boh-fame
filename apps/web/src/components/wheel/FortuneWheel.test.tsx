import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FortuneWheel, fillIndex } from "./FortuneWheel.tsx";

const entries = [
  { id: "a", label: "Carbonara", detail: "scelto da Giulia" },
  { id: "b", label: "Pizza margherita fatta in casa con lievito madre", detail: "scelto da Marco" },
  { id: "c", label: "Risotto alla milanese" },
];

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("FortuneWheel", () => {
  it("lists every dish in full, with who picked it", () => {
    render(<FortuneWheel entries={entries} winnerIndex={null} />);
    const legend = screen.getByRole("list", { name: "Piatti sulla ruota" });
    expect(legend).toHaveTextContent("Pizza margherita fatta in casa con lievito madre");
    expect(legend).toHaveTextContent("scelto da Giulia");
    expect(screen.getByRole("status")).toHaveTextContent("");
  });

  it("spins, then announces the winner and calls onSettled once", () => {
    const onSettled = vi.fn();
    render(<FortuneWheel entries={entries} winnerIndex={2} spinId="draw-1" durationMs={1000} onSettled={onSettled} />);
    expect(screen.getByRole("status")).toHaveTextContent("La ruota gira…");
    act(() => vi.advanceTimersByTime(500));
    expect(onSettled).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(600));
    expect(onSettled).toHaveBeenCalledExactlyOnceWith(2);
    expect(screen.getByRole("status")).toHaveTextContent("Ha deciso la ruota: Risotto alla milanese");
  });

  it("spins again for a new draw with the same winner", () => {
    const onSettled = vi.fn();
    const { rerender } = render(<FortuneWheel entries={entries} winnerIndex={0} spinId={1} durationMs={100} onSettled={onSettled} />);
    act(() => vi.advanceTimersByTime(200));
    rerender(<FortuneWheel entries={entries} winnerIndex={0} spinId={2} durationMs={100} onSettled={onSettled} />);
    expect(screen.getByRole("status")).toHaveTextContent("La ruota gira…");
    act(() => vi.advanceTimersByTime(200));
    expect(onSettled).toHaveBeenCalledTimes(2);
  });

  it("lands at once for a late arrival, and never re-spins when that option changes", () => {
    const onSettled = vi.fn();
    const { rerender } = render(<FortuneWheel entries={entries} winnerIndex={1} spinId="d1" durationMs={5000} instant onSettled={onSettled} />);
    act(() => vi.advanceTimersByTime(100));
    expect(onSettled).toHaveBeenCalledExactlyOnceWith(1);
    rerender(<FortuneWheel entries={entries} winnerIndex={1} spinId="d1" durationMs={5000} onSettled={onSettled} />);
    act(() => vi.advanceTimersByTime(6000));
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status")).toHaveTextContent("Ha deciso la ruota: Pizza margherita");
  });

  it("scrolls to the wheel only for who asked for it", () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ top: -10, bottom: 10 } as DOMRect);
    const { unmount } = render(<FortuneWheel entries={entries} winnerIndex={1} spinId="d1" follow={false} />);
    expect(scroll).not.toHaveBeenCalled();
    unmount();
    render(<FortuneWheel entries={entries} winnerIndex={1} spinId="d1" />);
    expect(scroll).toHaveBeenCalledOnce();
    vi.restoreAllMocks();
  });

  it("stacked still announces the result, which the page around it shows", () => {
    render(<FortuneWheel entries={entries} winnerIndex={0} spinId="d1" durationMs={100} stacked />);
    act(() => vi.advanceTimersByTime(300));
    expect(screen.getByRole("status")).toHaveTextContent("Ha deciso la ruota: Carbonara");
    expect(screen.getByRole("status")).toHaveClass("visually-hidden");
  });

  it("never gives neighbouring slices the same colour, across the seam too", () => {
    for (let count = 2; count <= 24; count++) {
      for (let i = 0; i < count; i++) {
        expect(fillIndex(i, count)).not.toBe(fillIndex((i + 1) % count, count));
      }
    }
  });
});
