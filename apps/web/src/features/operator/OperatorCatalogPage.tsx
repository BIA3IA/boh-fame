import {
  ALIAS_KIND_LABELS,
  AliasKind,
  DEPARTMENT_LABELS,
  DEPARTMENT_ORDER,
  DIMENSION_LABELS,
  OPERATOR_QUEUE_PAGE,
  type AliasProposalItem,
  type Allergen,
  type CorrectionProposalItem,
  type CuratedReviewItem,
  type Department,
  type Dimension,
  type DismissedAliasItem,
  type IngredientRef,
  type LineReviewDecision,
  type OperatorAddAliasRequest,
  type OperatorAliasProposalDecision,
  type OperatorApproveIngredientRequest,
  type OperatorCatalogQueue,
  type OperatorCorrectionDecision,
  type OperatorProductMatchRequest,
  type OperatorQueueSection,
  type PendingIngredientItem,
  type ProductDoubt,
  type ProductReviewItem,
  type UnrecognizedNameItem,
} from "@boh/contracts";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { AllergenChips } from "../../components/dietary/Dietary.tsx";
import { IngredientPicker } from "../../components/ingredients/IngredientPicker.tsx";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { Badge, PageHeader, Reading } from "../../components/ui/Page.tsx";
import { Select, type SelectOption } from "../../components/ui/Select.tsx";
import { Empty, ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { meQuery, operatorCatalogQueueQuery, queryKeys } from "../../lib/queries.ts";
import f from "../forms.module.css";
import { DuplicatesSection, MergeInto } from "./Duplicates.tsx";
import { OutcomeRows, useOpener, type RowOutcome } from "./Outcome.tsx";
import { RowError } from "./RowError.tsx";
import styles from "./OperatorCatalog.module.css";

const ALIAS_KIND_OPTIONS: SelectOption[] = AliasKind.options.map((value) => ({ value, label: ALIAS_KIND_LABELS[value] }));
const DIMENSION_OPTIONS: SelectOption[] = [
  { value: "", label: "Non indicata" },
  { value: "mass", label: DIMENSION_LABELS.mass },
  { value: "volume", label: DIMENSION_LABELS.volume },
  { value: "count", label: DIMENSION_LABELS.count },
];
const DEPARTMENT_OPTIONS: SelectOption[] = [
  { value: "", label: "Non indicato" },
  ...DEPARTMENT_ORDER.map((value) => ({ value, label: DEPARTMENT_LABELS[value] })),
];

/** Why the name of a product is not enough to link it to this food (docs/algoritmi/prodotti.md §2). */
const PRODUCT_DOUBT_LABELS: Record<ProductDoubt, string> = {
  same_name: "il nome è lo stesso, ma chi carica ha mandato una chiave sconosciuta",
  extra_words: "il nome dice anche altro",
  generic_name: "nel negozio il nome può voler dire altro",
  several_foods: "il nome va bene per più alimenti",
  form_unknown: "non si capisce se è fresco, secco o in scatola",
  unit: "la confezione è misurata in un altro modo",
  special_brand: "la marca fa versioni senza glutine, senza lattosio o vegetali",
  allergens: "il nome dice allergeni diversi",
  similar_name: "il nome è solo simile",
};

type Pair = Pick<AliasProposalItem, "aliasNormalized" | "ingredient">;
/** What just happened; `undo` is a dismissal that can be taken back right from the message. */
type Feedback = { text: string; undo?: Pair };
type OnFeedback = (text: string, undo?: Pair) => void;
type Limits = Partial<Record<OperatorQueueSection, number>>;

/**
 * Operator catalogue queue (docs/algoritmi/alimenti.md §3.4, §6.8, §10 step 9a), and under it the
 * duplicates (§3.6, step 9b), which load on their own.
 * Accessible only when `me.kind === "operator"`: anyone else sees an access-denied
 * screen and the operator API is never called.
 */
export function OperatorCatalogPage() {
  const me = useQuery(meQuery);
  const isOperator = me.data?.kind === "operator";
  const [limits, setLimits] = useState<Limits>({});
  const queue = useQuery({ ...operatorCatalogQueueQuery(limits), enabled: isOperator, placeholderData: keepPreviousData });
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const onFeedback: OnFeedback = (text, undo) => setFeedback(undo ? { text, undo } : { text });

  if (me.isPending) return <Loading />;
  if (!isOperator) {
    return (
      <Reading>
        <PageHeader
          title="Area riservata"
          lead="Questa pagina è riservata all'operatrice del catalogo. Se non gestisci il catalogo, non c'è niente da fare qui."
        />
        <div className={styles.deniedActions}>
          <ButtonLink to="/">Torna alla home</ButtonLink>
          <ButtonLink to="/ricette" variant="secondary">
            Sfoglia le ricette
          </ButtonLink>
        </div>
      </Reading>
    );
  }

  return (
    <div className={styles.page}>
      <PageHeader
        title="Coda del catalogo"
        lead="Nomi non riconosciuti nelle ricette pubbliche, sinonimi proposti da più persone, alimenti in attesa, correzioni, righe curate da rivedere, prodotti da abbinare e alimenti doppi."
      />
      {feedback ? (
        <div className={styles.notice} role="status" aria-live="polite">
          <p className={styles.noticeText}>{feedback.text}</p>
          <div className={f.actions}>
            {feedback.undo ? <RestoreAlias pair={feedback.undo} onFeedback={onFeedback} /> : null}
            <Button variant="secondary" onClick={() => setFeedback(null)}>
              Chiudi
            </Button>
          </div>
        </div>
      ) : null}
      {queue.isPending ? (
        <Loading label="Carico la coda del catalogo…" />
      ) : queue.isError ? (
        <ErrorState error={queue.error} onRetry={() => void queue.refetch()} />
      ) : (
        <QueueContent
          data={queue.data}
          onFeedback={onFeedback}
          loadingMore={queue.isPlaceholderData}
          onMore={(section) => setLimits((l) => ({ ...l, [section]: (l[section] ?? OPERATOR_QUEUE_PAGE) + OPERATOR_QUEUE_PAGE }))}
        />
      )}
      <DuplicatesSection />
    </div>
  );
}

/** «Mostra altri» under a section the queue has cut, with how many rows are on screen. */
function MoreRows({ section, what, data, loading, onMore }: {
  section: OperatorQueueSection;
  what: string;
  data: OperatorCatalogQueue;
  loading: boolean;
  onMore: (section: OperatorQueueSection) => void;
}) {
  const { total, items } = data[section];
  if (items.length >= total) return null;
  return (
    <div className={styles.more}>
      <p className={styles.itemMeta}>
        Ne vedi <span className="num">{items.length}</span> su <span className="num">{total}</span>.
      </p>
      <Button variant="secondary" disabled={loading} onClick={() => onMore(section)} aria-label={`Mostra altri ${what}`}>
        {loading ? "Carico…" : "Mostra altri"}
      </Button>
    </div>
  );
}

function QueueContent({ data, onFeedback, loadingMore, onMore }: {
  data: OperatorCatalogQueue;
  onFeedback: OnFeedback;
  loadingMore: boolean;
  onMore: (section: OperatorQueueSection) => void;
}) {
  const more = { data, loading: loadingMore, onMore };
  // A merged proposal leaves the queue: what happened is said in its place.
  const [merged, setMerged] = useState<RowOutcome | null>(null);
  const pendingTitle = useRef<HTMLHeadingElement>(null);
  const { counts } = data;
  const totalAll =
    counts.unrecognized + counts.aliasProposals + counts.pendingIngredients + counts.corrections + counts.curatedReviews + counts.products;

  // With something dismissed the sections stay: their «Annulla» lives there. So does the outcome of a merge.
  const empty = totalAll === 0 && data.dismissedAliases.total === 0 && !merged;

  // The title that took the focus from a closed outcome goes away with the sections, now or when the queue is read again.
  const emptyRef = useRef<HTMLDivElement>(null);
  const closedHere = useRef(false);
  useEffect(() => {
    if (!empty || !closedHere.current) return;
    closedHere.current = false;
    if (document.activeElement === document.body) emptyRef.current?.focus();
  }, [empty]);

  if (empty) {
    return (
      <div ref={emptyRef} tabIndex={-1}>
        <Empty title="La coda è vuota" art="list">
          <p>Nessun nome non riconosciuto, sinonimo proposto, alimento in attesa, correzione, riga curata da rivedere o prodotto da abbinare.</p>
        </Empty>
      </div>
    );
  }

  const sections = [
    { id: "nomi", label: "Nomi non riconosciuti", count: counts.unrecognized },
    { id: "sinonimi", label: "Sinonimi proposti", count: counts.aliasProposals },
    { id: "alimenti", label: "Alimenti in attesa", count: counts.pendingIngredients },
    { id: "correzioni", label: "Correzioni", count: counts.corrections },
    { id: "curate", label: "Righe curate da rivedere", count: counts.curatedReviews },
    { id: "prodotti", label: "Prodotti da abbinare", count: counts.products },
    { id: "doppioni", label: "Doppioni", count: null },
  ];

  return (
    <>
      <nav aria-label="Sezioni della coda">
        <ul className={styles.summary}>
          {sections.map((sec) => (
            <li key={sec.id}>
              <a href={`#${sec.id}`} className={styles.summaryLink}>
                <span>{sec.label}</span>
                {sec.count !== null ? <span className={`${styles.summaryCount} num`}>{sec.count}</span> : null}
              </a>
            </li>
          ))}
        </ul>
      </nav>

      <section id="nomi" className={styles.section} aria-labelledby="sec-nomi">
        <div className={styles.sectionHeader}>
          <h2 id="sec-nomi" className={styles.sectionTitle}>
            Nomi non riconosciuti
          </h2>
          <Badge tone={counts.unrecognized > 0 ? "warning" : "muted"}>
            <span className="num">{counts.unrecognized}</span>
          </Badge>
        </div>
        <p className={styles.sectionLead}>
          Righe senza alimento nella revisione attuale. Gli esempi mostrati arrivano solo dalle ricette pubbliche.
        </p>
        {data.unrecognized.items.length === 0 ? (
          <p className={styles.sectionEmpty}>Nessun nome non riconosciuto nelle ricette pubbliche.</p>
        ) : (
          <ul className={styles.rows}>
            {data.unrecognized.items.map((item) => (
              <UnrecognizedRow key={item.normalizedName} item={item} onFeedback={onFeedback} />
            ))}
          </ul>
        )}
        <MoreRows section="unrecognized" what="nomi non riconosciuti" {...more} />
      </section>

      <section id="sinonimi" className={styles.section} aria-labelledby="sec-sinonimi">
        <div className={styles.sectionHeader}>
          <h2 id="sec-sinonimi" className={styles.sectionTitle}>
            Sinonimi proposti
          </h2>
          <Badge tone={counts.aliasProposals > 0 ? "warning" : "muted"}>
            <span className="num">{counts.aliasProposals}</span>
          </Badge>
        </div>
        <p className={styles.sectionLead}>
          Sinonimi privati scelti da almeno due persone diverse per lo stesso alimento pubblico. Non diventano mai pubblici da soli.
        </p>
        {data.aliasProposals.items.length === 0 ? (
          <p className={styles.sectionEmpty}>Nessun sinonimo proposto al momento.</p>
        ) : (
          <ul className={styles.rows}>
            {data.aliasProposals.items.map((item) => (
              <AliasProposalRow key={`${item.aliasNormalized}:${item.ingredient.id}`} item={item} onFeedback={onFeedback} />
            ))}
          </ul>
        )}
        <MoreRows section="aliasProposals" what="sinonimi proposti" {...more} />
        {data.dismissedAliases.total > 0 ? (
          <div className={styles.dismissed}>
            <h3 className={styles.dismissedTitle}>Sinonimi scartati</h3>
            <p className={styles.itemMeta}>Non tornano tra le proposte. Chi li usa in privato continua a usarli.</p>
            <ul className={styles.rows}>
              {data.dismissedAliases.items.map((item) => (
                <DismissedAliasRow key={`${item.aliasNormalized}:${item.ingredient.id}`} item={item} onFeedback={onFeedback} />
              ))}
            </ul>
            <MoreRows section="dismissedAliases" what="sinonimi scartati" {...more} />
          </div>
        ) : null}
      </section>

      <section id="alimenti" className={styles.section} aria-labelledby="sec-alimenti">
        <div className={styles.sectionHeader}>
          <h2 ref={pendingTitle} tabIndex={-1} id="sec-alimenti" className={styles.sectionTitle}>
            Alimenti in attesa
          </h2>
          <Badge tone={counts.pendingIngredients > 0 ? "warning" : "muted"}>
            <span className="num">{counts.pendingIngredients}</span>
          </Badge>
        </div>
        <p className={styles.sectionLead}>
          Nuovi alimenti proposti dagli utenti. Finché restano in attesa li vede solo chi li ha proposti; rifiutandoli restano privati senza rompere le sue ricette.
        </p>
        <OutcomeRows
          items={data.pendingIngredients.items}
          outcome={merged}
          onClose={(near) => {
            (near ?? pendingTitle.current)?.focus();
            closedHere.current = true;
            setMerged(null);
          }}
          empty="Nessun alimento in attesa di approvazione."
        >
          {(item, index) => (
            <PendingIngredientRow key={item.id} item={item} onFeedback={onFeedback} onMerged={(text) => setMerged((m) => ({ id: (m?.id ?? 0) + 1, index, text }))} />
          )}
        </OutcomeRows>
        <MoreRows section="pendingIngredients" what="alimenti in attesa" {...more} />
      </section>

      <section id="correzioni" className={styles.section} aria-labelledby="sec-correzioni">
        <div className={styles.sectionHeader}>
          <h2 id="sec-correzioni" className={styles.sectionTitle}>
            Correzioni sulle ricette pubbliche
          </h2>
          <Badge tone={counts.corrections > 0 ? "warning" : "muted"}>
            <span className="num">{counts.corrections}</span>
          </Badge>
        </div>
        <p className={styles.sectionLead}>
          Abbinamenti corretti da una persona per sé su una ricetta pubblica altrui. Accettando, la riga pubblica viene aggiornata per tutti.
        </p>
        {data.corrections.items.length === 0 ? (
          <p className={styles.sectionEmpty}>Nessuna correzione in attesa.</p>
        ) : (
          <ul className={styles.rows}>
            {data.corrections.items.map((item) => (
              <CorrectionRow key={item.id} item={item} onFeedback={onFeedback} />
            ))}
          </ul>
        )}
        <MoreRows section="corrections" what="correzioni" {...more} />
      </section>

      <section id="curate" className={styles.section} aria-labelledby="sec-curate">
        <div className={styles.sectionHeader}>
          <h2 id="sec-curate" className={styles.sectionTitle}>
            Righe curate da rivedere
          </h2>
          <Badge tone={counts.curatedReviews > 0 ? "warning" : "muted"}>
            <span className="num">{counts.curatedReviews}</span>
          </Badge>
        </div>
        <p className={styles.sectionLead}>
          Righe delle ricette curate senza proprietario che il job di rilettura abbinerebbe in modo diverso con il catalogo di oggi.
        </p>
        {data.curatedReviews.items.length === 0 ? (
          <p className={styles.sectionEmpty}>Nessuna riga curata da rivedere.</p>
        ) : (
          <ul className={styles.rows}>
            {data.curatedReviews.items.map((item) => (
              <CuratedReviewRow key={item.lineId} item={item} onFeedback={onFeedback} />
            ))}
          </ul>
        )}
        <MoreRows section="curatedReviews" what="righe curate" {...more} />
      </section>

      <section id="prodotti" className={styles.section} aria-labelledby="sec-prodotti">
        <div className={styles.sectionHeader}>
          <h2 id="sec-prodotti" className={styles.sectionTitle}>
            Prodotti da abbinare
          </h2>
          <Badge tone={counts.products > 0 ? "warning" : "muted"}>
            <span className="num">{counts.products}</span>
          </Badge>
        </div>
        <p className={styles.sectionLead}>
          Prodotti caricati con i prezzi dei negozi, con un nome che non basta per sapere che alimento sono. Finché non scegli, i loro prezzi non entrano nei costi delle ricette.
        </p>
        {data.products.items.length === 0 ? (
          <p className={styles.sectionEmpty}>Nessun prodotto da abbinare.</p>
        ) : (
          <ul className={styles.rows}>
            {data.products.items.map((item) => (
              <ProductReviewRow key={item.productId} item={item} onFeedback={onFeedback} />
            ))}
          </ul>
        )}
        <MoreRows section="products" what="prodotti da abbinare" {...more} />
      </section>
    </>
  );
}

function UnrecognizedRow({ item, onFeedback }: { item: UnrecognizedNameItem; onFeedback: OnFeedback }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<IngredientRef | null>(null);
  const [kind, setKind] = useState<AliasKind>("sinonimo");

  const addAlias = useMutation({
    mutationFn: (body: OperatorAddAliasRequest) => api("/operator/catalog/aliases", { method: "POST", body }),
    onSuccess: () => {
      setOpen(false);
      onFeedback(`Sinonimo «${item.normalizedName}» aggiunto a «${target!.name}».`);
      void qc.invalidateQueries({ queryKey: queryKeys.operatorCatalog });
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === "ALIAS_EXISTS") {
        void qc.invalidateQueries({ queryKey: queryKeys.operatorCatalog });
      }
    },
  });

  return (
    <li className={styles.item}>
      <div className={styles.itemHead}>
        <div>
          <p className={styles.itemTitle}>{item.normalizedName}</p>
          <p className={styles.itemMeta}>
            <span className="num">{item.occurrences}</span> {item.occurrences === 1 ? "ricorrenza" : "ricorrenze"} ·{" "}
            <span className="num">{item.publicRecipeCount}</span> {item.publicRecipeCount === 1 ? "ricetta pubblica" : "ricette pubbliche"}
          </p>
        </div>
        {!open ? (
          <Button variant="secondary" onClick={() => setOpen(true)}>
            Aggiungi sinonimo
          </Button>
        ) : null}
      </div>

      {item.examples.length > 0 ? (
        <ul className={styles.examples} aria-label={`Esempi pubblici per ${item.normalizedName}`}>
          {item.examples.map((ex) => (
            <li key={`${ex.recipeId}:${ex.rawText}`} className={styles.example}>
              <Link to={`/ricette/${ex.recipeId}`}>
                {ex.recipeTitle}
              </Link>
              : «{ex.rawText}»
            </li>
          ))}
        </ul>
      ) : null}

      {open ? (
        <form
          className={styles.inlineForm}
          onSubmit={(e) => {
            e.preventDefault();
            if (!target || addAlias.isPending) return;
            addAlias.mutate({ alias: item.normalizedName, ingredientId: target.id, kind });
          }}
        >
          <div className={styles.formGrid}>
            <div className={styles.narrowField}>
              <IngredientPicker label={`Alimento per «${item.normalizedName}»`} value={target} onChange={setTarget} required />
            </div>
            <Select
              label="Tipo di sinonimo"
              value={kind}
              onChange={(v) => setKind(v as AliasKind)}
              options={ALIAS_KIND_OPTIONS}
              className={styles.kindSelect}
            />
          </div>
          <RowError error={addAlias.error} onReload={addAlias.reset} />
          <div className={f.actions}>
            <Button type="submit" disabled={!target || addAlias.isPending}>
              {addAlias.isPending ? "Salvo…" : "Salva sinonimo pubblico"}
            </Button>
            <Button
              variant="secondary"
              disabled={addAlias.isPending}
              onClick={() => {
                setOpen(false);
                addAlias.reset();
              }}
            >
              Annulla
            </Button>
          </div>
        </form>
      ) : null}
    </li>
  );
}

