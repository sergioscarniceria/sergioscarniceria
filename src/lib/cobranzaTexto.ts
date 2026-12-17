/**
 * Textos de los recordatorios de cobranza. Los mismos sirven para el WhatsApp de la
 * carnicería (gratis) y son los que se registraron como plantillas en Twilio:
 *   cobranza_recordatorio_v1  → adeudo de hasta 30 días
 *   cobranza_vencido_v2       → adeudo con más de 30 días (v1 ofrecía "acordar una forma de pago"; Sergio lo quitó el 17 dic 2026)
 * Variables de la plantilla: {{1}} nombre, {{2}} monto.
 */
export const DIAS_VENCIDO = 30;

export const PLANTILLA_RECORDATORIO = `Hola {{1}}, te saluda Sergio's Carnicería 🥩

Te recordamos que tienes un saldo pendiente de \${{2}} en tu cuenta de crédito.

Puedes pagarlo en caja, por transferencia o con tarjeta. Si ya lo pagaste, ignora este mensaje y muchas gracias.

Este número es automático y solo manda avisos. Para aclarar tu cuenta escríbenos al WhatsApp de la carnicería.`;

export const PLANTILLA_VENCIDO = `Hola {{1}}, te escribimos de Sergio's Carnicería.

Tu cuenta de crédito tiene un saldo vencido de \${{2}}, con más de 30 días sin pagarse.

Te pedimos ponerte al corriente esta semana. Puedes pagar en caja, por transferencia o con tarjeta.

Si ya pagaste, avísanos al WhatsApp de la carnicería para aclararlo. Este número es automático.`;

export function montoTexto(n: number): string {
  return (Math.round(Number(n || 0) * 100) / 100).toLocaleString("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function primerNombre(nombre: string): string {
  const limpio = String(nombre || "").replace(/\(.*?\)/g, " ").trim();
  const p = limpio.split(/\s+/)[0] || "";
  if (!p) return "";
  return p.charAt(0).toUpperCase() + p.slice(1).toLowerCase();
}

/** Texto listo para mandarse por el WhatsApp de la carnicería (sin la línea del número automático). */
export function textoCobranza(nombre: string, debe: number, dias: number): string {
  const base = dias > DIAS_VENCIDO ? PLANTILLA_VENCIDO : PLANTILLA_RECORDATORIO;
  return base
    .replace("{{1}}", primerNombre(nombre) || "buen día")
    .replace("{{2}}", montoTexto(debe))
    .replace(/\n\nEste número es automático y solo manda avisos\. Para aclarar tu cuenta escríbenos al WhatsApp de la carnicería\./, "\n\nCualquier duda de tu cuenta, aquí estamos a tus órdenes.")
    .replace(/avísanos al WhatsApp de la carnicería para aclararlo\. Este número es automático\./, "avísanos por aquí para aclararlo.");
}

/**
 * Estado de cuenta informativo para el WhatsApp de la carnicería: muestra lo que debe, nota por nota,
 * SIN pedir el pago (hay clientes que se molestan si se les cobra; esto solo los mantiene al tanto).
 */
export function textoEstadoCuenta(nombre: string, notas: { fecha: string; saldo: number }[]): string {
  const orden = [...notas].sort((a, b) => a.fecha.localeCompare(b.fecha));
  const dia = (f: string) => new Date(`${f}T12:00:00`).toLocaleDateString("es-MX", { day: "numeric", month: "short", year: "numeric" });
  const visibles = orden.slice(0, 15);
  const renglones = visibles.map((n) => `• ${dia(n.fecha)}: $${montoTexto(n.saldo)}`);
  if (orden.length > visibles.length) renglones.push(`• y ${orden.length - visibles.length} nota${orden.length - visibles.length === 1 ? "" : "s"} más`);
  const total = orden.reduce((a, n) => a + Number(n.saldo || 0), 0);
  const p = primerNombre(nombre);
  return `Hola${p ? ` ${p}` : ""}, te saluda Sergio's Carnicería 🥩

Te compartimos tu estado de cuenta al día de hoy, para que lo tengas actualizado:

${renglones.join("\n")}

Total: $${montoTexto(total)}

Cualquier duda con tu cuenta, aquí estamos a tus órdenes. ¡Gracias por tu preferencia! 🙌`;
}
