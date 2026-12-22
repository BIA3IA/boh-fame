import {
  ALLERGEN_LABELS,
  OPERATOR_QUEUE_PAGE,
  type Allergen,
  type ConversionConflict,
  type DuplicatePair,
  type IngredientRef,
  type MergeCountKind,
  type MergeCounts,
  type MergeItem,
  type MergeOutcome,
  type MergeWarning,
  type OperatorDuplicateDecision,
  type OperatorMergeRequest,
  type OperatorMergeResponse,
  type OperatorUnmergeRequest,
  type OperatorUnmergeResponse,
  type UnmergeOutcome,
} from "@boh/contracts";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { IngredientPicker } from "../../components/ingredients/IngredientPicker.tsx";
import { Button } from "../../components/ui/Button.tsx";
import { Badge } from "../../components/ui/Page.tsx";
import { ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api } from "../../lib/api.ts";
import { mergePreviewQuery, operatorDuplicatesQuery, operatorMergesQuery, queryKeys, unmergePreviewQuery } from "../../lib/queries.ts";
import f from "../forms.module.css";
import styles from "./OperatorCatalog.module.css";
import { Outcome, OutcomeRows, useOpener, type RowOutcome } from "./Outcome.tsx";
import { isStale, RowError } from "./RowError.tsx";

/** The action is done, and this is what to say about it. */
type OnDone = (text: string) => void;