/** «Scarta» and «Annulla» on a proposed synonym: nobody's private synonym changes. */
function useAliasDecision(pair: Pair, onDone: () => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (decision: OperatorAliasProposalDecision["decision"]) =>
      api("/operator/catalog/alias-proposals", {
        method: "PUT",
        body: { aliasNormalized: pair.aliasNormalized, ingredientId: pair.ingredient.id, decision } satisfies OperatorAliasProposalDecision,
      }),
    onSuccess: () => {
      onDone();
      void qc.invalidateQueries({ queryKey: queryKeys.operatorCatalog });
    },
  });
}

function RestoreAlias({ pair, onFeedback }: { pair: Pair; onFeedback: OnFeedback }) {
  const restore = useAliasDecision(pair, () => onFeedback(`Scarto annullato per «${pair.aliasNormalized}».`));
  return (
    <>
      <Button variant="secondary" disabled={restore.isPending} onClick={() => restore.mutate("restore")} aria-label={`Annulla lo scarto di «${pair.aliasNormalized}»`}>
        {restore.isPending ? "Salvo…" : "Annulla"}
      </Button>
      <RowError error={restore.error} onReload={restore.reset} />
    </>
  );
}

function DismissedAliasRow({ item, onFeedback }: { item: DismissedAliasItem; onFeedback: OnFeedback }) {
  return (
    <li className={styles.item}>
      <div className={styles.itemHead}>
        <p className={styles.itemTitle}>
          «{item.aliasNormalized}» per {item.ingredient.name}
        </p>
        <div className={f.actions}>
          <RestoreAlias pair={item} onFeedback={onFeedback} />
        </div>
      </div>
    </li>
  );
}

