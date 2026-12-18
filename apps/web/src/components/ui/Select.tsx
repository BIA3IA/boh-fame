import { Check, ChevronDown } from "lucide-react";
import type { ReactNode } from "react";
import { Button, type Key, Label, ListBox, ListBoxItem, Popover, Select as AriaSelect, SelectValue, Text } from "react-aria-components";
import f from "../../features/forms.module.css";
import { Icon } from "./Icon.tsx";
import s from "./Select.module.css";

export type SelectOption = { value: string; label: string; disabled?: boolean };

/** React Aria keys can't be the empty string, which is our "nothing chosen" value. */
const NONE = "__none__";
const toKey = (v: string): Key => (v === "" ? NONE : v);
const fromKey = (k: Key | null): string => (k === null || k === NONE ? "" : String(k));

/**
 * The one select of the app: our own trigger and popover instead of the system menu,
 * with the keyboard, typeahead and screen-reader behaviour of a listbox (React Aria).
 * `value` is a string; "" is the empty option ("Nessuna", "Scegli…") when one is listed.
 * Children render under the field, for hints and errors, and describe it (aria-describedby).
 */
export function Select({
  label,
  labelHidden = false,
  value,
  onChange,
  options,
  disabled = false,
  invalid = false,
  autoFocus = false,
  className,
  children,
}: {
  label: string;
  labelHidden?: boolean;
  value: string;
  onChange: (value: string) => void;
  options: readonly SelectOption[];
  disabled?: boolean;
  invalid?: boolean;
  autoFocus?: boolean;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <AriaSelect
      className={[f.field, className].filter(Boolean).join(" ")}
      value={toKey(value)}
      onChange={(k) => onChange(fromKey(k))}
      isDisabled={disabled}
      isInvalid={invalid || undefined}
      autoFocus={autoFocus}
      placeholder="Scegli…"
    >
      <Label className={labelHidden ? "visually-hidden" : f.label}>{label}</Label>
      <Button className={s.trigger}>
        <SelectValue className={s.value} />
        <Icon as={ChevronDown} className={s.chevron} />
      </Button>
      {children ? (
        <Text slot="description" elementType="div" className={s.below}>
          {children}
        </Text>
      ) : null}
      <Popover className={s.popover} offset={6}>
        <ListBox className={s.listbox} items={options.map((o) => ({ ...o, id: toKey(o.value) }))}>
          {(o) => (
            <ListBoxItem id={o.id} textValue={o.label} isDisabled={o.disabled ?? false} className={s.option}>
              {({ isSelected }) => (
                <>
                  <span>{o.label}</span>
                  {isSelected ? <Icon as={Check} className={s.check} /> : null}
                </>
              )}
            </ListBoxItem>
          )}
        </ListBox>
      </Popover>
    </AriaSelect>
  );
}