const COUNT_LABELS: Record<MergeCountKind, [one: string, many: string]> = {
  aliases: ["sinonimo", "sinonimi"],
  conversions: ["conversione", "conversioni"],
  products: ["abbinamento a un prodotto", "abbinamenti ai prodotti"],
  lots: ["scorta in dispensa", "scorte in dispensa"],
  staples: ["cosa da tenere sempre", "cose da tenere sempre"],
  roomItems: ["cosa condivisa in una stanza", "cose condivise nelle stanze"],
  children: ["alimento della sua famiglia", "alimenti della sua famiglia"],
  redirects: ["alimento già unito", "alimenti già uniti"],
};
const list = new Intl.ListFormat("it", { type: "conjunction" });
const day = new Intl.DateTimeFormat("it-IT", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Rome" });

/** «2 sinonimi, 1 conversione e 3 scorte in dispensa»; null when there is nothing. */
function countsText(counts: MergeCounts): string | null {
  const parts = (Object.keys(COUNT_LABELS) as MergeCountKind[]).filter((k) => counts[k] > 0).map((k) => `${counts[k]} ${COUNT_LABELS[k][counts[k] === 1 ? 0 : 1]}`);
  return parts.length ? list.format(parts) : null;
}

const FEMININE: ReadonlySet<MergeCountKind> = new Set(["conversions", "lots", "staples", "roomItems"]);
/** The words that agree with `countsText`: one thing or many, feminine when they all are. */
function agree<T>(counts: MergeCounts, words: { one: [m: T, f: T]; many: [m: T, f: T] }): T {
  const kinds = (Object.keys(COUNT_LABELS) as MergeCountKind[]).filter((k) => counts[k] > 0);
  const one = kinds.reduce((n, k) => n + counts[k], 0) === 1;
  return words[one ? "one" : "many"][kinds.every((k) => FEMININE.has(k)) ? 1 : 0];
}
const isOne = (counts: MergeCounts) => agree(counts, { one: [true, true], many: [false, false] });

const allergensText = (certain: readonly Allergen[], maybe: readonly Allergen[]): string | null => {
  const names = (a: readonly Allergen[]) => list.format(a.map((x) => ALLERGEN_LABELS[x].toLowerCase()));
  return [certain.length ? names(certain) : null, maybe.length ? `può contenere ${names(maybe)}` : null].filter(Boolean).join("; ") || null;
};

const unitName = (u: string) => (u === "piece" ? "pezzo" : u);
const amount = (v: string, unit: string) => `${v.replace(".", ",")} ${unit === "piece" ? "pz" : unit}`;
const SIZE_LABELS: Record<string, string> = { small: "piccolo", medium: "medio", large: "grande" };
const conflictText = (c: ConversionConflict) => `1 ${unitName(c.from)}${c.size ? ` (${SIZE_LABELS[c.size] ?? c.size})` : ""}: vale ${amount(c.kept, c.to)}, non ${amount(c.left, c.to)}`;

/** One fact of a preview; nothing when there is nothing to say. */
function Fact({ label, children }: { label: string; children: ReactNode }) {
  if (children === null || children === false) return null;
  return (
    <div className={styles.fact}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** After a merge or its undo every page may name another food: nothing in the cache is kept. */
const useRefreshAll = () => {
  const qc = useQueryClient();
  return () => void qc.invalidateQueries();
};

/** A panel that takes the focus when it opens. */
const usePanel = () => {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => panel.current?.focus(), []);
  return panel;
};

function warningText(w: MergeWarning, { source, target, targetAllergens, targetMayContain }: MergeOutcome): string {
  if (w === "dimension_unknown") return "Di uno dei due non sappiamo se si misura a peso, a volume o a pezzi: guarda che siano la stessa cosa.";
  if (w === "allergens_unknown")
    return `Gli allergeni di «${target.name}» non sono mai stati verificati, e restano da controllare. Quelli noti di «${source.name}» diventano «può contenere».`;
  const known = allergensText(targetAllergens ?? [], targetMayContain) ?? "nessun allergene";
  return `Nessuno ha verificato gli allergeni di «${source.name}». Dopo l'unione varranno quelli di «${target.name}»: ${known}. Unisci solo se sono giusti anche per «${source.name}».`;
}

function MergeFacts({ outcome }: { outcome: MergeOutcome }) {
  const source = `«${outcome.source.name}»`;
  const target = `«${outcome.target.name}»`;
  return (
    <>
      <p className={styles.noticeText}>
        Resta {target}: chi cerca {source} trova quello, e chi non lo mangia eviterà quello. Le ricette e i preventivi già salvati non si riscrivono.
      </p>
      <dl className={styles.facts}>
        <Fact label={`${isOne(outcome.moved) ? "Passa" : "Passano"} a ${target}`}>{countsText(outcome.moved) ?? "Niente: nessuno lo usa ancora."}</Fact>
        <Fact label={isOne(outcome.left) ? "Resta da parte" : "Restano da parte"}>
          {countsText(outcome.left) ? (
            <>
              {countsText(outcome.left)}: {target}{" "}
              {agree(outcome.left, { one: ["ce l'ha già, e vale il suo", "ce l'ha già, e vale la sua"], many: ["li ha già, e valgono i suoi", "le ha già, e valgono le sue"] })}.
              {outcome.conversionConflicts.map((c) => (
                <span key={conflictText(c)} className={styles.factLine}>
                  {conflictText(c)}
                </span>
              ))}
            </>
          ) : null}
        </Fact>
        <Fact label="Righe di ricetta">
          {outcome.recipeLines > 0 ? `${outcome.recipeLines} ${outcome.recipeLines === 1 ? "riga non cambia e si legge" : "righe non cambiano e si leggono"} come ${target}.` : null}
        </Fact>
        <Fact label={`Allergeni che ${target} prende`}>{allergensText(outcome.addedAllergens, outcome.addedMayContain)}</Fact>
        <Fact label="Da controllare">
          {outcome.warnings.length > 0
            ? outcome.warnings.map((w) => (
                <span key={w} className={styles.factLine}>
                  {warningText(w, outcome)}
                </span>
              ))
            : null}
        </Fact>
      </dl>
    </>
  );
}

/** The preview of one merge and the button that does it. `onSwap`: keep the other one instead. */
function MergePanel({ source, target, onDone, onClose, onSwap }: {
  source: IngredientRef;
  target: IngredientRef;
  onDone: OnDone;
  onClose: () => void;
  onSwap?: (() => void) | undefined;
}) {
  const refresh = useRefreshAll();
  const panel = usePanel();
  const preview = useQuery(mergePreviewQuery(source.id, target.id));
  const merge = useMutation({
    // The fingerprint is of the preview on screen: if it is no longer true the answer is 409.
    mutationFn: (fingerprint: string) =>
      api<OperatorMergeResponse>("/operator/catalog/merges", { method: "POST", body: { sourceId: source.id, targetId: target.id, fingerprint } satisfies OperatorMergeRequest }),
    onSuccess: () => {
      onDone(`«${source.name}» unito a «${target.name}». Puoi annullare da «Unioni fatte».`);
      refresh();
    },
  });
  const reload = () => {
    panel.current?.focus();
    merge.reset();
    void preview.refetch();
  };
  // The preview on screen is no longer true: nothing to confirm until «Ricarica» brings a new one.
  const stale = isStale(merge.error);
  return (
    <div ref={panel} tabIndex={-1} className={styles.inlineForm} role="group" aria-label={`Unisci «${source.name}» a «${target.name}»`}>
      {preview.isPending ? (
        <Loading label="Guardo che cosa cambierebbe…" />
      ) : preview.isError ? (
        <RowError error={preview.error} onReload={reload} main />
      ) : preview.data.allowed ? (
        <MergeFacts outcome={preview.data.outcome} />
      ) : (
        <p className={f.error} role="alert">
          {preview.data.message}
        </p>
      )}
      <RowError error={merge.error} onReload={reload} main focus />
      <div className={f.actions}>
        {preview.isSuccess && preview.data.allowed && !stale ? (
          <Button disabled={merge.isPending || preview.isFetching} onClick={() => preview.data.allowed && merge.mutate(preview.data.fingerprint)}>
            {merge.isPending ? "Unisco…" : `Unisci a «${target.name}»`}
          </Button>
        ) : null}
        {onSwap && !stale ? (
          <Button variant="secondary" disabled={merge.isPending} onClick={onSwap}>
            Tieni invece «{source.name}»
          </Button>
        ) : null}
        <Button variant="secondary" disabled={merge.isPending} onClick={onClose}>
          Annulla
        </Button>
      </div>
    </div>
  );
}

interface MergeIntoProps {
  source: IngredientRef;
  onDone: OnDone;
  onClose: () => void;
}

function MergeTarget({ source, target, onTarget, onDone, onClose }: MergeIntoProps & { target: IngredientRef | null; onTarget: (t: IngredientRef | null) => void }) {
  return (
    <>
      <div className={styles.narrowField}>
        <IngredientPicker label={`Alimento da tenere al posto di «${source.name}»`} value={target} onChange={onTarget} exclude={source} autoFocus={!target} />
      </div>
      {target ? (
        <MergePanel key={target.id} source={source} target={target} onDone={onDone} onClose={onClose} />
      ) : (
        <div className={f.actions}>
          <Button variant="secondary" onClick={onClose}>
            Annulla
          </Button>
        </div>
      )}
    </>
  );
}

/** A food to merge into one chosen here: a proposal of the queue. */
export function MergeInto(props: MergeIntoProps) {
  const [target, setTarget] = useState<IngredientRef | null>(null);
  return <MergeTarget {...props} target={target} onTarget={setTarget} />;
}

/** Two foods the pairs don't show. */
function ManualMerge({ onDone, onClose }: { onDone: OnDone; onClose: () => void }) {
  const [source, setSource] = useState<IngredientRef | null>(null);
  const [target, setTarget] = useState<IngredientRef | null>(null);
  // The one to keep stays chosen when the first changes, unless they become the same food.
  const pickSource = (s: IngredientRef | null) => {
    setSource(s);
    if (s && s.id === target?.id) setTarget(null);
  };
  return (
    <div className={styles.manual}>
      <div className={styles.narrowField}>
        <IngredientPicker label="Alimento da togliere" value={source} onChange={pickSource} autoFocus />
      </div>
      {source ? (
        <MergeTarget key={source.id} source={source} target={target} onTarget={setTarget} onDone={onDone} onClose={onClose} />
      ) : (
        <div className={f.actions}>
          <Button variant="secondary" onClick={onClose}>
            Annulla
          </Button>
        </div>
      )}
    </div>
  );
}

function useDuplicateDecision(a: IngredientRef, b: IngredientRef, onDone: () => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (decision: OperatorDuplicateDecision["decision"]) =>
      api("/operator/catalog/duplicates", { method: "PUT", body: { aId: a.id, bId: b.id, decision } satisfies OperatorDuplicateDecision }),
    onSuccess: () => {
      onDone();
      void qc.invalidateQueries({ queryKey: queryKeys.operatorDuplicates });
    },
  });
}

