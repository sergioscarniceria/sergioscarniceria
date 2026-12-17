/**
 * Mandar un ticket o recibo por WhatsApp SIN costo: abre WhatsApp (Web o la app)
 * en esta computadora con el mensaje ya escrito; quien atiende solo da "enviar".
 * Sale desde el WhatsApp que esté abierto en el equipo (el de la carnicería).
 */
import { getSupabaseClient } from "@/lib/supabase";
export function telMX(t?: string | null): string {
  const d = String(t || "").replace(/\D/g, "");
  return d.length >= 10 ? d.slice(-10) : "";
}

export const SITIO = "https://sergioscarniceria.com";

/**
 * Para pasar como `alCapturar`: si el celular se tuvo que pedir al mandar un WhatsApp,
 * se queda guardado en la ficha del cliente (solo si no tenía uno; nunca se pisa el que ya tiene).
 * `despues` sirve para refrescar la pantalla con el número nuevo.
 */
export function guardarCelularDeCliente(customerId?: string | null, despues?: (tel: string) => void) {
  return async (tel: string) => {
    if (!customerId || !tel) return;
    const sb = getSupabaseClient();
    const { data } = await sb.from("customers").select("phone").eq("id", customerId).maybeSingle();
    if (!data) return;
    if (String(data.phone || "").replace(/\D/g, "")) { if (despues) despues(String(data.phone)); return; }
    const { data: ok, error } = await sb.from("customers").update({ phone: tel }).eq("id", customerId).select("id");
    if (error || !ok || ok.length === 0) {
      window.alert("El mensaje sí se manda, pero el celular NO se pudo guardar en la ficha del cliente. Anótalo y avísale a Sergio.");
      return;
    }
    if (despues) despues(tel);
  };
}

const LLAVE_MODO = "wa_modo";
export type ModoWhatsApp = "app" | "web";

/** Cómo abre WhatsApp este equipo: en la app instalada (sin ventanas nuevas) o en WhatsApp Web. */
export function getModoWhatsApp(): ModoWhatsApp | null {
  try {
    const v = window.localStorage.getItem(LLAVE_MODO);
    return v === "app" || v === "web" ? v : null;
  } catch {
    return null;
  }
}
export function setModoWhatsApp(m: ModoWhatsApp) {
  try { window.localStorage.setItem(LLAVE_MODO, m); } catch { /* sin almacenamiento */ }
}

function esMovil(): boolean {
  if (typeof navigator === "undefined") return false;
  // iPad se presenta como Mac: se distingue por la pantalla táctil
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.maxTouchPoints || 0) > 1;
}

/**
 * Manda el mensaje por el WhatsApp de este equipo. Si el cliente no tiene celular, lo pide.
 * - Celular o iPad: abre la app de WhatsApp.
 * - Computadora en modo "app": abre la app de WhatsApp instalada, directo en el chat del
 *   cliente y con el mensaje escrito, sin abrir pestañas nuevas.
 * - Computadora en modo "web": abre WhatsApp Web en una pestaña (WhatsApp no permite
 *   reutilizar una pestaña que ya estaba abierta).
 */
export async function enviarPorWhatsApp(
  telefono: Promise<string | null | undefined> | string | null | undefined,
  texto: string,
  /** Se llama solo cuando el celular se tuvo que pedir, para dejarlo guardado en el cliente. */
  alCapturar?: (tel: string) => void | Promise<void>
): Promise<boolean> {
  const movil = esMovil();
  let modo: ModoWhatsApp = "web";
  if (!movil) {
    const guardado = getModoWhatsApp();
    if (guardado) modo = guardado;
    else {
      modo = window.confirm(
        "¿Esta computadora tiene instalada la app de WhatsApp con el número de la carnicería?\n\n" +
          "Aceptar: mandar siempre por la app (no abre ventanas nuevas).\n" +
          "Cancelar: usar WhatsApp Web en una pestaña."
      ) ? "app" : "web";
      setModoWhatsApp(modo);
    }
  }
  const enApp = !movil && modo === "app";

  // En pestaña hay que abrirla de inmediato para que el navegador no la bloquee
  const w = enApp ? null : window.open("about:blank", "_blank");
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
  if (enApp) {
    const a = document.createElement("a");
    a.href = `whatsapp://send?phone=52${tel}&text=${encodeURIComponent(texto)}`;
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    a.remove();
    return true;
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
