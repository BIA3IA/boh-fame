import { gs1CheckDigit } from "@boh/domain";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BarcodeButton, END_TEXT } from "./BarcodeButton.tsx";
import { stubDialog, syntheticCode } from "./fakes.ts";

// The reader never loads in these tests: the camera route is tested in ScannerDialog.test.tsx.
vi.mock("./detector.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./detector.ts")>()),
  makeDetector: vi.fn(() => new Promise(() => undefined)),
}));

const CODE = syntheticCode(42);

function withCamera(getUserMedia: () => Promise<MediaStream>, kinds = ["videoinput"]) {
  vi.stubGlobal(
    "navigator",
    Object.assign(Object.create(navigator) as Navigator, {
      mediaDevices: { getUserMedia: vi.fn(getUserMedia), enumerateDevices: () => Promise.resolve(kinds.map((kind) => ({ kind }))) },
    }),
  );
}

let unstubDialog = () => undefined as void;
beforeEach(() => {
  unstubDialog = stubDialog();
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
});

afterEach(() => {
  unstubDialog();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("BarcodeButton: the number by hand (codice-a-barre.md §2.3)", () => {
  it("accepts 13 digits with spaces and gives the code in its single form", async () => {
    const user = userEvent.setup();
    const onCode = vi.fn();
    render(<BarcodeButton onCode={onCode} />);
    const field = screen.getByLabelText("Numero del codice a barre");
    expect(field).toHaveAttribute("inputmode", "numeric");
    await user.type(field, `${CODE.slice(0, 1)} ${CODE.slice(1, 7)} ${CODE.slice(7)}`);
    await user.click(screen.getByRole("button", { name: "Usa il numero" }));
    expect(onCode).toHaveBeenCalledWith({ gtin: CODE, kind: "gtin", format: null, via: "manual" });
    expect(field).toHaveValue("");
  });

  it.each([
    ["a wrong last digit", `${CODE.slice(0, 12)}${(Number(CODE.at(-1)) + 1) % 10}`, "L'ultima cifra non torna: ricontrolla il numero."],
    ["too few digits", "95200", "Un codice a barre ha 8, 12, 13 o 14 cifre: qui ce ne sono 5."],
    ["one digit", "9", "Un codice a barre ha 8, 12, 13 o 14 cifre: qui ce n'è 1."],
    ["letters", "952abc", "Scrivi solo le cifre, senza lettere né altri segni."],
    ["nothing", "   ", "Scrivi le cifre che stanno sotto le barre."],
  ])("says what is wrong with %s, in Italian, before asking the server", async (_what, typed, message) => {
    const user = userEvent.setup();
    const onCode = vi.fn();
    render(<BarcodeButton onCode={onCode} />);
    const field = screen.getByLabelText("Numero del codice a barre");
    await user.type(field, typed);
    await user.keyboard("{Enter}");
    expect(screen.getByRole("alert")).toHaveTextContent(message);
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveFocus();
    expect(onCode).not.toHaveBeenCalled();
    // Typing again clears the error.
    await user.type(field, "1");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("recognises a magazine's code as not food, still as a code", async () => {
    const user = userEvent.setup();
    const onCode = vi.fn();
    render(<BarcodeButton onCode={onCode} />);
    await user.type(screen.getByLabelText("Numero del codice a barre"), `977000000000${gs1CheckDigit("977000000000")}`);
    await user.keyboard("{Enter}");
    expect(onCode).toHaveBeenCalledWith(expect.objectContaining({ kind: "not_food" }));
  });
});

describe("BarcodeButton: «Scansiona» only where a camera can work (§2.4)", () => {
  it("shows only the field without the camera API (an http:// page, an old browser)", () => {
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator) as Navigator, { mediaDevices: undefined }));
    render(<BarcodeButton onCode={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Scansiona" })).toBeNull();
    expect(screen.getByLabelText("Numero del codice a barre")).toBeInTheDocument();
  });

  it("shows only the field when the device has no camera", async () => {
    withCamera(() => Promise.reject(new Error("never asked")), ["audioinput"]);
    render(<BarcodeButton onCode={vi.fn()} />);
    await vi.waitFor(() => expect(screen.queryByRole("button", { name: "Scansiona" })).toBeNull());
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
  });

  it("offers «Scansiona» next to the field when there is a camera", async () => {
    withCamera(() => Promise.reject(new Error("never asked")));
    render(<BarcodeButton onCode={vi.fn()} />);
    expect(await screen.findByRole("button", { name: "Scansiona" })).toBeEnabled();
    expect(screen.getByLabelText("Oppure scrivi il numero")).toBeInTheDocument();
  });

  it("falls back to the field, with the reason, when the camera is refused", async () => {
    const user = userEvent.setup();
    withCamera(() => Promise.reject(Object.assign(new Error("no"), { name: "NotAllowedError" })));
    render(<BarcodeButton onCode={vi.fn()} />);
    await user.click(await screen.findByRole("button", { name: "Scansiona" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(END_TEXT.denied!);
    expect(screen.queryByRole("dialog")).toBeNull();
    await vi.waitFor(() => expect(screen.getByLabelText("Oppure scrivi il numero")).toHaveFocus());
    // Refused once is not «no camera»: the button stays, to try again after the settings.
    expect(screen.getByRole("button", { name: "Scansiona" })).toBeInTheDocument();
  });

  it("drops «Scansiona» when the camera turns out to be missing", async () => {
    const user = userEvent.setup();
    withCamera(() => Promise.reject(Object.assign(new Error("none"), { name: "NotFoundError" })));
    render(<BarcodeButton onCode={vi.fn()} />);
    await user.click(await screen.findByRole("button", { name: "Scansiona" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(END_TEXT.no_camera!);
    expect(screen.queryByRole("button", { name: "Scansiona" })).toBeNull();
    expect(screen.getByLabelText("Numero del codice a barre")).toBeInTheDocument();
  });
});
