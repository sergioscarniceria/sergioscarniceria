import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { detectarPoblacion } from "@/lib/rutaEntrega";
import { identificarPorPin } from "@/lib/auth-server";
import { checkRateLimit, getClientIP } from "@/lib/rate-limit";

/**
 * POST /api/camioneta — bitácora de la camioneta de reparto (viajes, gasolina y costo por pedido).
 * Solo empleados (sesión real del empleado). Lo de administración exige rol admin.
 *
 *  Chofer:  estado | salir | regresar | cancelar_salida | carga
 *  Admin:   resumen | config_vehiculo | config_chofer | anular
 */
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : NaN; };
const r2 = (n: number) => Math.round(n * 100) / 100;

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: userData, error: userErr } = await sb.auth.getUser(String(body?.access_token || ""));
    const meta = (userData?.user?.app_metadata || {}) as { es_empleado?: boolean; app_name?: string; app_role?: string };
    if (userErr || !userData?.user?.id || meta.es_empleado !== true) {
      return NextResponse.json({ error: "Vuelve a entrar con tu clave." }, { status: 401 });
    }
    const esAdmin = meta.app_role === "admin";
    const accion = String(body?.accion || "estado");
    const chofer = String(body?.chofer || "").trim().slice(0, 60);
    const err = (m: string, s = 400) => NextResponse.json({ error: m }, { status: s });
    // Movimientos anotados sin señal: el teléfono los guarda y los manda después con la hora en que
    // de verdad pasaron. Solo se acepta una hora de las últimas 36 h y que no sea del futuro.
    const hechoAt = (() => {
      const t = Date.parse(String(body?.hecho_at || ""));
      if (!Number.isFinite(t)) return null;
      const ahora = Date.now();
      return t <= ahora + 2 * 60 * 1000 && t >= ahora - 36 * 3600 * 1000 ? new Date(Math.min(t, ahora)).toISOString() : null;
    })();

    if (accion === "estado") {
      const [{ data: vehiculos }, { data: abiertos }] = await Promise.all([
        sb.from("vehiculos").select("id, nombre, placas, km_actual, solo_admin").eq("activo", true).order("created_at"),
        sb.from("vehiculo_viajes").select("id, vehiculo_id, chofer, tipo, motivo, salida_at, km_inicio, pedidos, orden_manual, orden_por").is("regreso_at", null).eq("anulado", false),
      ]);
      return NextResponse.json({ success: true, vehiculos: vehiculos || [], abiertos: abiertos || [] });
    }

    // Rutas que andan fuera, con sus pedidos, para que caja pueda acomodar el orden de entrega
    if (accion === "rutas_abiertas") {
      const [{ data: vehiculos }, { data: viajes }] = await Promise.all([
        sb.from("vehiculos").select("id, nombre"),
        sb.from("vehiculo_viajes").select("id, vehiculo_id, chofer, salida_at, pedidos, orden_manual, orden_por").eq("tipo", "reparto").is("regreso_at", null).eq("anulado", false).order("salida_at"),
      ]);
      const ids = Array.from(new Set((viajes || []).flatMap((v) => (v.pedidos as string[]) || [])));
      const pedidos: Record<string, unknown>[] = [];
      for (let i = 0; i < ids.length; i += 200) {
        const { data } = await sb.from("orders").select("id, customer_name, delivery_address, delivery_lat, delivery_lng, delivery_status, notes, customers(address, delivery_lat, delivery_lng)").in("id", ids.slice(i, i + 200));
        pedidos.push(...((data as Record<string, unknown>[]) || []));
      }
      const nombre = new Map((vehiculos || []).map((v) => [v.id as string, v.nombre as string]));
      return NextResponse.json({
        success: true,
        rutas: (viajes || []).map((v) => ({
          id: v.id, chofer: v.chofer, camioneta: nombre.get(v.vehiculo_id as string) || "Camioneta", salida_at: v.salida_at,
          orden_manual: v.orden_manual || null, orden_por: v.orden_por || null,
          pedidos: ((v.pedidos as string[]) || []).map((id) => pedidos.find((p) => p.id === id)).filter(Boolean).map((p) => {
            const o = p as { id: string; customer_name: string | null; delivery_address: string | null; delivery_lat: number | null; delivery_lng: number | null; delivery_status: string | null; notes: string | null; customers: { address: string | null; delivery_lat: number | null; delivery_lng: number | null } | { address: string | null; delivery_lat: number | null; delivery_lng: number | null }[] | null };
            const c = Array.isArray(o.customers) ? o.customers[0] : o.customers;
            return { id: o.id, cliente: o.customer_name || "Cliente", direccion: o.delivery_address || c?.address || "", lat: o.delivery_lat ?? c?.delivery_lat ?? null, lng: o.delivery_lng ?? c?.delivery_lng ?? null, estado: o.delivery_status || "pendiente", notas: o.notes || "" };
          }),
        })),
      });
    }

    // Guardar el orden de entrega acomodado a mano (cajera o chofer). Lista vacía = volver al orden sugerido.
    if (accion === "ruta_orden") {
      const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      const { data: viaje } = await sb.from("vehiculo_viajes").select("id, pedidos, regreso_at, anulado").eq("id", String(body?.viaje_id || "")).maybeSingle();
      if (!viaje || viaje.anulado || viaje.regreso_at) return err("Esa ruta ya se cerró.");
      const validos = new Set((viaje.pedidos as string[]) || []);
      const orden = Array.isArray(body?.orden) ? Array.from(new Set((body.orden as unknown[]).map(String).filter((x) => uuid.test(x) && validos.has(x)))) : [];
      const { error } = await sb.from("vehiculo_viajes").update({ orden_manual: orden.length ? orden : null, orden_por: orden.length ? (String(body?.quien || "").trim().slice(0, 40) || meta.app_name || "caja") : null }).eq("id", viaje.id);
      if (error) return err("No se pudo guardar el orden.");
      return NextResponse.json({ success: true });
    }

    if (accion === "salir") {
      const tipo = String(body?.tipo || "");
      const motivo = String(body?.motivo || "").trim().slice(0, 200);
      if (!["reparto", "negocio", "personal"].includes(tipo)) return err("Elige a qué sales.");
      if (tipo !== "reparto" && motivo.length < 3) return err("Escribe a qué vas (el motivo del viaje).");
      const { data: v } = await sb.from("vehiculos").select("id, km_actual, solo_admin").eq("id", String(body?.vehiculo_id || "")).maybeSingle();
      if (!v) return err("Camioneta no encontrada.");
      // Camioneta del dueño: solo sale con la clave del administrador y se anota como suya
      let quienManeja = chofer;
      if (v.solo_admin) {
        const rl = checkRateLimit(`camioneta-admin:${getClientIP(request)}`, { limit: 5, windowSeconds: 60 });
        if (!rl.allowed) return err("Demasiados intentos. Espera un minuto.", 429);
        const quien = await identificarPorPin(String(body?.clave || "").trim());
        if (!quien || quien.role !== "admin") return err("Esta camioneta solo la puede sacar el administrador. Clave incorrecta.", 403);
        quienManeja = "Sergio";
      }
      if (!quienManeja) return err("Primero elige quién eres en la lista de repartidores.");
      // En la camioneta del dueño el tablero se anota siempre al salir (se usa también fuera del negocio)
      let kmInicio = v.km_actual === null || v.solo_admin ? NaN : Number(v.km_actual);
      if (!Number.isFinite(kmInicio)) {
        kmInicio = num(body?.km_inicio);
        if (!Number.isFinite(kmInicio) || kmInicio <= 0) return err("Escribe el kilometraje que marca el tablero.", 422);
        await sb.from("vehiculos").update({ km_actual: kmInicio }).eq("id", v.id);
      }
      const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      const pedidos = tipo === "reparto" && Array.isArray(body?.pedidos) ? Array.from(new Set((body.pedidos as unknown[]).map(String).filter((x) => uuid.test(x)))).slice(0, 80) : [];
      if (hechoAt) {
        // Si el teléfono reintenta el mismo envío (se cortó la respuesta), no se duplica la salida
        const { data: ya } = await sb.from("vehiculo_viajes").select("id, km_inicio").eq("vehiculo_id", v.id).eq("chofer", quienManeja).eq("salida_at", hechoAt).eq("anulado", false).maybeSingle();
        if (ya) return NextResponse.json({ success: true, viaje_id: ya.id, km_inicio: Number(ya.km_inicio) });
        // O la salida sí había entrado y solo se perdió la respuesta por la mala señal: es el mismo viaje
        const { data: abiertoYa } = await sb.from("vehiculo_viajes").select("id, km_inicio, chofer, salida_at").eq("vehiculo_id", v.id).is("regreso_at", null).eq("anulado", false).maybeSingle();
        if (abiertoYa && abiertoYa.chofer === quienManeja && Math.abs(Date.parse(String(abiertoYa.salida_at)) - Date.parse(hechoAt)) < 3 * 60 * 1000) {
          return NextResponse.json({ success: true, viaje_id: abiertoYa.id, km_inicio: Number(abiertoYa.km_inicio) });
        }
      }
      const { data, error } = await sb.from("vehiculo_viajes").insert({ vehiculo_id: v.id, chofer: quienManeja, tipo, motivo: motivo || null, km_inicio: kmInicio, pedidos, ...(hechoAt ? { salida_at: hechoAt } : {}) }).select("id").single();
      if (error || !data) return err(/duplicate|unique/i.test(error?.message || "") ? "La camioneta ya tiene una salida abierta. Primero hay que registrar el regreso." : "No se pudo registrar la salida.");
      return NextResponse.json({ success: true, viaje_id: data.id, km_inicio: kmInicio });
    }

    if (accion === "regresar" || accion === "cancelar_salida") {
      const { data: viaje } = await sb.from("vehiculo_viajes").select("id, vehiculo_id, km_inicio, km_fin, salida_at, regreso_at, anulado").eq("id", String(body?.viaje_id || "")).maybeSingle();
      // Reintento de un regreso anotado sin señal que sí había entrado: se da por bueno, no se duplica
      if (viaje && !viaje.anulado && viaje.regreso_at && hechoAt && accion === "regresar" && Number(viaje.km_fin) === num(body?.km_fin)) {
        return NextResponse.json({ success: true, km: r2(Number(viaje.km_fin) - Number(viaje.km_inicio || 0)) });
      }
      if (!viaje || viaje.anulado || viaje.regreso_at) return err("Esa salida ya estaba cerrada.");
      if (accion === "cancelar_salida") {
        await sb.from("vehiculo_viajes").update({ anulado: true, anulado_por: chofer || meta.app_name || "chofer" }).eq("id", viaje.id);
        return NextResponse.json({ success: true });
      }
      const kmFin = num(body?.km_fin);
      const kmInicio = Number(viaje.km_inicio || 0);
      if (!Number.isFinite(kmFin) || kmFin <= 0) return err("Escribe el kilometraje que marca el tablero.");
      if (kmFin < kmInicio) return err(`El tablero no puede marcar menos que al salir (${kmInicio.toLocaleString("es-MX")} km). Revisa el número.`);
      if (kmFin - kmInicio > 600 && body?.confirmar !== true) {
        return NextResponse.json({ error: `Eso serían ${Math.round(kmFin - kmInicio)} km en un solo viaje. ¿Está bien el número?`, pide_confirmar: true }, { status: 409 });
      }
      const regresoAt = hechoAt && viaje.salida_at && Date.parse(hechoAt) >= Date.parse(String(viaje.salida_at)) ? hechoAt : new Date().toISOString();
      await sb.from("vehiculo_viajes").update({ km_fin: kmFin, regreso_at: regresoAt }).eq("id", viaje.id);
      await sb.from("vehiculos").update({ km_actual: kmFin }).eq("id", viaje.vehiculo_id);
      return NextResponse.json({ success: true, km: r2(kmFin - kmInicio) });
    }

    if (accion === "carga") {
      const monto = num(body?.monto);
      const litros = num(body?.litros);
      const km = num(body?.km);
      if (!chofer) return err("Primero elige quién eres en la lista de repartidores.");
      if (!Number.isFinite(monto) || monto <= 0 || monto > 10000) return err("Escribe cuánto dinero cargaste.");
      if (!Number.isFinite(km) || km <= 0) return err("Escribe el kilometraje que marca el tablero.");
      const { data: v } = await sb.from("vehiculos").select("id, km_actual, solo_admin").eq("id", String(body?.vehiculo_id || "")).maybeSingle();
      if (!v) return err("Camioneta no encontrada.");
      if (v.solo_admin) return err("En esta camioneta no se registran cargas: su gasolina se calcula con el rendimiento fijo.");
      const actual = v.km_actual === null ? null : Number(v.km_actual);
      if (actual !== null && km < actual) return err(`El tablero no puede marcar menos que el último registro (${actual.toLocaleString("es-MX")} km). Revisa el número.`);
      if (actual !== null && km - actual > 600 && body?.confirmar !== true) {
        return NextResponse.json({ error: `Eso serían ${Math.round(km - actual)} km desde el último registro. ¿Está bien el número?`, pide_confirmar: true }, { status: 409 });
      }
      if (hechoAt) {
        const { data: ya } = await sb.from("vehiculo_cargas").select("id").eq("vehiculo_id", v.id).eq("chofer", chofer).eq("created_at", hechoAt).eq("anulado", false).maybeSingle();
        if (ya) return NextResponse.json({ success: true });
      }
      const { error } = await sb.from("vehiculo_cargas").insert({ vehiculo_id: v.id, chofer, monto: r2(monto), litros: Number.isFinite(litros) && litros > 0 ? r2(litros) : null, km, ...(hechoAt ? { created_at: hechoAt } : {}) });
      if (error) return err("No se pudo guardar la carga.");
      // El kilometraje de la camioneta solo avanza aquí si no hay un viaje abierto (el viaje lo cierra el regreso)
      const { data: abierto } = await sb.from("vehiculo_viajes").select("id").eq("vehiculo_id", v.id).is("regreso_at", null).eq("anulado", false).maybeSingle();
      if (!abierto) await sb.from("vehiculos").update({ km_actual: km }).eq("id", v.id);
      return NextResponse.json({ success: true });
    }

    // ───── Administración ─────
    if (!esAdmin) return err("Solo el administrador puede ver esto.", 403);

    if (accion === "config_vehiculo") {
      const cambios: Record<string, unknown> = {};
      if (typeof body?.nombre === "string" && body.nombre.trim()) cambios.nombre = body.nombre.trim().slice(0, 60);
      if (typeof body?.placas === "string") cambios.placas = body.placas.trim().slice(0, 20) || null;
      if (body?.km_actual !== undefined && Number.isFinite(num(body.km_actual))) cambios.km_actual = num(body.km_actual);
      if (body?.km_por_litro !== undefined && num(body.km_por_litro) > 0) cambios.km_por_litro = num(body.km_por_litro);
      if (body?.precio_litro !== undefined && num(body.precio_litro) > 0) cambios.precio_litro = num(body.precio_litro);
      if (body?.id) await sb.from("vehiculos").update(cambios).eq("id", String(body.id));
      else if (cambios.nombre) await sb.from("vehiculos").insert(cambios);
      return NextResponse.json({ success: true });
    }
    if (accion === "config_chofer") {
      if (!chofer) return err("Falta el nombre del chofer.");
      const fila = { chofer, sueldo_semanal: Math.max(0, num(body?.sueldo_semanal) || 0), prestaciones_pct: Math.max(0, num(body?.prestaciones_pct) || 0), horas_semana: Math.max(1, num(body?.horas_semana) || 48), updated_at: new Date().toISOString() };
      const { error } = await sb.from("vehiculo_choferes").upsert(fila);
      if (error) return err("No se pudo guardar.");
      return NextResponse.json({ success: true });
    }
    if (accion === "anular") {
      const tabla = body?.tabla === "carga" ? "vehiculo_cargas" : "vehiculo_viajes";
      await sb.from(tabla).update({ anulado: true, anulado_por: meta.app_name || "admin" }).eq("id", String(body?.id || ""));
      return NextResponse.json({ success: true });
    }

    if (accion === "resumen") {
      const dias = Math.min(370, Math.max(1, num(body?.dias) || 30));
      // Rango por fechas (día de México, UTC-6) o, si no viene, los últimos N días
      const esFecha = (x: unknown) => typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x);
      const desde = esFecha(body?.desde) ? new Date(`${body.desde}T00:00:00-06:00`).toISOString() : new Date(Date.now() - dias * 86400000).toISOString();
      const hasta = esFecha(body?.hasta) ? new Date(`${body.hasta}T23:59:59.999-06:00`).toISOString() : new Date(Date.now() + 86400000).toISOString();
      const [{ data: vehiculos }, { data: cargasTodas }, { data: viajes }, { data: choferes }, { data: abiertos }] = await Promise.all([
        sb.from("vehiculos").select("id, nombre, placas, km_actual, activo, solo_admin, km_por_litro, precio_litro").order("created_at"),
        sb.from("vehiculo_cargas").select("id, vehiculo_id, chofer, monto, litros, km, created_at").eq("anulado", false).order("km", { ascending: true }).range(0, 4999),
        sb.from("vehiculo_viajes").select("id, vehiculo_id, chofer, tipo, motivo, salida_at, regreso_at, km_inicio, km_fin, pedidos").eq("anulado", false).not("regreso_at", "is", null).gte("salida_at", desde).lte("salida_at", hasta).order("salida_at", { ascending: false }).range(0, 4999),
        sb.from("vehiculo_choferes").select("chofer, sueldo_semanal, prestaciones_pct, horas_semana"),
        sb.from("vehiculo_viajes").select("id, chofer, tipo, motivo, salida_at, km_inicio").is("regreso_at", null).eq("anulado", false),
      ]);

      // Costo por kilómetro: lo que se cargó después de la primera carga, entre los km recorridos de la primera a la última
      const costoKmPorVehiculo = new Map<string, { costoKm: number | null; kmPorLitro: number | null; cargas: number }>();
      for (const v of vehiculos || []) {
        const cs = (cargasTodas || []).filter((c) => c.vehiculo_id === v.id);
        let costoKm: number | null = null;
        let kmPorLitro: number | null = null;
        if (cs.length >= 2) {
          const km = Number(cs[cs.length - 1].km) - Number(cs[0].km);
          const resto = cs.slice(1);
          const pesos = resto.reduce((a, c) => a + Number(c.monto || 0), 0);
          const litros = resto.reduce((a, c) => a + Number(c.litros || 0), 0);
          if (km > 0) {
            costoKm = pesos / km;
            if (litros > 0 && resto.every((c) => Number(c.litros || 0) > 0)) kmPorLitro = km / litros;
          }
        }
        // Rendimiento fijo (camioneta del dueño): precio del litro entre km por litro, sin registrar cargas
        if (Number(v.km_por_litro) > 0 && Number(v.precio_litro) > 0) {
          kmPorLitro = Number(v.km_por_litro);
          costoKm = Number(v.precio_litro) / kmPorLitro;
        }
        costoKmPorVehiculo.set(v.id, { costoKm, kmPorLitro, cargas: cs.length });
      }
      const costoHora = new Map((choferes || []).map((c) => [c.chofer as string, (Number(c.sueldo_semanal || 0) * (1 + Number(c.prestaciones_pct || 0) / 100)) / Math.max(1, Number(c.horas_semana || 48))]));

      // Pedidos de cada viaje de reparto: los que el chofer palomeó al salir, más los que sacó "en camino"
      // desde una hora antes de salir hasta que regresó (por si agregó alguno sin palomearlo)
      const lista = viajes || [];
      const repartos = lista.filter((v) => v.tipo === "reparto");
      const pedidosPorViaje = new Map<string, { id: string; cliente: string; destino: string }[]>();
      if (repartos.length > 0) {
        const nombres = Array.from(new Set(repartos.map((v) => v.chofer as string)));
        const minimo = new Date(new Date(desde).getTime() - 3600000).toISOString();
        const pedidos: { id: string; customer_name: string | null; delivery_driver: string | null; delivery_started_at: string | null; delivery_address: string | null }[] = [];
        for (let desdeFila = 0; ; desdeFila += 1000) {
          const { data } = await sb.from("orders").select("id, customer_name, delivery_driver, delivery_started_at, delivery_address")
            .in("delivery_driver", nombres).gte("delivery_started_at", minimo).neq("status", "cancelado").order("delivery_started_at").range(desdeFila, desdeFila + 999);
          pedidos.push(...((data as typeof pedidos) || []));
          if (!data || data.length < 1000) break;
        }
        // Los palomeados al salir se traen por su id (pueden no tener todavía el nombre del chofer)
        const idsMarcados = Array.from(new Set(repartos.flatMap((v) => (v.pedidos as string[]) || [])));
        const marcados = new Map<string, (typeof pedidos)[number]>();
        for (let i = 0; i < idsMarcados.length; i += 200) {
          const { data } = await sb.from("orders").select("id, customer_name, delivery_driver, delivery_started_at, delivery_address").in("id", idsMarcados.slice(i, i + 200));
          for (const p of (data as typeof pedidos) || []) marcados.set(p.id, p);
        }
        const usados = new Set<string>(idsMarcados);
        // Del viaje más reciente al más viejo, para que un pedido caiga en un solo viaje
        for (const v of repartos) {
          const ini = new Date(v.salida_at as string).getTime() - 3600000;
          const fin = new Date(v.regreso_at as string).getTime();
          const suyos = pedidos.filter((p) => !usados.has(p.id) && p.delivery_driver === v.chofer && p.delivery_started_at && new Date(p.delivery_started_at).getTime() >= ini && new Date(p.delivery_started_at).getTime() <= fin);
          suyos.forEach((p) => usados.add(p.id));
          for (const id of (v.pedidos as string[]) || []) { const p = marcados.get(id); if (p) suyos.push(p); }
          pedidosPorViaje.set(v.id as string, suyos.map((p) => ({ id: p.id, cliente: p.customer_name || "Cliente", destino: detectarPoblacion(p.delivery_address).pob.nombre })));
        }
      }

      const filas = lista.map((v) => {
        const km = Math.max(0, Number(v.km_fin || 0) - Number(v.km_inicio || 0));
        const horasReloj = Math.max(0, (new Date(v.regreso_at as string).getTime() - new Date(v.salida_at as string).getTime()) / 3600000);
        // Si el regreso se registró muchas horas después (se les olvidó marcarlo), el reloj no sirve:
        // se estima el tiempo por los kilómetros (35 km/h) más 10 minutos por pedido entregado.
        const regresoTarde = horasReloj > 8;
        const horas = regresoTarde ? km / 35 + ((pedidosPorViaje.get(v.id as string) || []).length * 10) / 60 : horasReloj;
        const ck = costoKmPorVehiculo.get(v.vehiculo_id as string)?.costoKm ?? null;
        const gas = ck === null ? null : r2(km * ck);
        const sueldo = r2(horas * (costoHora.get(v.chofer as string) || 0));
        const pedidos = pedidosPorViaje.get(v.id as string) || [];
        const total = gas === null ? null : r2(gas + sueldo);
        return {
          id: v.id, chofer: v.chofer, tipo: v.tipo, motivo: v.motivo, salida_at: v.salida_at, regreso_at: v.regreso_at,
          km: r2(km), horas: r2(horas), regreso_tarde: regresoTarde, gas, sueldo, total, pedidos: pedidos.length,
          vehiculo_id: v.vehiculo_id as string, km_inicio: Number(v.km_inicio || 0), km_fin: Number(v.km_fin || 0), minutos: Math.round(horasReloj * 60),
          alertas: [] as string[],
          destinos: Array.from(new Set(pedidos.map((p) => p.destino))),
          por_pedido: total !== null && pedidos.length > 0 ? r2(total / pedidos.length) : null,
          clientes: pedidos.map((p) => p.cliente).slice(0, 30),
        };
      });

      // ── Brincos de kilometraje: cosas que no cuadran y hay que preguntarle al chofer ──
      for (const vehId of Array.from(new Set(filas.map((f) => f.vehiculo_id)))) {
        const suyos = filas.filter((f) => f.vehiculo_id === vehId).sort((a, b) => ((a.salida_at as string) < (b.salida_at as string) ? -1 : 1));
        suyos.forEach((f, i) => {
          const antes = i > 0 ? suyos[i - 1] : null;
          if (antes) {
            const hueco = f.km_inicio - antes.km_fin;
            if (hueco > 3) f.alertas.push(`Entre el viaje anterior y este la camioneta se movió ${hueco.toLocaleString("es-MX")} km sin registrar`);
            if (hueco < -3) f.alertas.push(`Salió con ${Math.abs(hueco).toLocaleString("es-MX")} km menos de los que traía al regresar el viaje anterior`);
          }
          if (f.km_fin < f.km_inicio) f.alertas.push("Regresó con menos kilometraje del que salió");
          if (f.km > 5 && f.minutos < 5) f.alertas.push(`${f.km.toLocaleString("es-MX")} km registrados en menos de 5 minutos: se anotó después de hacerlo, no al salir`);
          else if (!f.regreso_tarde && f.minutos >= 5 && f.km / (f.minutos / 60) > 100) f.alertas.push(`${f.km.toLocaleString("es-MX")} km en ${f.minutos} min: va a más de 100 km/h, el kilometraje o la hora están mal`);
          if (f.regreso_tarde) f.alertas.push("El regreso se marcó muchas horas después");
          if (f.tipo === "reparto" && f.km > 5 && f.pedidos === 0) f.alertas.push(`${f.km.toLocaleString("es-MX")} km de reparto sin ningún pedido ligado`);
          if (f.tipo === "reparto" && f.pedidos > 0 && f.km === 0) f.alertas.push("Llevó pedidos pero el kilometraje no se movió");
          if (f.km > 250) f.alertas.push(`Viaje de ${f.km.toLocaleString("es-MX")} km: revisar que el kilometraje esté bien escrito`);
        });
      }

      // ── Costeo por pedido: a cada pedido le toca su parte del viaje, contra lo que se le vendió ──
      const idsPedidos = Array.from(new Set(Array.from(pedidosPorViaje.values()).flatMap((ps) => ps.map((p) => p.id))));
      const ventaDe = new Map<string, { venta: number; envio: number }>();
      for (let i = 0; i < idsPedidos.length; i += 150) {
        const lote = idsPedidos.slice(i, i + 150);
        const [{ data: ords }, { data: its }] = await Promise.all([
          sb.from("orders").select("id, discount_amount").in("id", lote),
          sb.from("order_items").select("order_id, product, kilos, prepared_kilos, price, sale_type, quantity, is_fixed_price_piece").in("order_id", lote).range(0, 9999),
        ]);
        for (const o of ords || []) ventaDe.set(o.id as string, { venta: -Number(o.discount_amount || 0), envio: 0 });
        for (const it of its || []) {
          const v = ventaDe.get(it.order_id as string); if (!v) continue;
          const linea = it.sale_type === "pieza" && it.is_fixed_price_piece
            ? Number(it.quantity || 0) * Number(it.price || 0)
            : Number(it.prepared_kilos || it.kilos || 0) * Number(it.price || 0);
          v.venta += linea;
          if (/env[ií]o/i.test(String(it.product || ""))) v.envio += linea;
        }
      }
      const costeoPedidos = filas.filter((f) => f.tipo === "reparto" && f.por_pedido !== null).flatMap((f) =>
        (pedidosPorViaje.get(f.id as string) || []).map((p) => {
          const v = ventaDe.get(p.id) || { venta: 0, envio: 0 };
          const venta = r2(Math.max(0, v.venta));
          const costo = f.por_pedido as number;
          return {
            id: p.id, cliente: p.cliente, destino: p.destino, salida_at: f.salida_at, chofer: f.chofer,
            pedidos_en_viaje: f.pedidos, km_viaje: f.km, venta, envio_cobrado: r2(v.envio), costo,
            pct: venta > 0 ? r2((costo / venta) * 100) : null,
          };
        }));

      const porTipo = ["reparto", "negocio", "personal"].map((tipo) => {
        const fs = filas.filter((f) => f.tipo === tipo);
        return { tipo, viajes: fs.length, km: r2(fs.reduce((a, f) => a + f.km, 0)), horas: r2(fs.reduce((a, f) => a + f.horas, 0)), gas: r2(fs.reduce((a, f) => a + (f.gas || 0), 0)), sueldo: r2(fs.reduce((a, f) => a + f.sueldo, 0)), pedidos: fs.reduce((a, f) => a + f.pedidos, 0) };
      });
      // Costo promedio por pedido según a dónde fue el viaje (viajes a un solo destino)
      const porDestino = new Map<string, { viajes: number; pedidos: number; costo: number }>();
      for (const f of filas) {
        if (f.tipo !== "reparto" || f.total === null || f.pedidos === 0) continue;
        const nombre = f.destinos.length === 1 ? f.destinos[0] : "Varios destinos";
        const d = porDestino.get(nombre) || { viajes: 0, pedidos: 0, costo: 0 };
        d.viajes += 1; d.pedidos += f.pedidos; d.costo += f.total;
        porDestino.set(nombre, d);
      }
      const cargasPeriodo = (cargasTodas || []).filter((c) => (c.created_at as string) >= desde && (c.created_at as string) <= hasta).sort((a, b) => ((a.created_at as string) < (b.created_at as string) ? 1 : -1));

      return NextResponse.json({
        success: true, dias,
        vehiculos: (vehiculos || []).map((v) => ({ ...v, ...(costoKmPorVehiculo.get(v.id) || {}) })),
        choferes: choferes || [], abiertos: abiertos || [],
        viajes: filas, por_tipo: porTipo, costeo_pedidos: costeoPedidos,
        por_destino: Array.from(porDestino.entries()).map(([destino, d]) => ({ destino, viajes: d.viajes, pedidos: d.pedidos, costo: r2(d.costo), por_pedido: r2(d.costo / d.pedidos) })).sort((a, b) => b.pedidos - a.pedidos),
        cargas: cargasPeriodo, gasolina_periodo: r2(cargasPeriodo.reduce((a, c) => a + Number(c.monto || 0), 0)),
      });
    }

    return err("Acción desconocida");
  } catch (e) {
    console.error("camioneta:", e);
    return NextResponse.json({ error: "Error interno" }, { status: 500 });
  }
}
