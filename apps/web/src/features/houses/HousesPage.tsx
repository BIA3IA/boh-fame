import type { HouseDetail } from "@boh/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { House } from "lucide-react";
import { type FormEvent, useId, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { LinkRow } from "../../components/ui/LinkRow.tsx";
import { OpenInPlace } from "../../components/ui/OpenInPlace.tsx";
import { PageHeader } from "../../components/ui/Page.tsx";
import { ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError, newIdempotencyKey } from "../../lib/api.ts";
import { AccountOnly, GATES } from "../account/AccountGate.tsx";
import { houseCalendarHref } from "../calendar/data.ts";
import { rememberedName } from "../rooms/data.ts";
import f from "../forms.module.css";
import { houseKeys, housesQuery, memberCountLabel } from "./data.ts";
import styles from "./houses.module.css";

export function NewHouseForm({ first, onCancel }: { first: boolean; onCancel?: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState(first ? "Casa" : "");
  const [displayName, setDisplayName] = useState(rememberedName);
  const ids = { name: useId(), me: useId() };
  // One key per intent: a retry after a network error does not make a second house.
  const key = useRef(newIdempotencyKey());
  const create = useMutation({
    mutationFn: () => api<HouseDetail>("/houses", { method: "POST", body: { name: name.trim(), displayName: displayName.trim() }, idempotencyKey: key.current }),
    onSuccess: (house) => {
      key.current = newIdempotencyKey();
      qc.setQueryData(houseKeys.one(house.id), house);
      void qc.invalidateQueries({ queryKey: houseKeys.all, exact: true });
      void navigate(`/casa/${house.id}`);
    },
  });
  const fieldErrors = create.error instanceof ApiError ? create.error.fieldErrors : {};
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim() && displayName.trim()) create.mutate();
  };
  return (
    <form className={styles.stack} onSubmit={submit} noValidate>
      <div className={f.field}>
        <label htmlFor={ids.name} className={f.label}>
          Nome della casa
        </label>
        <input
          id={ids.name}
          className={f.input}
          value={name}
          maxLength={60}
          placeholder="Es. Casa Milano"
          autoComplete="off"
          onChange={(e) => setName(e.target.value)}
          aria-invalid={fieldErrors.name ? true : undefined}
        />
        {fieldErrors.name ? <p className={f.error}>{fieldErrors.name[0]}</p> : null}
      </div>
      <div className={f.field}>
        <label htmlFor={ids.me} className={f.label}>
          Il tuo nome in casa
        </label>
        <input
          id={ids.me}
          className={f.input}
          value={displayName}
          maxLength={40}
          autoComplete="nickname"
          onChange={(e) => setDisplayName(e.target.value)}
          aria-invalid={fieldErrors.displayName ? true : undefined}
          aria-describedby={`${ids.me}-hint`}
        />
        <p id={`${ids.me}-hint`} className={fieldErrors.displayName ? f.error : f.hint}>
          {fieldErrors.displayName?.[0] ?? "Lo vedono solo le persone della casa, accanto alle spunte e alle righe che aggiungi."}
        </p>
      </div>
      <div className={f.actions}>
        <Button type="submit" disabled={!name.trim() || !displayName.trim() || create.isPending}>
          {create.isPending ? "Creo la casa…" : "Crea la casa"}
        </Button>
        {onCancel ? (
          <Button variant="secondary" onClick={onCancel} disabled={create.isPending}>
            Annulla
          </Button>
        ) : null}
      </div>
      {create.isError && !fieldErrors.name && !fieldErrors.displayName ? <ErrorState error={create.error} /> : null}
    </form>
  );
}

function HousesPageContent() {
  const houses = useQuery(housesQuery);
  return (
    <>
      <PageHeader title="Boh, casa" lead="Dispensa e liste della spesa in comune con chi vive con te. Le tue cose personali restano tue." />
      {houses.isPending ? (
        <Loading />
      ) : houses.isError ? (
        <ErrorState error={houses.error} onRetry={() => void houses.refetch()} />
      ) : houses.data.items.length === 0 ? (
        <section className={`${styles.panel} ${styles.first}`} aria-labelledby="new-house">
          <div className={styles.stack}>
            <h2 id="new-house" className={styles.panelTitle}>
              Crea la tua prima casa
            </h2>
            <p className={styles.panelLead}>
              Poi mandi un link a chi vive con te. Fino a 6 persone per casa: ognuna vede e cambia dispense, liste e calendario della casa, mai i tuoi personali.
            </p>
          </div>
          <NewHouseForm first />
        </section>
      ) : (
        <div className={styles.grid}>
          <ul className={styles.houses} role="list" aria-label="Le tue case">
            {houses.data.items.map((h) => (
              <LinkRow
                key={h.id}
                to={`/casa/${h.id}`}
                icon={House}
                title={h.name}
                meta={`${memberCountLabel(h.memberCount)}${h.role === "admin" ? ", la gestisci tu" : ""}`}
              >
                {h.newCalendarComments > 0 || h.mealsToDecide > 0 ? (
                  <span className={`${styles.toCalendar} fill-narrow`}>
                    {h.newCalendarComments > 0 ? (
                      <ButtonLink variant="secondary" to={`/calendario?casa=${encodeURIComponent(h.id)}`}>
                        Novità nel calendario
                      </ButtonLink>
                    ) : null}
                    {h.mealsToDecide > 0 ? (
                      <ButtonLink variant="secondary" to={h.firstToDecide ? houseCalendarHref(h.id, h.firstToDecide.date, h.firstToDecide.mealId) : `/calendario?casa=${encodeURIComponent(h.id)}`}>
                        Pasti da decidere nel calendario
                      </ButtonLink>
                    ) : null}
                  </span>
                ) : null}
              </LinkRow>
            ))}
          </ul>
          {houses.data.items.length < houses.data.maxHouses ? (
            <div className={styles.create}>
              <OpenInPlace card label="Crea un'altra casa" lead="Le scorte di case diverse non si sommano mai: il latte a Milano non è il latte dai tuoi.">
                {(close) => <NewHouseForm first={false} onCancel={close} />}
              </OpenInPlace>
            </div>
          ) : (
            <p className={`${f.hint} ${styles.full}`}>Sei già in {houses.data.maxHouses} case, il massimo: per entrare in un'altra esci prima da una di queste.</p>
          )}
        </div>
      )}
    </>
  );
}

export function HousesPage() {
  return (
    <AccountOnly title="Boh, casa" gate={GATES.houses}>
      <HousesPageContent />
    </AccountOnly>
  );
}