function PairRow({ pair, onDone }: { pair: DuplicatePair; onDone: OnDone }) {
  const { button, open, show, cancel, done } = useOpener();
  const [swapped, setSwapped] = useState(false);
  const { source, target } = swapped ? { source: pair.target, target: pair.source } : pair;
  const names = `«${pair.source.name}» e «${pair.target.name}»`;
  const tellApart = useDuplicateDecision(pair.source, pair.target, () => onDone(`${names} segnati come alimenti diversi.`));
  const why =
    pair.reason === "close_name"
      ? pair.names[0] === pair.source.name && pair.names[1] === pair.target.name
        ? "Nomi quasi uguali"
        : `Nomi quasi uguali: «${pair.names[0]}» e «${pair.names[1]}»`
      : `Un nome in comune: «${pair.names[1]}»`;
  return (
    <li className={styles.item}>
      <div className={styles.itemHead}>
        <div>
          <p className={styles.itemTitle}>{names}</p>
          <p className={styles.itemMeta}>
            {why}
            {pair.source.kind === "proposal" ? ` · «${pair.source.name}» è una proposta in attesa` : null}
          </p>
        </div>
        {!open ? (
          <div className={f.actions}>
            <Button ref={button} variant="secondary" disabled={tellApart.isPending} onClick={show} aria-label={`Unisci ${names}`}>
              Unisci…
            </Button>
            <Button variant="secondary" disabled={tellApart.isPending} onClick={() => tellApart.mutate("distinct")} aria-label={`${names} non sono doppioni`}>
              {tellApart.isPending ? "Salvo…" : "Non sono doppioni"}
            </Button>
          </div>
        ) : null}
      </div>
      <RowError error={tellApart.error} onReload={tellApart.reset} focus />
      {open ? (
        <MergePanel
          key={source.id}
          source={source}
          target={target}
          onDone={(text) => {
            done();
            onDone(text);
          }}
          onClose={() => {
            cancel();
            setSwapped(false);
          }}
          // Only a public food can stay.
          onSwap={pair.source.kind === "public" ? () => setSwapped((s) => !s) : undefined}
        />
      ) : null}
    </li>
  );
}

