import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { DESTINOS_PRODUCCION, BOLSAS_CARNE_SECA, CHICAS_POR_GRANDE } from "@/lib/produccionCarne";

/**
 * POST /api/produccion-carne — carne que va a producción y lo que regresa terminado.
 * Solo empleados (sesión real). El dinero (costo de la carne) solo se le manda al admin.
 *
 *  estado  → lotes abiertos y los últimos terminados
 *  entrada → carne cruda que se manda (se suma al lote abierto de ese destino o abre uno)
 *  salida  → producto terminado que regresa (con cerrar=true el lote queda terminado)
 *  cerrar  → cerrar un lote sin más pesadas
 *  anular  → admin: anular un lote capturado por error
 *  quitar_pesada → quitar una pesada equivocada (cualquiera en los primeros 30 min; después solo admin)
 *  salida_bolsas → carne seca: no se pesa, se cuentan bolsas chicas y grandes, y entran solas al inventario
 */
const r2 = (n: number) => Math.round(n * 100) / 100;
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const PESO_MIN = 0.05;

type Pesada = { id: string; lote_id: string; tipo: string; producto: string; kilos: number; piezas?: number | null; precio_venta: number | null; costo_compra: number | null; registrado_por: string | null; created_at: string };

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
    const quien = (String(body?.quien || "").trim().slice(0, 40) || meta.app_name || "Empleado");
    const err = (m: string, s = 400) => NextResponse.json({ error: m }, { status: s });

    async function estado() {
      const [{ data: abiertos }, { data: terminados }] = await Promise.all([
        sb.from("produccion_lotes").select("*").eq("estado", "abierto").order("created_at", { ascending: false }),
        sb.from("produccion_lotes").select("*").eq("estado", "terminado").order("terminado_at", { ascending: false }).limit(esAdmin ? 60 : 12),
      ]);
      const lotes = [...(abiertos || []), ...(terminados || [])];
      const ids = lotes.map((l) => l.id as string);
      const pesadas: Pesada[] = [];
      for (let i = 0; i < ids.length; i += 150) {
        const { data } = await sb.from("produccion_pesadas").select("*").in("lote_id", ids.slice(i, i + 150)).eq("anulada", false).order("created_at").range(0, 4999);
        pesadas.push(...((data as Pesada[]) || []));
      }
      const armar = (l: Record<string, unknown>) => {
        const suyas = pesadas.filter((p) => p.lote_id === l.id);
        const ent = suyas.filter((p) => p.tipo === "entrada");
        const sal = suyas.filter((p) => p.tipo === "salida");
        const kgEnt = ent.reduce((a, p) => a + Number(p.kilos), 0);
        const kgSal = sal.reduce((a, p) => a + Number(p.kilos), 0);
        // Valor de la carne: costo de compra si está capturado; si no, su precio de venta en mostrador
        const conCosto = ent.length > 0 && ent.every((p) => Number(p.costo_compra || 0) > 0);
        const valor = ent.reduce((a, p) => a + Number(p.kilos) * Number(conCosto ? p.costo_compra : p.precio_venta || 0), 0);
        return {
          id: l.id, destino: l.destino, estado: l.estado, creado_por: l.creado_por, created_at: l.created_at,
          terminado_por: l.terminado_por, terminado_at: l.terminado_at,
          kg_entrada: r3(kgEnt), kg_salida: r3(kgSal),
          rendimiento: kgEnt > 0 && kgSal > 0 ? r2((kgSal / kgEnt) * 100) : null,
          pesadas: suyas.map((p) => ({ id: p.id, tipo: p.tipo, producto: p.producto, kilos: Number(p.kilos), piezas: p.piezas ?? null, registrado_por: p.registrado_por, created_at: p.created_at })),
          ...(esAdmin ? {
            valor_carne: r2(valor), valor_es_costo: conCosto,
            carne_por_kg: kgSal > 0 ? r2(valor / kgSal) : null,
          } : {}),
        };
      };
      return NextResponse.json({ success: true, es_admin: esAdmin, abiertos: (abiertos || []).map(armar), terminados: (terminados || []).map(armar) });
    }

    if (accion === "estado") return estado();

    // Mueve el inventario de un producto que se cuenta por pieza y deja el movimiento anotado
    async function moverInventario(nombre: string, piezas: number, tipo: "entrada" | "salida", nota: string) {
      const { data: prod } = await sb.from("products").select("id, stock").ilike("name", nombre).limit(1).maybeSingle();
      if (!prod) return false;
      const antes = Number(prod.stock || 0);
      const despues = tipo === "entrada" ? antes + piezas : antes - piezas;
      const { error } = await sb.from("products").update({ stock: despues }).eq("id", prod.id);
      if (error) return false;
      await sb.from("inventory_movements").insert({
        item_type: "complemento", item_id: prod.id, movement_type: tipo, quantity: piezas,
        previous_stock: antes, new_stock: despues, notes: nota, created_by: quien,
      });
      return true;
    }

    // Abrir bolsas grandes de carne seca para rehacerlas en chicas: solo mueve inventario, no es producción nueva
    if (accion === "convertir_bolsas") {
      const grandes = Math.floor(Number(body?.grandes || 0));
      if (!Number.isFinite(grandes) || grandes <= 0 || grandes > 500) return err("Pon cuántas bolsas grandes abriste.");
      const chicas = grandes * CHICAS_POR_GRANDE;
      const nota = `Conversión de carne seca: ${grandes} grande${grandes === 1 ? "" : "s"} → ${chicas} chicas`;
      const ok1 = await moverInventario("Carne seca grande", grandes, "salida", nota);
      if (!ok1) return err("No se pudo descontar la bolsa grande del inventario.", 500);
      const ok2 = await moverInventario("Carne seca chica", chicas, "entrada", nota);
      if (!ok2) {
        await moverInventario("Carne seca grande", grandes, "entrada", "Se regresó: la conversión a chicas no se pudo completar");
        return err("No se pudo sumar las bolsas chicas. No se movió nada.", 500);
      }
      return NextResponse.json({ success: true, convertido: { grandes, chicas } });
    }

    if (accion === "salida_bolsas") {
      const loteId = String(body?.lote_id || "");
      const { data: lote } = await sb.from("produccion_lotes").select("id, estado, destino").eq("id", loteId).maybeSingle();
      if (!lote || lote.estado !== "abierto") return err("Ese lote ya está cerrado.");
      if (lote.destino !== "carne_seca") return err("Solo la carne seca se registra por bolsas.");
      const cuantas = BOLSAS_CARNE_SECA.map((b) => ({ ...b, n: Math.floor(Number(body?.[b.clave] || 0)) }));
      if (cuantas.some((c) => !Number.isFinite(c.n) || c.n < 0 || c.n > 5000)) return err("Revisa el número de bolsas.");
      if (cuantas.every((c) => c.n === 0)) return err("Pon cuántas bolsas salieron.");
      for (const c of cuantas) {
        if (c.n === 0) continue;
        const { data: prod } = await sb.from("products").select("name, price, fixed_piece_price").ilike("name", c.producto).limit(1).maybeSingle();
        if (!prod) return err(`No encuentro "${c.producto}" en el catálogo.`);
        const { error: e3 } = await sb.from("produccion_pesadas").insert({
          lote_id: loteId, tipo: "salida", producto: prod.name, kilos: r3(c.n * c.carne), piezas: c.n,
          precio_venta: Number(prod.fixed_piece_price || prod.price || 0) || null, registrado_por: quien,
        });
        if (e3) return err("No se pudieron guardar las bolsas. Intenta de nuevo.", 500);
        const ok = await moverInventario(prod.name as string, c.n, "entrada", `Producción de carne seca: ${c.n} ${c.nombre.toLowerCase()}${c.n === 1 ? "" : "s"}`);
        if (!ok) return err(`Las bolsas se guardaron, pero no se pudo sumar "${prod.name}" al inventario. Avísale a Sergio.`, 500);
      }
      if (body?.cerrar === true) {
        await sb.from("produccion_lotes").update({ estado: "terminado", terminado_por: quien, terminado_at: new Date().toISOString() }).eq("id", loteId).eq("estado", "abierto");
      }
      return estado();
    }

    const kilos = Number(body?.kilos);
    const producto = String(body?.producto || "").trim().slice(0, 120);

    if (accion === "entrada" || accion === "salida") {
      if (!producto) return err("Escoge el producto.");
      if (!Number.isFinite(kilos) || kilos <= 0) return err("Falta el peso.");
      if (kilos < PESO_MIN) return err("El peso es menor a 50 gramos. Revisa la báscula.");
      if (kilos > 2000) return err("Ese peso no es posible. Revísalo.");
      const { data: prod } = await sb.from("products").select("name, price, purchase_price").ilike("name", producto).limit(1).maybeSingle();
      if (!prod) return err("Ese producto no está en el catálogo.");

      let loteId = String(body?.lote_id || "");
      if (accion === "entrada") {
        const destino = String(body?.destino || "");
        if (!DESTINOS_PRODUCCION.some((d) => d.id === destino)) return err("Escoge para qué es la carne.");
        // Se suma al lote abierto de ese destino; si no hay, se abre uno
        const { data: abierto } = await sb.from("produccion_lotes").select("id").eq("estado", "abierto").eq("destino", destino).order("created_at", { ascending: false }).limit(1).maybeSingle();
        if (abierto && body?.lote_nuevo !== true) loteId = abierto.id as string;
        else {
          const { data: nuevo, error } = await sb.from("produccion_lotes").insert({ destino, creado_por: quien }).select("id").single();
          if (error || !nuevo) return err("No se pudo abrir el lote. Intenta de nuevo.", 500);
          loteId = nuevo.id as string;
        }
      } else {
        const { data: lote } = await sb.from("produccion_lotes").select("id, estado").eq("id", loteId).maybeSingle();
        if (!lote || lote.estado !== "abierto") return err("Ese lote ya está cerrado.");
      }
      const { error: e2 } = await sb.from("produccion_pesadas").insert({
        lote_id: loteId, tipo: accion, producto: prod.name, kilos: r3(kilos),
        precio_venta: Number(prod.price || 0) || null, costo_compra: Number(prod.purchase_price || 0) || null, registrado_por: quien,
      });
      if (e2) return err("No se pudo guardar la pesada. Intenta de nuevo.", 500);
      if (accion === "salida" && body?.cerrar === true) {
        await sb.from("produccion_lotes").update({ estado: "terminado", terminado_por: quien, terminado_at: new Date().toISOString() }).eq("id", loteId).eq("estado", "abierto");
      }
      return estado();
    }

    if (accion === "cerrar") {
      const loteId = String(body?.lote_id || "");
      const { count } = await sb.from("produccion_pesadas").select("id", { count: "exact", head: true }).eq("lote_id", loteId).eq("tipo", "salida").eq("anulada", false);
      if (!count) return err("Primero pesa lo que salió de producción.");
      await sb.from("produccion_lotes").update({ estado: "terminado", terminado_por: quien, terminado_at: new Date().toISOString() }).eq("id", loteId).eq("estado", "abierto");
      return estado();
    }

    if (accion === "quitar_pesada") {
      const { data: pes } = await sb.from("produccion_pesadas").select("id, lote_id, tipo, created_at, anulada, producto, piezas").eq("id", String(body?.pesada_id || "")).maybeSingle();
      if (!pes || pes.anulada) return err("Esa pesada ya no está.");
      const minutos = (Date.now() - new Date(pes.created_at as string).getTime()) / 60000;
      if (!esAdmin && minutos > 30) return err("Ya pasó más de media hora. Pídele al administrador que la corrija.", 403);
      // No se borra: queda marcada como anulada, con quién y cuándo
      await sb.from("produccion_pesadas").update({ anulada: true, anulada_por: quien, anulada_at: new Date().toISOString() }).eq("id", pes.id);
      // Si eran bolsas que ya habían entrado al inventario, se sacan otra vez
      if (pes.tipo === "salida" && Number(pes.piezas || 0) > 0) {
        await moverInventario(String(pes.producto), Number(pes.piezas), "salida", "Se quitó una salida de producción de carne seca capturada por error");
      }
      const { data: quedan } = await sb.from("produccion_pesadas").select("tipo").eq("lote_id", pes.lote_id).eq("anulada", false);
      const hayEntrada = (quedan || []).some((q) => q.tipo === "entrada");
      const haySalida = (quedan || []).some((q) => q.tipo === "salida");
      if (!hayEntrada && !haySalida) {
        await sb.from("produccion_lotes").update({ estado: "anulado", anulado_por: quien }).eq("id", pes.lote_id);
      } else if (!haySalida) {
        // Si era la única salida de un lote ya cerrado, el lote se vuelve a abrir
        await sb.from("produccion_lotes").update({ estado: "abierto", terminado_por: null, terminado_at: null }).eq("id", pes.lote_id).eq("estado", "terminado");
      }
      return estado();
    }

    if (accion === "anular") {
      if (!esAdmin) return err("Solo el administrador puede anular un lote.", 403);
      await sb.from("produccion_lotes").update({ estado: "anulado", anulado_por: quien }).eq("id", String(body?.lote_id || ""));
      return estado();
    }

    return err("Acción desconocida.");
  } catch (e) {
    console.error("produccion-carne", e);
    return NextResponse.json({ error: "Error del servidor." }, { status: 500 });
  }
}
