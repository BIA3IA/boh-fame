import type { Quantity } from "@boh/contracts";

const unitLabel = (u: Quantity["unit"]) => (u === "piece" ? "pz" : u);

/** "500 g", "2 × 125 g", "400 g (240 g utilizzabili)", "circa 1 kg": the package as a person reads it. */
export function packageLabel(p: { packageQuantity: Quantity; usableQuantity: Quantity | null; multipackCount: number | null; variableWeight: boolean }): string {
  const pkg = `${p.packageQuantity.value} ${unitLabel(p.packageQuantity.unit)}`;
  const label = p.usableQuantity
    ? `${pkg} (${p.usableQuantity.value} ${unitLabel(p.usableQuantity.unit)} utilizzabili)`
    : `${p.multipackCount ? `${p.multipackCount} × ` : ""}${pkg}`;
  return p.variableWeight ? `circa ${label}` : label;
}
