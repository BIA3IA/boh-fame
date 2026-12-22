import type { Meal } from "@boh/contracts";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { api } from "../../lib/api.ts";
import { deadlineChoices, deadlineLine } from "./choice.ts";
import { noticeOf, type PanelNotice } from "./notice.ts";
import styles from "./calendar.module.css";
import own from "./options.module.css";

/**
 * When the vote on a house meal closes by itself (docs/algoritmi/calendario-proposte.md §5.5,
 * §12.2): the line, and «Cambia» that opens the three choices. Anyone in the house changes it.
 */
export function VoteDeadline({ meal, canChange, onNotice, onChanged }: { meal: Meal; canChange: boolean; onNotice: (n: PanelNotice | null) => void; onChanged: () => void }) {
  const [changing, setChanging] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const [back, setBack] = useState(false);
  useEffect(() => {
    if (!back) return;
    toggle.current?.focus();
    setBack(false);
  }, [back]);
  const save = useMutation({
    mutationFn: (closeRule: string) => api<Meal>(`/meals/${meal.id}`, { method: "PATCH", body: { expectedVersion: meal.version, closeRule } }),
    onSuccess: (saved) => {
      setChanging(false);
      setBack(true);
      onNotice({ tone: "success", text: deadlineLine(saved) ?? "Salvato." });
    },
    onError: (err) => onNotice(noticeOf(err)),
    onSettled: onChanged,
  });
  const line = deadlineLine(meal);
  if (!line) return null;
  return (
    <div className={own.deadline}>
      <p className={own.deadlineLine} role={meal.vote?.closing ? "status" : undefined}>
        {line}
      </p>
      {canChange ? (
        <Button ref={toggle} variant="secondary" className={`${styles.rowButton} ${own.optionAction}`} aria-label="Cambia la scadenza" aria-expanded={changing} onClick={() => setChanging((v) => !v)}>
          Cambia
        </Button>
      ) : null}
      {canChange && changing ? (
        <Select
          label="Quando si decide"
          value={meal.vote!.closeRule!}
          onChange={(rule) => rule !== meal.vote!.closeRule && save.mutate(rule)}
          options={deadlineChoices(meal, new Date())}
          disabled={save.isPending}
          className={own.deadlineField}
        />
      ) : null}
    </div>
  );
}
