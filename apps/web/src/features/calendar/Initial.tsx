import { UserRound } from "lucide-react";
import { Icon } from "../../components/ui/Icon.tsx";
import styles from "./calendar.module.css";

/** The round mark of a person, next to their name in full: only for the eye. */
export function Initial({ name }: { name: string | null }) {
  const letter = [...(name?.trim() ?? "")][0];
  return (
    <span className={styles.initial} aria-hidden="true">
      {letter ? letter.toUpperCase() : <Icon as={UserRound} size={18} />}
    </span>
  );
}
