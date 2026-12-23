import { render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { KeepInPlace } from "./KeepInPlace.tsx";

afterEach(() => vi.restoreAllMocks());

it("scrolls by what appeared above, only while active", () => {
  let above = 100;
  const scrollBy = vi.spyOn(window, "scrollBy").mockImplementation(() => {});
  const ui = (active: boolean, height: number) => (
    <>
      <i ref={() => void (above = height)} />
      <KeepInPlace active={active}>x</KeepInPlace>
    </>
  );
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(() => ({ top: above }) as DOMRect);
  const { rerender } = render(ui(false, 100));
  rerender(ui(true, 150));
  expect(scrollBy).not.toHaveBeenCalled();
  rerender(ui(false, 400));
  expect(scrollBy).toHaveBeenCalledWith({ top: 250, behavior: "instant" });
});
