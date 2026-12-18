import { useEffect, useId, useRef, type ReactNode } from "react";
import { Link, useLocation, type Location } from "react-router";
import { ChevronDown, CookingPot, Menu, ShoppingBasket, UserRound, Users, type LucideIcon } from "lucide-react";
import { Icon } from "../components/ui/Icon.tsx";
import { AccountMenuBlock } from "../features/account/AccountUI.tsx";
import styles from "./Shell.module.css";

type NavItem = { to: string; label: string; hint: string };
type Section = { id: string; label: string; icon: LucideIcon; items: readonly NavItem[] };

/**
 * The header's sections, each with its pages in a drop-down (on phones, all of them in one
 * "Menu" panel). The home is the logo; account, settings and the information pages sit
 * behind the person icon on the right.
 */
export const SECTIONS: readonly Section[] = [
  {
    id: "cucina",
    label: "Cucina",
    icon: CookingPot,
    items: [
      { to: "/scegli", label: "Boh, scegli tu", hint: "Tre idee con quello che hai" },
      { to: "/ricette", label: "Tutte le ricette", hint: "Cerca e filtra il catalogo" },
      { to: "/preferiti", label: "Preferiti", hint: "Le ricette che hai salvato" },
      { to: "/storico", label: "Storico", hint: "Cosa hai cucinato" },
      { to: "/importa", label: "Importa ricette", hint: "Da un link o scritte a mano" },
    ],
  },
  {
    id: "spesa",
    label: "Spesa",
    icon: ShoppingBasket,
    items: [
      { to: "/dispense", label: "Dispensa", hint: "Cosa hai già in casa" },
      { to: "/liste", label: "Lista della spesa", hint: "Cosa ti manca da comprare" },
      { to: "/negozi", label: "Negozio e prezzi", hint: "Dove fai la spesa, quanto costa" },
    ],
  },
  {
    id: "gruppi",
    label: "Gruppi",
    icon: Users,
    items: [
      { to: "/gruppi", label: "Decidiamo insieme", hint: "Ognuno vota, vince chi mette d'accordo" },
      { to: "/gruppi?modo=ruota", label: "Ruota della fortuna", hint: "Ognuno mette un piatto, la ruota decide" },
    ],
  },
];

const ACCOUNT_LINKS: readonly { to: string; label: string }[] = [
  { to: "/impostazioni", label: "Impostazioni" },
  { to: "/fonti", label: "Fonti e limiti dei prezzi" },
  { to: "/privacy", label: "Privacy" },
];

function split(to: string): { path: string; query: string } {
  const [path = "", query = ""] = to.split("?");
  return { path, query };
}

/**
 * The page an item opens is the current one. Two items can share a path (the room modes):
 * the one with a query wins when the address has it, the plain one otherwise.
 */
function isCurrent(item: NavItem, siblings: readonly NavItem[], location: Location): boolean {
  const { path, query } = split(item.to);
  const onPath = location.pathname === path || location.pathname.startsWith(`${path}/`);
  if (!onPath) return false;
  const params = new URLSearchParams(location.search);
  if (query) return [...new URLSearchParams(query)].every(([k, v]) => params.get(k) === v);
  return !siblings.some((s) => s !== item && split(s.to).path === path && split(s.to).query && isCurrent(s, siblings, location));
}

function sectionIsCurrent(section: Section, location: Location): boolean {
  return section.items.some((item) => isCurrent(item, section.items, location));
}

/**
 * A button that opens a panel of links (the disclosure pattern for site navigation, not an
 * ARIA menu: the links stay ordinary links). One panel is open at a time, owned by the
 * header; Escape and a click elsewhere close it, and Escape gives focus back to the button.
 */
