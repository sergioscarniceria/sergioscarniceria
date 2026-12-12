import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { detectarPoblacion, ordenarRuta, ubicar } from "@/lib/rutaEntrega";

/**
 * POST /api/rutas — pedidos fuera de Ezequiel Montes para un día, y clientes que viven en esas
 * poblaciones para avisarles que va a pasar la camioneta. Solo empleados con sesión.
 *
 *  { access_token, accion: "datos", fecha? }
 *  { access_token, accion: "avisar", fecha, poblacion }  → WhatsApp automático (plantilla aprobada) a esa población
 */
const MAX_AVISOS = 60;
const DIAS_SIN_REPETIR = 7;

const hoyMX = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Mexico_City" });
function tel10(raw: unknown): string | null {
  const d = String(raw ?? "").replace(/\D/g, "");
  const t = d.length > 10 ? d.slice(-10) : d;
  return t.length === 10 ? t : null;
}
function primerNombre(n: string) {
  const p = (n || "").trim().split(/\s+/)[0] || "";
  return p ? p.charAt(0).toUpperCase() + p.slice(1).toLowerCase() : "";
}
function cuandoTexto(fecha: string) {
  const hoy = hoyMX();
  const manana = new Date(new Date(`${hoy}T12:00:00`).getTime() + 86400000).toISOString().slice(0, 10);
  if (fecha === hoy) return "Hoy";
  if (fecha === manana) return "Mañana";
  const d = new Date(`${fecha}T12:00:00`).toLocaleDateString("es-MX", { weekday: "long" });
  return `El ${d}`;
}

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: userData, error: userErr } = await sb.auth.getUser(String(body?.access_token || ""));
    const meta = (userData?.user?.app_metadata || {}) as { es_empleado?: boolean; app_name?: string };
    if (userErr || !userData?.user?.id || meta.es_empleado !== true) {
      return NextResponse.json({ error: "Vuelve a entrar con tu clave." }, { status: 401 });
    }
    const fecha = /^\d{4}-\d{2}-\d{2}$/.test(String(body?.fecha || "")) ? String(body.fecha) : hoyMX();

    // Pedidos del día con dirección fuera de Ezequiel Montes
    const { data: ords } = await sb.from("orders")
      .select("id, customer_id, customer_name, delivery_address, delivery_lat, delivery_lng, delivery_status, status, payment_status, delivery_driver, customers ( phone, delivery_lat, delivery_lng )")
      .eq("delivery_date", fecha).neq("status", "cancelado").not("source", "in", "(mostrador,caja_manual)")
      .not("delivery_address", "is", null).range(0, 999);
    const pedidos = (ords || []).map((o0) => {
      // Si el pedido no trae pin, se usa el que el cliente tenga guardado
      const cu = o0.customers as unknown as { delivery_lat?: number | null; delivery_lng?: number | null } | null;
      const o = { ...o0, delivery_lat: o0.delivery_lat ?? cu?.delivery_lat ?? null, delivery_lng: o0.delivery_lng ?? cu?.delivery_lng ?? null };
      const det = detectarPoblacion(o.delivery_address as string);
      const tienePin = o.delivery_lat != null && o.delivery_lng != null;
      const poblacion = tienePin ? ubicar({ id: o.id as string, direccion: "", lat: o.delivery_lat as number, lng: o.delivery_lng as number }).poblacion : det.pob.nombre;
      return { ...o, poblacion, segura: det.segura || tienePin };
    }).filter((o) => o.segura && o.poblacion !== "Ezequiel Montes");
    const orden = ordenarRuta(pedidos.map((p) => ({ id: p.id as string, direccion: (p.delivery_address as string) || "", lat: p.delivery_lat as number | null, lng: p.delivery_lng as number | null })));
    const poblaciones = Array.from(new Set(orden.map((id) => pedidos.find((p) => p.id === id)!.poblacion)));
    const conPedido = new Set(pedidos.map((p) => p.customer_id).filter(Boolean) as string[]);

    // Clientes con dirección en esas poblaciones (para ofrecerles aprovechar la ruta)
    const clientesTodos: { id: string; name: string | null; phone: string | null; address: string | null; delivery_lat: number | null; delivery_lng: number | null }[] = [];
    for (let i = 0; ; i += 1000) {
      const { data } = await sb.from("customers").select("id, name, phone, address, delivery_lat, delivery_lng").range(i, i + 999);
      clientesTodos.push(...((data as typeof clientesTodos) || []));
      if (!data || data.length < 1000) break;
    }
    const desde = new Date(Date.now() - DIAS_SIN_REPETIR * 86400000).toISOString();
    const [{ data: bajas }, { data: avisados }, { data: cfg }] = await Promise.all([
      sb.from("campana_bajas").select("phone"),
      sb.from("campana_whatsapp_envios").select("phone, created_at").like("campana", "ruta_%").gte("created_at", desde).not("status", "in", "(error,failed,undelivered)"),
      sb.from("campana_config").select("value").eq("key", "content_sid_ruta").maybeSingle(),
    ]);
    const setBajas = new Set((bajas || []).map((b) => b.phone as string));
    const setAvisados = new Set((avisados || []).map((a) => a.phone as string));
    const vistos = new Set<string>();
    const clientes = clientesTodos.flatMap((c) => {
      const tel = tel10(c.phone);
      if (!tel || vistos.has(tel)) return [];
      const conPin = c.delivery_lat != null && c.delivery_lng != null;
      const det0 = detectarPoblacion(c.address);
      const det = conPin ? { segura: true, pob: { nombre: ubicar({ id: c.id, direccion: "", lat: c.delivery_lat, lng: c.delivery_lng }).poblacion } } : det0;
      if (!det.segura || !poblaciones.includes(det.pob.nombre)) return [];
      vistos.add(tel);
      return [{ id: c.id, nombre: c.name || "Cliente", telefono: tel, direccion: c.address || "", poblacion: det.pob.nombre,
        tiene_pedido: conPedido.has(c.id), baja: setBajas.has(tel), avisado: setAvisados.has(tel) }];
    }).sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));

    if (body?.accion === "avisar") {
      const poblacion = String(body?.poblacion || "");
      if (!poblaciones.includes(poblacion)) return NextResponse.json({ error: "Ese día no hay ruta a esa población." }, { status: 400 });
      const contentSid = cfg?.value || null;
      if (!contentSid) return NextResponse.json({ error: "El mensaje automático todavía no está aprobado por WhatsApp. Mientras, usa el botón de WhatsApp de cada cliente." }, { status: 400 });
      const sid = process.env.TWILIO_ACCOUNT_SID, token = process.env.TWILIO_AUTH_TOKEN, from = process.env.TWILIO_WHATSAPP_FROM;
      if (!sid || !token || !from) return NextResponse.json({ error: "WhatsApp automático no está configurado." }, { status: 500 });
      const auth = "Basic " + Buffer.from(`${sid}:${token}`).toString("base64");
      const lista = clientes.filter((c) => c.poblacion === poblacion && !c.tiene_pedido && !c.baja && !c.avisado).slice(0, MAX_AVISOS);
      let enviados = 0;
      for (const c of lista) {
        const params = new URLSearchParams();
        params.set("From", `whatsapp:${from}`);
        params.set("To", `whatsapp:+52${c.telefono}`);
        params.set("ContentSid", contentSid);
        params.set("ContentVariables", JSON.stringify({ "1": (primerNombre(c.nombre) || "vecino").slice(0, 40), "2": cuandoTexto(fecha), "3": poblacion }));
        let twilioSid: string | null = null, status = "error", error: string | null = null;
        try {
          const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, { method: "POST", headers: { Authorization: auth, "Content-Type": "application/x-www-form-urlencoded" }, body: params.toString() });
          const j = await r.json();
          if (r.ok) { twilioSid = j.sid; status = j.status || "queued"; enviados++; } else error = `${j.code || r.status}: ${j.message || "rechazado"}`;
        } catch (e) { error = e instanceof Error ? e.message : "Error de conexión"; }
        await sb.from("campana_whatsapp_envios").upsert({ campana: `ruta_${fecha}`, phone: c.telefono, customer_id: c.id, nombre: c.nombre, twilio_sid: twilioSid, status, error, updated_at: new Date().toISOString() }, { onConflict: "campana,phone" });
      }
      return NextResponse.json({ success: true, enviados, intentados: lista.length, por: meta.app_name || "" });
    }

    return NextResponse.json({
      success: true, fecha, cuando: cuandoTexto(fecha), aviso_automatico: Boolean(cfg?.value), dias_sin_repetir: DIAS_SIN_REPETIR,
      pedidos: orden.map((id, i) => {
        const p = pedidos.find((x) => x.id === id)!;
        const cust = p.customers as unknown as { phone?: string | null } | null;
        return { orden: i + 1, id: p.id, cliente: p.customer_name || "Cliente", direccion: p.delivery_address, poblacion: p.poblacion,
          estado: p.delivery_status || "pendiente", preparado: p.status === "terminado", pagado: p.payment_status === "pagado",
          repartidor: p.delivery_driver, telefono: tel10(cust?.phone) };
      }),
      poblaciones, clientes,
    });
  } catch (e) {
    console.error("rutas:", e);
    return NextResponse.json({ error: "Error interno" }, { status: 500 });
  }
}