function DistinctRow({ a, b, onDone }: { a: IngredientRef; b: IngredientRef; onDone: OnDone }) {
  const names = `«${a.name}» e «${b.name}»`;
  const restore = useDuplicateDecision(a, b, () => onDone(`${names} possono tornare tra i doppioni.`));
  return (
    <li className={styles.item}>
      <div className={styles.itemHead}>
        <p className={styles.itemTitle}>{names}</p>
        <Button variant="secondary" disabled={restore.isPending} onClick={() => restore.mutate("restore")} aria-label={`Annulla: ${names} possono essere doppioni`}>
          {restore.isPending ? "Salvo…" : "Annulla"}
        </Button>
      </div>
      <RowError error={restore.error} onReload={restore.reset} focus />
    </li>
  );
}

/** The recipe lines the undo tells apart; null when there are none. */
function linesText({ source, recipeLines: { restored, unclear } }: UnmergeOutcome): string | null {
  const parts = [
    restored > 0 ? `${restored} ${restored === 1 ? "passa" : "passano"} a «${source.name}», l'alimento che ${restored === 1 ? "nomina" : "nominano"}.` : null,
    unclear > 0
      ? `${unclear} ${unclear === 1 ? "resta" : "restano"} senza alimento: non si capisce di quale dei due ${unclear === 1 ? "è" : "sono"}, e per chi ha un'allergia la ricetta è da verificare.`
      : null,
  ].filter(Boolean);
  return parts.length ? parts.join(" ") : null;
}

function UnmergeFacts({ outcome }: { outcome: UnmergeOutcome }) {
  const source = `«${outcome.source.name}»`;
  return (
    <>
      <p className={styles.noticeText}>
        {source} e «{outcome.target.name}» tornano due alimenti separati. Il testo delle ricette non cambia.
      </p>
      <dl className={styles.facts}>
        <Fact label={`${isOne(outcome.restored) ? "Torna" : "Tornano"} a ${source}`}>{countsText(outcome.restored) ?? "Niente da spostare: torna solo l'alimento."}</Fact>
        <Fact label="Righe di ricetta scritte durante l'unione">{linesText(outcome)}</Fact>
        <Fact label="Cambiate nel frattempo">
          {outcome.edited > 0 ? `${outcome.edited} ${outcome.edited === 1 ? "riga torna" : "righe tornano"} con le modifiche fatte dopo l'unione.` : null}
        </Fact>
        <Fact label={isOne(outcome.left) ? "Non torna" : "Non tornano"}>
          {countsText(outcome.left)
            ? `${countsText(outcome.left)}: nel frattempo ${agree(outcome.left, {
                one: ["eliminato, spostato o mescolato con cose nuove. Resta com'è", "eliminata, spostata o mescolata con cose nuove. Resta com'è"],
                many: ["eliminati, spostati o mescolati con cose nuove. Restano come sono", "eliminate, spostate o mescolate con cose nuove. Restano come sono"],
              })} ora.`
            : null}
        </Fact>
        <Fact label={`Allergeni che «${outcome.target.name}» perde`}>{allergensText(outcome.removedAllergens, outcome.removedMayContain)}</Fact>
      </dl>
    </>
  );
}