function Dropdown({
  id,
  open,
  onOpenChange,
  button,
  buttonClassName,
  buttonLabel,
  current = false,
  align,
  panelClassName,
  children,
}: {
  id: string;
  open: string | null;
  onOpenChange: (id: string | null) => void;
  button: ReactNode;
  buttonClassName: string | undefined;
  buttonLabel?: string;
  current?: boolean;
  align: "start" | "end";
  panelClassName?: string;
  children: ReactNode;
}) {
  const panelId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const isOpen = open === id;

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onOpenChange(null);
        buttonRef.current?.focus();
      }
    };
    const onPointer = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) onOpenChange(null);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onPointer);
    };
  }, [isOpen, onOpenChange]);

  return (
    <div className={styles.dropWrap} ref={wrapRef}>
      <button
        ref={buttonRef}
        type="button"
        className={buttonClassName}
        aria-expanded={isOpen}
        aria-controls={panelId}
        aria-label={buttonLabel}
        data-current={current || undefined}
        onClick={() => onOpenChange(isOpen ? null : id)}
      >
        {button}
      </button>
      {isOpen ? (
        <div id={panelId} className={[styles.panel, align === "end" ? styles.panelEnd : null, panelClassName].filter(Boolean).join(" ")}>
          {children}
        </div>
      ) : null}
    </div>
  );
}

function SectionLinks({ section, labelledBy }: { section: Section; labelledBy?: string }) {
  const location = useLocation();
  return (
    <ul className={styles.panelList} aria-labelledby={labelledBy}>
      {section.items.map((item) => (
        <li key={item.to}>
          <Link to={item.to} className={styles.panelLink} aria-current={isCurrent(item, section.items, location) ? "page" : undefined}>
            <span className={styles.panelLabel}>{item.label}</span>
            <span className={styles.panelHint}>{item.hint}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** Desktop: one drop-down per section, next to the logo. */
export function SectionNav({ open, onOpenChange }: { open: string | null; onOpenChange: (id: string | null) => void }) {
  const location = useLocation();
  return (
    <nav className={styles.topNav} aria-label="Principale">
      {SECTIONS.map((section) => (
        <Dropdown
          key={section.id}
          id={section.id}
          open={open}
          onOpenChange={onOpenChange}
          buttonClassName={styles.sectionButton}
          current={sectionIsCurrent(section, location)}
          align="start"
          button={
            <>
              <Icon as={section.icon} className={styles.navIcon} />
              {section.label}
              <Icon as={ChevronDown} size={16} className={styles.chevron} />
            </>
          }
        >
          <SectionLinks section={section} />
        </Dropdown>
      ))}
    </nav>
  );
}

/** Phones: the same sections in one panel, each with its heading. */
export function PhoneMenu({ open, onOpenChange }: { open: string | null; onOpenChange: (id: string | null) => void }) {
  const base = useId();
  return (
    <nav className={styles.phoneNav} aria-label="Sezioni">
      <Dropdown
        id="menu"
        open={open}
        onOpenChange={onOpenChange}
        buttonClassName={styles.iconButton}
        buttonLabel="Menu"
        align="end"
        panelClassName={styles.panelWide}
        button={<Icon as={Menu} size={22} />}
      >
        {SECTIONS.map((section) => (
          <div key={section.id} className={styles.panelGroup}>
            <p id={`${base}-${section.id}`} className={styles.panelHeading}>
              <Icon as={section.icon} size={18} />
              {section.label}
            </p>
            <SectionLinks section={section} labelledBy={`${base}-${section.id}`} />
          </div>
        ))}
      </Dropdown>
    </nav>
  );
}

/** The person icon on the right: sign-in or who you are, then settings and information. */
export function AccountButton({ open, onOpenChange }: { open: string | null; onOpenChange: (id: string | null) => void }) {
  const location = useLocation();
  return (
    <Dropdown
      id="account"
      open={open}
      onOpenChange={onOpenChange}
      buttonClassName={styles.iconButton}
      buttonLabel="Account"
      align="end"
      button={<Icon as={UserRound} size={22} />}
    >
      <AccountMenuBlock />
      <ul className={styles.panelList}>
        {ACCOUNT_LINKS.map((item) => (
          <li key={item.to}>
            <Link to={item.to} className={styles.panelLink} aria-current={location.pathname === item.to ? "page" : undefined}>
              <span className={styles.panelLabel}>{item.label}</span>
            </Link>
          </li>
        ))}
      </ul>
    </Dropdown>
  );
}
