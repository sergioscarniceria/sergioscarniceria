import { createHash, randomInt, timingSafeEqual } from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Códigos de verificación por WhatsApp para el portal de clientes.
 * Se usan al crear cuenta y al recuperar contraseña.
 *
 * Interruptor: WHATSAPP_CODIGOS_ACTIVO=1 + credenciales de Twilio.
 * Si falta cualquiera, el portal sigue funcionando como antes (sin código).
 */

export type CodigoPurpose = "registro" | "recuperar" | "acceso";

const MINUTOS_VIGENCIA = 10;
const MAX_INTENTOS = 5;
const MAX_ENVIOS_POR_HORA = 5;
const SEGUNDOS_ENTRE_ENVIOS = 60;

export function twilioConfigurado(): boolean {
  return (
    Boolean(process.env.TWILIO_ACCOUNT_SID) &&
    Boolean(process.env.TWILIO_AUTH_TOKEN) &&
    Boolean(process.env.TWILIO_WHATSAPP_FROM) &&
    Boolean(process.env.TWILIO_CONTENT_SID_CODIGO)
  );
}

export function whatsappCodigosActivo(): boolean {
  return process.env.WHATSAPP_CODIGOS_ACTIVO === "1" && twilioConfigurado();
}

/** Deja el teléfono en 10 dígitos (México). Devuelve null si no es válido. */
export function telefono10(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let d = raw.replace(/\D/g, "");
  if (d.length === 13 && d.startsWith("521")) d = d.slice(3);
  else if (d.length === 12 && d.startsWith("52")) d = d.slice(2);
  return d.length === 10 ? d : null;
}

function hashCodigo(phone: string, purpose: CodigoPurpose, code: string): string {
  return createHash("sha256").update(`${phone}|${purpose}|${code}`).digest("hex");
}

type Resultado = { ok: true } | { ok: false; error: string; status: number };

async function enviarWhatsApp(phone: string, code: string): Promise<boolean> {
  const sid = process.env.TWILIO_ACCOUNT_SID!;
  const token = process.env.TWILIO_AUTH_TOKEN!;
  const from = process.env.TWILIO_WHATSAPP_FROM!; // ej. +18788778751
  const contentSid = process.env.TWILIO_CONTENT_SID_CODIGO!;

  const params = new URLSearchParams();
  params.set("From", `whatsapp:${from}`);
  params.set("To", `whatsapp:+52${phone}`);
  params.set("ContentSid", contentSid);
  params.set("ContentVariables", JSON.stringify({ "1": code }));

  try {
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: "POST",
      headers: {
        Authorization: "Basic " + Buffer.from(`${sid}:${token}`).toString("base64"),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: params.toString(),
    });
    if (!res.ok) {
      const detalle = await res.text().catch(() => "");
      console.error("Twilio WhatsApp error:", res.status, detalle.slice(0, 500));
      return false;
    }
    return true;
  } catch (err) {
    console.error("Twilio WhatsApp error de red:", err);
    return false;
  }
}

/** Genera un código de 6 dígitos, lo guarda (solo el hash) y lo manda por WhatsApp. */
export async function enviarCodigo(
  supabase: SupabaseClient,
  phone: string,
  purpose: CodigoPurpose
): Promise<Resultado> {
  const ahora = Date.now();
  const haceUnaHora = new Date(ahora - 60 * 60 * 1000).toISOString();

  const { data: recientes } = await supabase
    .from("portal_codigos")
    .select("created_at")
    .eq("phone", phone)
    .gte("created_at", haceUnaHora)
    .order("created_at", { ascending: false });

  if (recientes && recientes.length > 0) {
    const ultimo = new Date(recientes[0].created_at).getTime();
    if (ahora - ultimo < SEGUNDOS_ENTRE_ENVIOS * 1000) {
      return { ok: false, status: 429, error: "Ya te mandamos un código. Espera un minuto para pedir otro." };
    }
    if (recientes.length >= MAX_ENVIOS_POR_HORA) {
      return { ok: false, status: 429, error: "Pediste muchos códigos. Intenta de nuevo en una hora o pide ayuda en la carnicería." };
    }
  }

  const code = String(randomInt(0, 1000000)).padStart(6, "0");

  const { data: fila, error: insertError } = await supabase
    .from("portal_codigos")
    .insert([{
      phone,
      purpose,
      code_hash: hashCodigo(phone, purpose, code),
      expires_at: new Date(ahora + MINUTOS_VIGENCIA * 60 * 1000).toISOString(),
    }])
    .select("id")
    .single();

  if (insertError || !fila) {
    console.error("portal_codigos insert error:", insertError);
    return { ok: false, status: 500, error: "No se pudo generar el código. Intenta de nuevo." };
  }

  const enviado = await enviarWhatsApp(phone, code);
  if (!enviado) {
    // Que el intento fallido no cuente para el límite ni bloquee el reintento.
    await supabase.from("portal_codigos").delete().eq("id", fila.id);
    return {
      ok: false,
      status: 502,
      error: "No pudimos mandar el código a ese WhatsApp. Revisa el número e intenta de nuevo.",
    };
  }

  return { ok: true };
}

/** Revisa el código más reciente de ese teléfono. Si es correcto lo marca como usado. */
export async function verificarCodigo(
  supabase: SupabaseClient,
  phone: string,
  purpose: CodigoPurpose,
  code: unknown
): Promise<Resultado> {
  const limpio = typeof code === "string" ? code.replace(/\D/g, "") : "";
  if (limpio.length !== 6) {
    return { ok: false, status: 400, error: "Escribe el código de 6 dígitos que te llegó por WhatsApp." };
  }

  const { data: fila } = await supabase
    .from("portal_codigos")
    .select("id, code_hash, attempts, expires_at")
    .eq("phone", phone)
    .eq("purpose", purpose)
    .is("consumed_at", null)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!fila) {
    return { ok: false, status: 400, error: "Primero pide tu código por WhatsApp." };
  }
  if (new Date(fila.expires_at).getTime() < Date.now()) {
    return { ok: false, status: 400, error: "El código ya venció. Pide uno nuevo." };
  }
  if (fila.attempts >= MAX_INTENTOS) {
    return { ok: false, status: 429, error: "Demasiados intentos. Pide un código nuevo." };
  }

  const esperado = Buffer.from(fila.code_hash, "hex");
  const recibido = Buffer.from(hashCodigo(phone, purpose, limpio), "hex");
  const correcto = esperado.length === recibido.length && timingSafeEqual(esperado, recibido);

  if (!correcto) {
    await supabase.from("portal_codigos").update({ attempts: fila.attempts + 1 }).eq("id", fila.id);
    return { ok: false, status: 400, error: "El código no coincide. Revísalo e intenta de nuevo." };
  }

  await supabase.from("portal_codigos").update({ consumed_at: new Date().toISOString() }).eq("id", fila.id);
  return { ok: true };
}
