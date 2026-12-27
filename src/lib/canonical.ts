/**
 * Deja una coleccion en una forma comparable, para que un diff solo marque lo
 * que de verdad cambia.
 *
 * 1. Ordena las claves. El lado local llega con el orden de JavaScript y el
 *    remoto con el que Postgres le da al guardarlo como `jsonb`.
 * 2. Quita `expanded`, que es estado de la barra lateral y no contenido, y lo
 *    que solo tiene sentido en esta maquina.
 * 3. Quita lo vacio y lo nulo. Una coleccion leida del disco pasa por Rust, que
 *    rellena `params: {}`, `form: {}` y `extractors: []`; la que se subio desde
 *    memoria no los lleva. Significan lo mismo.
 */
const LOCAL_ONLY = new Set(["expanded", "rootDir"]);

function isEmpty(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "object") return Object.keys(value as object).length === 0;
  return false;
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      if (LOCAL_ONLY.has(key)) continue;
      const normalized = canonical(source[key]);
      if (isEmpty(normalized)) continue;
      out[key] = normalized;
    }
    return out;
  }
  return value;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonical(value), null, 2) ?? "";
}

export const sameContent = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);