function AliasProposalRow({ item, onFeedback }: { item: AliasProposalItem; onFeedback: OnFeedback }) {
  const qc = useQueryClient();
  const [kind, setKind] = useState<AliasKind>("sinonimo");
  const promote = useMutation({
    mutationFn: () =>
      api("/operator/catalog/aliases", {
        method: "POST",
        body: { alias: item.aliasNormalized, ingredientId: item.ingredient.id, kind } satisfies OperatorAddAliasRequest,
      }),
    onSuccess: () => {
      onFeedback(`Sinonimo «${item.aliasNormalized}» promosso per «${item.ingredient.name}».`);
      void qc.invalidateQueries({ queryKey: queryKeys.operatorCatalog });
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === "ALIAS_EXISTS") {
        void qc.invalidateQueries({ queryKey: queryKeys.operatorCatalog });
      }
    },
  });

  const dismiss = useAliasDecision(item, () => onFeedback(`Sinonimo «${item.aliasNormalized}» scartato per «${item.ingredient.name}».`, item));
  const busy = promote.isPending || dismiss.isPending;

  return (
    <li className={styles.item}>
      <div className={styles.itemHead}>
        <div>
          <p className={styles.itemTitle}>
            «{item.aliasNormalized}» per {item.ingredient.name}
          </p>
          <p className={styles.itemMeta}>
            Scelto in privato da <span className="num">{item.userCount}</span> persone
          </p>
        </div>
        <div className={f.actions}>
          <Select
            label={`Tipo per ${item.aliasNormalized}`}
            labelHidden
            value={kind}
            onChange={(v) => setKind(v as AliasKind)}
            options={ALIAS_KIND_OPTIONS}
            className={styles.kindSelect}
          />
          <Button variant="secondary" disabled={busy} onClick={() => promote.mutate()}>
            {promote.isPending ? "Salvo…" : "Approva sinonimo"}
          </Button>
          <Button variant="secondary" disabled={busy} onClick={() => dismiss.mutate("dismiss")} aria-label={`Scarta «${item.aliasNormalized}»`}>
            {dismiss.isPending ? "Salvo…" : "Scarta"}
          </Button>
        </div>
      </div>
      <RowError
        error={dismiss.error ?? promote.error}
        onReload={() => {
          dismiss.reset();
          promote.reset();
        }}
      />
    </li>
  );
}

