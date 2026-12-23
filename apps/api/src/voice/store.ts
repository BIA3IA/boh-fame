import { type RecipeVoices, VOICE_LIMITS, type VoiceFailed, type VoiceText } from "@boh/contracts";
import { type Database, publicRecipeSql, schema as s, type Tx } from "@boh/db";
import { stepPieces, voiceKey, voiceSeconds, voiceTextHash, zonedDate } from "@boh/domain";
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, lte, ne, or, type SQL, sql } from "drizzle-orm";
import { readVoiceFile } from "./m4a.ts";

/**
 * «Una voce personale» (docs/algoritmi/voce-cucina.md): which texts to ask for, the recordings
 * received, who may hear them. Only public recipes whose steps the site may show: a private one
 * never reaches this file's queries, not even its owner's.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/** AAC at 64 kbit/s: what a text handed out will probably weigh. */
const BYTES_PER_SECOND = 8_000;
/** Recipes whose steps are read together while filling a request. */
const CHUNK = 20;

/** One hand-over or upload at a time: the quotas are sums, and two of them would not see each other. */
const lock = (tx: Tx) => tx.execute(sql`select pg_advisory_xact_lock(hashtext('voice'))`);

/** Public, ready, and from a source whose instructions the site shows (as in routes/recipes.ts). */
const speakable = (): SQL => sql`(${publicRecipeSql()} and ${s.recipeSources.permissions} ->> 'publishInstructionsAllowed' = 'true')`;

interface Step {
  recipeId: string;
  /** «Passo 3.», the section, the text: everything the page may say for it. */
  pieces: string[];
}

/** The steps of the current version, in order. Recipes that are not `speakable` have none here. */
async function loadSteps(db: Database | Tx, recipeIds: string[] | null): Promise<Step[]> {
  if (recipeIds?.length === 0) return [];
  const rows = await db
    .select({ recipeId: s.recipes.id, section: s.recipeSteps.section, text: s.recipeSteps.text })
    .from(s.recipes)
    .innerJoin(s.recipeSources, eq(s.recipeSources.id, s.recipes.sourceId))
    .innerJoin(s.recipeSteps, eq(s.recipeSteps.recipeVersionId, s.recipes.currentVersionId))
    .where(and(speakable(), recipeIds ? inArray(s.recipes.id, recipeIds) : undefined))
    .orderBy(asc(s.recipes.id), asc(s.recipeSteps.position));
  let recipe: string | null = null;
  let number = 0;
  return rows.map((r) => {
    number = r.recipeId === recipe ? number + 1 : 1;
    recipe = r.recipeId;
    // Always with its section: opening the page on this step, or going back to it, says it.
    return { recipeId: r.recipeId, pieces: stepPieces(r, number, null) };
  });
}

/** Recipes to prepare: on a calendar soon, asked for in the cook page, someone's favorites. In this order. */
async function wantedRecipes(tx: Tx, at: Date): Promise<string[]> {
  const today = zonedDate(at);
  const planned = await tx
    .select({ id: s.meals.recipeId })
    .from(s.meals)
    .innerJoin(s.calendars, eq(s.calendars.id, s.meals.calendarId))
    .leftJoin(s.principals, eq(s.principals.id, s.calendars.ownerPrincipalId))
    .where(
      and(
        eq(s.meals.kind, "recipe"),
        isNotNull(s.meals.recipeId),
        isNull(s.meals.deletedAt),
        isNull(s.meals.cookedAt),
        isNull(s.meals.skippedAt),
        gte(s.meals.date, today),
        sql`${s.meals.date} <= ${today}::date + ${VOICE_LIMITS.windowDays}::int`,
        or(isNotNull(s.calendars.houseId), ne(s.principals.kind, "guest")),
      ),
    )
    .orderBy(asc(s.meals.date), asc(s.meals.slot), asc(s.meals.position), asc(s.meals.id));
  const asked = await tx
    .select({ id: s.voiceRequests.recipeId })
    .from(s.voiceRequests)
    .where(gt(s.voiceRequests.lastAskedAt, new Date(at.getTime() - VOICE_LIMITS.windowDays * DAY_MS)))
    .orderBy(asc(s.voiceRequests.askedAt), asc(s.voiceRequests.recipeId));
  const loved = await tx
    .select({ id: s.favorites.recipeId })
    .from(s.favorites)
    .innerJoin(s.principals, eq(s.principals.id, s.favorites.principalId))
    .where(ne(s.principals.kind, "guest"))
    .orderBy(desc(s.favorites.createdAt), asc(s.favorites.recipeId));
  return [...new Set([...planned, ...asked, ...loved].map((r) => r.id!))];
}

