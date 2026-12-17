import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { DIAS_VENCIDO, montoTexto, primerNombre, textoCobranza, textoEstadoCuenta } from "@/lib/cobranzaTexto";

/**
 * POST /api/admin/cobranza-whatsapp — recordatorios de adeudo de crédito por WhatsApp.
 * Solo el administrador. Solo LEE las cuentas por cobrar; nunca las modifica.
 *
 *  { access_token, accion: "listar" }                    → clientes que deben, cuánto y desde cuándo
 *  { access_token, accion: "uno", customer_id }          → adeudo y texto de un cliente (para el WhatsApp de la carnicería)
 *  { access_token, accion: "enviar", customer_ids: [] }  → manda por Twilio a los elegidos (una vez por día por cliente)
 */
const tel10 = (raw: unknown) => {
  const d = String(raw ?? "").replace(/\D/g, "");
  const t = d.length > 10 ? d.slice(-10) : d;
  return t.length === 10 ? t : "";
};
const hoyMX = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Mexico_City" }).format(new Date());

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: userData, error: userErr } = await sb.auth.getUser(String(body?.access_token || ""));
    const meta = (userData?.user?.app_metadata || {}) as { es_empleado?: boolean; app_name?: string; app_role?: string };
    if (userErr || !userData?.user?.id || meta.es_empleado !== true || meta.app_role !== "admin") {
      return NextResponse.json({ error: "Solo el administrador puede ver y mandar la cobranza. Entra con tu clave de admin." }, { status: 401 });
    }
    const accion = String(body?.accion || "listar");

    // Adeudos abiertos, agrupados por cliente
    const { data: notas, error: errNotas } = await sb.from("cxc_notes")
      .select("customer_id, balance_due, note_date").eq("status", "abierta").gt("balance_due", 0).limit(5000);
    if (errNotas) return NextResponse.json({ error: "No se pudieron leer las cuentas por cobrar." }, { status: 500 });
    const hoy = new Date(hoyMX() + "T12:00:00Z").getTime();
    const porCliente = new Map<string, { debe: number; desde: string; notas: number; detalle: { fecha: string; saldo: number }[] }>();
    for (const n of notas || []) {
      const id = n.customer_id as string | null;
      if (!id) continue;
      const a = porCliente.get(id) || { debe: 0, desde: String(n.note_date), notas: 0, detalle: [] };
      a.detalle.push({ fecha: String(n.note_date), saldo: Number(n.balance_due || 0) });
      a.debe += Number(n.balance_due || 0);
      a.notas += 1;
      if (String(n.note_date) < a.desde) a.desde = String(n.note_date);
      porCliente.set(id, a);
    }
    const ids = Array.from(porCliente.keys());
    const { data: clientes } = ids.length
      ? await sb.from("customers").select("id, name, phone").in("id", ids)
      : { data: [] as { id: string; name: string; phone: string | null }[] };
    const { data: bajas } = await sb.from("campana_bajas").select("phone");
    const deBaja = new Set((bajas || []).map((b) => String(b.phone)));
    const { data: envios } = await sb.from("campana_whatsapp_envios").select("phone, campana, status, created_at").like("campana", "cobranza_%").order("created_at", { ascending: false }).limit(2000);
    const ultimo = new Map<string, { fecha: string; status: string }>();
    for (const e of envios || []) if (!ultimo.has(String(e.phone))) ultimo.set(String(e.phone), { fecha: String(e.campana).replace("cobranza_", ""), status: String(e.status || "") });

    const lista = (clientes || []).map((c) => {
      const a = porCliente.get(c.id)!;
      const dias = Math.max(0, Math.round((hoy - new Date(a.desde + "T12:00:00Z").getTime()) / 86400000));
      const tel = tel10(c.phone);
      const debe = Math.round(a.debe * 100) / 100;
      return {
        id: c.id, nombre: String(c.name || "").trim(), telefono: tel, debe, notas: a.notas, desde: a.desde, dias,
        vencido: dias > DIAS_VENCIDO, baja: tel ? deBaja.has(tel) : false,
        ultimo_aviso: tel ? ultimo.get(tel) || null : null,
        texto: textoCobranza(String(c.name || ""), debe, dias),
        texto_estado: textoEstadoCuenta(String(c.name || ""), a.detalle),
      };
    }).sort((x, y) => y.debe - x.debe);

    const { data: cfg } = await sb.from("campana_config").select("key, value").in("key", ["content_sid_cobranza", "content_sid_cobranza_vencido"]);
    const sidNormal = cfg?.find((x) => x.key === "content_sid_cobranza")?.value || null;
    const sidVencido = cfg?.find((x) => x.key === "content_sid_cobranza_vencido")?.value || null;

    if (accion === "uno") {
      const c = lista.find((x) => x.id === String(body?.customer_id || ""));
      if (!c) return NextResponse.json({ success: true, debe: 0 });
      return NextResponse.json({ success: true, debe: c.debe, dias: c.dias, vencido: c.vencido, texto: c.texto, texto_estado: c.texto_estado });
    }

    if (accion !== "enviar") {
      return NextResponse.json({ success: true, clientes: lista, total: Math.round(lista.reduce((s, c) => s + c.debe, 0) * 100) / 100, twilio_listo: Boolean(sidNormal && sidVencido), hoy: hoyMX() });
    }

    // ── Enviar por Twilio a los elegidos ──
    if (!sidNormal || !sidVencido) return NextResponse.json({ error: "Los mensajes de cobranza todavía no están aprobados por WhatsApp. Mientras, usa el botón del WhatsApp de la carnicería." }, { status: 400 });
    const sid = process.env.TWILIO_ACCOUNT_SID;
    const token = process.env.TWILIO_AUTH_TOKEN;
    const from = process.env.TWILIO_WHATSAPP_FROM;
    if (!sid || !token || !from) return NextResponse.json({ error: "Twilio no está configurado" }, { status: 500 });
    const auth = "Basic " + Buffer.from(`${sid}:${token}`).toString("base64");
    const elegidos: string[] = Array.isArray(body?.customer_ids) ? body.customer_ids.map(String) : [];
    if (elegidos.length === 0) return NextResponse.json({ error: "No elegiste a nadie." }, { status: 400 });
    if (elegidos.length > 80) return NextResponse.json({ error: "Máximo 80 por envío." }, { status: 400 });
    const campana = `cobranza_${hoyMX()}`;
    const resultados: { nombre: string; ok: boolean; motivo?: string }[] = [];
    const yaTel = new Set<string>();

    for (const id of elegidos) {
      const c = lista.find((x) => x.id === id);
      if (!c) { resultados.push({ nombre: id, ok: false, motivo: "Ya no tiene adeudo" }); continue; }
      if (!c.telefono) { resultados.push({ nombre: c.nombre, ok: false, motivo: "Sin celular" }); continue; }
      if (c.baja) { resultados.push({ nombre: c.nombre, ok: false, motivo: "Pidió no recibir avisos (BAJA)" }); continue; }
      if (yaTel.has(c.telefono)) { resultados.push({ nombre: c.nombre, ok: false, motivo: "Mismo celular que otro cliente de este envío" }); continue; }
      const { data: previo } = await sb.from("campana_whatsapp_envios").select("id").eq("campana", campana).eq("phone", c.telefono).maybeSingle();
      if (previo) { resultados.push({ nombre: c.nombre, ok: false, motivo: "Ya se le mandó hoy" }); continue; }
      yaTel.add(c.telefono);

      const params = new URLSearchParams();
      params.set("From", `whatsapp:${from}`);
      params.set("To", `whatsapp:+52${c.telefono}`);
      params.set("ContentSid", c.vencido ? sidVencido : sidNormal);
      params.set("ContentVariables", JSON.stringify({ "1": primerNombre(c.nombre) || "buen día", "2": montoTexto(c.debe) }));
      let twilioSid: string | null = null;
      let status = "error";
      let error: string | null = null;
      try {
        const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
          method: "POST",
          headers: { Authorization: auth, "Content-Type": "application/x-www-form-urlencoded" },
          body: params.toString(),
        });
        const j = await r.json();
        if (r.ok) { twilioSid = j.sid; status = j.status || "queued"; }
        else error = `${j.code || r.status}: ${j.message || "Twilio rechazó el envío"}`;
      } catch (e) {
        error = e instanceof Error ? e.message : "Error de conexión con Twilio";
      }
      await sb.from("campana_whatsapp_envios").upsert(
        { campana, phone: c.telefono, customer_id: c.id, nombre: primerNombre(c.nombre), twilio_sid: twilioSid, status, error, updated_at: new Date().toISOString() },
        { onConflict: "campana,phone" }
      );
      resultados.push({ nombre: c.nombre, ok: Boolean(twilioSid), motivo: error || undefined });
    }
    return NextResponse.json({ success: true, resultados, enviados: resultados.filter((r) => r.ok).length });
  } catch (e) {
    console.error("cobranza-whatsapp:", e);
    return NextResponse.json({ error: "Error interno" }, { status: 500 });
  }
}