function PendingIngredientRow({ item, onFeedback, onMerged }: { item: PendingIngredientItem; onFeedback: OnFeedback; onMerged: (text: string) => void }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const merging = useOpener();
  const [name, setName] = useState(item.name);
  const [pluralName, setPluralName] = useState(item.pluralName ?? "");
  const [baseDimension, setBaseDimension] = useState<string>(item.baseDimension ?? "");
  const [department, setDepartment] = useState<string>(item.department ?? "");
  const [parent, setParent] = useState<IngredientRef | null>(null);
  const [allergensReviewed, setAllergensReviewed] = useState(false);
  const [allergens, setAllergens] = useState<Allergen[]>([]);
  const nameId = useId();
  const pluralId = useId();
  const reviewedId = useId();

  const approve = useMutation({
    mutationFn: (body: OperatorApproveIngredientRequest) =>
      api(`/operator/catalog/ingredients/${item.id}/approve`, { method: "POST", body }),
    onSuccess: () => {
      setEditing(false);
      onFeedback(`Alimento «${name.trim() || item.name}» approvato nel catalogo pubblico.`);
      void qc.invalidateQueries({ queryKey: queryKeys.operatorCatalog });
    },
  });

  const reject = useMutation({
    mutationFn: () => api(`/operator/catalog/ingredients/${item.id}/reject`, { method: "POST", body: {} }),
    onSuccess: () => {
      onFeedback(`Alimento «${item.name}» rimasto privato: non entra nel catalogo pubblico.`);
      void qc.invalidateQueries({ queryKey: queryKeys.operatorCatalog });
    },
  });

  const metaParts = [
    item.pluralName ? `plurale: ${item.pluralName}` : null,
    item.baseDimension ? DIMENSION_LABELS[item.baseDimension] : null,
    item.department ? DEPARTMENT_LABELS[item.department] : null,
  ].filter(Boolean);

  return (
    <li className={styles.item}>
      <div className={styles.itemHead}>
        <div>
          <p className={styles.itemTitle}>{item.name}</p>
          <p className={styles.itemMeta}>{metaParts.length > 0 ? metaParts.join(" · ") : "Nessun dettaglio aggiuntivo indicato."}</p>
        </div>
        {!editing && !merging.open ? (
          <div className={f.actions}>
            <Button variant="secondary" disabled={reject.isPending} onClick={() => setEditing(true)}>
              Approva…
            </Button>
            <Button ref={merging.button} variant="secondary" disabled={reject.isPending} onClick={merging.show} aria-label={`Unisci «${item.name}» a un altro alimento`}>
              È un doppione…
            </Button>
            <Button variant="secondary" disabled={reject.isPending} onClick={() => reject.mutate()}>
              {reject.isPending ? "Salvo…" : "Tieni privato"}
            </Button>
          </div>
        ) : null}
      </div>

      <RowError error={reject.error} onReload={reject.reset} />

      {merging.open ? (
        <MergeInto
          source={{ id: item.id, name: item.name }}
          onDone={(text) => {
            merging.done();
            onMerged(text);
          }}
          onClose={merging.cancel}
        />
      ) : null}

      {editing ? (
        <form
          className={styles.inlineForm}
          onSubmit={(e) => {
            e.preventDefault();
            if (approve.isPending) return;
            approve.mutate({
              canonicalName: name.trim(),
              pluralName: pluralName.trim() || null,
              baseDimension: (baseDimension || null) as Dimension | null,
              department: (department || null) as Department | null,
              parentId: parent?.id ?? null,
              ...(allergensReviewed ? { allergens } : {}),
            });
          }}
        >
          <div className={styles.formGrid}>
            <div className={f.field}>
              <label htmlFor={nameId} className={f.label}>
                Nome canonico
              </label>
              <input id={nameId} className={f.input} value={name} maxLength={80} required onChange={(e) => setName(e.target.value)} />
            </div>
            <div className={f.field}>
              <label htmlFor={pluralId} className={f.label}>
                Plurale (facoltativo)
              </label>
              <input id={pluralId} className={f.input} value={pluralName} maxLength={80} onChange={(e) => setPluralName(e.target.value)} />
            </div>
            <Select label="Dimensione di base" value={baseDimension} onChange={setBaseDimension} options={DIMENSION_OPTIONS} />
            <Select label="Reparto" value={department} onChange={setDepartment} options={DEPARTMENT_OPTIONS} />
          </div>
          <div className={styles.narrowField}>
            <IngredientPicker label="Famiglia / genitore (facoltativo)" value={parent} onChange={setParent} />
          </div>
          <label htmlFor={reviewedId} className={f.radio}>
            <input id={reviewedId} type="checkbox" checked={allergensReviewed} onChange={(e) => setAllergensReviewed(e.target.checked)} />
            Ho verificato gli allergeni di questo alimento
          </label>
          {allergensReviewed ? <AllergenChips legend="Allergeni certi" value={allergens} onChange={setAllergens} /> : null}
          <RowError error={approve.error} onReload={approve.reset} />
          <div className={f.actions}>
            <Button type="submit" disabled={name.trim().length < 2 || approve.isPending}>
              {approve.isPending ? "Pubblico…" : "Pubblica nel catalogo"}
            </Button>
            <Button
              variant="secondary"
              disabled={approve.isPending}
              onClick={() => {
                setEditing(false);
                approve.reset();
              }}
            >
              Annulla
            </Button>
          </div>
        </form>
      ) : null}
    </li>
  );
}

