import type { OperatorCatalogQueue, RecipeDetail, RecipeList } from "@boh/contracts";
import { DEMO_IDS, schema as s } from "@boh/db";
import { parseIngredientsText, parseStepsText } from "@boh/domain";
import { and, desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, createTestContext } from "./harness.ts";

/**
 * Operator catalogue queue and audited actions (docs/algoritmi/alimenti.md §3.4, §6.5, §6.8, §10 step 9a):
 * - access matrix (401 unauthenticated, 403 guest/account, 200 operator);
 * - strict privacy for unrecognized names (never expose private recipes or private-only names);
 * - private alias learning (excluding allergen warnings §6.5) and promotion (>= 2 distinct users);
 * - pending ingredient proposals, approval (with safe acceptedByParent) and safe rejection (keeps private);
 * - personal corrections on someone else's public recipe (applied only for the user's own quotes) and accept/reject;
 * - curated recipe lines «da rivedere» settled by the operator;
 * - every operator write audited in `audit_events`.
 */

let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ catalog: true });
});
afterAll(async () => ctx?.dispose());

const baseRecipe = (title: string, ingredientsText: string, visibility: "private" | "public" = "private") => ({
  title,
  description: null,
  visibility,
  yield: { raw: "2 persone", kind: "servings", value: "2" },
  times: { prepMinutes: 5, cookMinutes: 10, restMinutes: null, activeMinutes: null, totalMinutes: 15, totalIsDerived: false },
  difficulty: "easy",
  categories: ["primi"],
  occasions: [],
  attributes: [],
  ingredients: parseIngredientsText(ingredientsText),
  steps: parseStepsText("Cuocete tutto."),
});

async function ingredientByKey(key: string) {
  const [row] = await ctx.db.select().from(s.ingredients).where(eq(s.ingredients.key, key));
  if (!row) throw new Error(`Missing seeded ingredient ${key}`);
  return row;
}

async function latestAudit(action: string, resourceId?: string) {
  const where = resourceId
    ? and(eq(s.auditEvents.action, action), eq(s.auditEvents.resourceId, resourceId))
    : eq(s.auditEvents.action, action);
  const [row] = await ctx.db.select().from(s.auditEvents).where(where).orderBy(desc(s.auditEvents.createdAt)).limit(1);
  return row ?? null;
}

