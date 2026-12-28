import { wheelSliceAngle, wheelTargetRotation } from "@boh/domain";
import { useEffect, useId, useRef, useState } from "react";
import styles from "./FortuneWheel.module.css";
import { scrollerOf, visibleBand } from "./reveal.ts";

export type WheelEntry = {
  id: string;
  /** Dish name shown on the slice (shortened if long) and in full in the legend. */
  label: string;
  /** Who picked it, e.g. "scelto da Giulia". */
  detail?: string;
};

export type FortuneWheelProps = {
  entries: WheelEntry[];
  /**
   * Winning slice, drawn by the server. When it changes (or `spinId` changes) the
   * wheel spins and lands on it; null keeps the wheel still.
   */
  winnerIndex: number | null;
  /** Changes for every new draw, so the same winner twice still spins. */
  spinId?: string | number;
  /** Called once the wheel has stopped on the winner. */
  onSettled?: (index: number) => void;
  /** Spin duration in ms (ignored with reduced motion). */
  durationMs?: number;
  /** Accessible name of the wheel. */
  label?: string;
  /**
   * Land on the winner without the long spin (someone who arrives after the
   * draw, or sees it again): the result is the same, there is just no show.
   */
  instant?: boolean;
  /**
   * In a narrow place on a wide screen (the drawer of a meal): the names stay under the wheel, and
   * the result is only announced, because the page shows it below in its own block.
   */
  stacked?: boolean;
  /** False where the page has its own list of what is on the wheel, with a `WheelSwatch` in each row. */
  legend?: boolean;
  /** Bring the wheel on screen when it turns; false for who didn't ask for it: their page stays still. */
  follow?: boolean;
};

const SIZE = 320;
const R = SIZE / 2;
/** Labels run along the slice's radius between these distances from the centre. */
const LABEL_OUTER = R * 0.86;
const LABEL_INNER = 40;

/** Purple and orange slices, alternated so neighbours never share a colour. */
const FILLS = 4;

export function FortuneWheel({
  entries,
  winnerIndex,
  spinId,
  onSettled,
  durationMs = 5200,
  label = "Ruota della fortuna",
  instant = false,
  stacked = false,
  legend = true,
  follow = true,
}: FortuneWheelProps) {
  const [rotation, setRotation] = useState(0);
  const [phase, setPhase] = useState<"idle" | "spinning" | "settled">("idle");
  const [settledIndex, setSettledIndex] = useState<number | null>(null);
  const [spinMs, setSpinMs] = useState(0);
  const rotationRef = useRef(0);
  const stageRef = useRef<HTMLDivElement>(null);
  const settledRef = useRef(onSettled);
  settledRef.current = onSettled;
  const legendId = useId();
  const count = entries.length;
  const reducedMotion = usePrefersReducedMotion();
  const duration = reducedMotion || instant ? 0 : durationMs;
  // Read at spin time: changing `instant` or the motion preference never re-spins a settled draw.
  const durationRef = useRef(duration);
  durationRef.current = duration;
  const followRef = useRef(follow);
  followRef.current = follow;

  useEffect(() => {
    if (winnerIndex === null || count === 0 || winnerIndex < 0 || winnerIndex >= count) return;
    const target = wheelTargetRotation(winnerIndex, count, {
      from: rotationRef.current,
      turns: durationRef.current === 0 ? 1 : 6,
      // Deterministic per draw: every browser shows the same landing point.
      jitter: jitterFor(`${spinId ?? ""}:${winnerIndex}`),
    });
    rotationRef.current = target;
    setRotation(target);
    setSettledIndex(null);
    setPhase("spinning");
    // On a phone the spin button sits below the legend: bring the wheel on screen to watch it turn.
    if (durationRef.current > 0 && followRef.current) {
      const stage = stageRef.current;
      if (stage) {
        const scroller = scrollerOf(stage);
        const band = visibleBand(scroller);
        const box = stage.getBoundingClientRect();
        // Past the sticky header and foot, not the window: the drawer has its own.
        if (box.top < band.top || box.bottom > band.bottom) {
          const fits = box.height <= band.bottom - band.top;
          stage.scrollIntoView?.({ block: fits ? "center" : "start", behavior: "smooth" });
        }
      }
    }
    // A timer, not transitionend: it also fires when the tab is hidden or CSS is off.
    const timer = window.setTimeout(() => {
      setPhase("settled");
      setSettledIndex(winnerIndex);
      settledRef.current?.(winnerIndex);
    }, durationRef.current + 80);
    setSpinMs(durationRef.current);
    return () => window.clearTimeout(timer);
  }, [winnerIndex, spinId, count]);

  const winner = settledIndex !== null ? entries[settledIndex] : undefined;
  const slice = count > 0 ? wheelSliceAngle(count) : 360;
  const fontSize = count <= 4 ? 15 : count <= 8 ? 13 : count <= 14 ? 11 : 9;
  // Characters that fit between the hub and the rim at this size (average glyph ≈ 0.56 em: bold text).
  const maxChars = Math.max(4, Math.floor((LABEL_OUTER - LABEL_INNER) / (fontSize * 0.56)));

  return (
    <figure className={styles.wheel} data-alone={count === 0 || !legend || undefined} data-stacked={stacked || undefined} aria-labelledby={`${legendId}-caption`}>
      <figcaption id={`${legendId}-caption`} className="visually-hidden">
        {label}
      </figcaption>
      <div ref={stageRef} className={styles.stage} data-phase={phase} data-wheel-stage="">
        <svg className={styles.pointer} viewBox="0 0 40 44" aria-hidden="true">
          <path d="M20 42 L4 6 Q20 -2 36 6 Z" />
        </svg>
        {/* The group turns, not the <svg>: a turned box pokes out at its corners (√2 wider at
            45°) and widens a phone's page, while the svg clips what turns inside it. */}
        <svg className={styles.disc} viewBox={`0 0 ${SIZE} ${SIZE}`} aria-hidden="true">
          <g
            className={styles.rotor}
            style={{
              transform: `rotate(${rotation}deg)`,
              transitionDuration: `${spinMs}ms`,
            }}
          >
            <circle cx={R} cy={R} r={R - 1} className={styles.rim} />
            {count === 0 && <circle cx={R} cy={R} r={R - 8} className={styles.empty} />}
            {count === 1 && <circle cx={R} cy={R} r={R - 8} className={styles[`fill0`]} />}
            {count > 1 &&
              entries.map((entry, i) => (
                <path
                  key={entry.id}
                  d={slicePath(i * slice, (i + 1) * slice, R - 8)}
                  className={`${styles[`fill${fillIndex(i, count)}`]} ${settledIndex === i ? styles.winnerSlice : ""}`}
                />
              ))}
            {entries.map((entry, i) => {
              const mid = count === 1 ? 0 : (i + 0.5) * slice;
              // Labels on the left half are turned the other way round, so no slice reads upside down.
              const flip = mid > 180;
              const x = flip ? R - LABEL_OUTER : R + LABEL_OUTER;
              const lines = count >= 2 && count <= 4 ? twoLines(entry.label, maxChars) : [shorten(entry.label, maxChars)];
              return (
                <text
                  key={entry.id}
                  className={`${styles.label} ${styles[`text${fillIndex(i, count)}`]}`}
                  transform={`rotate(${flip ? mid + 90 : mid - 90} ${R} ${R})`}
                  x={x}
                  y={R}
                  fontSize={fontSize}
                  textAnchor={flip ? "start" : "end"}
                  dominantBaseline="middle"
                >
                  {lines.length === 1
                    ? lines[0]
                    : lines.map((line, n) => (
                        <tspan key={n} x={x} dy={n === 0 ? "-0.55em" : "1.1em"}>
                          {line}
                        </tspan>
                      ))}
                </text>
              );
            })}
            <circle cx={R} cy={R} r={30} className={styles.hub} />
            <circle cx={R} cy={R} r={10} className={styles.hubDot} />
          </g>
        </svg>
      </div>

      {count > 0 && legend ? (
        <ol className={styles.legend} id={legendId} aria-label="Piatti sulla ruota">
          {entries.map((entry, i) => (
            <li key={entry.id} className={settledIndex === i ? styles.legendWinner : undefined}>
              <WheelSwatch index={i} count={count} />
              <span className={styles.legendText}>
                <span className={styles.legendLabel}>{entry.label}</span>
                {entry.detail && <span className={styles.legendDetail}>{entry.detail}</span>}
              </span>
            </li>
          ))}
        </ol>
      ) : null}

      <p className={stacked ? "visually-hidden" : styles.status} role="status" aria-live="polite">
        {phase === "spinning" && "La ruota gira…"}
        {phase === "settled" && winner && (
          <>
            Ha deciso la ruota: <strong>{winner.label}</strong>
          </>
        )}
      </p>
    </figure>
  );
}