function CorrectionRow({ item, onFeedback }: { item: CorrectionProposalItem; onFeedback: OnFeedback }) {
  const qc = useQueryClient();
  const decide = useMutation({
    mutationFn: (body: OperatorCorrectionDecision) => api(`/operator/catalog/corrections/${item.id}`, { method: "PUT", body }),
    onSuccess: (_res, vars) => {
      onFeedback(
        vars.decision === "accept"
          ? `Correzione accettata: «${item.rawText}» ora punta a «${item.proposedIngredient.name}».`
          : `Proposta di correzione per «${item.rawText}» respinta.`,
      );
      void qc.invalidateQueries({ queryKey: queryKeys.operatorCatalog });
    },
  });

  const before = item.currentIngredient ? `«${item.currentIngredient.name}»` : "non riconosciuto";

  return (
    <li className={styles.item}>
      <div className={styles.itemHead}>
        <div>
          <p className={styles.itemTitle}>{item.rawText}</p>
          <p className={styles.itemMeta}>
            In{" "}
            <Link to={`/ricette/${item.recipeId}`}>
              {item.recipeTitle}
            </Link>{" "}
            · ora {before}, proposto «{item.proposedIngredient.name}»
          </p>
        </div>
        <div className={f.actions}>
          <Button variant="secondary" disabled={decide.isPending} onClick={() => decide.mutate({ decision: "accept" })}>
            Accetta
          </Button>
          <Button variant="secondary" disabled={decide.isPending} onClick={() => decide.mutate({ decision: "reject" })}>
            Respingi
          </Button>
        </div>
      </div>
      <RowError error={decide.error} onReload={decide.reset} />
    </li>
  );
}

