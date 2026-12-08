import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

/**
 * Contador de visitas de la tienda en línea (/pedir).
 * Guarda una fila por navegador y por día (hora de México). No guarda datos personales:
 * el "visitante" es un identificador al azar que vive en el navegador del cliente.
 */
export async function POST(request: Request) {
  try {
    const ua = (request.headers.get("user-agent") || "").toLowerCase();
    if (!ua || /bot|crawl|spider|preview|vercel|headless|lighthouse|facebookexternalhit|whatsapp/.test(ua)) {
      return NextResponse.json({ ok: true });
    }
    const body = await request.json().catch(() => ({}));
    const visitante = String(body?.v || "").slice(0, 64);
    if (!/^[a-z0-9-]{8,64}$/i.test(visitante)) return NextResponse.json({ ok: true });
    const conSesion = body?.s === true;
    // Etapa del recorrido (opcional): hasta dónde llegó el visitante
    const ETAPAS = ["bolsa", "carrito", "registro", "sesion", "pedido"];
    const etapa = ETAPAS.includes(String(body?.e || "")) ? String(body.e) : "";
    const marca: Record<string, boolean> = etapa ? { [`e_${etapa}`]: true } : {};
    const origen = String(body?.o || "").toLowerCase().replace(/[^a-z0-9_]/g, "").slice(0, 40);
    const dia = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Mexico_City" }).format(new Date());

    const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: previa } = await supabase.from("tienda_visitas").select("id, veces, con_sesion, origen").eq("visitante", visitante).eq("dia", dia).maybeSingle();
    if (previa) {
      await supabase.from("tienda_visitas").update({ veces: Number(previa.veces || 1) + (etapa ? 0 : 1), con_sesion: previa.con_sesion || conSesion, ...marca, ...(origen && !previa.origen ? { origen } : {}), updated_at: new Date().toISOString() }).eq("id", previa.id);
    } else {
      await supabase.from("tienda_visitas").insert({ visitante, dia, con_sesion: conSesion, ...marca, ...(origen ? { origen } : {}) });
    }
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ ok: true });
  }
}
