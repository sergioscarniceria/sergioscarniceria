import { createClient } from "@supabase/supabase-js";
import crypto from "crypto";

/**
 * Mensajes que los clientes le escriben al número automático de WhatsApp (Twilio).
 * Responde con un texto fijo: el número solo manda avisos y da los WhatsApp de la carnicería.
 * Si escriben BAJA, se anotan para no volver a recibir campañas.
 */

const URLS_VALIDAS = [
  "https://sergioscarniceria.com/api/twilio/whatsapp-entrante",
  "https://www.sergioscarniceria.com/api/twilio/whatsapp-entrante",
];

const RESPUESTA =
  "¡Hola! 👋 Gracias por escribirnos. Este es nuestro número de avisos de Sergio's Carnicería.\n\n" +
  "Para atenderte como mereces, escríbenos a cualquiera de nuestros WhatsApp y con gusto te ayudamos:\n" +
  "📱 441 118 5767 → https://wa.me/524411185767\n" +
  "📱 441 115 3314 → https://wa.me/524411153314\n\n" +
  "🛒 También puedes hacer tu pedido en línea: https://sergioscarniceria.com/pedir";

const RESPUESTA_BAJA =
  "Listo, ya no te enviaremos avisos por este medio. Si necesitas algo, escríbenos al 441 118 5767 (https://wa.me/524411185767).";

function xml(texto: string | null) {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const cuerpo = texto ? `<Response><Message>${esc(texto)}</Message></Response>` : "<Response></Response>";
  return new Response(`<?xml version="1.0" encoding="UTF-8"?>${cuerpo}`, { status: 200, headers: { "Content-Type": "text/xml; charset=utf-8" } });
}

function firmaValida(firma: string | null, params: Record<string, string>): boolean {
  const token = process.env.TWILIO_AUTH_TOKEN;
  if (!token || !firma) return false;
  const cola = Object.keys(params).sort().map((k) => k + params[k]).join("");
  return URLS_VALIDAS.some((u) => {
    const esperado = crypto.createHmac("sha1", token).update(u + cola).digest("base64");
    const a = Buffer.from(esperado);
    const b = Buffer.from(firma);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  });
}

export async function POST(request: Request) {
  try {
    const form = await request.formData();
    const params: Record<string, string> = {};
    form.forEach((v, k) => {
      if (typeof v === "string") params[k] = v;
    });
    const ok = firmaValida(request.headers.get("x-twilio-signature"), params);
    const phone = (params.From || "").replace(/\D/g, "").slice(-10);
    const texto = (params.Body || "").trim();
    if (phone.length !== 10) return xml(null);

    const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    // Para no contestar lo mismo varias veces seguidas a la misma persona.
    const hace10 = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    const { data: recientes } = await supabase.from("whatsapp_entrantes").select("id").eq("phone", phone).gte("created_at", hace10).limit(1);
    const yaContestado = Boolean(recientes && recientes.length > 0);

    await supabase.from("whatsapp_entrantes").insert({ phone, nombre_perfil: (params.ProfileName || "").slice(0, 80) || null, texto: texto.slice(0, 1000), firma_ok: ok });

    const esBaja = /^\s*(baja|alto|stop|cancelar)\s*[.!]*\s*$/i.test(texto);
    if (esBaja) {
      // Solo se anota la baja si el mensaje viene firmado por Twilio.
      if (ok) await supabase.from("campana_bajas").upsert({ phone }, { onConflict: "phone" });
      return xml(RESPUESTA_BAJA);
    }
    return xml(yaContestado ? null : RESPUESTA);
  } catch (e) {
    console.error(e);
    return xml(null);
  }
}
