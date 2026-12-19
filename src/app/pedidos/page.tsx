"use client";

import { mapaTopes, topeDe, pctConTope } from "@/lib/topeDescuento";
import Link from "next/link";
import { descontarInventarioDeVenta } from "@/lib/inventory";
import { useEffect, useMemo, useState } from "react";
import { getSupabaseClient } from "@/lib/supabase";
import NotificationBell from "@/components/NotificationBell";
import { itemSubtotal } from "@/lib/itemSubtotal";
import { itemsSinPesar } from "@/lib/itemSubtotal";

type OrderItem = {
  id: string;
  product: string;
  kilos: number;
  price: number;
  sale_type?: "kg" | "pieza" | null;
  quantity?: number | null;
  prepared_kilos?: number | null;
  is_ready?: boolean | null;
  is_fixed_price_piece?: boolean | null;
};

type Order = {
  id: string;
  customer_name: string;
  status: string;
  notes?: string;
  butcher_notes?: string | null;
  driver_notes?: string | null;
  created_at?: string;
  butcher_name?: string | null;
  delivery_date?: string | null;
  delivery_status?: string | null;
  payment_status?: string | null;
  payment_method?: string | null;
  order_items?: OrderItem[];
  captured_by?: string | null;
  discount_percent?: number | null;
  discount_amount?: number | null;
};

// Renglón mientras se edita un pedido (cant = kilos, o piezas si es por pieza)
type EditLinea = { id: string | null; product: string; cant: string; price: number; sale_type: "kg" | "pieza"; is_fixed_price_piece: boolean; borrar: boolean };
type ProductoCat = { name: string; price: number | null; fixed_piece_price: number | null; is_fixed_price_by_piece: boolean | null; is_excluded_from_discount: boolean | null };

const COLORS = {
  bg: "#f7f1e8",
  bgSoft: "#fbf8f3",
  card: "rgba(255,255,255,0.75)",
  cardStrong: "rgba(255,255,255,0.9)",
  border: "rgba(92, 27, 17, 0.10)",
  text: "#3b1c16",
  muted: "#7a5a52",
  primary: "#7b2218",
  primaryDark: "#5a190f",
  success: "#1f7a4d",
  warning: "#a66a10",
  danger: "#b42318",
  info: "#355c7d",
  shadow: "0 10px 30px rgba(91, 25, 15, 0.08)",
};