function UnmergePanel({ item, onDone, onClose }: { item: MergeItem; onDone: OnDone; onClose: () => void }) {
  const refresh = useRefreshAll();
  const panel = usePanel();
  const preview = useQuery(unmergePreviewQuery(item.id));
  const undo = useMutation({
    mutationFn: (fingerprint: string) =>
      api<OperatorUnmergeResponse>(`/operator/catalog/merges/${item.id}/undo`, { method: "POST", body: { fingerprint } satisfies OperatorUnmergeRequest }),
    onSuccess: ({ outcome }) => {
      const left = countsText(outcome.left);
      onDone(`«${item.source.name}» e «${item.target.name}» sono di nuovo due alimenti.${left ? ` ${agree(outcome.left, { one: ["Non è tornato", "Non è tornata"], many: ["Non sono tornati", "Non sono tornate"] })}: ${left}.` : ""}`);
      refresh();
    },
  });
  const reload = () => {
    panel.current?.focus();
    undo.reset();
    void preview.refetch();
  };
  return (
    <div ref={panel} tabIndex={-1} className={styles.inlineForm} role="group" aria-label={`Annulla l'unione di «${item.source.name}»`}>
      {preview.isPending ? (
        <Loading label="Guardo che cosa tornerebbe…" />
      ) : preview.isError ? (
        <RowError error={preview.error} onReload={reload} main />
      ) : (
        <UnmergeFacts outcome={preview.data.outcome} />
      )}
      <RowError error={undo.error} onReload={reload} main focus />
      <div className={f.actions}>
        {preview.isSuccess && !isStale(undo.error) ? (
          <Button disabled={undo.isPending || preview.isFetching} onClick={() => undo.mutate(preview.data.fingerprint)}>
            {undo.isPending ? "Annullo…" : "Annulla l'unione"}
          </Button>
        ) : null}
        <Button variant="secondary" disabled={undo.isPending} onClick={onClose}>
          Chiudi
        </Button>
      </div>
    </div>
  );
}

function MergeRow({ item, onDone }: { item: MergeItem; onDone: OnDone }) {
  const { button, open, show, cancel, done } = useOpener();
  return (
    <li className={styles.item}>
      <div className={styles.itemHead}>
        <div>
          <p className={styles.itemTitle}>
            «{item.source.name}» unito a «{item.target.name}»
          </p>
          <p className={styles.itemMeta}>
            {day.format(new Date(item.mergedAt))}
            {item.blockedBy ? ` · Per annullarla, annulla prima l'unione di «${item.blockedBy.name}».` : null}
          </p>
        </div>
        {!open && !item.blockedBy ? (
          <Button ref={button} variant="secondary" onClick={show} aria-label={`Annulla l'unione di «${item.source.name}» a «${item.target.name}»…`}>
            Annulla unione…
          </Button>
        ) : null}
      </div>
      {open ? (
        <UnmergePanel
          item={item}
          onDone={(text) => {
            done();
            onDone(text);
          }}
          onClose={cancel}
        />
      ) : null}
    </li>
  );
}

function More({ shown, total, what, loading, onMore }: { shown: number; total: number; what: string; loading: boolean; onMore: () => void }) {
  if (shown >= total) return null;
  return (
    <div className={styles.more}>
      <p className={styles.itemMeta}>
        Ne vedi <span className="num">{shown}</span> su <span className="num">{total}</span>.
      </p>
      <Button variant="secondary" disabled={loading} onClick={onMore} aria-label={`Mostra altri ${what}`}>
        {loading ? "Carico…" : "Mostra altri"}
      </Button>
    </div>
  );
}

/** The four places of the section where something is done. */
type Place = "pairs" | "manual" | "distinct" | "merges";

