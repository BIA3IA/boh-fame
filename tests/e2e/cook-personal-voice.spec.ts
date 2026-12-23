import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { voiceFile } from "../../apps/api/test/voice-fixture.ts";
import { signIn } from "./account.ts";
import { fakeVoice, spoken } from "./fake-voice.ts";
import { VOICE_TOKEN } from "./voice-token.ts";

// The queue of texts is one for the whole site: two tests emptying it together take each other's.
test.describe.configure({ mode: "default" });

/**
 * «Una voce personale» (docs/algoritmi/voce-cucina.md): the test is also the outside generator.
 * The recordings are synthetic and silent; Chromium really plays them, nobody's voice is here.
 */
const generator = { authorization: `Bearer ${VOICE_TOKEN}` };

/** One round: what the site asks for, uploaded. Gives back the texts, none when there is no work. */
async function generate(request: APIRequestContext) {
  const res = await request.post("/api/v1/voice/next", { headers: generator, data: { voiceVersion: "e2e" } });
  if (res.status() === 204) return [];
  expect(res.status()).toBe(200);
  const { texts } = (await res.json()) as { texts: Array<{ key: string; text: string; order: number }> };
  for (const { key } of texts) {
    const saved = await request.put(`/api/v1/voice/audio/${key}`, { headers: { ...generator, "content-type": "audio/mp4" }, data: Buffer.from(voiceFile({ seconds: 2 })) });
    expect(saved.status()).toBe(200);
  }
  return texts.map((t) => t.text);
}

/** A public recipe with steps no other has, so no earlier run has recorded them. */
async function newRecipe(page: Page) {
  const word = Array.from({ length: 8 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
  const steps = [`Mescola la prova ${word}.`, `Servi la prova ${word}.`];
  const id = await page.evaluate(
    async ({ word, steps }) => {
      const res = await fetch("/api/v1/recipes", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json", "idempotency-key": crypto.randomUUID() },
        body: JSON.stringify({
          title: `Prova voce ${word}`,
          description: null,
          yield: { raw: "2 persone", kind: "servings", value: "2" },
          times: { prepMinutes: null, cookMinutes: null, restMinutes: null, activeMinutes: null, totalMinutes: null, totalIsDerived: false },
          difficulty: "easy",
          categories: ["primi"],
          occasions: [],
          attributes: [],
          ingredients: [{ rawText: "sale q.b.", section: null, name: "sale", ingredientId: null, quantityKind: "to_taste", quantityMin: null, quantityMax: null, unit: null, unitText: null, preparationNote: null, optional: false, alternativeGroup: null, scaling: "linear" }],
          steps: steps.map((text) => ({ section: null, text, timerSeconds: null })),
          visibility: "public",
        }),
      });
      return res.ok ? ((await res.json()) as { id: string }).id : `${res.status} ${await res.text()}`;
    },
    { word, steps },
  );
  expect(id).toMatch(/^[0-9a-f-]{36}$/);
  return { id, steps };
}

/** Every file the page has started to play. */
async function watchAudio(page: Page) {
  await page.addInitScript(() => {
    const played: number[] = [];
    Object.assign(window, { __played: played });
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      this.addEventListener("playing", () => played.push(this.duration), { once: true });
      return play.call(this);
    };
  });
}
const played = (page: Page) => page.evaluate(() => (window as unknown as { __played: number[] }).__played);

