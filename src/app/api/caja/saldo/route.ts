import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { identificarPorPin } from "@/lib/auth-server";
import { checkRateLimit, getClientIP } from "@/lib/rate-limit";

/**
 * POST /api/caja/saldo — operaciones de saldo a favor desde Caja.
 * Solo empleados: se valida la sesión real del empleado (la que abre su clave).
 *
 *  { access_token, accion: "consulta", customer_id }
 *  { access_token, accion: "recarga", customer_id, monto, metodo, caja }
 *  { access_token, accion: "solicitar", customer_id, order_id, monto, caja }   → pide al cliente autorizar con su PIN
 *  { access_token, accion: "estado", solicitud_id }
 *  { access_token, accion: "cobrada", solicitud_id }                            → el cobro del ticket sí se completó
 *  { access_token, accion: "revertir", solicitud_id }                           → el cobro no se completó: regresa el saldo
 *  { access_token, accion: "canje_solicitar", customer_id, order_id, puntos, regalo, caja } → pide autorizar un canje de puntos
 *  { access_token, accion: "canje_estado" | "canje_cancelar", solicitud_id }
 *  { access_token, accion: "autorizar_admin", tipo: "saldo" | "canje", solicitud_id, clave } → lo autoriza el administrador con su clave
 */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const accessToken = String(body?.access_token || "");
    if (!accessToken) return NextResponse.json({ error: "Vuelve a entrar con tu clave para usar saldo." }, { status: 401 });

    const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: userData, error: userErr } = await sb.auth.getUser(accessToken);
    const meta = (userData?.user?.app_metadata || {}) as { es_empleado?: boolean; app_name?: string; app_role?: string };
    if (userErr || !userData?.user?.id || meta.es_empleado !== true) {
      return NextResponse.json({ error: "Vuelve a entrar con tu clave para usar saldo." }, { status: 401 });
    }
    const cajera = String(meta.app_name || meta.app_role || "caja");
    const accion = String(body?.accion || "");
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    const { data: cfg } = await sb.from("saldo_config").select("activo, bono_pct, bono_minimo, clientes_prueba").eq("id", 1).maybeSingle();
    const habilitado = (customerId: string) => Boolean(cfg?.activo) || ((cfg?.clientes_prueba as string[]) || []).includes(customerId);
    const saldoDe = async (customerId: string) => {
      const { data } = await sb.rpc("saldo_de_cliente", { p_customer_id: customerId });
      return Number(data || 0);
    };

    if (accion === "consulta" || accion === "recarga" || accion === "solicitar") {
      const customerId = String(body?.customer_id || "");
      if (!uuid.test(customerId)) return NextResponse.json({ error: "Cliente inválido" }, { status: 400 });
      const { data: cli } = await sb.from("customers").select("id, name, customer_type, discount_percent").eq("id", customerId).maybeSingle();
      if (!cli) return NextResponse.json({ error: "Cliente no encontrado" }, { status: 404 });
      if (!habilitado(customerId)) return NextResponse.json({ error: "El saldo a favor todavía no está activo para este cliente." }, { status: 403 });

      if (accion === "consulta") {
        const { data: pinRow } = await sb.from("saldo_pines").select("customer_id").eq("customer_id", customerId).maybeSingle();
        // El regalo por recarga aplica a cualquier cliente (mayoreo incluido) que no deba crédito
        const { data: adeudo } = await sb.rpc("saldo_adeudo_cxc", { p_customer_id: customerId });
        const debe = Number(adeudo || 0);
        const conBono = debe <= 0;
        return NextResponse.json({
          success: true, nombre: cli.name, saldo: await saldoDe(customerId), tiene_pin: Boolean(pinRow),
          bono_pct: conBono ? Number(cfg?.bono_pct || 0) : 0, bono_minimo: Number(cfg?.bono_minimo || 0), debe,
        });
      }

      const monto = Math.round(Number(body?.monto) * 100) / 100;
      const caja = Number(body?.caja) === 2 ? 2 : 1;
      if (!monto || monto <= 0) return NextResponse.json({ error: "Monto inválido" }, { status: 400 });

      if (accion === "recarga") {
        const metodo = String(body?.metodo || "");
        const { data, error } = await sb.rpc("saldo_recargar", { p_customer_id: customerId, p_monto: monto, p_metodo: metodo, p_caja: caja, p_cajera: cajera });
        if (error) return NextResponse.json({ error: error.message || "No se pudo registrar la recarga" }, { status: 400 });
        const r = Array.isArray(data) ? data[0] : data;
        return NextResponse.json({ success: true, nombre: cli.name, saldo: Number(r?.saldo || 0), bono: Number(r?.bono || 0) });
      }

      // solicitar: el cliente autoriza en su celular con su PIN
      const orderId = String(body?.order_id || "");
      if (!uuid.test(orderId)) return NextResponse.json({ error: "Ticket inválido" }, { status: 400 });
      const saldo = await saldoDe(customerId);
      if (saldo < monto) return NextResponse.json({ error: `Saldo insuficiente: tiene $${saldo.toFixed(2)} y el ticket es de $${monto.toFixed(2)}.`, saldo }, { status: 400 });
      // Una sola solicitud viva por cliente
      await sb.from("saldo_solicitudes").update({ estado: "cancelada", resuelta_at: new Date().toISOString() }).eq("customer_id", customerId).eq("estado", "pendiente");
      const { data: sol, error } = await sb.from("saldo_solicitudes")
        .insert({ customer_id: customerId, order_id: orderId, monto, caja, cajera })
        .select("id, expires_at").single();
      if (error || !sol) return NextResponse.json({ error: "No se pudo pedir la autorización" }, { status: 500 });
      return NextResponse.json({ success: true, solicitud_id: sol.id, expires_at: sol.expires_at, nombre: cli.name, saldo });
    }

    // ── Canje de puntos: lo autoriza el cliente con su NIP o el administrador con su clave ──
    if (accion === "canje_solicitar") {
      const customerId = String(body?.customer_id || "");
      const orderId = String(body?.order_id || "");
      const puntos = Math.floor(Number(body?.puntos) || 0);
      if (!uuid.test(customerId) || !uuid.test(orderId) || puntos <= 0) return NextResponse.json({ error: "Datos del canje inválidos" }, { status: 400 });
      const [{ data: cli }, { data: cuenta }, { data: pinRow }, { data: perfil }] = await Promise.all([
        sb.from("customers").select("id, name").eq("id", customerId).maybeSingle(),
        sb.from("loyalty_accounts").select("points_balance").eq("customer_id", customerId).maybeSingle(),
        sb.from("saldo_pines").select("customer_id").eq("customer_id", customerId).maybeSingle(),
        sb.from("customer_profiles").select("id").eq("customer_id", customerId).limit(1),
      ]);
      if (!cli) return NextResponse.json({ error: "Cliente no encontrado" }, { status: 404 });
      const tiene = Number(cuenta?.points_balance || 0);
      if (tiene < puntos) return NextResponse.json({ error: `No le alcanzan los puntos: tiene ${tiene}.` }, { status: 400 });
      await sb.from("canje_solicitudes").update({ estado: "cancelada", resuelta_at: new Date().toISOString() }).eq("customer_id", customerId).eq("estado", "pendiente");
      const { data: sol, error } = await sb.from("canje_solicitudes")
        .insert({ customer_id: customerId, order_id: orderId, puntos, regalo: String(body?.regalo || "").slice(0, 80) || null, caja: Number(body?.caja) === 2 ? 2 : 1, cajera })
        .select("id, expires_at").single();
      if (error || !sol) return NextResponse.json({ error: "No se pudo pedir la autorización" }, { status: 500 });
      return NextResponse.json({ success: true, solicitud_id: sol.id, expires_at: sol.expires_at, nombre: cli.name, tiene_cuenta: (perfil || []).length > 0, tiene_pin: Boolean(pinRow) });
    }

    if (accion === "canje_estado" || accion === "canje_cancelar") {
      const id = String(body?.solicitud_id || "");
      if (!uuid.test(id)) return NextResponse.json({ error: "Solicitud inválida" }, { status: 400 });
      if (accion === "canje_cancelar") {
        await sb.from("canje_solicitudes").update({ estado: "cancelada", resuelta_at: new Date().toISOString() }).eq("id", id).eq("estado", "pendiente");
        return NextResponse.json({ success: true, estado: "cancelada" });
      }
      const { data: sol } = await sb.from("canje_solicitudes").select("estado, expires_at").eq("id", id).maybeSingle();
      if (!sol) return NextResponse.json({ error: "Solicitud no encontrada" }, { status: 404 });
      let estado = sol.estado as string;
      if (estado === "pendiente" && new Date(sol.expires_at as string).getTime() < Date.now()) {
        await sb.from("canje_solicitudes").update({ estado: "expirada", resuelta_at: new Date().toISOString() }).eq("id", id).eq("estado", "pendiente");
        estado = "expirada";
      }
      return NextResponse.json({ success: true, estado });
    }

    if (accion === "autorizar_admin") {
      const id = String(body?.solicitud_id || "");
      const clave = String(body?.clave || "").trim();
      const tipo = body?.tipo === "canje" ? "canje" : "saldo";
      if (!uuid.test(id)) return NextResponse.json({ error: "Solicitud inválida" }, { status: 400 });
      if (!/^\d{4}$/.test(clave)) return NextResponse.json({ error: "Escribe la clave de administrador (4 números)." }, { status: 400 });
      const rl = checkRateLimit(`autorizar-admin:${getClientIP(request)}`, { limit: 5, windowSeconds: 60 });
      if (!rl.allowed) return NextResponse.json({ error: `Demasiados intentos. Espera ${rl.retryAfterSeconds} segundos.` }, { status: 429 });
      const quien = await identificarPorPin(clave);
      if (!quien || quien.role !== "admin") return NextResponse.json({ error: "Clave de administrador incorrecta." }, { status: 401 });
      const firma = `admin${quien.name ? ":" + quien.name : ""} (caja: ${cajera})`;

      if (tipo === "canje") {
        const { data: hecho } = await sb.from("canje_solicitudes")
          .update({ estado: "autorizada", resuelta_at: new Date().toISOString(), autorizo: firma })
          .eq("id", id).eq("estado", "pendiente").gt("expires_at", new Date().toISOString()).select("id");
        if (!hecho || hecho.length === 0) return NextResponse.json({ error: "Esta solicitud ya no está vigente. Vuelve a pedir el descuento de puntos." }, { status: 400 });
        return NextResponse.json({ success: true, estado: "autorizada" });
      }

      const { data: sol } = await sb.from("saldo_solicitudes").select("customer_id").eq("id", id).maybeSingle();
      if (!sol?.customer_id) return NextResponse.json({ error: "Solicitud no encontrada" }, { status: 404 });
      const { data, error } = await sb.rpc("saldo_autorizar", { p_solicitud: id, p_customer_id: sol.customer_id });
      if (error) return NextResponse.json({ error: /insuficiente/i.test(error.message) ? "Al cliente no le alcanza el saldo." : "No se pudo autorizar. Intenta de nuevo." }, { status: 400 });
      const r = Array.isArray(data) ? data[0] : data;
      if (r?.estado !== "autorizada") return NextResponse.json({ error: "Esta solicitud ya no está vigente. Vuelve a pedirla." }, { status: 400 });
      await sb.from("saldo_solicitudes").update({ autorizo: firma }).eq("id", id);
      return NextResponse.json({ success: true, estado: "autorizada" });
    }

    if (accion === "estado" || accion === "cobrada" || accion === "revertir") {
      const id = String(body?.solicitud_id || "");
      if (!uuid.test(id)) return NextResponse.json({ error: "Solicitud inválida" }, { status: 400 });

      if (accion === "revertir") {
        const { data, error } = await sb.rpc("saldo_revertir", { p_solicitud: id });
        if (error) return NextResponse.json({ error: "No se pudo regresar el saldo" }, { status: 500 });
        return NextResponse.json({ success: true, estado: data });
      }
      if (accion === "cobrada") {
        const { data, error } = await sb.rpc("saldo_confirmar_cobro", { p_solicitud: id });
        if (error) return NextResponse.json({ error: "No se pudo confirmar el cobro" }, { status: 500 });
        return NextResponse.json({ success: true, estado: data });
      }
      const { data: sol } = await sb.from("saldo_solicitudes").select("id, estado, expires_at").eq("id", id).maybeSingle();
      if (!sol) return NextResponse.json({ error: "Solicitud no encontrada" }, { status: 404 });
      let estado = sol.estado as string;
      if (estado === "pendiente" && new Date(sol.expires_at as string).getTime() < Date.now()) {
        await sb.from("saldo_solicitudes").update({ estado: "expirada", resuelta_at: new Date().toISOString() }).eq("id", id).eq("estado", "pendiente");
        estado = "expirada";
      }
      return NextResponse.json({ success: true, estado });
    }

    return NextResponse.json({ error: "Acción desconocida" }, { status: 400 });
  } catch (e) {
    console.error("caja/saldo:", e);
    return NextResponse.json({ error: "Error interno" }, { status: 500 });
  }
}
