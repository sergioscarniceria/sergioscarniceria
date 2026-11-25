import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { telefono10 } from "@/lib/portal-codigos";

/**
 * Cambia el teléfono con el que un cliente entra al portal (solo admin).
 * Sirve cuando el cliente cambió de número o perdió el anterior.
 * Actualiza customers.phone y customer_profiles.phone para que queden iguales.
 */
export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { customer_id, phone, secret } = body;

    if (![process.env.ADMIN_SECRET, process.env.NEXT_PUBLIC_ADMIN_SECRET].filter(Boolean).includes(secret || "")) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }
    if (!customer_id) {
      return NextResponse.json({ error: "Falta el cliente" }, { status: 400 });
    }

    const escrito = typeof phone === "string" ? phone.trim() : "";
    // Si es un número de 10 dígitos se guarda limpio (sin espacios ni guiones) para que el cliente pueda entrar.
    const nuevo = telefono10(escrito) || escrito;
    if (!nuevo) {
      return NextResponse.json({ error: "Escribe el teléfono nuevo" }, { status: 400 });
    }

    const supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
      { auth: { autoRefreshToken: false, persistSession: false } }
    );

    const { data: perfil } = await supabase
      .from("customer_profiles")
      .select("id, phone")
      .eq("customer_id", customer_id)
      .maybeSingle();

    if (!perfil) {
      // El cliente no tiene cuenta en el portal: no hay acceso que actualizar.
      return NextResponse.json({ success: true, tiene_portal: false });
    }

    if (perfil.phone === nuevo) {
      return NextResponse.json({ success: true, tiene_portal: true });
    }

    const { data: ocupado } = await supabase
      .from("customer_profiles")
      .select("id")
      .eq("phone", nuevo)
      .neq("id", perfil.id)
      .limit(1);

    if (ocupado && ocupado.length > 0) {
      return NextResponse.json(
        { error: "Otro cliente ya entra al portal con ese teléfono" },
        { status: 409 }
      );
    }

    const { error: perfilError } = await supabase
      .from("customer_profiles")
      .update({ phone: nuevo })
      .eq("id", perfil.id);

    if (perfilError) {
      console.error("cambiar-telefono error:", perfilError);
      return NextResponse.json({ error: "No se pudo actualizar el acceso al portal" }, { status: 500 });
    }

    await supabase.from("customers").update({ phone: nuevo }).eq("id", customer_id);

    return NextResponse.json({ success: true, tiene_portal: true });
  } catch (err) {
    console.error("cambiar-telefono error:", err);
    return NextResponse.json({ error: "Error interno" }, { status: 500 });
  }
}
