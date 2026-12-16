import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { metaQuery } from "../../lib/queries.ts";
import styles from "./DemoBanner.module.css";

/** Visible whenever the deploy runs with synthetic data (spec §3.1, §24.5). */
export function DemoBanner() {
  const { data } = useQuery(metaQuery);
  if (!data?.demoMode) return null;
  return (
    <div className={styles.banner} role="note">
      <strong>Modalità demo.</strong> Negozi e prezzi sono dati inventati per provare il sito, non rilevazioni reali.{" "}
      <Link to="/fonti">Da dove vengono i dati</Link>
    </div>
  );
}
