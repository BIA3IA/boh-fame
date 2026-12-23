import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConnectionBanner } from "./Controls.tsx";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

it("a quick save says nothing; one that lasts does, until it is done", () => {
  const { rerender } = render(<ConnectionBanner pending={1} />);
  wait(1500);
  rerender(<ConnectionBanner pending={0} />);
  // The next one starts from zero.
  rerender(<ConnectionBanner pending={1} />);
  wait(1500);
  expect(screen.queryByRole("status")).toBeNull();
  rerender(<ConnectionBanner pending={2} />);
  wait(600);
  expect(screen.getByRole("status").textContent).toBe("2 modifiche non ancora salvate: riproviamo.");
  rerender(<ConnectionBanner pending={0} />);
  expect(screen.queryByRole("status")).toBeNull();
});

it("offline is said at once", () => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  render(<ConnectionBanner pending={1} />);
  expect(screen.getByRole("status").textContent).toMatch(/^Sei offline\. 1 modifica non salvata/);
});
