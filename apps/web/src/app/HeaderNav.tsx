import { type FocusEvent, useEffect, useId, useRef, type ReactNode } from "react";
import { Link, useLocation, type Location } from "react-router";
import { BookOpen, CalendarDays, ChevronDown, Dices, House, Menu, ShoppingBasket, UserRound, type LucideIcon } from "lucide-react";
import { Icon } from "../components/ui/Icon.tsx";
import { BrandText } from "../components/ui/Logo.tsx";
import { AccountMenuBlock } from "../features/account/AccountUI.tsx";
import styles from "./Shell.module.css";

/** `also`: other paths that belong to this page (a recipe being cooked, an import draft, one's own foods). */
type NavItem = { to: string; label: string; hint: string; also?: readonly string[] };
type Section = { id: string; label: string; icon: LucideIcon; items: readonly NavItem[] };

/**
 * The header's sections, one per thing you want to do: decide, look up a recipe, see the meals,
 * shop, manage the house. At most three pages each (docs/design.md), in a drop-down; on narrow
 * screens all of them in one "Menu" panel. The home is the logo; account, settings and the
 * information pages sit behind the person icon on the right.
 */
export const SECTIONS: readonly Section[] = [
  {
    id: "decidi",
    label: "Decidi",
    icon: Dices,
    items: [
      { to: "/scegli", label: "Boh, scegli tu", hint: "Tre idee con quello che hai" },
      { to: "/ruota", label: "Boh, sceglie la ruota", hint: "Scrivi tu le idee, poi gira" },
      { to: "/gruppi", label: "Boh, decidiamo insieme", hint: "In gruppo: votate o girate la ruota", also: ["/invito"] },
    ],
  },
  {
    id: "ricette",
    label: "Ricette",
    icon: BookOpen,
    items: [
      { to: "/ricette", label: "Boh, tutte le ricette", hint: "Cerca e filtra il catalogo", also: ["/cucina"] },
      { to: "/preferiti", label: "Boh, preferiti", hint: "Le ricette che hai salvato" },
      { to: "/importa", label: "Boh, importa ricette", hint: "Da un link o scritte a mano", also: ["/importazioni", "/ricette/nuova"] },
    ],
  },
  {
    id: "calendario",
    label: "Calendario",
    icon: CalendarDays,
    items: [
      { to: "/calendario", label: "Boh, calendario", hint: "Cosa mangiate nei prossimi giorni" },
      { to: "/storico", label: "Boh, storico", hint: "Cosa hai già cucinato" },
    ],
  },
  {
    id: "spesa",
    label: "Spesa",
    icon: ShoppingBasket,
    items: [
      { to: "/dispense", label: "Boh, dispensa", hint: "Cosa hai già in casa", also: ["/alimenti"] },
      { to: "/liste", label: "Boh, lista della spesa", hint: "Cosa ti manca da comprare" },
      { to: "/negozi", label: "Boh, negozio e prezzi", hint: "Dove fai la spesa, quanto costa" },
    ],
  },
  {
    id: "casa",
    label: "Casa",
    icon: House,
    items: [
      // One page (the houses, each with its people, links and settings): a link, no drop-down.
      { to: "/casa", label: "Boh, casa", hint: "Dispensa e liste con chi vive con te" },
    ],
  },
];

const ACCOUNT_LINKS: readonly { to: string; label: string }[] = [
  { to: "/impostazioni", label: "Boh, impostazioni" },
  { to: "/privacy", label: "Boh, privacy" },
];

function split(to: string): { path: string; query: string } {
  const [path = "", query = ""] = to.split("?");
  return { path, query };
}

/**
 * `/dispense` opens a pantry in its place: pressed from a pantry it must not leave a second step
 * for «Indietro» to go through.
 */
const opensInPlace = (to: string, pathname: string) => to === "/dispense" && pathname.startsWith("/dispense");

