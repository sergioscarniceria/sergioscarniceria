import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import crypto from "crypto";

/**
 * Campaña de invitación a la tienda en línea por WhatsApp (plantilla de marketing aprobada por Meta).
 * Candados:
 * - Secreto propio guardado en campana_config (tabla con RLS, solo service role). No usa el secreto de admin.
 * - La plantilla es fija: no se puede mandar otro texto.
 * - Solo a celulares que ya existen en customers.
 * - No repite a quien ya se le envió (salvo prueba a un solo número con repetir=true).
 * - Máximo 60 por llamada.
 */

const CAMPANA = "invitacion_tienda_2026";
const CONTENT_SID_INICIAL = "HXe1631a6ba94c736067b027ef5f7d6c7e"; // se puede cambiar en campana_config (content_sid)
const MAX_POR_LLAMADA = 60;

function tel10(raw: unknown): string | null {
  const d = String(raw ?? "").replace(/\D/g, "");
  const t = d.length > 10 ? d.slice(-10) : d;
  return t.length === 10 ? t : null;
}

function primerNombre(nombre: string): string {
  const p = (nombre || "").trim().split(/\s+/)[0] || "";
  if (!p) return "";
  return p.charAt(0).toUpperCase() + p.slice(1).toLowerCase();
}

function igual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const { data: cfg } = await supabase.from("campana_config").select("value").eq("key", "secreto_envio").maybeSingle();
    const secreto = String(body?.secret || "");
    if (!cfg?.value || !secreto || !igual(secreto, cfg.value)) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }

    const sid = process.env.TWILIO_ACCOUNT_SID;
    const token = process.env.TWILIO_AUTH_TOKEN;
    const from = process.env.TWILIO_WHATSAPP_FROM;
    if (!sid || !token || !from) return NextResponse.json({ error: "Twilio no está configurado" }, { status: 500 });
    const auth = "Basic " + Buffer.from(`${sid}:${token}`).toString("base64");

    const { data: cfgSid } = await supabase.from("campana_config").select("value").eq("key", "content_sid").maybeSingle();
    const CONTENT_SID = cfgSid?.value || CONTENT_SID_INICIAL;
    // Mayoreo recibe otro texto (sin regalo de pastor). Si aún no hay plantilla aprobada, no se les envía.
    const { data: cfgMay } = await supabase.from("campana_config").select("value").eq("key", "content_sid_mayoreo").maybeSingle();
    const CONTENT_SID_MAYOREO: string | null = cfgMay?.value || null;
    // Campaña de saldo a favor: otro texto (el mismo para todos) y su propio registro de envíos,
    // para que haber recibido la invitación a la tienda no bloquee este aviso.
    const esSaldo = body?.campana === "saldo";
    // Felicitación de Navidad: mismo texto para todos y su propio registro de envíos.
    const esNavidad = body?.campana === "navidad";
    const campanaEnvio = esSaldo ? "saldo_recarga_v1" : esNavidad ? "feliz_navidad_2026" : CAMPANA;
    let CONTENT_SID_NAVIDAD: string | null = null;
    if (esNavidad) {
      const { data: cfgNav } = await supabase.from("campana_config").select("value").eq("key", "content_sid_navidad").maybeSingle();
      CONTENT_SID_NAVIDAD = cfgNav?.value || null;
      if (!CONTENT_SID_NAVIDAD) return NextResponse.json({ error: "Falta la plantilla de Navidad (content_sid_navidad)" }, { status: 400 });
    }
    let CONTENT_SID_SALDO: string | null = null;
    if (esSaldo) {
      const { data: cfgSaldo } = await supabase.from("campana_config").select("value").eq("key", "content_sid_saldo").maybeSingle();
      CONTENT_SID_SALDO = cfgSaldo?.value || null;
      if (!CONTENT_SID_SALDO) return NextResponse.json({ error: "Falta la plantilla de saldo (content_sid_saldo)" }, { status: 400 });
    }

    // Registrar un texto nuevo y mandarlo a revisión de Meta (no envía nada a clientes).
    if (body?.accion === "plantilla_crear") {
      const nombreP = String(body?.nombre || "").trim();
      const texto = String(body?.texto || "").trim();
      if (!/^[a-z0-9_]{3,60}$/.test(nombreP) || texto.length < 20) return NextResponse.json({ error: "Faltan nombre o texto" }, { status: 400 });
      const r1 = await fetch("https://content.twilio.com/v1/Content", {
        method: "POST",
        headers: { Authorization: auth, "Content-Type": "application/json" },
        body: JSON.stringify({ friendly_name: nombreP, language: "es_MX", variables: body?.variables && typeof body.variables === "object" ? body.variables : { "1": "Fernanda" }, types: { "twilio/text": { body: texto } } }),
      });
      const j1 = await r1.json();
      if (!r1.ok || !j1.sid) return NextResponse.json({ error: "Twilio no creó la plantilla", detalle: j1 }, { status: 502 });
      const r2 = await fetch(`https://content.twilio.com/v1/Content/${j1.sid}/ApprovalRequests/whatsapp`, {
        method: "POST",
        headers: { Authorization: auth, "Content-Type": "application/json" },
        body: JSON.stringify({ name: nombreP, category: body?.categoria === "UTILITY" ? "UTILITY" : "MARKETING" }),
      });
      const j2 = await r2.json();
      return NextResponse.json({ success: r2.ok, content_sid: j1.sid, revision: j2 });
    }

    // Conectar las respuestas automáticas: a dónde manda Twilio lo que escriben los clientes.
    if (body?.accion === "webhook_ver" || body?.accion === "webhook_configurar") {
      const r = await fetch("https://messaging.twilio.com/v2/Channels/Senders?Channel=whatsapp", { headers: { Authorization: auth } });
      const j = await r.json();
      const senders: { sid: string; sender_id?: string; webhook?: unknown }[] = j?.senders || [];
      const mio = senders.find((x) => String(x.sender_id || "").replace(/\D/g, "").endsWith(String(from).replace(/\D/g, "")));
      if (body.accion === "webhook_ver" || !mio) return NextResponse.json({ success: r.ok, encontrado: Boolean(mio), sender: mio || null, total: senders.length, detalle: mio ? undefined : j });
      const r2 = await fetch(`https://messaging.twilio.com/v2/Channels/Senders/${mio.sid}`, {
        method: "POST",
        headers: { Authorization: auth, "Content-Type": "application/json" },
        body: JSON.stringify({ webhook: { callback_url: "https://sergioscarniceria.com/api/twilio/whatsapp-entrante", callback_method: "POST" } }),
      });
      const j2 = await r2.json();
      return NextResponse.json({ success: r2.ok, antes: mio.webhook ?? null, despues: j2?.webhook ?? j2 });
    }

    // Ver si Meta ya aprobó una plantilla.
    // Ver todos los textos registrados y cómo va su revisión (no envía nada).
    if (body?.accion === "plantillas_listar") {
      const r = await fetch("https://content.twilio.com/v1/ContentAndApprovals?PageSize=50", { headers: { Authorization: auth } });
      const j = await r.json();
      const lista = (j?.contents || []).map((c: { sid: string; friendly_name: string; date_created: string; approval_requests?: { status?: string; rejection_reason?: string } }) => ({
        sid: c.sid, nombre: c.friendly_name, creada: c.date_created, estado: c.approval_requests?.status || null, rechazo: c.approval_requests?.rejection_reason || null,
      }));
      return NextResponse.json({ success: r.ok, plantillas: lista });
    }

    if (body?.accion === "plantilla_estado") {
      const cs = String(body?.content_sid || CONTENT_SID);
      if (!/^HX[0-9a-f]{32}$/.test(cs)) return NextResponse.json({ error: "content_sid inválido" }, { status: 400 });
      const r = await fetch(`https://content.twilio.com/v1/Content/${cs}/ApprovalRequests`, { headers: { Authorization: auth } });
      const j = await r.json();
      return NextResponse.json({ success: r.ok, content_sid: cs, en_uso: CONTENT_SID, whatsapp: j?.whatsapp || j });
    }

    // Consultar cómo van los envíos (entregado, leído, fallido) y actualizar el registro.
    if (body?.accion === "estado") {
      const { data: filas } = await supabase.from("campana_whatsapp_envios").select("id, phone, nombre, twilio_sid, status, error").eq("campana", campanaEnvio).order("created_at", { ascending: true });
      const out = [];
      for (const f of filas || []) {
        let status = f.status;
        let error = f.error;
        if (f.twilio_sid) {
          try {
            const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages/${f.twilio_sid}.json`, { headers: { Authorization: auth } });
            const j = await r.json();
            if (r.ok) {
              status = j.status;
              error = j.error_code ? `${j.error_code}: ${j.error_message || ""}` : null;
              await supabase.from("campana_whatsapp_envios").update({ status, error, updated_at: new Date().toISOString() }).eq("id", f.id);
            }
          } catch {
            /* se queda el último estado conocido */
          }
        }
        out.push({ phone: f.phone, nombre: f.nombre, status, error });
      }
      return NextResponse.json({ success: true, envios: out });
    }

    const lista: unknown[] = Array.isArray(body?.phones) ? body.phones : [];
    const phones = Array.from(new Set(lista.map(tel10).filter((x): x is string => Boolean(x))));
    if (phones.length === 0) return NextResponse.json({ error: "Faltan celulares" }, { status: 400 });
    if (phones.length > MAX_POR_LLAMADA) return NextResponse.json({ error: `Máximo ${MAX_POR_LLAMADA} por llamada` }, { status: 400 });
    const repetir = body?.repetir === true && phones.length === 1;
    const nombres: Record<string, string> = body?.nombres && typeof body.nombres === "object" ? body.nombres : {};

    const resultados = [];
    for (const phone of phones) {
      const { data: clientes } = await supabase.from("customers").select("id, name, customer_type").eq("phone", phone).order("customer_type", { ascending: true }).limit(5);
      // Si el celular está en varios clientes y alguno es de mayoreo, se trata como mayoreo.
      const cliente = (clientes || []).find((c) => c.customer_type === "mayoreo") || clientes?.[0];
      if (!cliente) {
        resultados.push({ phone, ok: false, motivo: "No es cliente registrado" });
        continue;
      }
      const esMayoreo = cliente.customer_type === "mayoreo";
      const sidPlantilla = esNavidad ? CONTENT_SID_NAVIDAD : esSaldo ? CONTENT_SID_SALDO : esMayoreo ? CONTENT_SID_MAYOREO : CONTENT_SID;
      if (!sidPlantilla) {
        resultados.push({ phone, ok: false, motivo: "Cliente de mayoreo: su mensaje aún no está aprobado" });
        continue;
      }
      const { data: previo } = await supabase.from("campana_whatsapp_envios").select("id").eq("campana", campanaEnvio).eq("phone", phone).maybeSingle();
      if (previo && !repetir) {
        resultados.push({ phone, ok: false, motivo: "Ya se le había enviado" });
        continue;
      }
      const { data: baja } = await supabase.from("campana_bajas").select("phone").eq("phone", phone).maybeSingle();
      if (baja) {
        resultados.push({ phone, ok: false, motivo: "Pidió no recibir avisos (BAJA)" });
        continue;
      }
      const nombre = (nombres[phone] || primerNombre(cliente.name || "") || "vecino").slice(0, 40);

      const params = new URLSearchParams();
      params.set("From", `whatsapp:${from}`);
      params.set("To", `whatsapp:+52${phone}`);
      params.set("ContentSid", sidPlantilla);
      params.set("ContentVariables", JSON.stringify({ "1": nombre }));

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
        if (r.ok) {
          twilioSid = j.sid;
          status = j.status || "queued";
        } else {
          error = `${j.code || r.status}: ${j.message || "Twilio rechazó el envío"}`;
        }
      } catch (e) {
        error = e instanceof Error ? e.message : "Error de conexión con Twilio";
      }

      const fila = { campana: campanaEnvio, phone, customer_id: cliente.id, nombre, twilio_sid: twilioSid, status, error, updated_at: new Date().toISOString() };
      await supabase.from("campana_whatsapp_envios").upsert(fila, { onConflict: "campana,phone" });
      resultados.push({ phone, nombre, tipo: esMayoreo ? "mayoreo" : "menudeo", ok: Boolean(twilioSid), status, error });
    }

    return NextResponse.json({ success: true, resultados });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Error interno" }, { status: 500 });
  }
}