function getTodayDateInput() {
  const now = new Date();
  const year = now.getFullYear();
  const month = `${now.getMonth() + 1}`.padStart(2, "0");
  const day = `${now.getDate()}`.padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function normalizeDateOnly(value?: string | null) {
  if (!value) return null;
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return match ? match[1] + "-" + match[2] + "-" + match[3] : null;
}

function formatDeliveryDate(value?: string | null) {
  const normalized = normalizeDateOnly(value);
  if (!normalized) return "Sin fecha";
  const date = new Date(`${normalized}T12:00:00`);
  if (isNaN(date.getTime())) return normalized;
  return date.toLocaleDateString();
}

function isFutureDate(value?: string | null) {
  const normalized = normalizeDateOnly(value);
  if (!normalized) return false;
  return normalized > getTodayDateInput();
}

function isTodayDate(value?: string | null) {
  const normalized = normalizeDateOnly(value);
  if (!normalized) return false;
  return normalized === getTodayDateInput();
}

export default function PedidosPage() {
  const [orders, setOrders] = useState<Order[]>([]);
const [filter, setFilter] = useState("todos");
const [search, setSearch] = useState("");
const [changingId, setChangingId] = useState<string | null>(null);
const [editingDateId, setEditingDateId] = useState<string | null>(null);
const [dateDraft, setDateDraft] = useState<string>("");
// Editar pedido (solo mientras está "nuevo", sin carnicero y sin pago)
const [editOrder, setEditOrder] = useState<Order | null>(null);
const [editLineas, setEditLineas] = useState<EditLinea[]>([]);
const [editNotas, setEditNotas] = useState("");
const [editFecha, setEditFecha] = useState("");
const [editGuardando, setEditGuardando] = useState(false);
const [catalogo, setCatalogo] = useState<ProductoCat[]>([]);
const [editNuevoProd, setEditNuevoProd] = useState("");

  async function loadOrders() {
    const supabase = getSupabaseClient();

    // BUG que había: traía 90 días de histórico ordenado del más viejo al más
    // nuevo, con limit(200). Con 2,500+ pedidos en 90 días, los 200 primeros
    // eran todos de julio y el pedido de HOY quedaba fuera de la lista.
    //
    // Esta pantalla solo necesita lo que está vivo: pendientes (de cualquier
    // fecha) + lo de hoy + lo futuro. Lo terminado y entregado de hace semanas
    // no aporta nada aquí y es lo que llenaba el límite.
    const hace14dias = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);

    const [pendientes, recientes] = await Promise.all([
      // Todo lo que NO se ha cerrado, sin importar la fecha (atrasados y sin fecha)
      supabase
        .from("orders")
        .select(`*, order_items(*)`)
        .not("source", "in", "(mostrador,caja_manual)")
        .not("status", "in", "(terminado,cancelado)")
        .or("delivery_status.is.null,delivery_status.neq.entregado"),
      // Y lo de hoy en adelante + últimos 14 días aunque ya esté cerrado,
      // para que se vea lo recién terminado sin tener que buscarlo
      supabase
        .from("orders")
        .select(`*, order_items(*)`)
        .not("source", "in", "(mostrador,caja_manual)")
        .gte("delivery_date", hace14dias),
    ]);

    const error = pendientes.error || recientes.error;
    if (error) {
      console.log(error);
      alert("No se pudieron cargar los pedidos");
      return;
    }

    // Unir sin duplicados (un pedido de hoy pendiente sale en las dos consultas)
    const porId = new Map<string, Order>();
    for (const o of [...(pendientes.data || []), ...(recientes.data || [])] as Order[]) {
      porId.set(o.id, o);
    }

    const lista = Array.from(porId.values()).sort((a, b) => {
      const fa = normalizeDateOnly(a.delivery_date) || "9999";
      const fb = normalizeDateOnly(b.delivery_date) || "9999";
      if (fa !== fb) return fa < fb ? -1 : 1;
      return (b.created_at || "") < (a.created_at || "") ? -1 : 1;
    });

    setOrders(lista);
  }

    async function deleteOrder(id: string) {
    const supabase = getSupabaseClient();

    const order = orders.find((o) => o.id === id);

    if (!order) {
      alert("No se encontró el pedido.");
      return;
    }

    if (order.status !== "nuevo") {
      alert("Solo se pueden eliminar pedidos nuevos.");
      return;
    }

    if (order.payment_status === "pagado") {
      alert("No se puede eliminar un pedido que ya fue pagado.");
      return;
    }

    const firstConfirm = window.confirm(
      `¿Seguro que quieres eliminar el pedido de ${order.customer_name}?`
    );

    if (!firstConfirm) return;

    const secondConfirm = window.confirm(
      "Esta acción no se puede deshacer. ¿Eliminar definitivamente el pedido?"
    );

    if (!secondConfirm) return;

    setChangingId(id);

    const { error: itemsError } = await supabase
      .from("order_items")
      .delete()
      .eq("order_id", id);

    if (itemsError) {
      console.log(itemsError);
      alert("No se pudieron borrar los productos del pedido.");
      setChangingId(null);
      return;
    }

    const { error: orderError } = await supabase
      .from("orders")
      .delete()
      .eq("id", id);

    if (orderError) {
      console.log(orderError);
      alert("No se pudo eliminar el pedido.");
      setChangingId(null);
      return;
    }

    setChangingId(null);
    loadOrders();
  }

  async function markAsPaid(id: string) {
    const supabase = getSupabaseClient();

    // No se marca pagado un pedido con productos por kilo sin pesar
    const pedido = orders.find((o) => o.id === id);
    const faltantes = itemsSinPesar(pedido?.order_items || []);
    if (faltantes.length > 0) {
      alert(
        "No se puede marcar como pagado.\n\n" +
        "Falta pesar: " + faltantes.map((f) => f.product).join(", ") + "\n\n" +
        "Se pidieron por piezas pero se venden por kilo."
      );
      return;
    }

    if (!confirm("¿Confirmar que este pedido ya fue pagado (Mercado Pago)?")) return;

    setChangingId(id);
    const { error } = await supabase
      .from("orders")
      .update({
        payment_status: "pagado",
        payment_method: "mercado_pago",
      })
      .eq("id", id);

    // Descontar inventario de complementos al marcar pagado
    if (!error) {
      try {
        const { data: orderItems } = await supabase
          .from("order_items")
          .select("product, kilos, quantity, sale_type, is_fixed_price_piece")
          .eq("order_id", id);
        if (orderItems && orderItems.length > 0) {
          await descontarInventarioDeVenta(supabase, orderItems, {
            referencia: `pedido ${id.slice(0, 6)}`,
            createdBy: "pedidos",
          });
        }
      } catch (e) {
        console.log("Error descontando inventario:", e);
      }
    }

    if (error) {
      alert("Error al marcar como pagado: " + error.message);
      console.log(error);
    }

    setChangingId(null);
    loadOrders();
  }

  function sePuedeEditar(o: Order) {
    return o.status === "nuevo" && !o.butcher_name && o.payment_status !== "pagado" && o.payment_status !== "credito" && o.payment_status !== "credito_autorizado" && o.delivery_status !== "entregado";
  }

  async function abrirEditar(o: Order) {
    setEditOrder(o);
    setEditNotas(o.notes || "");
    setEditFecha(normalizeDateOnly(o.delivery_date) || getTodayDateInput());
    setEditNuevoProd("");
    setEditLineas(
      (o.order_items || []).map((i) => ({
        id: i.id,
        product: i.product,
        cant: String(i.sale_type === "pieza" ? Number(i.quantity || 0) : Number(i.kilos || 0)),
        price: Number(i.price || 0),
        sale_type: i.sale_type === "pieza" ? "pieza" : "kg",
        is_fixed_price_piece: Boolean(i.is_fixed_price_piece),
        borrar: false,
      }))
    );
    if (catalogo.length === 0) {
      const supabase = getSupabaseClient();
      const { data } = await supabase.from("products").select("name, price, fixed_piece_price, is_fixed_price_by_piece, is_excluded_from_discount").eq("is_active", true).order("name", { ascending: true }).limit(1000);
      setCatalogo((data as ProductoCat[]) || []);
    }
  }

  function agregarLineaEditar() {
    const pr = catalogo.find((c) => c.name === editNuevoProd);
    if (!pr) return;
    const fijo = Boolean(pr.is_fixed_price_by_piece);
    const precio = fijo ? Number(pr.fixed_piece_price || pr.price || 0) : Number(pr.price || 0) > 0 ? Number(pr.price) : Number(pr.fixed_piece_price || 0);
    if (precio <= 0) {
      alert("Ese producto no tiene precio en el catálogo.");
      return;
    }
    setEditLineas((l) => [...l, { id: null, product: pr.name, cant: "1", price: precio, sale_type: fijo ? "pieza" : "kg", is_fixed_price_piece: fijo, borrar: false }]);
    setEditNuevoProd("");
  }

  async function guardarEdicion() {
    if (!editOrder) return;
    const vivas = editLineas.filter((l) => !l.borrar);
    if (vivas.length === 0) {
      alert("El pedido no puede quedar vacío. Si ya no va, elimínalo.");
      return;
    }
    for (const l of vivas) {
      const n = Number(l.cant);
      if (!n || n <= 0 || (l.sale_type === "pieza" && !Number.isInteger(n))) {
        alert(`Revisa la cantidad de ${l.product}.`);
        return;
      }
    }
    setEditGuardando(true);
    const supabase = getSupabaseClient();
    try {
      // Que nadie lo haya tomado mientras tanto
      const { data: fresco } = await supabase.from("orders").select("status, butcher_name, payment_status, discount_percent").eq("id", editOrder.id).maybeSingle();
      if (!fresco || fresco.status !== "nuevo" || fresco.butcher_name || fresco.payment_status === "pagado") {
        alert("Este pedido ya lo tomó un carnicero o ya se cobró. Ya no se puede editar desde aquí.");
        setEditGuardando(false);
        setEditOrder(null);
        loadOrders();
        return;
      }

      for (const l of editLineas) {
        const n = Number(l.cant);
        if (l.id && l.borrar) {
          await supabase.from("order_items").delete().eq("id", l.id).eq("order_id", editOrder.id);
        } else if (l.id) {
          const cambio = l.sale_type === "pieza" ? { quantity: n } : { kilos: Number(n.toFixed(3)) };
          const { error } = await supabase.from("order_items").update(cambio).eq("id", l.id).eq("order_id", editOrder.id);
          if (error) throw error;
        } else if (!l.borrar) {
          const { error } = await supabase.from("order_items").insert({
            order_id: editOrder.id,
            product: l.product,
            kilos: l.sale_type === "pieza" ? 0 : Number(n.toFixed(3)),
            quantity: l.sale_type === "pieza" ? n : null,
            price: Number(l.price.toFixed(2)),
            sale_type: l.sale_type,
            is_fixed_price_piece: l.is_fixed_price_piece,
          });
          if (error) throw error;
        }
      }

      // Si el pedido lleva descuento de mayoreo, se recalcula sobre lo que sí admite descuento
      const pct = Number(fresco.discount_percent || 0);
      const cambiosOrden: Record<string, unknown> = { notes: editNotas.trim() || null };
      // Fecha de entrega: solo se toca si de verdad cambió
      if (editFecha && editFecha !== normalizeDateOnly(editOrder.delivery_date)) cambiosOrden.delivery_date = editFecha;
      if (pct > 0) {
        const nombres = Array.from(new Set(vivas.map((l) => l.product)));
        const { data: prods } = await supabase.from("products").select("name, is_excluded_from_discount, max_discount_percent").in("name", nombres);
        const topes = mapaTopes(prods as { name: string; max_discount_percent: number | null }[]);
        const excl = new Set(((prods as { name: string; is_excluded_from_discount: boolean | null }[]) || []).filter((x) => x.is_excluded_from_discount).map((x) => x.name));
        const base = vivas.reduce((a, l) => {
          if (excl.has(l.product)) return a;
          // Por pieza sin precio fijo todavía no tiene peso: no entra al descuento hasta pesarse
          if (l.sale_type === "pieza" && !l.is_fixed_price_piece) return a;
          return a + Number(l.cant) * l.price * (pctConTope(pct, topeDe(topes, l.product)) / 100);
        }, 0);
        cambiosOrden.discount_amount = Number(base.toFixed(2));
      }
      const { error: errOrden } = await supabase.from("orders").update(cambiosOrden).eq("id", editOrder.id);
      if (errOrden) throw errOrden;

      setEditOrder(null);
      loadOrders();
    } catch (e) {
      console.log(e);
      alert("No se pudo guardar todo el cambio. Revisa el pedido antes de continuar.");
      loadOrders();
    }
    setEditGuardando(false);
  }

  function startEditDate(o: Order) {
    setEditingDateId(o.id);
    setDateDraft(normalizeDateOnly(o.delivery_date) || getTodayDateInput());
  }

  function cancelEditDate() {
    setEditingDateId(null);
    setDateDraft("");
  }

  async function saveDeliveryDate(o: Order) {
    if (!dateDraft) {
      alert("Elige una fecha.");
      return;
    }

    const anterior = normalizeDateOnly(o.delivery_date);
    if (anterior === dateDraft) {
      cancelEditDate();
      return;
    }

    if (o.delivery_status === "entregado") {
      alert("Este pedido ya fue entregado. No se puede cambiar la fecha.");
      return;
    }

    const ok = confirm(
      `Cambiar la fecha de entrega de ${o.customer_name}\n\n` +
        `De: ${anterior ? formatDeliveryDate(anterior) : "Sin fecha"}\n` +
        `A:  ${formatDeliveryDate(dateDraft)}\n\n` +
        `Esto NO cambia el precio ni el pago del pedido.`
    );
    if (!ok) return;

    setChangingId(o.id);
    const supabase = getSupabaseClient();

    const notaCambio =
      `[Fecha cambiada ${new Date().toLocaleDateString("es-MX")}: ` +
      `${anterior ? formatDeliveryDate(anterior) : "sin fecha"} → ${formatDeliveryDate(dateDraft)}]`;

    const { error } = await supabase
      .from("orders")
      .update({
        delivery_date: dateDraft,
        notes: o.notes ? `${o.notes} ${notaCambio}` : notaCambio,
      })
      .eq("id", o.id);

    setChangingId(null);

    if (error) {
      console.log(error);
      alert("No se pudo cambiar la fecha: " + error.message);
      return;
    }

    cancelEditDate();
    loadOrders();
  }

  useEffect(() => {
    loadOrders();
  }, []);

  function total(order: Order) {
  return (order.order_items || []).reduce((acc, i) => acc + itemSubtotal(i), 0);
}

  function applyBaseFilters(list: Order[]) {
    let result = list;

    if (filter !== "todos") {
      result = result.filter((o) => o.status === filter);
    }

    const q = search.toLowerCase().trim();
    if (!q) return result;

    return result.filter((o) => {
      const hayCliente = (o.customer_name || "").toLowerCase().includes(q);
      const hayNotas = (o.notes || "").toLowerCase().includes(q);
      const hayCarnicero = (o.butcher_name || "").toLowerCase().includes(q);
      const hayFecha = (o.delivery_date || "").toLowerCase().includes(q);
      const hayProducto = (o.order_items || []).some((i) =>
        (i.product || "").toLowerCase().includes(q)
      );

      return hayCliente || hayNotas || hayCarnicero || hayProducto || hayFecha;
    });
  }

  const todayOrders = useMemo(() => {
    return applyBaseFilters(
      orders.filter((o) => isTodayDate(o.delivery_date))
    );
  }, [orders, filter, search]);

  const futureOrders = useMemo(() => {
    return applyBaseFilters(
      orders.filter((o) => isFutureDate(o.delivery_date))
    );
  }, [orders, filter, search]);

  const overdueOrders = useMemo(() => {
    return applyBaseFilters(
      orders.filter((o) => {
        const n = normalizeDateOnly(o.delivery_date);
        if (!n) return false;
        // Un pedido cancelado no está "atrasado": ya no va a salir
        return n < getTodayDateInput()
          && o.status !== "terminado"
          && o.status !== "cancelado"
          && o.delivery_status !== "entregado";
      })
    );
  }, [orders, filter, search]);

  const noDateOrders = useMemo(() => {
    return applyBaseFilters(
      orders.filter((o) => !normalizeDateOnly(o.delivery_date) && o.status !== "terminado" && o.status !== "cancelado" && o.delivery_status !== "entregado")
    );
  }, [orders, filter, search]);

  function statusStyle(status: string): React.CSSProperties {
    if (status === "nuevo") {
      return {
        background: "rgba(166,106,16,0.12)",
        color: COLORS.warning,
      };
    }

    if (status === "proceso") {
      return {
        background: "rgba(53,92,125,0.12)",
        color: COLORS.info,
      };
    }

    return {
      background: "rgba(31,122,77,0.12)",
      color: COLORS.success,
    };
  }

  function renderOrderCard(o: Order) {
    return (
      <div key={o.id} style={cardStyle}>
        <div style={cardHeaderStyle}>
          <div style={{ minWidth: 0 }}>
            <div style={customerNameStyle}>{o.customer_name}</div>
            {o.captured_by && (
              <div style={{ fontSize: 12, color: o.captured_by === "Cliente" ? "#355c7d" : "#7a5a52", fontWeight: 600, marginBottom: 4 }}>
                Capturó: {o.captured_by}
              </div>
            )}

            <div
              style={{
                ...statusBadgeStyle,
                ...statusStyle(o.status),
              }}
            >
              {o.status}
            </div>

            {o.payment_status === "pagado" ? (
              <div style={{
                display: "inline-block",
                padding: "6px 12px",
                borderRadius: 999,
                fontSize: 12,
                fontWeight: 800,
                background: "rgba(31,122,77,0.15)",
                color: COLORS.success,
                marginTop: 6,
              }}>
                {o.payment_method === "mercado_pago" ? "💳 Pagado con tarjeta" : "✓ Pagado"}
              </div>
            ) : o.payment_status === "credito" || o.payment_status === "credito_autorizado" ? (
              <div style={{
                display: "inline-block",
                padding: "6px 12px",
                borderRadius: 999,
                fontSize: 12,
                fontWeight: 800,
                background: "rgba(166,106,16,0.12)",
                color: COLORS.warning,
                marginTop: 6,
              }}>
                Crédito
              </div>
            ) : (
              <div style={{
                display: "inline-block",
                padding: "6px 12px",
                borderRadius: 999,
                fontSize: 12,
                fontWeight: 700,
                background: "rgba(180,35,24,0.08)",
                color: COLORS.danger,
                marginTop: 6,
              }}>
                Pendiente de pago
              </div>
            )}
          </div>

          <div style={totalBadgeStyle}>
            {(o.order_items || []).some(
  (i) =>
    i.sale_type === "pieza" &&
    !i.is_fixed_price_piece &&
    !Number(i.prepared_kilos || 0)
)
  ? "Por pesar"
  : `$${Math.ceil(total(o))}`}
          </div>
        </div>

        <div style={metaGridStyle}>
          {editingDateId === o.id ? (
            <div
              style={{
                ...metaPillStyle,
                display: "flex",
                alignItems: "center",
                gap: 8,
                flexWrap: "wrap",
                background: "rgba(53,92,125,0.10)",
              }}
            >
              <input
                type="date"
                value={dateDraft}
                onChange={(e) => setDateDraft(e.target.value)}
                style={{
                  padding: "8px 10px",
                  borderRadius: 10,
                  border: `1px solid ${COLORS.border}`,
                  fontSize: 15,
                  fontWeight: 700,
                  color: COLORS.text,
                  background: "white",
                }}
              />
              <button
                onClick={() => saveDeliveryDate(o)}
                disabled={changingId === o.id}
                style={{
                  padding: "8px 12px",
                  borderRadius: 10,
                  border: "none",
                  fontWeight: 800,
                  fontSize: 13,
                  background: COLORS.primary,
                  color: "white",
                  cursor: changingId === o.id ? "not-allowed" : "pointer",
                  opacity: changingId === o.id ? 0.6 : 1,
                }}
              >
                {changingId === o.id ? "Guardando..." : "Guardar"}
              </button>
              <button
                onClick={cancelEditDate}
                style={{
                  padding: "8px 12px",
                  borderRadius: 10,
                  border: `1px solid ${COLORS.border}`,
                  fontWeight: 700,
                  fontSize: 13,
                  background: "white",
                  color: COLORS.muted,
                  cursor: "pointer",
                }}
              >
                Cancelar
              </button>
            </div>
          ) : (
            <div
              style={{
                ...metaPillStyle,
                display: "flex",
                alignItems: "center",
                gap: 8,
                flexWrap: "wrap",
              }}
            >
              <span>
                Entrega: <b>{o.delivery_date ? formatDeliveryDate(o.delivery_date) : "Hoy"}</b>
              </span>
              {o.delivery_status !== "entregado" && (
                <button
                  onClick={() => startEditDate(o)}
                  style={{
                    padding: "6px 10px",
                    borderRadius: 999,
                    border: "none",
                    fontWeight: 800,
                    fontSize: 12,
                    background: "rgba(53,92,125,0.14)",
                    color: COLORS.info,
                    cursor: "pointer",
                  }}
                  title="Cambiar la fecha de entrega de este pedido"
                >
                  📅 Cambiar fecha
                </button>
              )}
            </div>
          )}

          {o.created_at ? (
            <div style={metaPillStyle}>
              Creado: <b>{new Date(o.created_at).toLocaleString("es-MX", { timeZone: "America/Mexico_City" })}</b>
            </div>
          ) : null}
        </div>

        {o.butcher_name ? (
          <div style={metaTextStyle}>Carnicero: {o.butcher_name}</div>
        ) : null}

               <div style={itemsBoxStyle}>
          {(o.order_items || []).map((i) => (
            <div key={i.id} style={itemStyle}>
              <span style={{ color: COLORS.text, fontWeight: 700, minWidth: 0 }}>
                {i.product}
              </span>

              <span style={{ color: COLORS.muted, flexShrink: 0, textAlign: "right" }}>
                {i.sale_type === "pieza" ? (
  <>
    <div>
      {Number(i.quantity || 0)} pieza{Number(i.quantity || 0) === 1 ? "" : "s"}
    </div>
    <div style={{ fontSize: 12, marginTop: 4 }}>
      {i.is_fixed_price_piece
        ? `Precio fijo: $${Number(i.price || 0).toFixed(2)} c/u`
        : i.prepared_kilos
        ? `${i.prepared_kilos} kg reales`
        : "Pendiente de pesar"}
    </div>
  </>
) : (
  <div>{i.kilos} kg</div>
)}
              </span>
            </div>
          ))}
        </div>

        {o.notes ? (
          <div style={notesStyle}>
            <b>Notas:</b> {o.notes}
          </div>
        ) : null}
        {o.butcher_notes ? (
          <div style={{ ...notesStyle, background: "#fff3cd" }}>
            🔪 <b>Carnicero:</b> {o.butcher_notes}
          </div>
        ) : null}
        {o.driver_notes ? (
          <div style={{ ...notesStyle, background: "#e8f1ff" }}>
            🛵 <b>Repartidor:</b> {o.driver_notes}
          </div>
        ) : null}
                <div style={cardActionsStyle}>
          {sePuedeEditar(o) && (
            <button
              onClick={() => abrirEditar(o)}
              disabled={changingId === o.id}
              style={{ padding: "12px 14px", borderRadius: 14, border: "none", fontWeight: 700, background: "rgba(53,92,125,0.14)", color: COLORS.info, cursor: "pointer" }}
              title="Cambiar cantidades, productos o notas antes de que lo preparen"
            >
              ✏️ Editar pedido
            </button>
          )}
          {o.payment_status !== "pagado" && (
            <button
              onClick={() => markAsPaid(o.id)}
              disabled={changingId === o.id}
              style={{
                padding: "12px 14px",
                borderRadius: 14,
                border: "none",
                fontWeight: 700,
                background: "rgba(31,122,77,0.12)",
                color: COLORS.success,
                cursor: changingId === o.id ? "not-allowed" : "pointer",
                opacity: changingId === o.id ? 0.6 : 1,
              }}
            >
              {changingId === o.id ? "Guardando..." : "💳 Marcar como pagado"}
            </button>
          )}
          <button
            onClick={() => deleteOrder(o.id)}
            disabled={changingId === o.id || o.status !== "nuevo" || o.payment_status === "pagado"}
            style={{
              ...dangerButtonStyle,
              background:
                o.status === "nuevo" && o.payment_status !== "pagado"
                  ? "rgba(180,35,24,0.10)"
                  : "rgba(122,90,82,0.10)",
              color: o.status === "nuevo" && o.payment_status !== "pagado" ? COLORS.danger : COLORS.muted,
              cursor:
                changingId === o.id || o.status !== "nuevo" || o.payment_status === "pagado"
                  ? "not-allowed"
                  : "pointer",
              opacity:
                changingId === o.id || o.status !== "nuevo" || o.payment_status === "pagado" ? 0.6 : 1,
            }}
            title={
              o.payment_status === "pagado"
                ? "No se puede eliminar un pedido pagado"
                : o.status !== "nuevo"
                ? "Solo se pueden eliminar pedidos nuevos"
                : "Eliminar pedido"
            }
          >
            {changingId === o.id ? "Eliminando..." : "Eliminar pedido"}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div style={pageStyle}>
      {editOrder && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.55)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 12 }}>
          <div style={{ background: "white", borderRadius: 20, padding: 20, width: "min(560px, 100%)", maxHeight: "92vh", overflowY: "auto", display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ fontSize: 20, fontWeight: 800, color: COLORS.text }}>Editar pedido de {editOrder.customer_name}</div>
            <div style={{ fontSize: 13, color: COLORS.muted }}>Solo se puede editar mientras nadie lo ha empezado a preparar.</div>

            {editLineas.map((l, idx) => (
              <div key={l.id || `n${idx}`} style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 10px", borderRadius: 12, background: l.borrar ? "rgba(180,35,24,0.06)" : COLORS.bgSoft, opacity: l.borrar ? 0.55 : 1 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 700, color: COLORS.text, textDecoration: l.borrar ? "line-through" : "none" }}>{l.product}</div>
                  <div style={{ fontSize: 12, color: COLORS.muted }}>${l.price.toFixed(2)} {l.is_fixed_price_piece ? "c/u" : "por kg"}{l.id ? "" : " · nuevo"}</div>
                </div>
                <input
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step={l.sale_type === "pieza" ? 1 : 0.25}
                  value={l.cant}
                  disabled={l.borrar}
                  onChange={(e) => setEditLineas((arr) => arr.map((x, k) => (k === idx ? { ...x, cant: e.target.value } : x)))}
                  style={{ width: 84, padding: "10px 8px", borderRadius: 10, border: `1px solid ${COLORS.border}`, fontSize: 16, fontWeight: 700, textAlign: "right" }}
                />
                <span style={{ width: 30, fontSize: 13, color: COLORS.muted }}>{l.sale_type === "pieza" ? "pza" : "kg"}</span>
                <button
                  onClick={() => setEditLineas((arr) => (l.id ? arr.map((x, k) => (k === idx ? { ...x, borrar: !x.borrar } : x)) : arr.filter((_, k) => k !== idx)))}
                  style={{ padding: "8px 10px", borderRadius: 10, border: "none", fontWeight: 700, fontSize: 13, background: "rgba(180,35,24,0.10)", color: COLORS.danger, cursor: "pointer" }}
                >
                  {l.borrar ? "Deshacer" : "Quitar"}
                </button>
              </div>
            ))}

            <div style={{ display: "flex", gap: 8 }}>
              <select value={editNuevoProd} onChange={(e) => setEditNuevoProd(e.target.value)} style={{ flex: 1, minWidth: 0, padding: "10px 8px", borderRadius: 10, border: `1px solid ${COLORS.border}`, fontSize: 15 }}>
                <option value="">+ Agregar producto…</option>
                {catalogo.map((c) => (
                  <option key={c.name} value={c.name}>{c.name}</option>
                ))}
              </select>
              <button onClick={agregarLineaEditar} disabled={!editNuevoProd} style={{ padding: "10px 14px", borderRadius: 10, border: "none", fontWeight: 800, background: COLORS.primary, color: "white", cursor: editNuevoProd ? "pointer" : "not-allowed", opacity: editNuevoProd ? 1 : 0.5 }}>Agregar</button>
            </div>

            <label style={{ fontSize: 13, fontWeight: 700, color: COLORS.text }}>Fecha de entrega</label>
            <input type="date" value={editFecha} min={getTodayDateInput()} onChange={(e) => setEditFecha(e.target.value)} style={{ padding: 10, borderRadius: 10, border: `1px solid ${COLORS.border}`, fontSize: 16, fontWeight: 700 }} />

            <label style={{ fontSize: 13, fontWeight: 700, color: COLORS.text }}>Notas del pedido</label>
            <textarea value={editNotas} onChange={(e) => setEditNotas(e.target.value)} rows={4} style={{ padding: 10, borderRadius: 10, border: `1px solid ${COLORS.border}`, fontSize: 15, fontFamily: "inherit", resize: "vertical" }} />

            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
              <button onClick={() => setEditOrder(null)} disabled={editGuardando} style={{ padding: "12px 16px", borderRadius: 12, border: `1px solid ${COLORS.border}`, background: "white", color: COLORS.muted, fontWeight: 700, cursor: "pointer" }}>Cancelar</button>
              <button onClick={guardarEdicion} disabled={editGuardando} style={{ padding: "12px 18px", borderRadius: 12, border: "none", background: COLORS.primary, color: "white", fontWeight: 800, cursor: editGuardando ? "not-allowed" : "pointer", opacity: editGuardando ? 0.6 : 1 }}>{editGuardando ? "Guardando…" : "Guardar cambios"}</button>
            </div>
          </div>
        </div>
      )}
      <div style={glowTopLeft} />
      <div style={glowTopRight} />

      <div style={shellStyle}>
        <div style={topBarStyle}>
          <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
            <img
              src="/logo.png"
              alt="Sergios Carnicería"
              style={{ width: 96, maxWidth: "100%", height: "auto", display: "block" }}
            />
            <div>
              <h1 style={{ margin: 0, color: COLORS.text }}>Pedidos</h1>
              <p style={{ margin: "6px 0 0 0", color: COLORS.muted }}>
                Control general y seguimiento
              </p>
            </div>
          </div>

          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
            <NotificationBell />
            <Link href="/" style={secondaryButtonStyle}>Inicio</Link>
            <Link href="/produccion" style={secondaryButtonStyle}>Producción</Link>
            <Link href="/admin/dashboard" style={secondaryButtonStyle}>Dashboard</Link>
            <Link href="/admin/nuevo-pedido" style={primaryHeaderButtonStyle}>
              + Nuevo pedido
            </Link>
          </div>
        </div>

        <div style={toolbarCardStyle}>
          <div style={toolbarGridStyle}>
            <input
              placeholder="Buscar cliente, producto, notas, fecha o carnicero"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={inputStyle}
            />

            <div style={filtersWrapStyle}>
              {["todos", "nuevo", "proceso", "terminado"].map((f) => (
                <button
                  key={f}
                  onClick={() => setFilter(f)}
                  style={{
                    ...filterButtonStyle,
                    background: filter === f ? COLORS.primary : "white",
                    color: filter === f ? "white" : COLORS.text,
                    border:
                      filter === f
                        ? "none"
                        : `1px solid ${COLORS.border}`,
                  }}
                >
                  {f}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div style={summaryGridStyle}>
          {overdueOrders.length > 0 && (
            <div style={{ ...summaryCardStyle, background: "rgba(200,40,40,0.08)", border: "1px solid rgba(200,40,40,0.2)" }}>
              <div style={{ ...summaryLabelStyle, color: "#c42828" }}>Atrasados</div>
              <div style={{ ...summaryValueStyle, color: "#c42828" }}>{overdueOrders.length}</div>
            </div>
          )}

          <div style={summaryCardStyle}>
            <div style={summaryLabelStyle}>Pedidos para hoy</div>
            <div style={summaryValueStyle}>{todayOrders.length}</div>
          </div>

          <div style={summaryCardStyle}>
            <div style={summaryLabelStyle}>Pedidos próximos</div>
            <div style={summaryValueStyle}>{futureOrders.length}</div>
          </div>

          <div style={summaryCardStyle}>
            <div style={summaryLabelStyle}>Total visible hoy</div>
            <div style={summaryValueStyle}>
              $
              {Math.ceil(todayOrders
                .reduce((acc, order) => acc + total(order), 0))}
            </div>
          </div>
        </div>

        {overdueOrders.length > 0 && (
          <div style={sectionWrapStyle}>
            <div style={sectionHeaderStyle}>
              <div>
                <h2 style={{ ...sectionTitleStyle, color: "#c42828" }}>Pedidos atrasados</h2>
                <p style={sectionSubtitleStyle}>
                  Pedidos con fecha pasada que no se han completado
                </p>
              </div>
            </div>
            <div style={gridStyle}>
              {overdueOrders.map((o) => renderOrderCard(o))}
            </div>
          </div>
        )}

        {noDateOrders.length > 0 && (
          <div style={sectionWrapStyle}>
            <div style={sectionHeaderStyle}>
              <div>
                <h2 style={sectionTitleStyle}>Sin fecha asignada</h2>
                <p style={sectionSubtitleStyle}>
                  Pedidos que no tienen fecha de entrega
                </p>
              </div>
            </div>
            <div style={gridStyle}>
              {noDateOrders.map((o) => renderOrderCard(o))}
            </div>
          </div>
        )}

        <div style={sectionWrapStyle}>
          <div style={sectionHeaderStyle}>
            <div>
              <h2 style={sectionTitleStyle}>Pedidos para hoy</h2>
              <p style={sectionSubtitleStyle}>
                Esta sección muestra por default solo los pedidos del día actual
              </p>
            </div>
          </div>

          {todayOrders.length === 0 ? (
            <div style={emptyBoxStyle}>No hay pedidos para hoy</div>
          ) : (
            <div style={gridStyle}>
              {todayOrders.map((o) => renderOrderCard(o))}
            </div>
          )}
        </div>

        <div style={sectionWrapStyle}>
          <div style={sectionHeaderStyle}>
            <div>
              <h2 style={sectionTitleStyle}>Pedidos próximos</h2>
              <p style={sectionSubtitleStyle}>
                Aquí aparecen los pedidos con fecha futura
              </p>
            </div>
          </div>

          {futureOrders.length === 0 ? (
            <div style={emptyBoxStyle}>No hay pedidos próximos</div>
          ) : (
            <div style={gridStyle}>
              {futureOrders.map((o) => renderOrderCard(o))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const pageStyle: React.CSSProperties = {
  minHeight: "100vh",
  background: `linear-gradient(180deg, ${COLORS.bgSoft} 0%, ${COLORS.bg} 100%)`,
  padding: 16,
  position: "relative",
  overflow: "hidden",
  fontFamily: "Arial, sans-serif",
};

const glowTopLeft: React.CSSProperties = {
  position: "absolute",
  top: -120,
  left: -100,
  width: 300,
  height: 300,
  borderRadius: "50%",
  background: "rgba(123, 34, 24, 0.08)",
  filter: "blur(45px)",
};

const glowTopRight: React.CSSProperties = {
  position: "absolute",
  top: -80,
  right: -60,
  width: 280,
  height: 280,
  borderRadius: "50%",
  background: "rgba(217, 201, 163, 0.35)",
  filter: "blur(45px)",
};

const shellStyle: React.CSSProperties = {
  maxWidth: 1320,
  margin: "0 auto",
  position: "relative",
  zIndex: 2,
};

const topBarStyle: React.CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  gap: 16,
  flexWrap: "wrap",
  marginBottom: 20,
};

const toolbarCardStyle: React.CSSProperties = {
  background: COLORS.cardStrong,
  backdropFilter: "blur(10px)",
  border: `1px solid ${COLORS.border}`,
  borderRadius: 24,
  padding: 18,
  boxShadow: COLORS.shadow,
  marginBottom: 16,
};

const toolbarGridStyle: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "minmax(280px, 1fr)",
  gap: 14,
};

const inputStyle: React.CSSProperties = {
  width: "100%",
  padding: 14,
  borderRadius: 16,
  border: `1px solid ${COLORS.border}`,
  boxSizing: "border-box",
  outline: "none",
  background: "rgba(255,255,255,0.82)",
  color: COLORS.text,
  fontSize: 15,
};

const filtersWrapStyle: React.CSSProperties = {
  display: "flex",
  gap: 8,
  flexWrap: "wrap",
};

const filterButtonStyle: React.CSSProperties = {
  padding: "10px 14px",
  borderRadius: 12,
  cursor: "pointer",
  fontWeight: 700,
};

const summaryGridStyle: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
  gap: 16,
  marginBottom: 18,
};

const summaryCardStyle: React.CSSProperties = {
  background: COLORS.cardStrong,
  backdropFilter: "blur(10px)",
  border: `1px solid ${COLORS.border}`,
  borderRadius: 22,
  padding: 18,
  boxShadow: COLORS.shadow,
};

const summaryLabelStyle: React.CSSProperties = {
  color: COLORS.muted,
  fontSize: 14,
  marginBottom: 8,
};

const summaryValueStyle: React.CSSProperties = {
  color: COLORS.text,
  fontSize: 30,
  fontWeight: 800,
  lineHeight: 1.1,
};

const sectionWrapStyle: React.CSSProperties = {
  marginBottom: 24,
};

const sectionHeaderStyle: React.CSSProperties = {
  marginBottom: 14,
};

const sectionTitleStyle: React.CSSProperties = {
  margin: 0,
  color: COLORS.text,
  fontSize: 26,
};

const sectionSubtitleStyle: React.CSSProperties = {
  margin: "6px 0 0 0",
  color: COLORS.muted,
  fontSize: 14,
};

const gridStyle: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))",
  gap: 16,
};

