/** U+0000 and half of an emoji: Postgres refuses both in a jsonb, and nobody can read them. */
const UNSTORABLE = /[\u0000\p{Cs}]/gu;

/**
 * Text from outside as the database can keep it: U+0000 and the halves of a character go (also those
 * left by cutting a text at a length), whole emoji stay. In objects and lists, every string.
 */
export function storable<T>(value: T): T {
  if (typeof value === "string") return value.replace(UNSTORABLE, "") as T;
  if (Array.isArray(value)) return value.map(storable) as T;
  if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, storable(v)])) as T;
  return value;
}
