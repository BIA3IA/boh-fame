import { ALLERGEN_HINTS, ALLERGEN_KEYS, ALLERGEN_LABELS, type Allergen, type DietaryCheck, type IngredientRef } from "@boh/contracts";
import { ChevronDown, CircleAlert, CircleCheck, TriangleAlert, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { IngredientPicker } from "../ingredients/IngredientPicker.tsx";
import { Chip } from "../ui/Controls.tsx";
import { Icon } from "../ui/Icon.tsx";
import { Badge } from "../ui/Page.tsx";
import f from "../../features/forms.module.css";
import styles from "./Dietary.module.css";

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The fourteen allergens as toggle chips; what each one covers is listed under the chosen ones. */
export function AllergenChips({ value, onChange, legend }: { value: readonly Allergen[]; onChange: (v: Allergen[]) => void; legend: string }) {
  const chosen = ALLERGEN_KEYS.filter((a) => value.includes(a));
  return (
    <fieldset className={styles.group}>
      <legend className={f.label}>{legend}</legend>
      <div className={styles.chips}>
        {ALLERGEN_KEYS.map((a) => (
          <Chip key={a} pressed={value.includes(a)} onClick={() => onChange(value.includes(a) ? value.filter((x) => x !== a) : [...value, a])}>
            {capital(ALLERGEN_LABELS[a])}
          </Chip>
        ))}
      </div>
      {chosen.length > 0 ? (
        <ul className={styles.covers} aria-label="Cosa comprendono">
          {chosen.map((a) => (
            <li key={a}>
              <strong>{capital(ALLERGEN_LABELS[a])}</strong>: {ALLERGEN_HINTS[a]}
            </li>
          ))}
        </ul>
      ) : null}
    </fieldset>
  );
}

/** Catalogue ingredients someone doesn't eat: pick one at a time, remove with the X. */
export function AvoidedIngredients({
  value,
  onChange,
  label,
  max = 30,
}: {
  value: readonly IngredientRef[];
  onChange: (v: IngredientRef[]) => void;
  label: string;
  max?: number;
}) {
  const [pickerKey, setPickerKey] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  // The picker is remounted empty after each choice: keep the focus in it.
  useEffect(() => {
    if (pickerKey > 0) box.current?.querySelector("input")?.focus();
  }, [pickerKey]);
  return (
    <div>
      <div ref={box}>
        <IngredientPicker
          key={pickerKey}
          label={label}
          value={null}
          onChange={(v) => {
            if (!v) return;
            if (!value.some((i) => i.id === v.id) && value.length < max) onChange([...value, v]);
            setPickerKey((k) => k + 1);
          }}
        />
      </div>
      {value.length > 0 ? (
        <ul className={styles.tags} aria-label="Ingredienti esclusi">
          {value.map((i) => (
            <li key={i.id} className={styles.tag}>
              {i.name}
              <button type="button" className={styles.tagRemove} aria-label={`Togli ${i.name}`} onClick={() => onChange(value.filter((x) => x.id !== i.id))}>
                <Icon as={X} size={18} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** «Contiene: latte e derivati, coriandolo» on a card, or «Da controllare» when we can't tell. */
export function DietaryBadge({ check }: { check: DietaryCheck | null | undefined }) {
  if (!check || check.status === "compatible") return null;
  if (check.status === "incompatible") return <Badge tone="danger">Contiene: {check.contains.join(", ")}</Badge>;
  return <Badge tone="warning">Da controllare</Badge>;
}

/** Up to this many names are all said; of a longer list the first ones, then a button. */
const NAMES_SHOWN = 4;
const NAMES_FIRST = 3;

/** Which lines nobody can check: always by name, so the person knows what to look at. */
function Unrecognised({ names }: { names: readonly string[] }) {
  const [open, setOpen] = useState(false);
  const long = names.length > NAMES_SHOWN;
  const shown = long && !open ? names.slice(0, NAMES_FIRST) : names;
  const quoted = shown.map((n) => `«${n}»`).join(", ");
  return (
    <>
      {names.length === 1 ? "Non riconosciamo un ingrediente: " : `Non riconosciamo ${names.length} ingredienti: `}
      {quoted}
      {long && !open ? "…" : "."}
      {long ? (
        <button type="button" className={styles.more} aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Mostra meno" : `Mostra gli altri ${names.length - NAMES_FIRST}`}
          <Icon as={ChevronDown} size={18} className="disclosure-chevron" />
        </button>
      ) : null}
    </>
  );
}

/**
 * The recipe page: the same verdict with its reasons. Worded as data, never as
 * a guarantee (spec §9.7): «in base ai dati che abbiamo».
 */
export function DietaryNotice({ check }: { check: DietaryCheck | null | undefined }) {
  if (!check) return null;
  // An API one release older doesn't send the names.
  const unrecognised = check.unrecognised ?? [];
  const title =
    check.status === "incompatible"
      ? `Contiene: ${check.contains.join(", ")}`
      : check.status === "unverified"
        ? "Da controllare per le tue allergie"
        : "Niente di quello che non mangi, in base ai dati che abbiamo";
  const glyph = check.status === "incompatible" ? CircleAlert : check.status === "unverified" ? TriangleAlert : CircleCheck;
  return (
    <section className={styles.notice} data-status={check.status} aria-label="Allergie e cibi che non mangi">
      <Icon as={glyph} className={styles.noticeIcon} />
      <p className={styles.noticeTitle}>{title}</p>
      {check.notes.length > 0 || unrecognised.length > 0 ? (
        <ul className={styles.noticeNotes}>
          {unrecognised.length > 0 ? (
            <li>
              <Unrecognised names={unrecognised} />
            </li>
          ) : null}
          {check.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