function CuratedReviewRow({ item, onFeedback }: { item: CuratedReviewItem; onFeedback: OnFeedback }) {
  const qc = useQueryClient();
  const settle = useMutation({
    mutationFn: (body: LineReviewDecision) => api(`/operator/catalog/curated-lines/${item.lineId}/review`, { method: "PUT", body }),
    onSuccess: (_res, vars) => {
      const picked = vars.ingredientId ? item.candidates.find((c) => c.id === vars.ingredientId)?.name : item.current?.name;
      onFeedback(
        picked
          ? `Riga «${item.rawText}» confermata su «${picked}».`
          : `Riga «${item.rawText}» lasciata non riconosciuta.`,
      );
      void qc.invalidateQueries({ queryKey: queryKeys.operatorCatalog });
    },
  });

  const nowText = item.current ? `Abbinata a «${item.current.name}».` : "L'ingrediente precedente non si può più usare qui.";
  const thenText =
    item.candidates.length === 0
      ? "Con l'elenco nuovo non la abbineremmo più da soli."
      : item.candidates.length === 1
        ? `Con l'elenco nuovo sarebbe «${item.candidates[0]!.name}».`
        : `Con l'elenco nuovo potrebbe essere ${item.candidates.map((c) => `«${c.name}»`).join(" o ")}.`;

  return (
    <li className={styles.item}>
      <div>
        <p className={styles.itemTitle}>{item.rawText}</p>
        <p className={styles.itemMeta}>
          In{" "}
          <Link to={`/ricette/${item.recipeId}`}>
            {item.recipeTitle}
          </Link>{" "}
          · {nowText} {thenText}
        </p>
      </div>
      <div className={f.actions}>
        {item.candidates.map((c) => (
          <Button key={c.id} variant="secondary" disabled={settle.isPending} onClick={() => settle.mutate({ ingredientId: c.id })}>
            Usa {c.name}
          </Button>
        ))}
        <Button variant="secondary" disabled={settle.isPending} onClick={() => settle.mutate({ ingredientId: null })}>
          {item.current ? `Tieni ${item.current.name}` : "Lasciala non riconosciuta"}
        </Button>
      </div>
      <RowError error={settle.error} onReload={settle.reset} />
    </li>
  );
}