/** What the generator should say now, within the quotas; the texts are its own for an hour. */
export async function nextTexts(db: Database, version: string, at: Date): Promise<VoiceText[]> {
  return db.transaction(async (tx) => {
    await lock(tx);
    await tx
      .insert(s.voiceVersions)
      .values({ version, firstAskedAt: at, lastAskedAt: at })
      .onConflictDoUpdate({ target: s.voiceVersions.version, set: { lastAskedAt: at } });

    const day = zonedDate(at);
    const [today] = await tx.select({ seconds: s.voiceDays.seconds }).from(s.voiceDays).where(eq(s.voiceDays.day, day));
    let seconds = Math.min(VOICE_LIMITS.secondsPerRequest, VOICE_LIMITS.secondsPerDay - (today?.seconds ?? 0));
    const [awaited] = await tx
      .select({ seconds: sql<number>`coalesce(sum(${s.voiceTexts.seconds}), 0)::int` })
      .from(s.voiceTexts)
      .where(gt(s.voiceTexts.reservedUntil, at));
    let bytes = VOICE_LIMITS.totalBytes - (await storedBytes(tx)) - awaited!.seconds * BYTES_PER_SECOND;
    if (seconds <= 0 || bytes <= 0) return [];

    const chosen = new Map<string, { text: string; seconds: number }>();
    const recipes = await wantedRecipes(tx, at);
    let full = false;
    /** The generator says one text at a time, in order: of what it never answered, only the first may be its fault. */
    let blamed = false;
    for (let i = 0; i < recipes.length && !full; i += CHUNK) {
      const ids = recipes.slice(i, i + CHUNK);
      const steps = await loadSteps(tx, ids);
      const known = await loadKnown(tx, steps.flatMap((step) => step.pieces.map((p) => voiceKey(p, version))));
      // `loadSteps` sorts by recipe: put the recipes back in the order of the queue.
      for (const step of ids.flatMap((id) => steps.filter((x) => x.recipeId === id))) {
        const pieces = step.pieces.map((text) => ({ text, key: voiceKey(text, version), seconds: voiceSeconds(text) }));
        for (const p of pieces) {
          const row = known.get(p.key);
          if (blamed || !row?.lapsed) continue;
          blamed = true;
          row.stopped = await countFailure(tx, p.key);
        }
        // One piece that will never have audio leaves the whole step to the device.
        if (pieces.some((p) => p.seconds > VOICE_LIMITS.fileSeconds || known.get(p.key)?.stopped)) continue;
        for (const p of pieces) {
          if (chosen.has(p.key) || known.get(p.key)?.busy) continue;
          if (p.seconds > seconds || p.seconds * BYTES_PER_SECOND > bytes) {
            full = true;
            break;
          }
          seconds -= p.seconds;
          bytes -= p.seconds * BYTES_PER_SECOND;
          chosen.set(p.key, p);
        }
        if (full) break;
      }
    }
    // Each lost hand-over is counted once, also when the quota leaves some of its texts for another day.
    await tx.update(s.voiceTexts).set({ reservedUntil: null }).where(lte(s.voiceTexts.reservedUntil, at));
    if (chosen.size === 0) return [];

    const reservedUntil = new Date(at.getTime() + VOICE_LIMITS.reservationMinutes * 60_000);
    await tx
      .insert(s.voiceTexts)
      .values([...chosen].map(([key, p]) => ({ key, version, textHash: voiceTextHash(p.text), seconds: p.seconds, handedAt: at, reservedUntil })))
      .onConflictDoUpdate({ target: s.voiceTexts.key, set: { handedAt: at, reservedUntil, orphanSince: null } });
    const spent = [...chosen.values()].reduce((sum, p) => sum + p.seconds, 0);
    await tx
      .insert(s.voiceDays)
      .values({ day, seconds: spent })
      .onConflictDoUpdate({ target: s.voiceDays.day, set: { seconds: sql`${s.voiceDays.seconds} + ${spent}` } });
    return [...chosen].map(([key, { text }], i) => ({ key, text, order: i + 1 }));

    async function loadKnown(tx: Tx, keys: string[]) {
      if (keys.length === 0) return new Map<string, { busy: boolean; lapsed: boolean; stopped: boolean }>();
      const rows = await tx
        .select({ key: s.voiceTexts.key, failures: s.voiceTexts.failures, reservedUntil: s.voiceTexts.reservedUntil, audio: s.voiceAudio.key })
        .from(s.voiceTexts)
        .leftJoin(s.voiceAudio, eq(s.voiceAudio.key, s.voiceTexts.key))
        .where(inArray(s.voiceTexts.key, [...new Set(keys)]));
      return new Map(
        rows.map((r) => [
          r.key,
          {
            busy: r.audio !== null || (r.reservedUntil !== null && r.reservedUntil > at),
            lapsed: r.audio === null && r.reservedUntil !== null && r.reservedUntil <= at,
            stopped: r.audio === null && r.failures >= VOICE_LIMITS.failures,
          },
        ]),
      );
    }
  });
}