/**
 * How well an item matches the address: the length of its longest path that is the current
 * path or a parent of it, plus a half when its query matches too. 0 means no match; an item
 * with a query that the address lacks never matches.
 */
function score(item: NavItem, location: Location): number {
  const { path, query } = split(item.to);
  const params = new URLSearchParams(location.search);
  if (query && ![...new URLSearchParams(query)].every(([k, v]) => params.get(k) === v)) return 0;
  const paths = [path, ...(item.also ?? [])].filter((p) => location.pathname === p || location.pathname.startsWith(`${p}/`));
  if (paths.length === 0) return 0;
  return Math.max(...paths.map((p) => p.length)) + (query ? 0.5 : 0);
}

/**
 * The page open right now, if it is in this section: the best match wins, so /ricette/nuova
 * is "Importa ricette" and not "Tutte le ricette". An item with a query (none today) beats the
 * same path without one.
 */
function currentItem(section: Section, location: Location): NavItem | undefined {
  let best: NavItem | undefined;
  let bestScore = 0;
  for (const item of section.items) {
    const s = score(item, location);
    if (s > bestScore) [best, bestScore] = [item, s];
  }
  return best;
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
    // Escape belongs to the panel only when focus is in it or nowhere (Safari doesn't focus a
    // clicked button): a field in the page keeps its own Escape.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (e.target !== document.body && !wrapRef.current?.contains(e.target as Node)) return;
      onOpenChange(null);
      buttonRef.current?.focus();
    };
    const onPointer = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) onOpenChange(null);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [isOpen, onOpenChange]);

  // Tabbing out of the button and its panel closes the panel instead of leaving it over the page.
  const onBlur = (e: FocusEvent<HTMLDivElement>) => {
    if (isOpen && e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) onOpenChange(null);
  };

  return (
    <div className={styles.dropWrap} ref={wrapRef} onBlur={onBlur}>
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
  const current = currentItem(section, location);
  return (
    <ul className={styles.panelList} aria-labelledby={labelledBy}>
      {section.items.map((item) => (
        <li key={item.to}>
          <Link to={item.to} replace={opensInPlace(item.to, location.pathname)} className={styles.panelLink} aria-current={item === current ? "page" : undefined}>
            <span className={styles.panelLabel}>
              <BrandText text={item.label} />
            </span>
            <span className={styles.panelHint}>{item.hint}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** A section with a single page is a plain link: a drop-down with one entry is a detour. */
function SectionLink({ section, item }: { section: Section; item: NavItem }) {
  const location = useLocation();
  const current = currentItem(section, location) !== undefined;
  // "page" only on the page itself; inside the section (a house, an invite) it's "true".
  const ariaCurrent = !current ? undefined : location.pathname === split(item.to).path ? "page" : "true";
  return (
    <Link to={item.to} className={`${styles.sectionButton} ${styles.sectionLink}`} data-current={current || undefined} aria-current={ariaCurrent}>
      <Icon as={section.icon} className={styles.navIcon} />
      {section.label}
    </Link>
  );
}

/** Wide screens: one drop-down per section, next to the logo; a link for a section of one page. */
export function SectionNav({ open, onOpenChange }: { open: string | null; onOpenChange: (id: string | null) => void }) {
  const location = useLocation();
  return (
    <nav className={styles.topNav} aria-label="Principale">
      {SECTIONS.map((section) =>
        section.items.length === 1 && section.items[0] ? (
          <SectionLink key={section.id} section={section} item={section.items[0]} />
        ) : (
          <Dropdown
            key={section.id}
            id={section.id}
            open={open}
            onOpenChange={onOpenChange}
            buttonClassName={styles.sectionButton}
            current={currentItem(section, location) !== undefined}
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
        ),
      )}
    </nav>
  );
}

/**
 * Phones and narrow tablets: the same sections in one panel, each with its heading. It is the only
 * navigation there: no bar at the bottom (the owner's choice, 28/12/2026).
 */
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
      current={ACCOUNT_LINKS.some((item) => item.to === location.pathname)}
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
