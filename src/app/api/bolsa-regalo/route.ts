import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

/**
 * POST /api/bolsa-regalo — bolsas de regalo de Navidad que se entregan en caja.
 * Solo empleados (sesión real). Una bolsa por cliente por temporada.
 * La condición para dar la bolsa es que el cliente deje su celular. (Sergio, 24 dic 2026)
 *
 *  buscar   → clientes por nombre o celular, y si ya recibieron su bolsa
 *  entregar → registra la bolsa; si el cliente es nuevo lo da de alta, y si no tenía celular se lo guarda
 *  lista    → cuántas van y las últimas entregadas
 */
const limpio = (s: unknown) => String(s || "").replace(/\s+/g, " ").trim();
const soloDigitos = (s: unknown) => String(s || "").replace(/\D/g, "");
const tel10 = (s: unknown) => { const d = soloDigitos(s); return d.length >= 10 ? d.slice(-10) : ""; };

/** Diciembre y enero cuentan como la misma temporada (la del diciembre). */
function temporadaActual(): number {
  const hoy = new Date(new Date().toLocaleString("en-US", { timeZone: "America/Mexico_City" }));
  return hoy.getMonth() === 0 ? hoy.getFullYear() - 1 : hoy.getFullYear();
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
    const accion = String(body?.accion || "lista");
    const quien = limpio(body?.quien).slice(0, 40) || meta.app_name || "Empleado";
    const temporada = temporadaActual();
    const err = (m: string, s = 400, extra: Record<string, unknown> = {}) => NextResponse.json({ error: m, ...extra }, { status: s });

    async function lista() {
      const { count } = await sb.from("bolsas_regalo").select("id", { count: "exact", head: true }).eq("temporada", temporada);
      const { data } = await sb.from("bolsas_regalo").select("id, nombre, poblacion, entregada_por, caja, created_at, cliente_nuevo, telefono_nuevo")
        .eq("temporada", temporada).order("created_at", { ascending: false }).limit(15);
      return { total: count || 0, ultimas: data || [] };
    }

    if (accion === "lista") return NextResponse.json({ success: true, temporada, ...(await lista()) });

    if (accion === "buscar") {
      const q = limpio(body?.q);
      if (q.length < 2) return NextResponse.json({ success: true, clientes: [] });
      const dig = soloDigitos(q);
      let consulta = sb.from("customers").select("id, name, phone, address").limit(12);
      if (dig.length >= 6) consulta = consulta.or(`phone.ilike.%${dig.slice(-10)}%,phone2.ilike.%${dig.slice(-10)}%`);
      // Entre palabras va comodín, porque hay nombres guardados con doble espacio
      else consulta = consulta.ilike("name", `%${q.replace(/[%_,()]/g, " ").trim().split(" ").filter(Boolean).join("%")}%`);
      const { data: cs } = await consulta.order("name");
      const ids = (cs || []).map((c) => c.id as string);
      const yaDada = new Map<string, string>();
      if (ids.length > 0) {
        const { data: bs } = await sb.from("bolsas_regalo").select("customer_id, created_at").eq("temporada", temporada).in("customer_id", ids);
        for (const b of bs || []) yaDada.set(b.customer_id as string, b.created_at as string);
      }
      return NextResponse.json({
        success: true,
        clientes: (cs || []).map((c) => {
          const t = tel10(c.phone);
          return { id: c.id, name: limpio(c.name), tiene_telefono: !!t, telefono_fin: t ? t.slice(-4) : "", poblacion: limpio(c.address), ya: yaDada.get(c.id as string) || null };
        }),
      });
    }

    if (accion === "entregar") {
      const tel = tel10(body?.telefono);
      const poblacion = limpio(body?.poblacion).slice(0, 120);
      let customerId = String(body?.customer_id || "");
      let nombre = limpio(body?.nombre).slice(0, 120);
      let clienteNuevo = false;
      let telefonoNuevo = false;

      if (customerId) {
        const { data: c } = await sb.from("customers").select("id, name, phone, address").eq("id", customerId).maybeSingle();
        if (!c) return err("No encontré a ese cliente. Búscalo de nuevo.");
        nombre = limpio(c.name);
        const cambios: Record<string, string> = {};
        if (!tel10(c.phone)) {
          // La condición de la bolsa: dejar su celular
          if (!tel) return err("Para darle su bolsa hay que anotar su celular (10 dígitos).");
          const { data: otro } = await sb.from("customers").select("id, name").or(`phone.ilike.%${tel},phone2.ilike.%${tel}`).neq("id", customerId).limit(1);
          if (otro && otro.length > 0) return err(`Ese celular ya está registrado a nombre de ${limpio(otro[0].name)}. Revisa el número o busca a ese cliente.`);
          cambios.phone = tel;
          telefonoNuevo = true;
        }
        if (poblacion && !limpio(c.address)) cambios.address = poblacion;
        if (Object.keys(cambios).length > 0) {
          const { error } = await sb.from("customers").update(cambios).eq("id", customerId);
          if (error) return err("No se pudieron guardar sus datos. Intenta de nuevo.", 500);
        }
      } else {
        if (nombre.length < 3) return err("Escribe el nombre del cliente.");
        if (/^(mostrador|publico|público|cliente)( en general)?$/i.test(nombre)) return err("Escribe el nombre real del cliente.");
        if (!tel) return err("Para darle su bolsa hay que anotar su celular (10 dígitos).");
        if (!poblacion) return err("Anota de dónde es (su población o colonia).");
        const { data: porTel } = await sb.from("customers").select("id, name").or(`phone.ilike.%${tel},phone2.ilike.%${tel}`).limit(1);
        if (porTel && porTel.length > 0) {
          // Ya existe con ese celular: se usa esa ficha, no se duplica
          customerId = porTel[0].id as string;
          nombre = limpio(porTel[0].name);
        } else {
          const { data: nuevo, error } = await sb.from("customers").insert([{ name: nombre, phone: tel, address: poblacion }]).select("id").single();
          if (error || !nuevo) return err("No se pudo dar de alta al cliente. Intenta de nuevo.", 500);
          customerId = nuevo.id as string;
          clienteNuevo = true;
          telefonoNuevo = true;
        }
      }

      const { data: ya } = await sb.from("bolsas_regalo").select("created_at, entregada_por").eq("temporada", temporada).eq("customer_id", customerId).maybeSingle();
      if (ya) {
        const f = new Date(ya.created_at as string).toLocaleString("es-MX", { timeZone: "America/Mexico_City", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
        return err(`${nombre} ya recibió su bolsa el ${f}${ya.entregada_por ? ` (la entregó ${ya.entregada_por})` : ""}. Es una por cliente.`, 409, { ya_entregada: true });
      }
      const { error: e2 } = await sb.from("bolsas_regalo").insert([{
        temporada, customer_id: customerId, nombre, telefono: tel || null, poblacion: poblacion || null,
        cliente_nuevo: clienteNuevo, telefono_nuevo: telefonoNuevo, entregada_por: quien, caja: Number(body?.caja) === 2 ? 2 : 1,
      }]);
      if (e2) {
        // El índice único cubre el caso de dos cajas registrando al mismo cliente a la vez
        if (String(e2.code) === "23505") return err(`${nombre} ya recibió su bolsa. Es una por cliente.`, 409, { ya_entregada: true });
        return err("No se pudo registrar la bolsa. Intenta de nuevo.", 500);
      }
      return NextResponse.json({ success: true, nombre, cliente_nuevo: clienteNuevo, telefono_nuevo: telefonoNuevo, ...(await lista()) });
    }

    return err("Acción desconocida.");
  } catch (e) {
    console.error("bolsa-regalo", e);
    return NextResponse.json({ error: "Error del servidor." }, { status: 500 });
  }
}
