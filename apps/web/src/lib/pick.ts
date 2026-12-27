/** One of `options`, and always the same one for the same `key`. */
export function pick<T>(options: readonly [T, ...T[]], key: string): T {
  let hash = 7;
  for (const char of key) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  return options[hash % options.length] ?? options[0];
}
