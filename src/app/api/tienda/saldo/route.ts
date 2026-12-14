import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { randomBytes, scryptSync, timingSafeEqual } from "crypto";

/**
 * POST /api/tienda/saldo
 * Saldo a favor del cliente (monedero). Todo pasa por el servidor: las tablas saldo_*
 * no son legibles desde el navegador.
 *
 *  { access_token }                      → saldo, últimos movimientos y si ya tiene PIN de pagos
 *  { access_token, accion: "pin", pin }  → crea o cambia el PIN de 4 dígitos para pagar con saldo
 *  { access_token, accion: "autorizar", solicitud_id, pin } → autoriza el cobro que pidió Caja
 *  { access_token, accion: "rechazar", solicitud_id }       → lo rechaza
 *
 * Mientras saldo_config.activo sea false, solo lo ven los clientes de prueba.
 */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const accessToken = String(body?.access_token || "");
    if (!accessToken) return NextResponse.json({ error: "Faltan datos" }, { status: 400 });

    const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const { data: userData, error: userErr } = await sb.auth.getUser(accessToken);
    if (userErr || !userData?.user?.id) return NextResponse.json({ error: "Sesión inválida" }, { status: 401 });

    const { data: profile } = await sb.from("customer_profiles").select("customer_id").eq("id", userData.user.id).maybeSingle();
    const customerId = profile?.customer_id as string | undefined;
    if (!customerId) return NextResponse.json({ error: "Perfil no encontrado" }, { status: 404 });

    const { data: cfg } = await sb.from("saldo_config").select("activo, bono_pct, bono_minimo, puntos_por_100_con_saldo, clientes_prueba").eq("id", 1).maybeSingle();
    const prueba: string[] = (cfg?.clientes_prueba as string[]) || [];
    const visible = Boolean(cfg?.activo) || prueba.includes(customerId);
    if (!visible) return NextResponse.json({ success: true, visible: false });

    if (body?.accion === "pin") {
      const pin = String(body?.pin || "");
      if (!/^\d{4}$/.test(pin)) return NextResponse.json({ error: "El PIN debe tener 4 números." }, { status: 400 });
      if (/^(\d)\1{3}$/.test(pin) || pin === "1234" || pin === "4321") {
        return NextResponse.json({ error: "Ese PIN es muy fácil de adivinar. Elige otro." }, { status: 400 });
      }
      const salt = randomBytes(16).toString("hex");
      const hash = scryptSync(pin, salt, 32).toString("hex");
      const { error } = await sb.from("saldo_pines").upsert({ customer_id: customerId, pin_hash: `scrypt$${salt}$${hash}`, intentos: 0, bloqueado_hasta: null, updated_at: new Date().toISOString() });
      if (error) return NextResponse.json({ error: "No se pudo guardar el PIN." }, { status: 500 });
      return NextResponse.json({ success: true, visible: true, tiene_pin: true });
    }

    // El cliente avisa que ya transfirió: queda pendiente hasta que Sergio lo confirme en el banco
    if (body?.accion === "avisar_recarga") {
      const monto = Math.round(Number(body?.monto) * 100) / 100;
      if (!monto || monto < 100 || monto > 50000) return NextResponse.json({ error: "Escribe cuánto transferiste (mínimo $100)." }, { status: 400 });
      const nota = String(body?.nota || "").trim().slice(0, 200) || null;
      const { error } = await sb.from("saldo_recargas_linea").insert({ customer_id: customerId, monto, nota });
      if (error) return NextResponse.json({ error: /duplicate|unique/i.test(error.message) ? "Ya tienes una recarga en revisión. En cuanto la confirmemos puedes avisar otra." : "No se pudo registrar. Intenta de nuevo." }, { status: 400 });
      return NextResponse.json({ success: true });
    }
    // Recarga con tarjeta: se genera la liga de Mercado Pago; el saldo se abona solo cuando MP confirma el pago
    if (body?.accion === "recarga_tarjeta") {
      const monto = Math.round(Number(body?.monto) * 100) / 100;
      if (!monto || monto < 100 || monto > 20000) return NextResponse.json({ error: "El monto debe ser entre $100 y $20,000." }, { status: 400 });
      const mpToken = process.env.MP_ACCESS_TOKEN;
      if (!mpToken) return NextResponse.json({ error: "El pago con tarjeta no está disponible por ahora." }, { status: 500 });
      const { data: fila, error } = await sb.from("saldo_recargas_linea").insert({ customer_id: customerId, monto, via: "mercado_pago" }).select("id").single();
      if (error || !fila) return NextResponse.json({ error: "No se pudo iniciar el pago. Intenta de nuevo." }, { status: 500 });
      const base = "https://sergioscarniceria.com";
      const mpRes = await fetch("https://api.mercadopago.com/checkout/preferences", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${mpToken}` },
        body: JSON.stringify({
          items: [{ title: "Recarga de saldo Sergio's Carnicería", quantity: 1, unit_price: monto, currency_id: "MXN" }],
          external_reference: `saldo:${fila.id}`,
          back_urls: { success: `${base}/pedir?recarga=ok`, failure: `${base}/pedir?recarga=fallo`, pending: `${base}/pedir?recarga=pendiente` },
          auto_return: "approved",
          notification_url: `${base}/api/mp/webhook`,
          statement_descriptor: "SERGIOS CARNICERIA",
        }),
      });
      if (!mpRes.ok) {
        await sb.from("saldo_recargas_linea").update({ estado: "rechazada", motivo_rechazo: "No se pudo crear la liga de pago", resuelta_por: "sistema", resuelta_at: new Date().toISOString() }).eq("id", fila.id);
        return NextResponse.json({ error: "No se pudo generar la liga de pago. Intenta de nuevo." }, { status: 500 });
      }
      const mp = await mpRes.json();
      await sb.from("saldo_recargas_linea").update({ mp_preference_id: String(mp.id || "") }).eq("id", fila.id);
      return NextResponse.json({ success: true, init_point: mp.init_point });
    }
    if (body?.accion === "cancelar_recarga") {
      await sb.from("saldo_recargas_linea").update({ estado: "rechazada", motivo_rechazo: "Cancelada por el cliente", resuelta_por: "cliente", resuelta_at: new Date().toISOString() })
        .eq("customer_id", customerId).eq("estado", "pendiente").eq("via", "transferencia");
      return NextResponse.json({ success: true });
    }

    if (body?.accion === "rechazar" && body?.tipo === "canje") {
      await sb.from("canje_solicitudes").update({ estado: "rechazada", resuelta_at: new Date().toISOString() })
        .eq("id", String(body?.solicitud_id || "")).eq("customer_id", customerId).eq("estado", "pendiente");
      return NextResponse.json({ success: true, estado: "rechazada" });
    }
    if (body?.accion === "rechazar") {
      await sb.from("saldo_solicitudes").update({ estado: "rechazada", resuelta_at: new Date().toISOString() })
        .eq("id", String(body?.solicitud_id || "")).eq("customer_id", customerId).eq("estado", "pendiente");
      return NextResponse.json({ success: true, estado: "rechazada" });
    }

    if (body?.accion === "autorizar") {
      const pin = String(body?.pin || "");
      const solicitudId = String(body?.solicitud_id || "");
      if (!/^\d{4}$/.test(pin) || !solicitudId) return NextResponse.json({ error: "Escribe tu PIN de 4 números." }, { status: 400 });
      const { data: fila } = await sb.from("saldo_pines").select("pin_hash, intentos, bloqueado_hasta").eq("customer_id", customerId).maybeSingle();
      if (!fila) return NextResponse.json({ error: "Primero crea tu PIN de pagos.", sin_pin: true }, { status: 400 });
      if (fila.bloqueado_hasta && new Date(fila.bloqueado_hasta as string).getTime() > Date.now()) {
        return NextResponse.json({ error: "Demasiados intentos. Espera 15 minutos o paga de otra forma." }, { status: 429 });
      }
      const [, salt, hash] = String(fila.pin_hash || "").split("$");
      const calculado = scryptSync(pin, salt || "", 32);
      const guardado = Buffer.from(hash || "", "hex");
      const correcto = guardado.length === calculado.length && timingSafeEqual(guardado, calculado);
      if (!correcto) {
        const intentos = Number(fila.intentos || 0) + 1;
        await sb.from("saldo_pines").update({
          intentos: intentos >= 5 ? 0 : intentos,
          bloqueado_hasta: intentos >= 5 ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null,
        }).eq("customer_id", customerId);
        return NextResponse.json({ error: intentos >= 5 ? "Demasiados intentos. Espera 15 minutos." : `PIN incorrecto. Te quedan ${5 - intentos} intentos.` }, { status: 401 });
      }
      await sb.from("saldo_pines").update({ intentos: 0, bloqueado_hasta: null }).eq("customer_id", customerId);
      if (body?.tipo === "canje") {
        const { data: hecho } = await sb.from("canje_solicitudes")
          .update({ estado: "autorizada", resuelta_at: new Date().toISOString(), autorizo: "cliente" })
          .eq("id", solicitudId).eq("customer_id", customerId).eq("estado", "pendiente").gt("expires_at", new Date().toISOString()).select("id");
        if (!hecho || hecho.length === 0) return NextResponse.json({ error: "Esta solicitud ya no está vigente. Pide en caja que la manden otra vez." }, { status: 400 });
        return NextResponse.json({ success: true, estado: "autorizada" });
      }
      const { data, error } = await sb.rpc("saldo_autorizar", { p_solicitud: solicitudId, p_customer_id: customerId });
      if (error) return NextResponse.json({ error: /insuficiente/i.test(error.message) ? "No te alcanza el saldo para este cobro." : "No se pudo autorizar. Pide en caja que lo intenten de nuevo." }, { status: 400 });
      const r = Array.isArray(data) ? data[0] : data;
      if (r?.estado !== "autorizada") return NextResponse.json({ error: "Esta solicitud ya no está vigente. Pide en caja que la manden otra vez.", estado: r?.estado }, { status: 400 });
      return NextResponse.json({ success: true, estado: "autorizada", saldo: Number(r?.saldo || 0) });
    }

    // Cobro que Caja está pidiendo autorizar en este momento
    const { data: pend } = await sb.from("saldo_solicitudes").select("id, monto, caja, expires_at")
      .eq("customer_id", customerId).eq("estado", "pendiente").gt("expires_at", new Date().toISOString())
      .order("created_at", { ascending: false }).limit(1).maybeSingle();

    // Canje de puntos que Caja está pidiendo autorizar
    const { data: canje } = await sb.from("canje_solicitudes").select("id, puntos, regalo, caja")
      .eq("customer_id", customerId).eq("estado", "pendiente").gt("expires_at", new Date().toISOString())
      .order("created_at", { ascending: false }).limit(1).maybeSingle();
    const canjePend = canje ? { id: canje.id, puntos: Number(canje.puntos), regalo: String(canje.regalo || ""), caja: canje.caja } : null;

    if (body?.solo_pendiente) {
      return NextResponse.json({ success: true, visible: true, pendiente: pend ? { id: pend.id, monto: Number(pend.monto), caja: pend.caja } : null, canje: canjePend });
    }

    const [{ data: cfgT }, { data: recs }] = await Promise.all([
      sb.from("saldo_config").select("datos_transferencia, bono_en_tarjeta_linea, bono_pct_tarjeta_linea").eq("id", 1).maybeSingle(),
      sb.from("saldo_recargas_linea").select("id, monto, estado, motivo_rechazo, created_at, resuelta_por").eq("customer_id", customerId).eq("via", "transferencia").order("created_at", { ascending: false }).limit(1),
    ]);
    const ultimaRec = (recs || [])[0] as { id: string; monto: number; estado: string; motivo_rechazo: string | null; created_at: string; resuelta_por: string | null } | undefined;

    const [{ data: movs }, { data: pinRow }] = await Promise.all([
      sb.from("saldo_movimientos").select("id, tipo, monto, nota, created_at").eq("customer_id", customerId).eq("cancelado", false).order("created_at", { ascending: false }).limit(1000),
      sb.from("saldo_pines").select("customer_id").eq("customer_id", customerId).maybeSingle(),
    ]);
    const lista = (movs as { id: string; tipo: string; monto: number; nota: string | null; created_at: string }[]) || [];
    const saldo = Math.round(lista.reduce((a, m) => a + Number(m.monto || 0), 0) * 100) / 100;

    return NextResponse.json({
      success: true,
      visible: true,
      saldo,
      movimientos: lista.slice(0, 30),
      tiene_pin: Boolean(pinRow),
      pendiente: pend ? { id: pend.id, monto: Number(pend.monto), caja: pend.caja } : null,
      canje: canjePend,
      datos_transferencia: String(cfgT?.datos_transferencia || ""),
      tarjeta_en_linea: Boolean(process.env.MP_ACCESS_TOKEN),
      bono_pct_tarjeta: cfgT?.bono_en_tarjeta_linea ? Number(cfgT?.bono_pct_tarjeta_linea || 0) : 0,
      recarga_linea: ultimaRec && (ultimaRec.estado === "pendiente" || (ultimaRec.estado === "rechazada" && ultimaRec.resuelta_por !== "cliente"))
        ? { monto: Number(ultimaRec.monto), estado: ultimaRec.estado, motivo: ultimaRec.motivo_rechazo }
        : null,
      bono_pct: Number(cfg?.bono_pct || 0),
      bono_minimo: Number(cfg?.bono_minimo || 0),
      puntos_por_100: Number(cfg?.puntos_por_100_con_saldo || 0),
    });
  } catch {
    return NextResponse.json({ error: "Error interno" }, { status: 500 });
  }
}
