import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { enviarCodigo, telefono10, twilioConfigurado, whatsappCodigosActivo } from "@/lib/portal-codigos";

/**
 * Manda un código de 6 dígitos por WhatsApp para crear cuenta o recuperar contraseña.
 * Si los códigos por WhatsApp no están activos responde { disabled: true }
 * y el portal sigue con el flujo anterior.
 */
export async function POST(request: Request) {
  try {
    const body = await request.json();
    const purpose = body?.purpose === "recuperar" ? "recuperar" : body?.purpose === "registro" ? "registro" : body?.purpose === "acceso" ? "acceso" : null;

    if (!purpose) {
      return NextResponse.json({ error: "Solicitud inválida" }, { status: 400 });
    }

    // Prueba del administrador: manda el código aunque el interruptor siga apagado,
    // para verificar el envío antes de encenderlo para los clientes.
    const esPruebaAdmin =
      body?.prueba_admin === true &&
      [process.env.ADMIN_SECRET, process.env.NEXT_PUBLIC_ADMIN_SECRET].filter(Boolean).includes(body?.secret || "");

    if (!whatsappCodigosActivo() && !esPruebaAdmin) {
      return NextResponse.json({ success: true, disabled: true });
    }

    if (esPruebaAdmin && !twilioConfigurado()) {
      return NextResponse.json({ error: "Faltan los datos de Twilio en el servidor" }, { status: 500 });
    }

    const phone = telefono10(body?.phone);
    if (!phone) {
      return NextResponse.json({ error: "Escribe tu número de WhatsApp a 10 dígitos" }, { status: 400 });
    }

    const supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
      { auth: { autoRefreshToken: false, persistSession: false } }
    );

    const { data: perfiles } = await supabase
      .from("customer_profiles")
      .select("id")
      .eq("phone", phone)
      .limit(1);
    const tieneCuenta = Boolean(perfiles && perfiles.length > 0);

    if (purpose === "acceso" && body?.existente === true && !tieneCuenta) {
      // "Ya soy cliente": puede ser cliente de mostrador sin cuenta en el portal.
      const { data: clientes } = await supabase.from("customers").select("id").eq("phone", phone).limit(1);
      if (!clientes || clientes.length === 0) {
        return NextResponse.json(
          { error: "No encontramos ese celular. Elige \"Soy cliente nuevo\" para registrarte." },
          { status: 404 }
        );
      }
    }

    if (purpose === "registro" && tieneCuenta && !esPruebaAdmin) {
      return NextResponse.json(
        { error: "Ya existe una cuenta con ese teléfono. Entra con tu contraseña o usa \"¿Olvidaste tu contraseña?\"." },
        { status: 400 }
      );
    }
    if (purpose === "recuperar" && !tieneCuenta) {
      return NextResponse.json({ error: "No encontramos una cuenta con ese teléfono" }, { status: 404 });
    }

    const resultado = await enviarCodigo(supabase, phone, purpose);
    if (!resultado.ok) {
      return NextResponse.json({ error: resultado.error }, { status: resultado.status });
    }

    return NextResponse.json({ success: true, disabled: false });
  } catch (err) {
    console.error("enviar-codigo error:", err);
    return NextResponse.json({ error: "Error interno. Intenta de nuevo." }, { status: 500 });
  }
}