describe("operator catalogue queue & access (step 9a)", () => {
  it("enforces access matrix: anonymous 401, guest 403, account 403, operator 200", async () => {
    const anon = new Client(ctx.app);
    expect((await anon.req("GET", "/operator/catalog/queue")).status).toBe(401);

    const g = new Client(ctx.app);
    await g.guest();
    expect((await g.req("GET", "/operator/catalog/queue")).status).toBe(403);

    const acc = await ctx.account();
    expect((await acc.req("GET", "/operator/catalog/queue")).status).toBe(403);

    const op = await ctx.operator();
    const res = await op.req("GET", "/operator/catalog/queue");
    expect(res.status).toBe(200);
    expect(res.json.counts).toMatchObject({
      unrecognized: expect.any(Number),
      aliasProposals: expect.any(Number),
      pendingIngredients: expect.any(Number),
      corrections: expect.any(Number),
      curatedReviews: expect.any(Number),
    });
  });

  it("guards every operator mutation before validating its body", async () => {
    const clients = [new Client(ctx.app), await ctx.account()];
    const guest = new Client(ctx.app);
    await guest.guest();
    const id = crypto.randomUUID();
    for (const [client, status] of [[clients[0]!, 401], [guest, 403], [clients[1]!, 403]] as const) {
      for (const [method, path] of [
        ["POST", "/operator/catalog/aliases"],
        ["POST", `/operator/catalog/ingredients/${id}/approve`],
        ["POST", `/operator/catalog/ingredients/${id}/reject`],
        ["PUT", "/operator/catalog/alias-proposals"],
        ["PUT", `/operator/catalog/corrections/${id}`],
        ["PUT", `/operator/catalog/curated-lines/${id}/review`],
      ]) expect((await client.req(method!, path!, {})).status).toBe(status);
    }
  });

  it("rejects public name, plural and alias collisions with the existing ingredient", async () => {
    const user = await ctx.account();
    const op = await ctx.operator();
    const zucchini = await ingredientByKey("zucchina");
    const tomato = await ingredientByKey("pomodoro");
    const alias = "ortaggio collisione test";
    expect((await op.req("POST", "/operator/catalog/aliases", { alias, ingredientId: zucchini.id })).status).toBe(201);
    for (const name of [zucchini.canonicalName, alias]) {
      const proposal = await user.req("POST", "/ingredients/proposals", { name: `proposta ${crypto.randomUUID()}` });
      for (const body of [{ canonicalName: name }, { pluralName: name }]) {
        const res = await op.req("POST", `/operator/catalog/ingredients/${proposal.json.id}/approve`, body);
        expect([res.status, res.json.error.code]).toEqual([409, "INGREDIENT_EXISTS"]);
        expect(res.json.error.details.existingIngredient.id).toBe(zucchini.id);
      }
      const res = await op.req("POST", "/operator/catalog/aliases", { alias: name, ingredientId: tomato.id });
      expect([res.status, res.json.error.code]).toEqual([409, "ALIAS_EXISTS"]);
      expect(res.json.error.details.existingIngredient.id).toBe(zucchini.id);
    }
  });

  it("serializes concurrent approvals of the same public name", async () => {
    const user = await ctx.account();
    const op = await ctx.operator();
    const a = await user.req("POST", "/ingredients/proposals", { name: "doppione concorrente primo" });
    const b = await user.req("POST", "/ingredients/proposals", { name: "doppione concorrente secondo" });
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    const responses = await Promise.all([a, b].map((p) => op.req("POST", `/operator/catalog/ingredients/${p.json.id}/approve`, { canonicalName: "nome concorrente catalogo" })));
    expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    const existing = responses.find((r) => r.status === 200)!.json;
    expect(responses.find((r) => r.status === 409)!.json.error.details.existingIngredient.id).toBe(existing.id);
  });

  it("unrecognized names: shows ONLY public examples, hides private-only names, and clears on alias add", async () => {
    const alice = await ctx.account();
    const bob = await ctx.account();
    const op = await ctx.operator();
    const opMe = (await op.req("GET", "/me")).json;
    const zucchina = await ingredientByKey("zucchina");

    // Private recipe with both a private-only secret name and a name shared with a public recipe.
    const priv = await alice.req(
      "POST",
      "/recipes",
      baseRecipe("Ricetta Segretissima di Alice", "200 g di zuchinone strano\n100 g di segreto privato di alice", "private"),
    );
    expect(priv.status).toBe(201);

    // Public recipe containing "zuchinone strano" (so it appears publicly).
    const pub = await bob.req(
      "POST",
      "/recipes",
      baseRecipe("Pasta Pubblica di Bob", "250 g di zuchinone strano", "public"),
    );
    expect(pub.status).toBe(201);

    for (const status of ["draft", "needs_review", "archived"] as const) {
      const hidden = await bob.req("POST", "/recipes", baseRecipe(`Non pronta ${status}`, "250 g di zuchinone strano", "public"));
      expect(hidden.status).toBe(201);
      await ctx.db.update(s.recipes).set({ status }).where(eq(s.recipes.id, hidden.json.id));
    }

    const queue = (await op.req("GET", "/operator/catalog/queue?limit=100")).json as OperatorCatalogQueue;
    // Private-only unrecognized name MUST NOT appear at all.
    expect(queue.unrecognized.items.find((i) => i.normalizedName.includes("segreto privato"))).toBeUndefined();
    expect(JSON.stringify(queue)).not.toContain("Ricetta Segretissima di Alice");
    expect(JSON.stringify(queue)).not.toContain("segreto privato di alice");

    // Shared name appears with public count 1, public count 1, and ONLY Bob's public example.
    const hit = queue.unrecognized.items.find((i) => i.normalizedName === "zuchinone strano");
    expect(hit).toBeDefined();
    expect(hit!.occurrences).toBe(1);
    expect(hit!.publicRecipeCount).toBe(1);
    expect(hit!.examples).toEqual([
      { recipeId: pub.json.id, recipeTitle: "Pasta Pubblica di Bob", rawText: "250 g di zuchinone strano" },
    ]);

    // Operator adds a public alias -> 201, audited, disappears from queue, duplicate -> 409 ALIAS_EXISTS.
    const added = await op.req("POST", "/operator/catalog/aliases", {
      alias: "zuchinone strano",
      ingredientId: zucchina.id,
      kind: "refuso",
    });
    expect(added.status).toBe(201);
    expect(added.json).toMatchObject({
      aliasNormalized: "zuchinone strano",
      ingredient: { id: zucchina.id, name: zucchina.canonicalName },
      kind: "refuso",
      source: "operatore",
    });

    const audit = await latestAudit("catalog.alias.add", added.json.id);
    expect(audit).not.toBeNull();
    expect(audit!.actorPrincipalId).toBe(opMe.principalId);
    expect(audit!.diff).toMatchObject({
      before: null,
      after: { aliasNormalized: "zuchinone strano", ingredientId: zucchina.id, kind: "refuso", source: "operatore" },
    });

    const dup = await op.req("POST", "/operator/catalog/aliases", {
      alias: "zuchinone strano",
      ingredientId: zucchina.id,
      kind: "sinonimo",
    });
    expect([dup.status, dup.json.error.code]).toEqual([409, "ALIAS_EXISTS"]);

    const afterQueue = (await op.req("GET", "/operator/catalog/queue?limit=100")).json as OperatorCatalogQueue;
    expect(afterQueue.unrecognized.items.find((i) => i.normalizedName === "zuchinone strano")).toBeUndefined();
  });

  it("private alias promotion requires >= 2 distinct users and excludes allergen warnings (§3.4, §6.5)", async () => {
    const u1 = await ctx.account();
    const u2 = await ctx.account();
    const op = await ctx.operator();
    const zucchina = await ingredientByKey("zucchina");
    const burro = await ingredientByKey("burro");

    // User 1 picks zucchina for "zuchinelle verdi" -> private alias learned, NOT promoted yet (only 1 user).
    const r1 = baseRecipe("Zuchinelle di U1", "200 g di zuchinelle verdi", "private");
    r1.ingredients[0]!.ingredientId = zucchina.id;
    expect((await u1.req("POST", "/recipes", r1)).status).toBe(201);

    const q1 = (await op.req("GET", "/operator/catalog/queue?limit=100")).json as OperatorCatalogQueue;
    expect(q1.aliasProposals.items.find((a) => a.aliasNormalized === "zuchinelle verdi")).toBeUndefined();

    // User 2 also picks zucchina for "zuchinelle verdi" -> now 2 distinct users -> appears in aliasProposals!
    const r2 = baseRecipe("Zuchinelle di U2", "300 g di zuchinelle verdi", "private");
    r2.ingredients[0]!.ingredientId = zucchina.id;
    expect((await u2.req("POST", "/recipes", r2)).status).toBe(201);

    // Allergen warning exclusion (§6.5): both users pick burro for "burro di arachidi cremoso" (mentions arachidi, burro lacks arachidi).
    const a1 = baseRecipe("Toast arachidi U1", "20 g di burro di arachidi cremoso", "private");
    a1.ingredients[0]!.ingredientId = burro.id;
    expect((await u1.req("POST", "/recipes", a1)).status).toBe(201);
    const a2 = baseRecipe("Toast arachidi U2", "20 g di burro di arachidi cremoso", "private");
    a2.ingredients[0]!.ingredientId = burro.id;
    expect((await u2.req("POST", "/recipes", a2)).status).toBe(201);

    const q2 = (await op.req("GET", "/operator/catalog/queue?limit=100")).json as OperatorCatalogQueue;
    const proposal = q2.aliasProposals.items.find((a) => a.aliasNormalized === "zuchinelle verdi");
    expect(proposal).toMatchObject({
      aliasNormalized: "zuchinelle verdi",
      ingredient: { id: zucchina.id, name: zucchina.canonicalName },
      userCount: 2,
    });
    // Allergen-warned choice was NEVER learned as a private alias.
    expect(q2.aliasProposals.items.find((a) => a.aliasNormalized.includes("arachidi"))).toBeUndefined();
    const learnedPeanut = await ctx.db
      .select()
      .from(s.ingredientAliases)
      .where(eq(s.ingredientAliases.aliasNormalized, "burro di arachidi cremoso"));
    expect(learnedPeanut).toHaveLength(0);

    // Operator promotes the alias proposal -> leaves aliasProposals.
    const promoted = await op.req("POST", "/operator/catalog/aliases", {
      alias: "zuchinelle verdi",
      ingredientId: zucchina.id,
      kind: "sinonimo",
    });
    expect(promoted.status).toBe(201);

    const q3 = (await op.req("GET", "/operator/catalog/queue?limit=100")).json as OperatorCatalogQueue;
    expect(q3.aliasProposals.items.find((a) => a.aliasNormalized === "zuchinelle verdi")).toBeUndefined();
  });

  it("does not hide proposals behind unapproved public aliases, and approves existing rejected names", async () => {
    const op = await ctx.operator();
    const user = await ctx.account();
    const other = await ctx.account();
    const zucchini = await ingredientByKey("zucchina");
    const aliasNormalized = "zucchina sinonimo mai approvato";
    await ctx.db.insert(s.ingredientAliases).values({ aliasNormalized, ingredientId: zucchini.id, status: "rejected" });
    for (const client of [user, other]) {
      const principalId = (await client.req("GET", "/me")).json.principalId;
      await ctx.db.insert(s.ingredientAliases).values({ aliasNormalized, ingredientId: zucchini.id, status: "approved", scope: "private", ownerPrincipalId: principalId });
    }
    const queue = (await op.req("GET", "/operator/catalog/queue?limit=100")).json as OperatorCatalogQueue;
    expect(queue.aliasProposals.items.some((a) => a.aliasNormalized === aliasNormalized)).toBe(true);
    expect((await op.req("POST", "/operator/catalog/aliases", { alias: aliasNormalized, ingredientId: zucchini.id })).status).toBe(201);

    const proposal = await user.req("POST", "/ingredients/proposals", { name: "alimento con sinonimo respinto" });
    await ctx.db.insert(s.ingredientAliases).values({ aliasNormalized: "alimento con sinonimo respinto", ingredientId: proposal.json.id, status: "rejected" });
    expect((await op.req("POST", `/operator/catalog/ingredients/${proposal.json.id}/approve`, {})).status).toBe(200);
    const [alias] = await ctx.db.select().from(s.ingredientAliases).where(and(eq(s.ingredientAliases.ingredientId, proposal.json.id), eq(s.ingredientAliases.aliasNormalized, "alimento con sinonimo respinto")));
    expect(alias?.status).toBe("approved");
  });

  it("returns 409 when an ownerless pending ingredient is still referenced", async () => {
    const op = await ctx.operator();
    const [parent] = await ctx.db.insert(s.ingredients).values({ key: `test-${crypto.randomUUID()}`, canonicalName: "orfano ancora usato", status: "pending" }).returning();
    await ctx.db.insert(s.ingredients).values({ key: `test-${crypto.randomUUID()}`, canonicalName: "figlio orfano", status: "pending", parentId: parent!.id });
    const res = await op.req("POST", `/operator/catalog/ingredients/${parent!.id}/reject`, {});
    expect([res.status, res.json.error.code]).toEqual([409, "VERSION_CONFLICT"]);
    expect(await latestAudit("catalog.ingredient.reject", parent!.id)).toBeNull();
    const [unchanged] = await ctx.db.select().from(s.ingredients).where(eq(s.ingredients.id, parent!.id));
    expect(unchanged?.status).toBe("pending");
  });

  it("pending ingredients: user proposes, uses privately, operator approves with refinements or rejects keeping private", async () => {
    const proposer = await ctx.account();
    const other = await ctx.account();
    const op = await ctx.operator();
    const opMe = (await op.req("GET", "/me")).json;
    const farina = await ingredientByKey("farina");

    // 1. Propose a new ingredient to approve.
    const p1 = await proposer.req("POST", "/ingredients/proposals", {
      name: "fregola sarda",
      baseDimension: "mass",
      department: "dispensa",
    });
    expect(p1.status).toBe(201);
    expect(p1.json).toMatchObject({
      name: "fregola sarda",
      status: "pending",
      baseDimension: "mass",
      department: "dispensa",
    });

    // Duplicate proposal by same user -> 409 INGREDIENT_EXISTS.
    const dupProp = await proposer.req("POST", "/ingredients/proposals", { name: "Fregola Sarda" });
    expect([dupProp.status, dupProp.json.error.code]).toEqual([409, "INGREDIENT_EXISTS"]);

    // Proposer can use it immediately in a private recipe; other users do not see it in suggest.
    const priv1 = baseRecipe("Fregola privata segreta", "200 g di fregola sarda", "private");
    priv1.ingredients[0]!.ingredientId = p1.json.id;
    const savedPriv1 = await proposer.req("POST", "/recipes", priv1);
    expect(savedPriv1.status).toBe(201);
    expect(savedPriv1.json.ingredients[0].ingredient).toEqual({ id: p1.json.id, name: "fregola sarda" });

    const otherSuggest = (await other.req("GET", "/ingredients/suggest?q=fregola")).json;
    expect(otherSuggest.items).toEqual([]);

    // Operator sees it in pendingIngredients WITHOUT ownerPrincipalId or private recipe title.
    const q1 = (await op.req("GET", "/operator/catalog/queue?limit=100")).json as OperatorCatalogQueue;
    const pendingItem = q1.pendingIngredients.items.find((i) => i.id === p1.json.id);
    expect(pendingItem).toMatchObject({ id: p1.json.id, name: "fregola sarda", baseDimension: "mass", department: "dispensa" });
    expect("ownerPrincipalId" in pendingItem!).toBe(false);
    expect(JSON.stringify(q1)).not.toContain("Fregola privata segreta");

    // Approve with refinements: plural, parent with extra allergen check (farina has glutine; adding frutta_a_guscio -> acceptedByParent = false).
    const approved = await op.req("POST", `/operator/catalog/ingredients/${p1.json.id}/approve`, {
      canonicalName: "fregola sarda",
      pluralName: "fregole sarde",
      parentId: farina.id,
      allergens: ["glutine", "frutta_a_guscio"],
    });
    expect(approved.status).toBe(200);
    expect(approved.json).toMatchObject({
      id: p1.json.id,
      name: "fregola sarda",
      pluralName: "fregole sarde",
      parentId: farina.id,
      acceptedByParent: false, // Extra allergen frutta_a_guscio -> never accepted by parent (§3.2)!
      allergens: ["glutine", "frutta_a_guscio"],
      status: "approved",
    });

    // Now visible to everyone in suggest, gone from pendingIngredients, audited.
    const otherSuggestAfter = (await other.req("GET", "/ingredients/suggest?q=fregola")).json;
    expect(otherSuggestAfter.items.map((i: { id: string }) => i.id)).toContain(p1.json.id);
    const approveAudit = await latestAudit("catalog.ingredient.approve", p1.json.id);
    expect(approveAudit?.actorPrincipalId).toBe(opMe.principalId);
    expect(approveAudit?.diff).toMatchObject({
      before: { status: "pending" },
      after: { status: "approved", ownerPrincipalId: null, acceptedByParent: false },
    });

    // Re-approving -> 409 VERSION_CONFLICT.
    expect((await op.req("POST", `/operator/catalog/ingredients/${p1.json.id}/approve`, {})).status).toBe(409);

    // 2. Propose a second ingredient and reject it -> kept private, proposer's private recipe still works!
    const p2 = await proposer.req("POST", "/ingredients/proposals", { name: "spezia di famiglia" });
    expect(p2.status).toBe(201);
    const priv2 = baseRecipe("Piatto di famiglia", "5 g di spezia di famiglia", "private");
    priv2.ingredients[0]!.ingredientId = p2.json.id;
    const savedPriv2 = await proposer.req("POST", "/recipes", priv2);
    expect(savedPriv2.status).toBe(201);

    const rejected = await op.req("POST", `/operator/catalog/ingredients/${p2.json.id}/reject`, {
      reason: "Troppo specifico per il catalogo pubblico",
    });
    expect(rejected.status).toBe(200);
    expect(rejected.json).toEqual({ id: p2.json.id, outcome: "kept_private" });

    // Gone from operator queue, audited, STILL works in proposer's private recipe, invisible to other users!
    const qAfterReject = (await op.req("GET", "/operator/catalog/queue?limit=100")).json as OperatorCatalogQueue;
    expect(qAfterReject.pendingIngredients.items.find((i) => i.id === p2.json.id)).toBeUndefined();
    const detailPriv2 = (await proposer.req("GET", `/recipes/${savedPriv2.json.id}`)).json as RecipeDetail;
    expect(detailPriv2.ingredients[0]!.ingredient).toEqual({ id: p2.json.id, name: "spezia di famiglia" });
    expect((await other.req("GET", "/ingredients/suggest?q=spezia di famiglia")).json.items).toEqual([]);

    const rejectAudit = await latestAudit("catalog.ingredient.reject", p2.json.id);
    expect(rejectAudit?.actorPrincipalId).toBe(opMe.principalId);
    expect(rejectAudit?.diff).toMatchObject({
      before: { status: "pending" },
      after: { status: "approved", proposalRejected: true },
    });
  });

  it("personal corrections on public recipes: apply to user's quote only, then operator accepts or rejects", async () => {
    const author = await ctx.account();
    const reader = await ctx.account();
    const otherReader = await ctx.account();
    const op = await ctx.operator();
    const opMe = (await op.req("GET", "/me")).json;
    const pomodoro = await ingredientByKey("pomodoro");
    const zucchina = await ingredientByKey("zucchina");

    // Author publishes a public recipe with an unrecognized ingredient line.
    const created = await author.req("POST", "/recipes", baseRecipe("Sugo Pubblico da Correggere", "300 g di ortaggio misterioso", "public"));
    expect(created.status).toBe(201);
    const recipe = created.json as RecipeDetail;
    const lineId = recipe.ingredients[0]!.id;

    // Author cannot submit a personal correction on their own recipe (422).
    const ownAttempt = await author.req("PUT", `/recipes/${recipe.id}/lines/${lineId}/correction`, { ingredientId: pomodoro.id });
    expect(ownAttempt.status).toBe(422);

    // Reader submits a personal correction -> 200, reviewStatus = 'pending'.
    const corr1 = await reader.req("PUT", `/recipes/${recipe.id}/lines/${lineId}/correction`, { ingredientId: pomodoro.id });
    expect(corr1.status).toBe(200);
    expect(corr1.json).toMatchObject({
      recipeId: recipe.id,
      lineId,
      ingredient: { id: pomodoro.id, name: pomodoro.canonicalName },
      reviewStatus: "pending",
    });

    // The documented 9a scope keeps even the correcting reader's detail public.
    const readerDetail = (await reader.req("GET", `/recipes/${recipe.id}`)).json as RecipeDetail;
    expect(readerDetail.ingredients[0]!.ingredient).toBeNull();

    // Reader's quote uses their personal correction (pomodoro), while otherReader still sees the line unresolved!
    const readerQuote = await reader.req("POST", "/quotes", {
      recipes: [{ recipeVersionId: recipe.shownVersion.id }],
      salesContextId: DEMO_IDS.contextAlfa,
    });
    expect(readerQuote.status).toBe(201);
    expect(readerQuote.json.requirements.some((r: { ingredient: { id: string } | null }) => r.ingredient?.id === pomodoro.id)).toBe(true);

    const otherQuote = await otherReader.req("POST", "/quotes", {
      recipes: [{ recipeVersionId: recipe.shownVersion.id }],
      salesContextId: DEMO_IDS.contextAlfa,
    });
    expect(otherQuote.status).toBe(201);
    expect(otherQuote.json.requirements.some((r: { ingredient: { id: string } | null }) => r.ingredient?.id === pomodoro.id)).toBe(false);

    // Operator sees the correction in the queue (without principalId) and rejects it first.
    const q1 = (await op.req("GET", "/operator/catalog/queue?limit=100")).json as OperatorCatalogQueue;
    const item1 = q1.corrections.items.find((c) => c.id === corr1.json.id);
    expect(item1).toMatchObject({
      id: corr1.json.id,
      recipeId: recipe.id,
      recipeTitle: "Sugo Pubblico da Correggere",
      lineId,
      currentIngredient: null,
      proposedIngredient: { id: pomodoro.id, name: pomodoro.canonicalName },
    });
    expect("principalId" in item1!).toBe(false);

    const rej = await op.req("PUT", `/operator/catalog/corrections/${corr1.json.id}`, { decision: "reject" });
    expect(rej.status).toBe(200);
    expect(rej.json).toEqual({ id: corr1.json.id, reviewStatus: "rejected" });
    expect((await latestAudit("catalog.correction.reject", corr1.json.id))?.actorPrincipalId).toBe(opMe.principalId);

    // Public recipe line is still unresolved after rejection.
    const detailAfterRej = (await otherReader.req("GET", `/recipes/${recipe.id}`)).json as RecipeDetail;
    expect(detailAfterRej.ingredients[0]!.ingredient).toBeNull();

    // Another reader proposes zucchina -> operator accepts -> public recipe line updates to confirmed/person!
    const corr2 = await otherReader.req("PUT", `/recipes/${recipe.id}/lines/${lineId}/correction`, { ingredientId: zucchina.id });
    expect(corr2.status).toBe(200);

    const acc = await op.req("PUT", `/operator/catalog/corrections/${corr2.json.id}`, { decision: "accept" });
    expect(acc.status).toBe(200);
    expect(acc.json).toEqual({ id: corr2.json.id, reviewStatus: "approved" });

    const detailAfterAcc = (await author.req("GET", `/recipes/${recipe.id}`)).json as RecipeDetail;
    expect(detailAfterAcc.ingredients[0]!.ingredient).toEqual({ id: zucchina.id, name: zucchina.canonicalName });
    expect(detailAfterAcc.ingredients[0]!.resolutionStatus).toBe("confirmed");

    const accAudit = await latestAudit("catalog.correction.accept", corr2.json.id);
    expect(accAudit?.actorPrincipalId).toBe(opMe.principalId);
    expect(accAudit?.diff).toMatchObject({
      before: { ingredientId: null, resolutionStatus: "unresolved" },
      after: { ingredientId: zucchina.id, resolutionStatus: "confirmed", matchMethod: "person" },
    });

    // Queue no longer has either correction.
    const qAfter = (await op.req("GET", "/operator/catalog/queue?limit=100")).json as OperatorCatalogQueue;
    expect(qAfter.corrections.items.find((c) => c.lineId === lineId)).toBeUndefined();
  });

  it("two simultaneous decisions on duplicate corrections of one line: one wins, the other is a clean 409", async () => {
    const author = await ctx.account();
    const readers = [await ctx.account(), await ctx.account(), await ctx.account()];
    const op = await ctx.operator();
    const zucchina = await ingredientByKey("zucchina");
    const rounds = 12;
    const text = Array.from({ length: rounds }, (_, i) => `${i + 1} g di ortaggio conteso`).join("\n");
    const recipe = (await author.req("POST", "/recipes", baseRecipe("Contesa", text, "public"))).json as RecipeDetail;
    for (const [i, line] of recipe.ingredients.entries()) {
      const ids: string[] = [];
      for (const reader of readers) {
        const res = await reader.req("PUT", `/recipes/${recipe.id}/lines/${line.id}/correction`, { ingredientId: zucchina.id });
        expect(res.status).toBe(200);
        ids.push(res.json.id);
      }
      const decide = (id: string, decision: "accept" | "reject") => op.req("PUT", `/operator/catalog/corrections/${id}`, { decision });
      // Both orders of the pair, and every third round a rejection racing an accept.
      const [a, b] = i % 2 ? [ids[0]!, ids[2]!] : [ids[2]!, ids[0]!];
      const rejecting = i % 3 === 2;
      const results = await Promise.all([decide(a, "accept"), decide(b, rejecting ? "reject" : "accept")]);
      const statuses = results.map((r) => r.status).sort();
      if (rejecting) {
        // The rejection may come first (both succeed) or find its proposal already approved.
        expect(results[0]!.status).toBe(200);
        expect([200, 409]).toContain(results[1]!.status);
      } else {
        expect(statuses).toEqual([200, 409]);
      }
      for (const r of results) if (r.status === 409) expect(r.json.error.code).toBe("VERSION_CONFLICT");
      const left = await ctx.db.select().from(s.recipeIngredientCorrections).where(eq(s.recipeIngredientCorrections.recipeIngredientId, line.id));
      expect(left.filter((x) => x.reviewStatus === "pending")).toEqual([]);
      const [saved] = await ctx.db.select().from(s.recipeIngredients).where(eq(s.recipeIngredients.id, line.id));
      expect(saved).toMatchObject({ ingredientId: zucchina.id, resolutionStatus: "confirmed" });
    }
  }, 60_000);

  it("dismissed synonyms stay out, uncover the ones past the cut, keep private aliases and can be undone", async () => {
    const op = await ctx.operator();
    const opMe = (await op.req("GET", "/me")).json;
    const owners: string[] = [];
    for (let i = 0; i < 3; i++) owners.push((await (await ctx.account()).req("GET", "/me")).json.principalId);
    const zucchina = await ingredientByKey("zucchina");
    const pomodoro = await ingredientByKey("pomodoro");
    // 25 proposals chosen by three people for a name another ingredient already has: they can't be
    // approved and always sort first. The good one, chosen by two, is the 26th or later.
    const blocked = Array.from({ length: 25 }, (_, i) => `aaa sinonimo bloccato ${String(i).padStart(2, "0")}`);
    const priv = (aliasNormalized: string, ownerPrincipalId: string) =>
      ({ aliasNormalized, ingredientId: zucchina.id, scope: "private" as const, status: "approved" as const, source: "utente" as const, ownerPrincipalId });
    await ctx.db.insert(s.ingredientAliases).values([
      ...blocked.flatMap((a) => [...owners.map((o) => priv(a, o)), { aliasNormalized: a, ingredientId: pomodoro.id, scope: "public" as const, status: "approved" as const }]),
      priv("aaa sinonimo buono", owners[0]!),
      priv("aaa sinonimo buono", owners[1]!),
    ]);
    const aliasRows = () => ctx.db.select().from(s.ingredientAliases).where(eq(s.ingredientAliases.ingredientId, zucchina.id)).orderBy(s.ingredientAliases.id);
    const before = await aliasRows();
    const queue = async (qs = "") => (await op.req("GET", `/operator/catalog/queue${qs}`)).json as OperatorCatalogQueue;
    const names = (q: OperatorCatalogQueue) => q.aliasProposals.items.map((i) => i.aliasNormalized);
    const decide = (aliasNormalized: string, decision: "dismiss" | "restore", ingredientId = zucchina.id) =>
      op.req("PUT", "/operator/catalog/alias-proposals", { aliasNormalized, ingredientId, decision });

    const first = await queue();
    expect(names(first)).toEqual(blocked);
    expect(first.aliasProposals.total).toBeGreaterThan(25);
    expect((await op.req("POST", "/operator/catalog/aliases", { alias: blocked[0], ingredientId: zucchina.id })).status).toBe(409);
    // «Mostra altri» reaches it, and only that section grows.
    const wider = await queue("?aliasProposals=50");
    expect(names(wider)).toContain("aaa sinonimo buono");
    expect(wider.unrecognized.items.length).toBeLessThanOrEqual(25);
    expect((await op.req("GET", "/operator/catalog/queue?aliasProposals=0")).status).toBe(422);

    // Only a pair that is proposed right now; the same name on another ingredient is another pair.
    expect((await decide("mai proposto da nessuno", "dismiss")).status).toBe(409);
    expect((await decide(blocked[0]!, "dismiss", pomodoro.id)).status).toBe(409);
    expect((await decide(blocked[0]!, "restore")).status).toBe(409);

    for (const a of blocked) {
      const res = await decide(a, "dismiss");
      expect([res.status, res.json.dismissed]).toEqual([200, true]);
    }
    const after = await queue();
    expect(names(after)).toContain("aaa sinonimo buono");
    expect(names(after).some((n) => blocked.includes(n))).toBe(false);
    expect(after.aliasProposals.total).toBe(first.aliasProposals.total - 25);
    expect(after.counts.aliasProposals).toBe(after.aliasProposals.total);
    expect(after.dismissedAliases.total).toBe(25);
    expect(after.dismissedAliases.items[0]!.aliasNormalized).toBe(blocked[24]);
    expect(await aliasRows()).toEqual(before);

    // A third person choosing it later does not bring it back.
    const late = (await (await ctx.account()).req("GET", "/me")).json.principalId;
    await ctx.db.insert(s.ingredientAliases).values(priv(blocked[0]!, late));
    expect(names(await queue("?aliasProposals=100"))).not.toContain(blocked[0]);

    // Two dismissals at once: one row, one clean 409. Then «Annulla», audited, append-only.
    const twice = await Promise.all([decide("aaa sinonimo buono", "dismiss"), decide("aaa sinonimo buono", "dismiss")]);
    expect(twice.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await decide("aaa sinonimo buono", "restore")).status).toBe(200);
    expect(names(await queue())).toContain("aaa sinonimo buono");
    const history = await ctx.db.select().from(s.aliasDismissals).where(eq(s.aliasDismissals.aliasNormalized, "aaa sinonimo buono")).orderBy(s.aliasDismissals.id);
    expect(history.map((h) => h.decision)).toEqual(["dismissed", "restored"]);
    const pair = { aliasNormalized: "aaa sinonimo buono", ingredientId: zucchina.id };
    for (const [i, action] of ["catalog.alias.dismiss", "catalog.alias.restore"].entries()) {
      const audit = await latestAudit(action, String(history[i]!.id));
      expect(audit?.actorPrincipalId).toBe(opMe.principalId);
      expect(audit?.diff).toMatchObject({ before: { ...pair, dismissed: i === 1 }, after: { ...pair, dismissed: i === 0 } });
    }
  });

  it("curated lines «da rivedere»: lists marked curated lines, rejects invalid candidate, settles with audit", async () => {
    const op = await ctx.operator();
    const opMe = (await op.req("GET", "/me")).json;
    const olioArachidi = await ingredientByKey("olio-arachidi");
    const zucchina = await ingredientByKey("zucchina");

    // Grab a seeded curated recipe (owner_principal_id IS NULL) and mark two of its lines «da rivedere».
    const list = (await op.req("GET", "/recipes?limit=5")).json as RecipeList;
    const curatedSummary = list.items.find((r) => r.visibility === "public_curated")!;
    const detail = (await op.req("GET", `/recipes/${curatedSummary.id}`)).json as RecipeDetail;
    const lineA = detail.ingredients[0]!;
    const lineB = detail.ingredients[1]!;

    await ctx.db
      .update(s.recipeIngredients)
      .set({ reviewCandidateIds: [olioArachidi.id], reviewMarkedAt: new Date("2026-12-21T04:30:00.000Z") })
      .where(eq(s.recipeIngredients.id, lineA.id));
    await ctx.db
      .update(s.recipeIngredients)
      .set({ reviewCandidateIds: [zucchina.id], reviewMarkedAt: new Date("2026-12-21T04:31:00.000Z") })
      .where(eq(s.recipeIngredients.id, lineB.id));

    const q = (await op.req("GET", "/operator/catalog/queue?limit=100")).json as OperatorCatalogQueue;
    const revA = q.curatedReviews.items.find((i) => i.lineId === lineA.id);
    expect(revA).toMatchObject({
      lineId: lineA.id,
      recipeId: curatedSummary.id,
      recipeTitle: curatedSummary.title,
      candidates: [{ id: olioArachidi.id, name: olioArachidi.canonicalName }],
    });

    // Non-candidate ingredient -> 422.
    const bad = await op.req("PUT", `/operator/catalog/curated-lines/${lineA.id}/review`, { ingredientId: zucchina.id });
    expect(bad.status).toBe(422);

    // Choose proposed candidate on line A.
    const chosen = await op.req("PUT", `/operator/catalog/curated-lines/${lineA.id}/review`, { ingredientId: olioArachidi.id });
    expect(chosen.status).toBe(200);
    expect(chosen.json).toEqual({
      lineId: lineA.id,
      recipeId: curatedSummary.id,
      ingredient: { id: olioArachidi.id, name: olioArachidi.canonicalName },
      resolutionStatus: "confirmed",
    });

    // Keep current ingredient on line B (`ingredientId: null`).
    const kept = await op.req("PUT", `/operator/catalog/curated-lines/${lineB.id}/review`, { ingredientId: null });
    expect(kept.status).toBe(200);
    expect(kept.json.resolutionStatus).toBe(lineB.ingredient ? "confirmed" : "unresolved");

    // Both lines are gone from queue and audited.
    const qAfter = (await op.req("GET", "/operator/catalog/queue?limit=100")).json as OperatorCatalogQueue;
    expect(qAfter.curatedReviews.items.find((i) => i.lineId === lineA.id || i.lineId === lineB.id)).toBeUndefined();

    const auditA = await latestAudit("catalog.curated_line.review", lineA.id);
    expect(auditA?.actorPrincipalId).toBe(opMe.principalId);
    expect(auditA?.diff).toMatchObject({
      after: { ingredientId: olioArachidi.id, resolutionStatus: "confirmed", matchMethod: "person" },
    });

    // Owned (non-curated) recipe line -> 404 on curated endpoint.
    const owner = await ctx.account();
    const own = (await owner.req("POST", "/recipes", baseRecipe("Non curata", "200 g di pasta", "public"))).json as RecipeDetail;
    const wrongLine = await op.req("PUT", `/operator/catalog/curated-lines/${own.ingredients[0]!.id}/review`, { ingredientId: null });
    expect(wrongLine.status).toBe(404);
  });
});