async function storedBytes(db: Database | Tx): Promise<number> {
  const [row] = await db.select({ bytes: sql<string>`coalesce(sum(${s.voiceAudio.bytes}), 0)` }).from(s.voiceAudio);
  return Number(row!.bytes);
}

/** Whether the site has ever asked for this key. */
export async function isAskedKey(db: Database, key: string): Promise<boolean> {
  const rows = await db.select({ key: s.voiceTexts.key }).from(s.voiceTexts).where(eq(s.voiceTexts.key, key));
  return rows.length > 0;
}

export type SaveOutcome = { kind: "saved" } | { kind: "unknown" } | { kind: "full" } | { kind: "invalid"; reason: string };

/** Keeps the first recording of a key; a file that is not what the site wants counts as a failure. */
export async function saveAudio(db: Database, key: string, data: Buffer, at: Date): Promise<SaveOutcome> {
  return db.transaction(async (tx) => {
    await lock(tx);
    const [row] = await tx
      .select({ audio: s.voiceAudio.key })
      .from(s.voiceTexts)
      .leftJoin(s.voiceAudio, eq(s.voiceAudio.key, s.voiceTexts.key))
      .where(eq(s.voiceTexts.key, key));
    if (!row) return { kind: "unknown" };
    if (row.audio) return { kind: "saved" };
    const file = readVoiceFile(data);
    if (!file.ok) {
      await countFailure(tx, key);
      return { kind: "invalid", reason: file.reason };
    }
    if ((await storedBytes(tx)) + data.length > VOICE_LIMITS.totalBytes) return { kind: "full" };
    await tx.insert(s.voiceAudio).values({ key, data, bytes: data.length, durationMs: file.durationMs, createdAt: at });
    await tx.update(s.voiceTexts).set({ reservedUntil: null }).where(eq(s.voiceTexts.key, key));
    return { kind: "saved" };
  });
}

/** Once for each hand-over: saying it twice, or after a refused file, does not count twice. True when it was the last allowed. */
async function countFailure(db: Database | Tx, key: string): Promise<boolean> {
  const [row] = await db
    .update(s.voiceTexts)
    .set({ failures: sql`${s.voiceTexts.failures} + 1`, reservedUntil: null })
    .where(and(eq(s.voiceTexts.key, key), isNotNull(s.voiceTexts.reservedUntil)))
    .returning({ failures: s.voiceTexts.failures });
  return row !== undefined && row.failures >= VOICE_LIMITS.failures;
}

export async function reportFailure(db: Database, key: string): Promise<VoiceFailed | null> {
  await countFailure(db, key);
  const [row] = await db
    .select({ failures: s.voiceTexts.failures, audio: s.voiceAudio.key })
    .from(s.voiceTexts)
    .leftJoin(s.voiceAudio, eq(s.voiceAudio.key, s.voiceTexts.key))
    .where(eq(s.voiceTexts.key, key));
  return row ? { key, failures: row.failures, stopped: row.audio === null && row.failures >= VOICE_LIMITS.failures } : null;
}

