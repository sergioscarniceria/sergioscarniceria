/**
 * Reglas de puntos (una sola fuente para Mostrador, Caja y la tienda).
 *
 * Normal: 1 punto por cada $100 (2 si se paga con saldo a favor).
 * Mayoreo y compras con descuento: 1 punto por cada $200.
 * Oferta por tiempo limitado: 3 puntos por cada $100 hasta el 31 de enero de 2027,
 * solo en compras en la sucursal o pedidos que el cliente recoge. No aplica a
 * domicilio ni a mayoreo / compras con descuento. Con saldo también son 3.
 */

/** Fin de la oferta: termina el 31 de enero de 2027 a medianoche, hora de México. */
const PROMO_TRIPLE_FIN = Date.parse("2027-02-01T06:00:00Z");
export const PROMO_TRIPLE_PUNTOS = 3;
export const PROMO_TRIPLE_HASTA = "31 de enero";

export function promoTriplePuntosActiva(ahora: Date = new Date()): boolean {
  return ahora.getTime() < PROMO_TRIPLE_FIN;
}

/**
 * Un pedido va a domicilio si trae dirección de entrega y no dice que el cliente pasa por él.
 * Las chicas lo capturan de muchas formas: "recoge su pedido", "pasa a la carnicería",
 * "pasa por pedido", "Tzibanza (pasa a sucursal por su pedido)", "lo recojo en la carnicería"…
 */
const PASA_POR_EL = /(reco[gj]|pasan?\s+(a|por)\b|pasada\s+a\b|manda\s+repartidor\s+a\s+la\s+carn)/i;
export function esEntregaADomicilio(direccion?: string | null): boolean {
  const d = String(direccion || "").trim();
  if (!d) return false;
  return !PASA_POR_EL.test(d);
}

/** Cuántos puntos se dan por cada bloque de pesos ($100 normal, $200 con descuento). */
export function puntosPorBloque(o: { conDescuento: boolean; aDomicilio: boolean; conSaldo: boolean; puntosConSaldo?: number }): number {
  const conSaldo = o.conSaldo ? (o.puntosConSaldo ?? 2) : 1;
  if (o.conDescuento) return conSaldo;
  if (promoTriplePuntosActiva() && !o.aDomicilio) return Math.max(PROMO_TRIPLE_PUNTOS, conSaldo);
  return conSaldo;
}
