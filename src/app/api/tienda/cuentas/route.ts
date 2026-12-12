import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

/**
 * POST /api/tienda/cuentas — clientes que con un mismo usuario llevan varias cuentas separadas
 * (ej. una persona con su cuenta y las de sus negocios). Solo entre cuentas del mismo grupo,
 * que da de alta el administrador.
 *
 *  { access_token }                         → cuentas a las que puede cambiar
 *  { access_token, accion: "cambiar", customer_id }
 */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: userData, error: userErr } = await sb.auth.getUser(String(body?.access_token || ""));
    if (userErr || !userData?.user?.id) return NextResponse.json({ error: "Sesión inválida" }, { status: 401 });
    const { data: profile } = await sb.from("customer_profiles").select("id, customer_id").eq("id", userData.user.id).maybeSingle();
    if (!profile?.customer_id) return NextResponse.json({ success: true, cuentas: [] });

    const { data: mio } = await sb.from("customer_grupos").select("grupo").eq("customer_id", profile.customer_id).maybeSingle();
    if (!mio?.grupo) return NextResponse.json({ success: true, cuentas: [] });
    const { data: miembros } = await sb.from("customer_grupos").select("customer_id").eq("grupo", mio.grupo);
    const ids = (miembros || []).map((m) => m.customer_id as string);
    const { data: clientes } = await sb.from("customers").select("id, name, customer_type").in("id", ids).order("name");

    if (body?.accion === "cambiar") {
      const destino = String(body?.customer_id || "");
      const c = (clientes || []).find((x) => x.id === destino);
      if (!c) return NextResponse.json({ error: "No puedes entrar a esa cuenta." }, { status: 403 });
      const { error } = await sb.from("customer_profiles").update({ customer_id: c.id, full_name: c.name, customer_type: c.customer_type || "menudeo" }).eq("id", profile.id);
      if (error) return NextResponse.json({ error: "No se pudo cambiar de cuenta." }, { status: 500 });
      return NextResponse.json({ success: true });
    }

    return NextResponse.json({
      success: true,
      actual: profile.customer_id,
      cuentas: (clientes || []).map((c) => ({ id: c.id, nombre: (c.name || "").replace(/\s+/g, " ").trim() })),
    });
  } catch {
    return NextResponse.json({ error: "Error interno" }, { status: 500 });
  }
}
