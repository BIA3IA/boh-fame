import type { LoyaltyCards, SalesContext } from "@boh/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../lib/api.ts";
import { usePreference } from "../../lib/preferences.ts";
import { loyaltyCardsQuery, queryKeys } from "../../lib/queries.ts";
import { ErrorState } from "../../components/ui/Status.tsx";
import { useAccess } from "../account/account.ts";
import styles from "./cost.module.css";

/**
 * «Ho la carta»: for an account it is said per chain and kept there (docs/algoritmi/spesa.md §6.5);
 * a visitor has one switch in this browser. The old switch still counts for an account, until it is touched here.
 */
export function LoyaltyCheck({ store }: { store: SalesContext | null }) {
  const access = useAccess();
  const [everywhere, setEverywhere] = usePreference("loyalty");
  if (access === "loading") return null;
  if (access === "visitor") {
    return (
      <label className={styles.check}>
        <input type="checkbox" checked={everywhere === "1"} onChange={(e) => setEverywhere(e.target.checked ? "1" : null)} />
        <span>Ho la carta fedeltà di questo negozio</span>
      </label>
    );
  }
  return store?.retailerId ? <ChainCard key={store.retailerId} store={store} retailerId={store.retailerId} /> : null;
}

function ChainCard({ store, retailerId }: { store: SalesContext; retailerId: string }) {
  const qc = useQueryClient();
  const [everywhere, setEverywhere] = usePreference("loyalty");
  const cards = useQuery(loyaltyCardsQuery);
  const save = useMutation({
    mutationFn: (has: boolean) => api<LoyaltyCards>(`/sales-contexts/${encodeURIComponent(store.id)}/loyalty-card`, { method: "PUT", body: { has } }),
    onSuccess: (now) => {
      qc.setQueryData(queryKeys.loyaltyCards, now);
      setEverywhere(null);
      // Every cost computed on the server reads the card.
      for (const queryKey of [queryKeys.quotes, queryKeys.recipes, queryKeys.search, queryKeys.estimates]) void qc.invalidateQueries({ queryKey });
    },
  });
  if (cards.isError && !cards.data) return <ErrorState error={cards.error} onRetry={() => void cards.refetch()} />;
  const has = everywhere === "1" || (cards.data?.retailerIds.includes(retailerId) ?? false);
  return (
    <>
      <label className={styles.check}>
        <input
          type="checkbox"
          checked={save.isPending ? save.variables : has}
          disabled={!cards.data}
          // Not disabled while saving: that would drop the keyboard focus.
          onChange={(e) => {
            if (!save.isPending) save.mutate(e.target.checked);
          }}
        />
        <span>Ho la carta fedeltà di {store.retailerName}</span>
      </label>
      {save.isError ? <ErrorState error={save.error} /> : null}
    </>
  );
}
