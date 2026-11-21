/**
 * A WHERE fragment that matches `search` against any of the given columns (case-insensitive, anywhere in the text).
 * % and _ that the user types are taken literally. `exists` takes extra SQL conditions (for example an EXISTS over a
 * document's lines); every `?` inside them is filled with the same search text.
 * Returns an empty fragment when there is nothing to search for.
 */
export function searchClause(search: string | undefined, columns: string[], exists: string[] = []): { sql: string; params: string[] } {
  const term = search?.trim();
  if (!term) return { sql: '', params: [] };
  const like = `%${term.replace(/[\\%_]/g, (ch) => '\\' + ch)}%`;
  const parts = [...columns.map((c) => `${c} LIKE ?`), ...exists];
  const params = parts.flatMap((p) => Array.from({ length: (p.match(/\?/g) ?? []).length }, () => like));
  return { sql: `(${parts.join(' OR ')})`, params };
}

/** WHERE a AND b ..., or an empty string when there are no conditions. */
export function whereOf(conditions: string[]): string {
  const list = conditions.filter(Boolean);
  return list.length ? `WHERE ${list.join(' AND ')}` : '';
}
