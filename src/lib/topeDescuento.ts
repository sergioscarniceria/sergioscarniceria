// Tope de descuento por producto (products.max_discount_percent).
// Regla de Sergio (19 dic 2026): al filete nadie le puede dar más de 10%,
// aunque el cliente tenga 15% de mayoreo o la cajera escriba otro porcentaje.

export type FilaTope = { name: string; max_discount_percent?: number | string | null };

/** nombre del producto (en minúsculas) → tope en % */
export function mapaTopes(filas: FilaTope[] | null | undefined): Map<string, number> {
  const m = new Map<string, number>();
  for (const f of filas || []) {
    if (f.max_discount_percent === null || f.max_discount_percent === undefined || f.max_discount_percent === "") continue;
    const t = Number(f.max_discount_percent);
    if (Number.isFinite(t) && t >= 0) m.set(String(f.name || "").trim().toLowerCase(), t);
  }
  return m;
}

export function topeDe(topes: Map<string, number>, producto: string | null | undefined): number | null {
  const t = topes.get(String(producto || "").trim().toLowerCase());
  return t === undefined ? null : t;
}

/** El porcentaje que de verdad se aplica a un renglón */
export function pctConTope(pct: number, tope: number | null | undefined): number {
  const p = Number(pct) || 0;
  if (tope === null || tope === undefined) return p;
  return Math.min(p, Number(tope));
}
