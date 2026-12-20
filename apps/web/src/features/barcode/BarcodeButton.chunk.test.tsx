import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BarcodeButton, END_TEXT } from "./BarcodeButton.tsx";

// The camera view's chunk does not download (offline after the page loaded).
vi.mock("./ScannerDialog.tsx", () => {
  throw new TypeError("Failed to fetch dynamically imported module");
});

afterEach(() => vi.unstubAllGlobals());

describe("BarcodeButton when the camera view cannot be downloaded", () => {
  it("says the reader did not load and keeps the field, instead of the page's error screen", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "navigator",
      Object.assign(Object.create(navigator) as Navigator, {
        mediaDevices: { getUserMedia: vi.fn(), enumerateDevices: () => Promise.resolve([{ kind: "videoinput" }]) },
      }),
    );
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    render(<BarcodeButton onCode={vi.fn()} />);
    await user.click(await screen.findByRole("button", { name: "Scansiona" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(END_TEXT.reader!);
    expect(screen.getByLabelText("Oppure scrivi il numero")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Scansiona" })).toBeEnabled();
  });
});