/** The colour of a slice, beside its name. */
export function WheelSwatch({ index, count }: { index: number; count: number }) {
  return <span className={`${styles.swatch} ${styles[`fill${fillIndex(index, count)}`]}`} aria-hidden="true" />;
}

/**
 * Cycles purple, orange, deep purple, deep orange. When count ≡ 1 (mod 4) the last
 * slice would share the first one's colour across the seam, so it takes deep purple.
 */
export function fillIndex(i: number, count: number): number {
  if (count > 1 && count % FILLS === 1 && i === count - 1) return 2;
  return i % FILLS;
}

function slicePath(startDeg: number, endDeg: number, radius: number): string {
  const [x1, y1] = polar(startDeg, radius);
  const [x2, y2] = polar(endDeg, radius);
  const large = endDeg - startDeg > 180 ? 1 : 0;
  return `M ${R} ${R} L ${x1} ${y1} A ${radius} ${radius} 0 ${large} 1 ${x2} ${y2} Z`;
}

/** Degrees clockwise from 12 o'clock → SVG coordinates. */
function polar(deg: number, radius: number): [number, number] {
  const rad = ((deg - 90) * Math.PI) / 180;
  return [round(R + radius * Math.cos(rad)), round(R + radius * Math.sin(rad))];
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}

function shorten(label: string, max: number): string {
  const clean = label.trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).trimEnd()}…`;
}

/** With few slices there is room for a second line: broken between words, only the second one shortened. */
function twoLines(label: string, max: number): string[] {
  const clean = label.trim().replace(/\s+/g, " ");
  // The last space that leaves a first line of at most `max` characters.
  const at = clean.length <= max ? -1 : clean.lastIndexOf(" ", max);
  return at < 1 ? [shorten(clean, max)] : [clean.slice(0, at), shorten(clean.slice(at + 1), max)];
}

/** Stable pseudo-random jitter in [-0.6, 0.6] from a string (FNV-1a). */
function jitterFor(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (((h >>> 0) % 1000) / 1000 - 0.5) * 1.2;
}

function usePrefersReducedMotion(): boolean {
  const query = "(prefers-reduced-motion: reduce)";
  const [reduced, setReduced] = useState(() => typeof window !== "undefined" && !!window.matchMedia?.(query).matches);
  useEffect(() => {
    const mql = window.matchMedia?.(query);
    if (!mql) return;
    const onChange = () => setReduced(mql.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);
  return reduced;
}