test("who has an account hears the recordings when they are there, and the device when they are not", async ({ page, request }) => {
  await fakeVoice(page, 60_000);
  await watchAudio(page);
  await signIn(page);
  const { id, steps } = await newRecipe(page);
  const toggle = page.getByRole("checkbox", { name: "Leggi i passi" });

  // The step is not recorded yet: the device reads, and the site notes that someone wanted to hear it.
  await page.goto(`/cucina/${id}`);
  const list = page.waitForResponse((r) => r.url().endsWith(`/recipes/${id}/voice`));
  await toggle.check();
  // An earlier run may have left «Passo 1.», the same for every recipe: never the text of these steps.
  const { voices } = (await (await list).json()) as { voices: Array<{ keys: string[] }> };
  expect(Math.max(0, ...voices.map((v) => v.keys.length))).toBeLessThanOrEqual(2);
  await expect.poll(() => spoken(page)).toEqual(["Passo 1."]);
  expect(await played(page)).toEqual([]);

  // Other tests may have work for the generator too: it goes on until there is none.
  const asked: string[] = [];
  for (let round = await generate(request); round.length > 0; round = await generate(request)) asked.push(...round);
  expect(asked).toEqual(expect.arrayContaining(steps));

  await page.reload();
  await expect(toggle).toBeChecked();
  await page.getByRole("heading", { name: /^Passo 1 di/ }).click();
  await expect(page.getByRole("button", { name: "Ferma" })).toBeVisible();
  // «Passo 1.», then its text; the length comes from the file, decoded by the browser.
  await expect.poll(async () => (await played(page)).map((s) => Math.round(s))).toEqual([2, 2]);
  await expect(page.getByRole("button", { name: "Rileggi" })).toBeVisible();
  await page.getByRole("button", { name: "Rileggi" }).click();
  await expect.poll(async () => (await played(page)).length).toBe(3);
  await page.getByRole("button", { name: "Ferma" }).click();
  await expect(page.getByRole("button", { name: "Rileggi" })).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => (await played(page)).length).toBe(5);
  expect(await spoken(page)).toEqual([]);

  // Without the connection a step already downloaded keeps the same voice.
  await page.context().setOffline(true);
  await page.keyboard.press("ArrowLeft");
  await expect.poll(async () => (await played(page)).length).toBe(7);
  expect(await spoken(page)).toEqual([]);
  await page.context().setOffline(false);
});

test("without an Italian voice on the device the page says what is missing, then plays the recordings", async ({ page, request }) => {
  // No stand-in here: headless Chromium really has no voices.
  await watchAudio(page);
  await signIn(page);
  const { id, steps } = await newRecipe(page);
  const toggle = page.getByRole("checkbox", { name: "Leggi i passi" });
  await page.goto(`/cucina/${id}`);
  expect(await page.evaluate(() => speechSynthesis.getVoices().length)).toBe(0);
  await toggle.check();
  await expect(page.getByText("L'audio di questo passo non è ancora pronto")).toBeVisible();
  expect(await played(page)).toEqual([]);

  // Opening it was enough to put the recipe in the queue.
  const asked: string[] = [];
  for (let round = await generate(request); round.length > 0; round = await generate(request)) asked.push(...round);
  expect(asked).toEqual(expect.arrayContaining(steps));

  await page.reload();
  await expect(toggle).toBeChecked();
  await page.getByRole("heading", { name: /^Passo 1 di/ }).click();
  await expect(page.getByRole("button", { name: "Ferma" })).toBeVisible();
  await expect.poll(async () => (await played(page)).length).toBe(2);
  await expect(page.getByText("non è ancora pronto")).toHaveCount(0);
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => (await played(page)).length).toBe(4);
});

test("a guest never gets the recordings, nor asks for them", async ({ page }) => {
  await fakeVoice(page, 60_000);
  const asked: string[] = [];
  page.on("request", (r) => /\/voice/.test(new URL(r.url()).pathname) && asked.push(r.url()));
  await page.goto("/ricette?q=hummus");
  await page.getByRole("link", { name: "Hummus di ceci" }).click();
  await page.getByRole("link", { name: "Cucina passo passo" }).click();
  await page.getByRole("checkbox", { name: "Leggi i passi" }).check();
  await expect.poll(() => spoken(page)).toEqual(["Passo 1."]);
  expect(asked).toEqual([]);
  const id = /\/cucina\/([0-9a-f-]+)/.exec(page.url())![1];
  expect((await page.request.post(`/api/v1/recipes/${id}/voice`, { headers: { origin: new URL(page.url()).origin } })).status()).toBe(404);
});
