/**
 * Textos de los recordatorios de cobranza. Los mismos sirven para el WhatsApp de la
 * carnicería (gratis) y son los que se registraron como plantillas en Twilio:
 *   cobranza_recordatorio_v1  → adeudo de hasta 30 días
 *   cobranza_vencido_v1       → adeudo con más de 30 días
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

Si ya pagaste o necesitas acordar una forma de pago, escríbenos al WhatsApp de la carnicería. Este número es automático.`;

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
    .replace(/escríbenos al WhatsApp de la carnicería\. Este número es automático\./, "escríbenos por aquí.");
}
