import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

/**
 * POST /api/admin/saldo-recargas — recargas de saldo por transferencia que avisan los clientes.
 * Solo el administrador (sesión real de empleado con rol admin).
 *
 *  { access_token, accion: "listar" }
 *  { access_token, accion: "aprobar", id }            → abona el saldo y entra al corte de Caja 1 como transferencia
 *  { access_token, accion: "rechazar", id, motivo }
 *  { access_token, accion: "guardar_datos", texto }   → datos bancarios que ve el cliente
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
      return NextResponse.json({ error: "Solo el administrador puede autorizar recargas. Entra con tu clave de admin." }, { status: 401 });
    }
    const quien = String(meta.app_name || "admin");
    const accion = String(body?.accion || "listar");
    const id = String(body?.id || "");

    if (accion === "guardar_datos") {
      const texto = String(body?.texto || "").trim().slice(0, 1000);
      const { error } = await sb.from("saldo_config").update({ datos_transferencia: texto || null }).eq("id", 1);
      if (error) return NextResponse.json({ error: "No se pudo guardar." }, { status: 500 });
      return NextResponse.json({ success: true });
    }

    if (accion === "aprobar") {
      const { data, error } = await sb.rpc("saldo_aprobar_recarga_linea", { p_id: id, p_quien: quien });
      if (error) return NextResponse.json({ error: /resuelta/i.test(error.message) ? "Esta solicitud ya fue resuelta." : "No se pudo aprobar: " + error.message }, { status: 400 });
      const r = Array.isArray(data) ? data[0] : data;
      return NextResponse.json({ success: true, saldo: Number(r?.saldo || 0), bono: Number(r?.bono || 0) });
    }

    if (accion === "rechazar") {
      const { data, error } = await sb.from("saldo_recargas_linea")
        .update({ estado: "rechazada", motivo_rechazo: String(body?.motivo || "").trim().slice(0, 200) || "No encontramos la transferencia", resuelta_por: quien, resuelta_at: new Date().toISOString() })
        .eq("id", id).eq("estado", "pendiente").eq("via", "transferencia").select("id");
      if (error || !data?.length) return NextResponse.json({ error: "Esta solicitud ya fue resuelta." }, { status: 400 });
      return NextResponse.json({ success: true });
    }

    const [{ data: cfg }, { data: filas }] = await Promise.all([
      sb.from("saldo_config").select("datos_transferencia, activo").eq("id", 1).maybeSingle(),
      // Los pagos con tarjeta solo aparecen cuando ya quedaron abonados (los intentos sin pagar no se listan)
      sb.from("saldo_recargas_linea").select("id, customer_id, monto, nota, estado, motivo_rechazo, bono, resuelta_por, resuelta_at, created_at, via").or("via.eq.transferencia,estado.eq.aprobada").order("created_at", { ascending: false }).limit(60),
    ]);
    const ids = Array.from(new Set((filas || []).map((f) => f.customer_id as string)));
    const { data: clientes } = ids.length ? await sb.from("customers").select("id, name, phone").in("id", ids) : { data: [] as { id: string; name: string; phone: string | null }[] };
    const porId = new Map((clientes || []).map((c) => [c.id, c]));
    return NextResponse.json({
      success: true,
      datos_transferencia: String(cfg?.datos_transferencia || ""),
      activo: Boolean(cfg?.activo),
      solicitudes: (filas || []).map((f) => ({ ...f, cliente: porId.get(f.customer_id as string)?.name || "Cliente", telefono: porId.get(f.customer_id as string)?.phone || null })),
    });
  } catch {
    return NextResponse.json({ error: "Error interno" }, { status: 500 });
  }
}
