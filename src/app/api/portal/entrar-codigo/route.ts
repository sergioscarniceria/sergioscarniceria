import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { randomInt } from "crypto";
import { telefono10, verificarCodigo, whatsappCodigosActivo } from "@/lib/portal-codigos";

/**
 * Entrar a la tienda en línea con celular + código de WhatsApp (sin contraseña).
 * Lo usa /pedir al cerrar el pedido.
 *
 * - Si el teléfono ya tiene cliente: entra a su cuenta (misma lógica que login-pin:
 *   la contraseña de auth = portal_password, así su contraseña de siempre sigue sirviendo).
 * - Si no existe: crea el cliente, su usuario y su perfil.
 *
 * Devuelve auth_email + auth_password para que el navegador haga signInWithPassword.
 */
export async function POST(request: Request) {
  try {
    if (!whatsappCodigosActivo()) {
      return NextResponse.json({ error: "Por ahora entra con tu PIN o contraseña" }, { status: 503 });
    }

    const body = await request.json();
    const phone = telefono10(body?.phone);
    const name = typeof body?.name === "string" ? body.name.trim().slice(0, 80) : "";

    if (!phone) {
      return NextResponse.json({ error: "Escribe tu número de WhatsApp a 10 dígitos" }, { status: 400 });
    }

    const supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
      { auth: { autoRefreshToken: false, persistSession: false } }
    );

    const verificacion = await verificarCodigo(supabase, phone, "acceso", body?.code);
    if (!verificacion.ok) {
      return NextResponse.json({ error: verificacion.error }, { status: verificacion.status });
    }

    // 1. ¿Ya tiene cuenta en el portal?
    const { data: perfiles } = await supabase
      .from("customer_profiles")
      .select("id, customer_id")
      .eq("phone", phone)
      .limit(1);
    let perfil = perfiles && perfiles.length > 0 ? perfiles[0] : null;

    // 2. ¿Ya es cliente de la carnicería (sin cuenta en el portal)?
    let customerId: string | null = perfil?.customer_id || null;
    if (!customerId) {
      const { data: clientes } = await supabase
        .from("customers")
        .select("id")
        .eq("phone", phone)
        .order("created_at", { ascending: true })
        .limit(1);
      customerId = clientes && clientes.length > 0 ? clientes[0].id : null;
    }

    let esNuevo = false;

    // 3. Cliente nuevo
    if (!customerId) {
      if (!name) {
        return NextResponse.json({ error: "Escribe tu nombre" }, { status: 400 });
      }
      const { data: nuevo, error: errNuevo } = await supabase
        .from("customers")
        .insert([{
          name,
          phone,
          business_name: name,
          customer_type: "menudeo",
          address: "",
          client_pin: String(randomInt(1000, 10000)),
        }])
        .select("id")
        .single();
      if (errNuevo || !nuevo) {
        console.error("entrar-codigo: alta de cliente", errNuevo);
        return NextResponse.json({ error: "No pudimos crear tu cuenta. Intenta de nuevo." }, { status: 500 });
      }
      customerId = nuevo.id;
      esNuevo = true;
      await supabase.from("loyalty_accounts").upsert([{ customer_id: customerId }]);
    }

    const { data: cliente } = await supabase
      .from("customers")
      .select("id, name, portal_password, customer_type")
      .eq("id", customerId)
      .single();

    const syntheticEmail = `${customerId}@clientes.sergios.mx`;
    let password: string = cliente?.portal_password || "";
    if (!password || password.length < 6) {
      password = `wa-${randomInt(100000, 1000000)}-${String(customerId).slice(0, 8)}`;
      await supabase.from("customers").update({ portal_password: password }).eq("id", customerId);
    }

    let authEmail = syntheticEmail;

    if (perfil?.id) {
      const { data: userRes } = await supabase.auth.admin.getUserById(perfil.id);
      if (userRes?.user?.email) authEmail = userRes.user.email;
      await supabase.auth.admin.updateUserById(perfil.id, { password });
    } else {
      const { data: creado, error: errAuth } = await supabase.auth.admin.createUser({
        email: syntheticEmail,
        password,
        email_confirm: true,
      });
      let authId = creado?.user?.id || null;
      if (errAuth || !authId) {
        // Puede existir el usuario de auth sin perfil (intento anterior a medias)
        const { data: lista } = await supabase.auth.admin.listUsers({ perPage: 1000 });
        const existente = lista?.users?.find((u: { email?: string | null }) => u.email === syntheticEmail);
        if (!existente) {
          console.error("entrar-codigo: alta de usuario", errAuth);
          return NextResponse.json({ error: "No pudimos preparar tu cuenta. Intenta de nuevo." }, { status: 500 });
        }
        authId = existente.id;
        await supabase.auth.admin.updateUserById(authId, { password });
      }
      await supabase.from("customer_profiles").upsert([{
        id: authId,
        customer_id: customerId,
        full_name: cliente?.name || name || null,
        phone,
        customer_type: cliente?.customer_type || "menudeo",
        role: "customer",
      }]);
      perfil = { id: authId, customer_id: customerId };
    }

    return NextResponse.json({
      success: true,
      auth_email: authEmail,
      auth_password: password,
      nombre: cliente?.name || name,
      nuevo: esNuevo,
    });
  } catch (err) {
    console.error("entrar-codigo error:", err);
    return NextResponse.json({ error: "Error interno. Intenta de nuevo." }, { status: 500 });
  }
}
