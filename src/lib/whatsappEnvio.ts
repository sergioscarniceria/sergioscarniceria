/**
 * Mandar un ticket o recibo por WhatsApp SIN costo: abre WhatsApp (Web o la app)
 * en esta computadora con el mensaje ya escrito; quien atiende solo da "enviar".
 * Sale desde el WhatsApp que esté abierto en el equipo (el de la carnicería).
 */
export function telMX(t?: string | null): string {
  const d = String(t || "").replace(/\D/g, "");
  return d.length >= 10 ? d.slice(-10) : "";
}

export const SITIO = "https://sergioscarniceria.com";

/**
 * Abre la ventana de inmediato (para que el navegador no la bloquee) y la manda a
 * WhatsApp cuando ya se sabe el celular. Si el cliente no tiene celular, lo pide.
 */
export async function enviarPorWhatsApp(
  telefono: Promise<string | null | undefined> | string | null | undefined,
  texto: string,
  /** Se llama solo cuando el celular se tuvo que pedir, para dejarlo guardado en el cliente. */
  alCapturar?: (tel: string) => void | Promise<void>
): Promise<boolean> {
  const w = window.open("about:blank", "_blank");
  let tel = "";
  try {
    tel = telMX(await telefono);
  } catch {
    tel = "";
  }
  if (!tel) {
    tel = telMX(window.prompt("Celular del cliente (10 dígitos) para mandárselo por WhatsApp:") || "");
    if (tel && alCapturar) {
      try { await alCapturar(tel); } catch { /* si no se pudo guardar, igual se manda */ }
    }
  }
  if (!tel) {
    if (w) w.close();
    return false;
  }
  const url = `https://wa.me/52${tel}?text=${encodeURIComponent(texto)}`;
  if (w) w.location.href = url;
  else window.open(url, "_blank");
  return true;
}

export function textoTicket(p: { nombre?: string | null; folio: string; total: number; ids: string[] }): string {
  const nombre = (p.nombre || "").trim().split(" ")[0];
  const saludo = nombre && !["MOSTRADOR", "PUBLICO", "PÚBLICO"].includes(nombre.toUpperCase()) ? `Hola ${nombre}, ` : "Hola, ";
  const ligas = p.ids.map((id) => `${SITIO}/ticket/${id}`).join("\n");
  return `${saludo}gracias por tu compra en Sergio's Carnicería 🥩\n\nTicket ${p.folio} · Total $${Math.ceil(p.total).toLocaleString("es-MX")}\n\nVe tu ticket aquí:\n${ligas}`;
}

export function textoAbono(p: { nombre?: string | null; monto: number; saldo: number; id: string }): string {
  const nombre = (p.nombre || "").trim().split(" ")[0];
  return `Hola${nombre ? ` ${nombre}` : ""}, recibimos tu abono de $${Math.ceil(p.monto).toLocaleString("es-MX")} en Sergio's Carnicería. ¡Gracias! 🙌\n\nTu saldo pendiente queda en $${Math.ceil(p.saldo).toLocaleString("es-MX")}.\n\nVe tu recibo aquí:\n${SITIO}/recibo/${p.id}`;
}

export function textoPagare(p: { nombre?: string | null; folio: string; total: number; id: string }): string {
  const nombre = (p.nombre || "").trim().split(" ")[0];
  return `Hola${nombre ? ` ${nombre}` : ""}, te mando tu ticket a crédito de Sergio's Carnicería 🥩\n\nFolio ${p.folio} · Total $${Math.ceil(p.total).toLocaleString("es-MX")}\n\nAquí está en PDF con su pagaré:\n${SITIO}/pagare/${p.id}\n\nFavor de firmarlo y enviarlo a este mismo número. ¡Gracias!`;
}
