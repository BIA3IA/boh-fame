import type { CalendarSummary, HouseSummary } from "@boh/contracts";
import { Settings } from "lucide-react";
import { useState } from "react";
import { ButtonLink } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { Window } from "../../components/ui/Window.tsx";
import { PantrySection, usePantryChoice } from "./CalendarPantry.tsx";
import { RulesSection } from "./CalendarRules.tsx";
import own from "./CalendarSettings.module.css";
import { Notice } from "./MealPanel.tsx";
import type { PanelNotice } from "./notice.ts";

/**
 * The gear on the bar of the calendar (docs/design.md, «La barra del calendario»): what is set once
 * and not every week, in a window. How many rules are on is written on it, since they change what
 * is proposed without being on the page.
 */
export function CalendarSettings({ calendar, house }: { calendar: CalendarSummary; house: HouseSummary | null }) {
  const [open, setOpen] = useState(false);
  const pantries = usePantryChoice(calendar);
  const count = calendar.rules?.length ?? 0;
  // One's own calendar on a server of before the rules: nothing to set.
  if (!calendar.rules && !pantries && !house) return null;
  return (
    <>
      <button
        type="button"
        className={own.gear}
        aria-haspopup="dialog"
        aria-label={`Impostazioni del calendario${count === 0 ? "" : count === 1 ? ", 1 regola attiva" : `, ${count} regole attive`}`}
        onClick={() => setOpen(true)}
      >
        <Icon as={Settings} size={22} />
        {count > 0 ? (
          <span className={own.count} aria-hidden="true">
            {count}
          </span>
        ) : null}
      </button>
      {open ? <SettingsWindow calendar={calendar} house={house} pantries={pantries} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function SettingsWindow({ calendar, house, pantries, onClose }: { calendar: CalendarSummary; house: HouseSummary | null; pantries: ReturnType<typeof usePantryChoice>; onClose: () => void }) {
  // Said in here: the page's own notice is behind the window.
  const [notice, setNotice] = useState<PanelNotice | null>(null);
  const [saving, setSaving] = useState(false);
  const onSaving = (on: boolean) => {
    setSaving(on);
    if (on) setNotice(null);
  };
  return (
    <Window title="Impostazioni del calendario" busy={saving} onClose={onClose}>
      <Notice notice={notice} />
      <RulesSection calendar={calendar} onNotice={setNotice} onSaving={onSaving} />
      {pantries ? <PantrySection calendar={calendar} choice={pantries} onNotice={setNotice} onSaving={onSaving} /> : null}
      {house ? (
        <div className={own.section}>
          <ButtonLink variant="secondary" to={`/casa/${house.id}`} className="fill-narrow">
            Gestisci la casa
          </ButtonLink>
        </div>
      ) : null}
    </Window>
  );
}
