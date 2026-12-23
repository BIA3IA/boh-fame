import { type CalendarDate, parseDate } from "@internationalized/date";
import { CalendarDays, ChevronLeft, ChevronRight, X } from "lucide-react";
import { type ReactNode, useContext } from "react";
import {
  Button,
  Calendar,
  CalendarCell,
  CalendarGrid,
  DateInput,
  DatePicker,
  DatePickerStateContext,
  DateSegment,
  Dialog,
  Group,
  Heading,
  I18nProvider,
  Label,
  Popover,
  type PressEvent,
  Text,
} from "react-aria-components";
import f from "../../features/forms.module.css";
import s from "./DateField.module.css";
import { Icon } from "./Icon.tsx";

function toDate(v: string | undefined): CalendarDate | null {
  if (!v) return null;
  try {
    return parseDate(v);
  } catch {
    return null;
  }
}

function ClearButton() {
  const state = useContext(DatePickerStateContext);
  if (!state?.value) return null;
  // This button goes away with the date: the focus moves to the calendar's, next to it. Not to the
  // digits, which would open the keyboard of a phone.
  const clear = (e: PressEvent) => {
    (e.target.nextElementSibling as HTMLElement | null)?.focus();
    state.setValue(null);
  };
  return (
    <Button slot={null} className={s.iconButton} aria-label="Togli la data" onPress={clear}>
      <Icon as={X} size={18} />
    </Button>
  );
}

/**
 * The one date field of the app: day/month/year typed in place (gg/mm/aaaa, always in
 * Italian) plus our own calendar in a popover, instead of the browser's date input.
 * `value` and `onChange` use ISO dates ("2026-12-18"), "" for no date.
 */
export function DateField({
  label,
  value,
  onChange,
  max,
  min,
  clearable = false,
  invalid = false,
  className,
  children,
}: {
  label: ReactNode;
  value: string;
  onChange: (value: string) => void;
  max?: string;
  min?: string;
  clearable?: boolean;
  invalid?: boolean;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <I18nProvider locale="it-IT">
      <DatePicker
        className={[f.field, className].filter(Boolean).join(" ")}
        value={toDate(value)}
        onChange={(d) => onChange(d ? d.toString() : "")}
        maxValue={toDate(max)}
        minValue={toDate(min)}
        isInvalid={invalid || undefined}
        shouldForceLeadingZeros
      >
        <Label className={f.label}>{label}</Label>
        <Group className={s.group}>
          <DateInput className={s.input}>{(segment) => <DateSegment segment={segment} className={s.segment} />}</DateInput>
          {clearable ? <ClearButton /> : null}
          <Button className={s.iconButton} aria-label="Apri il calendario">
            <Icon as={CalendarDays} size={18} />
          </Button>
        </Group>
        {children ? (
          <Text slot="description" elementType="div" className={s.below}>
            {children}
          </Text>
        ) : null}
        <Popover className={s.popover} offset={6} placement="bottom end">
          <Dialog className={s.dialog}>
            <Calendar>
              <header className={s.header}>
                <Button slot="previous" className={s.iconButton} aria-label="Mese precedente">
                  <Icon as={ChevronLeft} size={18} />
                </Button>
                <Heading className={s.heading} />
                <Button slot="next" className={s.iconButton} aria-label="Mese successivo">
                  <Icon as={ChevronRight} size={18} />
                </Button>
              </header>
              <CalendarGrid className={s.grid}>{(date) => <CalendarCell date={date} className={s.cell} />}</CalendarGrid>
            </Calendar>
          </Dialog>
        </Popover>
      </DatePicker>
    </I18nProvider>
  );
}
