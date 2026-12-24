import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

/**
 * POST /api/admin/difusion — lista de difusión por el WhatsApp de la carnicería (uno por uno, sin costo).
 * Solo el administrador. Aquí no se manda nada: solo se guarda el texto y a quién ya se le mandó.
 *
 *  { access_token, accion: "listar", mensaje_id? }            → mensajes, clientes con celular y a quién ya se le mandó
 *  { access_token, accion: "guardar", id?, titulo, texto }    → crea o corrige un mensaje
 *  { access_token, accion: "marcar", mensaje_id, customer_id, phone }   → queda como enviado
 *  { access_token, accion: "desmarcar", mensaje_id, customer_id }       → se quita la marca
 */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: userData, error: userErr } = await sb.auth.getUser(String(body?.access_token || ""));
    const meta = (userData?.user?.app_metadata || {}) as { es_empleado?: boolean; app_name?: string; app_role?: string };
    if (userErr || !userData?.user?.id || meta.es_empleado !== true || meta.app_role !== "admin") {
      return NextResponse.json({ error: "Solo el administrador puede usar la lista de difusión. Entra con tu clave de admin." }, { status: 401 });
    }
    const quien = String(meta.app_name || "admin");
    const accion = String(body?.accion || "listar");

    if (accion === "guardar") {
      const titulo = String(body?.titulo || "").trim().slice(0, 80);
      const texto = String(body?.texto || "").trim().slice(0, 3000);
      if (titulo.length < 3 || texto.length < 10) return NextResponse.json({ error: "Ponle un título y el texto del mensaje." }, { status: 400 });
      if (body?.id) {
        const { error } = await sb.from("difusion_mensajes").update({ titulo, texto, updated_at: new Date().toISOString() }).eq("id", String(body.id));
        if (error) return NextResponse.json({ error: "No se pudo guardar el mensaje." }, { status: 500 });
        return NextResponse.json({ success: true, id: String(body.id) });
      }
      const { data, error } = await sb.from("difusion_mensajes").insert({ titulo, texto, creado_por: quien }).select("id").single();
      if (error || !data) return NextResponse.json({ error: "No se pudo guardar el mensaje." }, { status: 500 });
      return NextResponse.json({ success: true, id: data.id });
    }

    if (accion === "marcar" || accion === "desmarcar") {
      const mensaje_id = String(body?.mensaje_id || "");
      const customer_id = String(body?.customer_id || "");
      if (!mensaje_id || !customer_id) return NextResponse.json({ error: "Faltan datos." }, { status: 400 });
      if (accion === "marcar") {
        const { error } = await sb.from("difusion_envios").upsert(
          { mensaje_id, customer_id, phone: String(body?.phone || "").replace(/\D/g, "").slice(-10) || null, enviado_por: quien },
          { onConflict: "mensaje_id,customer_id", ignoreDuplicates: true }
        );
        if (error) return NextResponse.json({ error: "No se pudo marcar como enviado." }, { status: 500 });
      } else {
        const { error } = await sb.from("difusion_envios").delete().eq("mensaje_id", mensaje_id).eq("customer_id", customer_id);
        if (error) return NextResponse.json({ error: "No se pudo quitar la marca." }, { status: 500 });
      }
      return NextResponse.json({ success: true });
    }

    // listar
    const { data: mensajes, error: errM } = await sb.from("difusion_mensajes").select("id, titulo, texto, created_at").order("created_at", { ascending: false }).limit(50);
    if (errM) return NextResponse.json({ error: "No se pudieron leer los mensajes." }, { status: 500 });
    const mensaje_id = String(body?.mensaje_id || mensajes?.[0]?.id || "");
    const { data: clientes, error: errC } = await sb.rpc("difusion_clientes");
    if (errC) return NextResponse.json({ error: "No se pudieron leer los clientes." }, { status: 500 });
    // Paginado: una lista de difusión puede pasar de mil clientes
    const enviados: { customer_id: string; created_at: string }[] = [];
    if (mensaje_id) {
      for (let desde = 0; ; desde += 1000) {
        const { data: tanda, error: errE } = await sb.from("difusion_envios").select("customer_id, created_at").eq("mensaje_id", mensaje_id).order("created_at", { ascending: true }).range(desde, desde + 999);
        if (errE) return NextResponse.json({ error: "No se pudo leer a quién ya se le mandó." }, { status: 500 });
        enviados.push(...((tanda || []) as { customer_id: string; created_at: string }[]));
        if (!tanda || tanda.length < 1000) break;
      }
    }
    return NextResponse.json({ success: true, mensajes: mensajes || [], mensaje_id, clientes: clientes || [], enviados });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Error en la lista de difusión." }, { status: 500 });
  }
}
