const fold = (value: string) =>
  value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

/**
 * True when every word typed is somewhere in these fields, in any order and with or without accents,
 * so "sola" finds "Ṣọlá" and "som agwu" finds "Som E-Agwu". An empty search matches everyone.
 */
export function matchesSearch(search: string, fields: (string | undefined)[]): boolean {
  const text = fold(fields.filter(Boolean).join(" "));
  return fold(search.trim().replace(/^@/, ""))
    .split(/\s+/)
    .every((word) => text.includes(word));
}