const cardStyle: React.CSSProperties = {
  background: COLORS.card,
  backdropFilter: "blur(10px)",
  border: `1px solid ${COLORS.border}`,
  borderRadius: 24,
  padding: 18,
  boxShadow: COLORS.shadow,
};

const cardHeaderStyle: React.CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "flex-start",
  gap: 12,
  marginBottom: 12,
};

const customerNameStyle: React.CSSProperties = {
  color: COLORS.text,
  fontWeight: 800,
  fontSize: 22,
  lineHeight: 1.2,
  marginBottom: 8,
};

const statusBadgeStyle: React.CSSProperties = {
  display: "inline-block",
  padding: "6px 10px",
  borderRadius: 999,
  fontSize: 12,
  fontWeight: 700,
  textTransform: "capitalize",
};

const totalBadgeStyle: React.CSSProperties = {
  padding: "10px 14px",
  borderRadius: 16,
  background: COLORS.primary,
  color: "white",
  fontWeight: 800,
  fontSize: 18,
  flexShrink: 0,
};

const metaGridStyle: React.CSSProperties = {
  display: "grid",
  gap: 8,
  marginBottom: 8,
};

const metaPillStyle: React.CSSProperties = {
  display: "inline-block",
  width: "fit-content",
  padding: "8px 12px",
  borderRadius: 999,
  background: COLORS.bgSoft,
  border: `1px solid ${COLORS.border}`,
  color: COLORS.text,
  fontSize: 13,
};