/**
 * The recordings of a recipe's steps, newest version first, or null when it is not `speakable`.
 * When the current version lacks some, the recipe is noted: that is how a text gets in the queue.
 */
export async function recipeVoices(db: Database, recipeId: string, at: Date): Promise<RecipeVoices | null> {
  const pieces = await recipePieces(db, recipeId);
  if (!pieces) return null;
  const rows = await db
    .select({ version: s.voiceVersions.version, key: s.voiceAudio.key })
    .from(s.voiceVersions)
    .leftJoin(s.voiceTexts, and(eq(s.voiceTexts.version, s.voiceVersions.version), inArray(s.voiceTexts.textHash, pieces.map(voiceTextHash))))
    .leftJoin(s.voiceAudio, eq(s.voiceAudio.key, s.voiceTexts.key))
    .orderBy(desc(s.voiceVersions.lastAskedAt), desc(s.voiceVersions.firstAskedAt), asc(s.voiceVersions.version));
  const byVersion = new Map<string, string[]>();
  for (const r of rows) {
    const keys = byVersion.get(r.version) ?? [];
    if (r.key) keys.push(r.key);
    byVersion.set(r.version, keys);
  }
  const current = [...byVersion.values()][0];
  if (!current || current.length < pieces.length) {
    const expired = new Date(at.getTime() - VOICE_LIMITS.windowDays * DAY_MS).toISOString();
    await db.insert(s.voiceRequests).values({ recipeId, askedAt: at, lastAskedAt: at }).onConflictDoUpdate({
      target: s.voiceRequests.recipeId,
      // Asking again keeps the request alive and its place in the queue; an expired one starts from the back.
      set: { askedAt: sql`case when ${s.voiceRequests.lastAskedAt} <= ${expired}::timestamptz then excluded.asked_at else ${s.voiceRequests.askedAt} end`, lastAskedAt: at },
    });
  }
  return { voices: [...byVersion].filter(([, keys]) => keys.length > 0).map(([version, keys]) => ({ version, keys })) };
}

/** One recording, only if a step of this recipe uses it. */
export async function recipeAudio(db: Database, recipeId: string, key: string): Promise<Buffer | null> {
  const pieces = await recipePieces(db, recipeId);
  if (!pieces) return null;
  const [row] = await db
    .select({ data: s.voiceAudio.data })
    .from(s.voiceAudio)
    .innerJoin(s.voiceTexts, eq(s.voiceTexts.key, s.voiceAudio.key))
    .where(and(eq(s.voiceAudio.key, key), inArray(s.voiceTexts.textHash, pieces.map(voiceTextHash))));
  return row?.data ?? null;
}

/** Every different text of the recipe, or null when there is nothing of it to hear. */
async function recipePieces(db: Database, recipeId: string): Promise<string[] | null> {
  const steps = await loadSteps(db, [recipeId]);
  return steps.length > 0 ? [...new Set(steps.flatMap((step) => step.pieces))] : null;
}

/** Days before an audio nobody uses goes, and one of an old version of the voice. */
export const VOICE_RETENTION_DAYS = 30;

/**
 * The nightly part of it (jobs/retention.ts): marks what no current step uses, and deletes what has
 * been unused for 30 days, the old versions already replaced in every step or not asked for in
 * 30 days, and the expired requests. Returns how many texts went, their audio with them.
 */
