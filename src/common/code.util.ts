/**
 * The letters every generated code carries, taken from the record's name:
 * the first letter of each word, at most four (Malabar Meat Traders = MMT); a single word uses its first two
 * letters (Amul = AM). Punctuation is ignored. The migrations that number existing records (034, 035) use
 * the same rule in SQL, so keep the two in step.
 */
export function codeLetters(name: string): string {
  const words = name.replace(/[^\p{L}\p{N} ]/gu, '').split(/\s+/).filter(Boolean);
  if (!words.length) return '';
  const letters = words.length === 1 ? Array.from(words[0]).slice(0, 2) : words.map((w) => Array.from(w)[0]).slice(0, 4);
  return letters.join('').toUpperCase();
}

/** PREFIX-LETTERS-00007: the prefix, the letters of the name and the record's own row id (so it counts up and never repeats). */
export function entityCode(prefix: string, name: string, id: number): string {
  const letters = codeLetters(name);
  return `${prefix}-${letters ? letters + '-' : ''}${String(id).padStart(5, '0')}`;
}

/** A throw-away unique value that stands in for the code until the row id is known. */
export const PLACEHOLDER_CODE_SQL = `CONCAT('NEW-', UUID_SHORT())`;