const metaTextStyle: React.CSSProperties = {
  color: COLORS.muted,
  fontSize: 13,
  marginBottom: 8,
};

const itemsBoxStyle: React.CSSProperties = {
  background: COLORS.bgSoft,
  border: `1px solid ${COLORS.border}`,
  borderRadius: 18,
  padding: 14,
  marginTop: 10,
};

const itemStyle: React.CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  gap: 12,
  padding: "10px 0",
  borderBottom: `1px solid ${COLORS.border}`,
};

const notesStyle: React.CSSProperties = {
  marginTop: 12,
  padding: 14,
  borderRadius: 16,
  background: "rgba(255,255,255,0.7)",
  border: `1px solid ${COLORS.border}`,
  color: COLORS.text,
};
const cardActionsStyle: React.CSSProperties = {
  marginTop: 14,
  display: "flex",
  gap: 10,
  flexWrap: "wrap",
};

const dangerButtonStyle: React.CSSProperties = {
  padding: "12px 14px",
  borderRadius: 14,
  border: "none",
  fontWeight: 700,
};

const emptyBoxStyle: React.CSSProperties = {
  padding: 16,
  borderRadius: 18,
  background: COLORS.bgSoft,
  border: `1px dashed ${COLORS.border}`,
  color: COLORS.muted,
};

const secondaryButtonStyle: React.CSSProperties = {
  display: "inline-block",
  padding: "12px 18px",
  borderRadius: 14,
  border: `1px solid ${COLORS.border}`,
  background: "rgba(255,255,255,0.75)",
  color: COLORS.text,
  textDecoration: "none",
  fontWeight: 700,
};

const primaryHeaderButtonStyle: React.CSSProperties = {
  display: "inline-block",
  padding: "12px 18px",
  borderRadius: 14,
  border: "none",
  background: `linear-gradient(180deg, ${COLORS.primary} 0%, ${COLORS.primaryDark} 100%)`,
  color: "white",
  textDecoration: "none",
  fontWeight: 700,
  boxShadow: "0 8px 18px rgba(123, 34, 24, 0.20)",
};