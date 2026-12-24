import { Check, ChevronDown, Ellipsis, type LucideIcon } from "lucide-react";
import type { ReactNode, Ref } from "react";
import { Button, Keyboard, Menu, MenuItem, MenuTrigger, Popover, Text } from "react-aria-components";
import { Icon } from "./Icon.tsx";
import s from "./Menu.module.css";

export interface MenuAction {
  id: string;
  label: string;
  /** The same thing from the keyboard («Alt + freccia su»), shown where there is one. */
  keys?: string;
  icon: LucideIcon;
  disabled?: boolean;
  onAction: () => void;
}

/**
 * «⋯»: actions needed now and then, behind one button (React Aria: arrows, Esc, first letter).
 * `from`: the edge of the button the list starts from, «start» where the button is on the left.
 * `text`: the word under the dots, for a button in a row of others with theirs; its look is `className`.
 */
export function ActionMenu({
  label,
  text,
  buttonRef,
  items,
  from = "end",
  className,
  "data-part": part,
}: {
  label: string;
  text?: string;
  buttonRef?: Ref<HTMLButtonElement>;
  items: readonly MenuAction[];
  from?: "start" | "end";
  className?: string;
  "data-part"?: string;
}) {
  return (
    <MenuTrigger>
      <Button ref={buttonRef} aria-label={text ? undefined : label} className={[text ? undefined : s.dots, className].filter(Boolean).join(" ")} data-part={part}>
        <Icon as={Ellipsis} />
        {text}
      </Button>
      <Popover className={s.popover} placement={`bottom ${from}`} offset={4}>
        <Menu aria-label={label} className={s.menu}>
          {items.map((item) => (
            <MenuItem key={item.id} id={item.id} textValue={item.label} isDisabled={item.disabled ?? false} onAction={item.onAction} className={s.item}>
              <Icon as={item.icon} />
              <Text slot="label" className={s.label}>
                {item.label}
              </Text>
              {item.keys ? <Keyboard className={s.keys}>{item.keys}</Keyboard> : null}
            </MenuItem>
          ))}
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}

/** One choice out of a few, from a button that says what is chosen or asks for it. */
export function ChoiceMenu({
  label,
  value,
  options,
  onChange,
  className,
  children,
}: {
  /** The name of the list («Quale panna?»). */
  label: string;
  value: string | undefined;
  options: readonly { value: string; label: string }[];
  onChange: (value: string) => void;
  className?: string;
  children: ReactNode;
}) {
  // React Aria keys can't be empty: «» is «none of these».
  const key = (v: string) => `k${v}`;
  return (
    <MenuTrigger>
      <Button className={[s.choice, className].filter(Boolean).join(" ")}>
        {children}
        <Icon as={ChevronDown} size={16} />
      </Button>
      <Popover className={s.popover} placement="bottom end" offset={4}>
        <Menu
          aria-label={label}
          className={s.menu}
          selectionMode="single"
          disallowEmptySelection
          selectedKeys={value === undefined ? [] : [key(value)]}
          onAction={(k) => onChange(String(k).slice(1))}
        >
          {options.map((o) => (
            <MenuItem key={o.value} id={key(o.value)} textValue={o.label} className={s.item}>
              {({ isSelected }) => (
                <>
                  <Text slot="label" className={s.label}>
                    {o.label}
                  </Text>
                  {isSelected ? <Icon as={Check} /> : null}
                </>
              )}
            </MenuItem>
          ))}
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}