/** Duplicates of the catalogue (docs/algoritmi/alimenti.md §3.6): the pairs, the merge, the undo. */
export function DuplicatesSection() {
  const [limits, setLimits] = useState({ pairs: OPERATOR_QUEUE_PAGE, distinct: OPERATOR_QUEUE_PAGE });
  const [mergesLimit, setMergesLimit] = useState(OPERATOR_QUEUE_PAGE);
  const manual = useOpener();
  const title = useRef<HTMLHeadingElement>(null);
  const [outcome, setOutcome] = useState<(RowOutcome & { place: Place }) | null>(null);
  const duplicates = useQuery({ ...operatorDuplicatesQuery(limits), placeholderData: keepPreviousData });
  const merges = useQuery({ ...operatorMergesQuery(mergesLimit), placeholderData: keepPreviousData });
  const pairs = duplicates.data?.pairs;
  const distinct = duplicates.data?.distinct;
  /** The outcome goes where the action was, not at the top of a long page. */
  const doneAt = (place: Place, index = 0) => (text: string) => setOutcome((o) => ({ id: (o?.id ?? 0) + 1, place, index, text }));
  const outcomeAt = (place: Place) => (outcome?.place === place ? outcome : null);
  /** The focus stays where one was reading: a button nearby, and the title only when there is none. */
  const closeOutcome = (near: HTMLElement | null) => {
    (near ?? manual.button.current ?? title.current)?.focus();
    setOutcome(null);
  };
  return (
    <section id="doppioni" className={styles.section} aria-labelledby="sec-doppioni">
      <div className={styles.sectionHeader}>
        <h2 ref={title} tabIndex={-1} id="sec-doppioni" className={styles.sectionTitle}>
          Doppioni
        </h2>
        {pairs ? (
          <Badge tone={pairs.total > 0 ? "warning" : "muted"}>
            <span className="num">{pairs.total}</span>
          </Badge>
        ) : null}
      </div>
      <p className={styles.sectionLead}>
        Alimenti con un nome in comune o nomi quasi uguali. Prima di unirli vedi che cosa si sposta, e un&apos;unione si può annullare.
      </p>
      {duplicates.isPending ? (
        <Loading label="Cerco i doppioni…" />
      ) : duplicates.isError ? (
        <ErrorState error={duplicates.error} onRetry={() => void duplicates.refetch()} />
      ) : null}
      {pairs ? (
        <OutcomeRows items={pairs.items} outcome={outcomeAt("pairs")} onClose={closeOutcome} empty="Nessuna coppia sospetta.">
          {(p, i) => <PairRow key={`${p.source.id}:${p.target.id}`} pair={p} onDone={doneAt("pairs", i)} />}
        </OutcomeRows>
      ) : null}
      {pairs ? (
        <More shown={pairs.items.length} total={pairs.total} what="doppioni" loading={duplicates.isPlaceholderData} onMore={() => setLimits((l) => ({ ...l, pairs: l.pairs + OPERATOR_QUEUE_PAGE }))} />
      ) : null}

      {manual.open ? (
        <ManualMerge
          onDone={(text) => {
            manual.done();
            doneAt("manual")(text);
          }}
          onClose={manual.cancel}
        />
      ) : (
        <div className={styles.manual}>
          {outcomeAt("manual") ? <Outcome key={outcome?.id} text={outcome!.text} onClose={closeOutcome} /> : null}
          <Button ref={manual.button} variant="secondary" onClick={manual.show}>
            Unisci altri due alimenti
          </Button>
        </div>
      )}

      {distinct && (distinct.total > 0 || outcomeAt("distinct")) ? (
        <div className={styles.dismissed}>
          {distinct.total > 0 ? <h3 className={styles.dismissedTitle}>Segnati come diversi</h3> : null}
          <OutcomeRows items={distinct.items} outcome={outcomeAt("distinct")} onClose={closeOutcome}>
            {(d, i) => <DistinctRow key={`${d.a.id}:${d.b.id}`} a={d.a} b={d.b} onDone={doneAt("distinct", i)} />}
          </OutcomeRows>
          <More shown={distinct.items.length} total={distinct.total} what="alimenti segnati come diversi" loading={duplicates.isPlaceholderData} onMore={() => setLimits((l) => ({ ...l, distinct: l.distinct + OPERATOR_QUEUE_PAGE }))} />
        </div>
      ) : null}

      {merges.isError ? <ErrorState error={merges.error} onRetry={() => void merges.refetch()} /> : null}
      {merges.data && (merges.data.total > 0 || outcomeAt("merges")) ? (
        <div className={styles.dismissed}>
          {merges.data.total > 0 ? <h3 className={styles.dismissedTitle}>Unioni fatte</h3> : null}
          <OutcomeRows items={merges.data.items} outcome={outcomeAt("merges")} onClose={closeOutcome}>
            {(m, i) => <MergeRow key={m.id} item={m} onDone={doneAt("merges", i)} />}
          </OutcomeRows>
          <More shown={merges.data.items.length} total={merges.data.total} what="alimenti uniti" loading={merges.isPlaceholderData} onMore={() => setMergesLimit((l) => l + OPERATOR_QUEUE_PAGE)} />
        </div>
      ) : null}
    </section>
  );
}