export async function cleanVoice(db: Database, at: Date): Promise<number> {
  const old = new Date(at.getTime() - VOICE_RETENTION_DAYS * DAY_MS);
  return db.transaction(async (tx) => {
    await lock(tx);
    await tx.delete(s.voiceRequests).where(sql`${s.voiceRequests.lastAskedAt} < ${new Date(at.getTime() - VOICE_LIMITS.windowDays * DAY_MS).toISOString()}::timestamptz`);
    await tx.delete(s.voiceDays).where(sql`${s.voiceDays.day} < ${zonedDate(old)}::date`);
    const texts = await tx.select({ key: s.voiceTexts.key, hash: s.voiceTexts.textHash, orphanSince: s.voiceTexts.orphanSince }).from(s.voiceTexts);
    let deleted = 0;
    if (texts.length > 0) {
      const steps = (await loadSteps(tx, null)).map((step) => step.pieces.map(voiceTextHash));
      const used = new Set(steps.flat());
      const setOrphan = async (keys: string[], since: Date | null) => {
        for (let i = 0; i < keys.length; i += 500) await tx.update(s.voiceTexts).set({ orphanSince: since }).where(inArray(s.voiceTexts.key, keys.slice(i, i + 500)));
      };
      await setOrphan(texts.filter((t) => t.orphanSince && used.has(t.hash)).map((t) => t.key), null);
      await setOrphan(texts.filter((t) => !t.orphanSince && !used.has(t.hash)).map((t) => t.key), at);
      const [current] = await tx
        .select({ version: s.voiceVersions.version })
        .from(s.voiceVersions)
        .orderBy(desc(s.voiceVersions.lastAskedAt), desc(s.voiceVersions.firstAskedAt), asc(s.voiceVersions.version))
        .limit(1);
      const ready = new Set(
        (
          await tx
            .select({ hash: s.voiceTexts.textHash })
            .from(s.voiceTexts)
            .innerJoin(s.voiceAudio, eq(s.voiceAudio.key, s.voiceTexts.key))
            .where(eq(s.voiceTexts.version, current!.version))
        ).map((t) => t.hash),
      );
      // A step is heard in one version: until the new one has all of it, the old one keeps all of it,
      // «Passo 1.» too, which every recipe shares.
      const waiting = new Set(steps.filter((step) => !step.every((h) => ready.has(h))).flat());
      const replaced = [...ready].filter((h) => !waiting.has(h));
      const gone = await tx.execute(sql`
        delete from voice_texts t using voice_versions v
        where v.version = t.version and (
          t.orphan_since < ${old.toISOString()}::timestamptz
          or (v.version <> ${current!.version} and (
            v.last_asked_at < ${old.toISOString()}::timestamptz
            or t.text_hash in (select jsonb_array_elements_text(${JSON.stringify(replaced)}::text::jsonb)))))
        returning 1`);
      deleted = gone.length;
    }
    await tx.execute(sql`
      delete from voice_versions v
      where v.last_asked_at < ${old.toISOString()}::timestamptz and not exists (select 1 from voice_texts t where t.version = v.version)`);
    return deleted;
  });
}

/** `ops voice-status`: counts only. */
export async function voiceStatus(db: Database, at: Date) {
  const versions = await db.execute<{ version: string; last_asked_at: string; audio: number; bytes: string; seconds: number; reserved: number; stopped: number; orphans: number }>(sql`
    select v.version, v.last_asked_at, count(a.key)::int as audio, coalesce(sum(a.bytes), 0) as bytes, (coalesce(sum(a.duration_ms), 0) / 1000)::int as seconds,
      (count(*) filter (where t.reserved_until > ${at.toISOString()}::timestamptz))::int as reserved,
      (count(*) filter (where a.key is null and t.failures >= ${VOICE_LIMITS.failures}))::int as stopped,
      (count(*) filter (where t.orphan_since is not null))::int as orphans
    from voice_versions v left join voice_texts t on t.version = v.version left join voice_audio a on a.key = t.key
    group by v.version, v.last_asked_at, v.first_asked_at order by v.last_asked_at desc, v.first_asked_at desc, v.version`);
  const [today] = await db.select({ seconds: s.voiceDays.seconds }).from(s.voiceDays).where(eq(s.voiceDays.day, zonedDate(at)));
  const [requests] = await db.select({ n: sql<number>`count(*)::int` }).from(s.voiceRequests);
  return { versions: [...versions], secondsToday: today?.seconds ?? 0, requests: requests!.n, bytes: await storedBytes(db) };
}

/** `ops voice-delete-all`: every recording, and what was asked for, so nothing of it is served or accepted. */
export async function deleteAllVoice(db: Database): Promise<number> {
  return db.transaction(async (tx) => {
    await lock(tx);
    const [count] = await tx.select({ n: sql<number>`count(*)::int` }).from(s.voiceAudio);
    // Texts, reservations, failures and audio go with their version; the day's quota stays spent.
    await tx.delete(s.voiceVersions);
    return count!.n;
  });
}