function ProductReviewRow({ item, onFeedback }: { item: ProductReviewItem; onFeedback: OnFeedback }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<IngredientRef | null>(null);
  const settle = useMutation({
    mutationFn: (food: IngredientRef | null) =>
      api(`/operator/catalog/products/${item.productId}/match`, { method: "PUT", body: { ingredientId: food?.id ?? null } satisfies OperatorProductMatchRequest }),
    onSuccess: (_res, food) => {
      onFeedback(food ? `Prodotto «${item.name}» abbinato a «${food.name}».` : `Prodotto «${item.name}» lasciato senza alimento.`);
      void qc.invalidateQueries({ queryKey: queryKeys.operatorCatalog });
    },
  });

  return (
    <li className={styles.item}>
      <div>
        <p className={styles.itemTitle}>{item.name}</p>
        <p className={styles.itemMeta}>
          {item.brand ? `${item.brand} · ` : null}
          {item.packageLabel} · in <span className="num">{item.stores}</span> {item.stores === 1 ? "negozio" : "negozi"}
        </p>
      </div>
      {item.candidates.length > 0 ? (
        <ul className={styles.examples} aria-label={`Alimenti possibili per ${item.name}`}>
          {item.candidates.map((c) => (
            <li key={c.id} className={styles.example}>
              «{c.name}»: {PRODUCT_DOUBT_LABELS[c.why]}
            </li>
          ))}
        </ul>
      ) : null}
      {open ? (
        <form
          className={styles.inlineForm}
          onSubmit={(e) => {
            e.preventDefault();
            if (target && !settle.isPending) settle.mutate(target);
          }}
        >
          <div className={styles.narrowField}>
            <IngredientPicker label={`Alimento per «${item.name}»`} value={target} onChange={setTarget} required />
          </div>
          <div className={f.actions}>
            <Button type="submit" disabled={!target || settle.isPending}>
              {settle.isPending ? "Salvo…" : "Abbina"}
            </Button>
            <Button
              variant="secondary"
              disabled={settle.isPending}
              onClick={() => {
                setOpen(false);
                settle.reset();
              }}
            >
              Annulla
            </Button>
          </div>
        </form>
      ) : (
        <div className={f.actions}>
          {item.candidates.map((c) => (
            <Button key={c.id} variant="secondary" disabled={settle.isPending} onClick={() => settle.mutate({ id: c.id, name: c.name })}>
              Usa {c.name}
            </Button>
          ))}
          <Button variant="secondary" disabled={settle.isPending} onClick={() => setOpen(true)}>
            Scegli un altro alimento
          </Button>
          <Button variant="secondary" disabled={settle.isPending} onClick={() => settle.mutate(null)}>
            {item.candidates.length > 0 ? "Nessuno di questi" : "Nessun alimento"}
          </Button>
        </div>
      )}
      <RowError error={settle.error} onReload={settle.reset} />
    </li>
  );
}
