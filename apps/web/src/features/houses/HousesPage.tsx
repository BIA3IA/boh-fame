import type { HouseDetail } from "@boh/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { House } from "lucide-react";
import { type FormEvent, useId, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { Button } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { Badge, PageHeader, Reading } from "../../components/ui/Page.tsx";
import { ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError, newIdempotencyKey } from "../../lib/api.ts";
import { AccountOnly, GATES } from "../account/AccountGate.tsx";
import { houseCalendarHref } from "../calendar/data.ts";
import { rememberedName } from "../rooms/data.ts";
import f from "../forms.module.css";
import { houseKeys, housesQuery, memberCountLabel } from "./data.ts";
import styles from "./houses.module.css";

export function NewHouseForm({ first }: { first: boolean }) {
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
      <div>
        <Button type="submit" disabled={!name.trim() || !displayName.trim() || create.isPending}>
          {create.isPending ? "Creo la casa…" : "Crea la casa"}
        </Button>
      </div>
      {create.isError && !fieldErrors.name && !fieldErrors.displayName ? <ErrorState error={create.error} /> : null}
    </form>
  );
}

function HousesPageContent() {
  const houses = useQuery(housesQuery);
  return (
    <Reading>
      <PageHeader title="Boh, casa" lead="Dispensa e liste della spesa in comune con chi vive con te. Le tue cose personali restano tue." />
      {houses.isPending ? (
        <Loading />
      ) : houses.isError ? (
        <ErrorState error={houses.error} onRetry={() => void houses.refetch()} />
      ) : houses.data.items.length === 0 ? (
        <section className={styles.panel} aria-labelledby="new-house">
          <h2 id="new-house" className={styles.panelTitle}>
            Crea la tua prima casa
          </h2>
          <p className={styles.panelLead}>
            Poi mandi un link a chi vive con te. Fino a 6 persone per casa: ognuna vede e cambia dispense, liste e calendario della casa, mai i tuoi personali.
          </p>
          <NewHouseForm first />
        </section>
      ) : (
        <div className={styles.stack}>
          <ul className={styles.houses} aria-label="Le tue case">
            {houses.data.items.map((h) => (
              <li key={h.id} className={styles.houseRow}>
                <span className={styles.houseIcon} aria-hidden="true">
                  <Icon as={House} size={22} />
                </span>
                <span className={styles.houseText}>
                  <Link to={`/casa/${h.id}`} className={styles.houseLink}>
                    {h.name}
                  </Link>
                  <span className={styles.meta}>{memberCountLabel(h.memberCount)}</span>
                  {h.newCalendarComments > 0 ? (
                    <Link to={`/calendario?casa=${encodeURIComponent(h.id)}`} className={styles.newComments}>
                      Novità nel calendario
                    </Link>
                  ) : null}
                  {h.mealsToDecide > 0 ? (
                    <Link to={h.firstToDecide ? houseCalendarHref(h.id, h.firstToDecide.date, h.firstToDecide.mealId) : `/calendario?casa=${encodeURIComponent(h.id)}`} className={styles.newComments}>
                      Pasti da decidere nel calendario
                    </Link>
                  ) : null}
                </span>
                {h.role === "admin" ? <Badge>Gestisci tu</Badge> : null}
              </li>
            ))}
          </ul>
          {houses.data.items.length < houses.data.maxHouses ? (
            <details className={styles.panel}>
              <summary className={styles.panelTitle}>Un'altra casa? Creala qui</summary>
              <p className={styles.panelLead}>Le scorte di case diverse non si sommano mai: il latte a Milano non è il latte dai tuoi.</p>
              <NewHouseForm first={false} />
            </details>
          ) : (
            <p className={f.hint}>Sei già in {houses.data.maxHouses} case, il massimo: per entrare in un'altra esci prima da una di queste.</p>
          )}
        </div>
      )}
    </Reading>
  );
}

export function HousesPage() {
  return (
    <AccountOnly title="Boh, casa" gate={GATES.houses}>
      <HousesPageContent />
    </AccountOnly>
  );
}
