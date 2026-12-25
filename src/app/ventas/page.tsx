"use client";

import { mapaTopes, topeDe, pctConTope } from "@/lib/topeDescuento";
import { useEffect, useMemo, useState, useCallback, useRef } from "react";
import { itemSubtotal, pesoMuyBajo, gramos } from "@/lib/itemSubtotal";
import { puntosPorBloque, esEntregaADomicilio } from "@/lib/puntos";
import { getSupabaseClient } from "@/lib/supabase";
import { resilientQuery } from "@/lib/resilience";
import { smartPrintTicket, type TicketData } from "@/lib/printer";
import PrinterButton from "@/components/PrinterButton";
import ScaleButton from "@/components/ScaleButton";
import { getScale } from "@/lib/scale";
import { sendCfd, type CfdItemLine } from "@/lib/cfd-channel";
import QrScanner from "@/components/QrScanner";
import ProduccionCarne from "@/components/ProduccionCarne";

type Item = {
  id: string;
  product: string;
  kilos: number;
  prepared_kilos?: number | null;
  price: number;
  sale_type?: "kg" | "pieza";
  quantity?: number | null;
  is_fixed_price_piece?: boolean;
  is_excluded_from_discount?: boolean;
  max_discount_percent?: number | null;
  // Pedido jalado (teléfono / tienda en línea) que todavía no se pesa en mostrador
  falta_pesar?: boolean;
  kilos_pedidos?: number;
};

type Product = {
  id: string;
  name: string;
  price: number;
  category: string | null;
  fixed_piece_price?: number | null;
  is_excluded_from_discount?: boolean;
  max_discount_percent?: number | null;
  availability?: "siempre" | "sobre_pedido" | null;
  agotado_fecha?: string | null;
};
type Ticket = {
  id: string;
  customer_id?: string | null;
  customer_name: string | null;
  status: string | null;
  payment_status: string | null;
  payment_method?: string | null;
  created_at?: string | null;
  source?: string | null;
  order_items?: {
    id: string;
    product: string;
    kilos: number;
    price: number;
    sale_type?: "kg" | "pieza" | null;
    quantity?: number | null;
    is_fixed_price_piece?: boolean | null;
  }[];
};
type Customer = {
  id: string;
  name: string;
  customer_type?: string;
  discount_percent?: number;
};

const COLORS = {
  bg: "#f7f1e8",
  bgSoft: "#fbf8f3",
  card: "rgba(255,255,255,0.92)",
  border: "rgba(92, 27, 17, 0.10)",
  text: "#3b1c16",
  muted: "#7a5a52",
  primary: "#7b2218",
  primaryDark: "#5a190f",
  success: "#1f7a4d",
  warning: "#a66a10",
  danger: "#b42318",
  shadow: "0 10px 30px rgba(91, 25, 15, 0.08)",
};

function makeId() {
  return `${Date.now()}-${Math.random()}`;
}

function money(value?: number | null) {
  return String(Math.ceil(Number(value || 0)));
}

function shortId(id: string) {
  return id.slice(0, 6);
}

function ticketFolio(id: string) {
  return `TK-${shortId(id)}`;
}
function formatHour(value?: string | null) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "-";

  return date.toLocaleTimeString("es-MX", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "America/Mexico_City",
  });
}

function getTicketTotal(ticket: Ticket) {
  return (ticket.order_items || []).reduce((acc, item) => {
    if (item.sale_type === "pieza" && item.is_fixed_price_piece) {
      return acc + Number(item.quantity || 0) * Number(item.price || 0);
    }

    return acc + itemSubtotal(item);
  }, 0);
}

function paymentBadgeStyle(status?: string | null): React.CSSProperties {
  if (status === "pagado") {
    return {
      background: "rgba(31,122,77,0.12)",
      color: COLORS.success,
    };
  }

  if (status === "credito" || status === "credito_autorizado") {
    return {
      background: "rgba(166,106,16,0.12)",
      color: COLORS.warning,
    };
  }

  if (status === "cancelado") {
    return {
      background: "rgba(180,35,24,0.10)",
      color: COLORS.danger,
    };
  }

  return {
    background: "rgba(53,92,125,0.12)",
    color: COLORS.text,
  };
}

function paymentStatusLabel(status?: string | null) {
  if (status === "pagado") return "Pagado, entregar";
  if (status === "credito" || status === "credito_autorizado") return "Crédito";
  if (status === "cancelado") return "Cancelado";
  return "Esperando pago";
}
export default function VentasPage() {
  const supabase = getSupabaseClient();

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);

  // Timeout: si loading lleva >15s, mostrar botón reintentar
  useEffect(() => {
    if (!loading) return;
    const t = setTimeout(() => {
      setLoading(false);
      setLoadError(true);
    }, 15000);
    return () => clearTimeout(t);
  }, [loading]);
  const [saving, setSaving] = useState(false);

 const [products, setProducts] = useState<Product[]>([]);
 // Existencias: el carnicero marca "se acabó hoy"; se restablece solo al día siguiente
 const [showExistencias, setShowExistencias] = useState(false);
 const [existenciasSearch, setExistenciasSearch] = useState("");
const [customers, setCustomers] = useState<Customer[]>([]);
const [tickets, setTickets] = useState<Ticket[]>([]);
const [items, setItems] = useState<Item[]>([]);
const [selectedProduct, setSelectedProduct] = useState<string>("");
const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
const [search, setSearch] = useState("");
const [kilos, setKilos] = useState("");
  const [showNumKeypad, setShowNumKeypad] = useState(false);
  const [keypadValue, setKeypadValue] = useState("");

  function keypadAppend(ch: string) {
    setKeypadValue((prev: string) => {
      if (ch === "." && prev.includes(".")) return prev;
      if (prev === "0" && ch !== ".") return ch;
      const next = prev + ch;
      return next.length > 7 ? prev : next;
    });
  }
  function keypadBackspace() {
    setKeypadValue((prev: string) => prev.slice(0, -1));
  }
  function keypadClear() {
    setKeypadValue("");
  }
  function keypadConfirm() {
    setKilos(keypadValue);
    setShowNumKeypad(false);
  }
const [lastSavedFolio, setLastSavedFolio] = useState("");

const [customerMode, setCustomerMode] = useState<"general" | "existente">("general");
const [selectedCustomerId, setSelectedCustomerId] = useState("");
// Puntos que ya trae el cliente elegido (para saludarlo en la pantalla del cliente)
const [saldoPuntosCliente, setSaldoPuntosCliente] = useState<number | null>(null);
// El descuento mayoreo se lee del cliente, no se elige en Mostrador
const [printTicketData, setPrintTicketData] = useState<{
  folio: string;
  orderId: string;
  customerName: string;
  attendant: string;
  items: Item[];
  total: number;
  entrega?: string;
  repartidor?: string;
} | null>(null);

// Empleado atendiendo
const CARNICEROS = ["Manuel", "Ricardo", "Juanito", "Carlos", "Don Luis", "Sergio"];
const [attendant, setAttendant] = useState("");

// Ventas en espera (hold)
type HeldSale = {
  id: string;
  employee_name: string;
  items: Item[];
  notes: string;
  created_at: string;
  // De quién era la venta pausada: cliente elegido y pedido jalado (si lo había)
  contexto?: {
    customerMode?: "general" | "existente";
    selectedCustomerId?: string;
    pulledOrderId?: string | null;
    pulledInfo?: { cliente: string; notas: string; origen: string; entrega?: string; repartidor?: string } | null;
  } | null;
};
const [heldSales, setHeldSales] = useState<HeldSale[]>([]);
const [showHeld, setShowHeld] = useState(false);
const [holdNote, setHoldNote] = useState("");
const [showHoldModal, setShowHoldModal] = useState(false);

// Modo POS pantalla completa
const [isPOS, setIsPOS] = useState(false);

// Pedidos de producción listos para pesar
const [prodOrders, setProdOrders] = useState<Ticket[]>([]);
const [showProdOrders, setShowProdOrders] = useState(false);
const [pulledOrderId, setPulledOrderId] = useState<string | null>(null);
// Tarjeta de cliente: el lector solo escucha cuando el carnicero toca "Escanear tarjeta"
const [showClientScan, setShowClientScan] = useState(false);
const [clientScanCam, setClientScanCam] = useState(false);
const [clientScanMsg, setClientScanMsg] = useState("");
const [pulledInfo, setPulledInfo] = useState<{ cliente: string; notas: string; origen: string; entrega?: string; repartidor?: string } | null>(null);

// Báscula Torrey
const [scaleWeight, setScaleWeight] = useState<number>(0);
const [scaleStable, setScaleStable] = useState<boolean>(false);
const [scaleConnected, setScaleConnected] = useState<boolean>(false);

  useEffect(() => {
  loadProducts();
  loadCustomers();
  loadTickets();
  loadHeldSales();
  loadProdOrders();

  const interval = setInterval(() => {
    loadTickets();
    loadHeldSales();
    loadProdOrders();
  }, 30000);

  return () => clearInterval(interval);
}, []);

  // Detectar salida de fullscreen (Esc)
  useEffect(() => {
    const handler = () => { if (!document.fullscreenElement) setIsPOS(false); };
    document.addEventListener("fullscreenchange", handler);
    return () => document.removeEventListener("fullscreenchange", handler);
  }, []);

  // Suscripción a báscula Torrey
  useEffect(() => {
    const scale = getScale();
    setScaleConnected(scale.isConnected);

    const unsub = scale.onWeight((w, _unit, s) => {
      setScaleWeight(w);
      setScaleStable(s);
      setScaleConnected(scale.isConnected);
    });

    // Revisar conexión cada 2s
    const checkInterval = setInterval(() => {
      setScaleConnected(scale.isConnected);
    }, 2000);

    return () => {
      unsub();
      clearInterval(checkInterval);
    };
  }, []);

  // Saldo de puntos del cliente elegido
  useEffect(() => {
    let vivo = true;
    setSaldoPuntosCliente(null);
    if (customerMode !== "existente" || !selectedCustomerId) return;
    (async () => {
      const { data, error } = await supabase.rpc("puntos_de_cliente", { p_customer_id: selectedCustomerId });
      if (!vivo || error) return;
      const r = Array.isArray(data) ? data[0] : data;
      if (r) setSaldoPuntosCliente(Number(r.saldo || 0));
    })();
    return () => { vivo = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerMode, selectedCustomerId]);

  // ─── Emitir al display del cliente (BroadcastChannel) ───
  useEffect(() => {
    // Cliente identificado (tarjeta escaneada o elegido de la lista): se le saluda por su nombre
    const cliente = customerMode === "existente" ? customers.find((c) => c.id === selectedCustomerId) : undefined;
    const nombreCliente = cliente?.name ? cliente.name.trim().split(/\s+/)[0] : undefined;
    // Misma regla que Caja: mayoreo y clientes con descuento juntan a la mitad; se excluyen los
    // productos marcados "no dan puntos". Se abonan al pagar, aquí solo se le avisa cuántos serán.
    const juntaPuntos = !!cliente;
    // Mayoreo y clientes con descuento juntan 1 punto por cada $200; los demás, por cada $100
    const pesosPorPunto = cliente && (cliente.customer_type === "mayoreo" || Number(cliente.discount_percent || 0) > 0) ? 200 : 100;
    const noDanPuntos = new Set(products.filter((p) => (p as { is_excluded_from_points?: boolean }).is_excluded_from_points).map((p) => p.name));
    const puntos = juntaPuntos
      ? Math.floor(items.reduce((acc, i) => acc + (noDanPuntos.has(i.product) ? 0 : itemSubtotal(i)), 0) / pesosPorPunto) * puntosPorBloque({ conDescuento: pesosPorPunto === 200, aDomicilio: esEntregaADomicilio(pulledInfo?.entrega), conSaldo: false })
      : undefined;
    const saldoPuntos = juntaPuntos ? saldoPuntosCliente : undefined;

    if (items.length === 0) {
      if (nombreCliente) sendCfd("mostrador", { type: "venta_activa", items: [], total: 0, customerName: nombreCliente, puntos, saldoPuntos });
      else sendCfd("mostrador", { type: "idle" });
      return;
    }
    const cfdItems: CfdItemLine[] = items.map((i) => ({
      product: i.product,
      kilos: i.kilos,
      price: i.price,
      sale_type: i.sale_type,
      quantity: i.quantity,
      is_fixed_price_piece: i.is_fixed_price_piece,
    }));
    const cfdTotal = items.reduce((acc, i) => acc + itemSubtotal(i), 0);
    sendCfd("mostrador", { type: "venta_activa", items: cfdItems, total: cfdTotal, customerName: nombreCliente, puntos, saldoPuntos });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, customerMode, selectedCustomerId, customers, products, saldoPuntosCliente]);

  // Heartbeat cada 5s para que el display sepa que estamos activos
  useEffect(() => {
    const hb = setInterval(() => sendCfd("mostrador", { type: "heartbeat" }), 5000);
    return () => clearInterval(hb);
  }, []);

  function hoyMX(): string {
    return new Date().toLocaleDateString("en-CA", { timeZone: "America/Mexico_City" }); // YYYY-MM-DD
  }
  function agotadoHoy(p: Product): boolean {
    return !!p.agotado_fecha && p.agotado_fecha === hoyMX();
  }
  async function toggleAgotadoHoy(p: Product) {
    const quien = attendant || "carnicero";
    const nuevo = agotadoHoy(p) ? null : hoyMX();
    const { error } = await supabase
      .from("products")
      .update({ agotado_fecha: nuevo, agotado_por: nuevo ? quien : null })
      .eq("id", p.id);
    if (error) { alert("No se pudo actualizar la existencia"); return; }
    setProducts((prev) => prev.map((x) => (x.id === p.id ? { ...x, agotado_fecha: nuevo } : x)));
  }

  async function loadProducts() {
    setLoading(true);

    const { data, error, fromCache } = await resilientQuery(
      () =>
        supabase
          .from("products")
          .select("id, name, price, category, fixed_piece_price, is_excluded_from_discount, max_discount_percent, is_excluded_from_points, availability, agotado_fecha")
          .eq("is_active", true)
          .order("category", { ascending: true })
          .order("name", { ascending: true }),
      "ventas_products"
    );

    if (error && !data) {
      console.log(error);
      alert("No se pudieron cargar los productos");
      setLoading(false);
      return;
    }

    if (fromCache) console.log("[Resilience] Productos cargados desde cache local");
    setProducts((data as Product[]) || []);
    setLoading(false);
  }
  async function loadTickets() {
  try {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const SELECT = `
        id,
        customer_name,
        status,
        payment_status,
        payment_method,
        created_at,
        source,
        order_items (
          id,
          product,
          kilos,
          price,
          sale_type,
          quantity,
          is_fixed_price_piece
        )
      `;

    // 1) Los mas recientes (vista normal del mostrador)
    // 2) TODOS los que siguen pendientes de entrega, sin limite:
    //    si no se ven aqui, bloquean el cierre de caja sin que nadie sepa por que.
    const [recientesRes, pendientesRes] = await Promise.all([
      supabase
        .from("orders")
        .select(SELECT)
        .eq("source", "mostrador")
        .gte("created_at", since)
        .order("created_at", { ascending: false })
        .limit(12),
      supabase
        .from("orders")
        .select(SELECT)
        .eq("source", "mostrador")
        .gte("created_at", since)
        .not("status", "in", '("entregado","cancelado")')
        .order("created_at", { ascending: false }),
    ]);

    if (recientesRes.error) {
      console.log(recientesRes.error);
      return;
    }

    // Unir sin duplicados, MÁS VIEJO PRIMERO: los carniceros atienden en
    // orden de llegada, así el ticket que lleva más tiempo esperando queda
    // hasta arriba y no se le olvida a nadie.
    const porId = new Map<string, Ticket>();
    for (const t of ((recientesRes.data as Ticket[]) || [])) porId.set(t.id, t);
    for (const t of ((pendientesRes.data as Ticket[]) || [])) porId.set(t.id, t);

    const merged = Array.from(porId.values()).sort(
      (a, b) =>
        new Date(a.created_at || 0).getTime() - new Date(b.created_at || 0).getTime()
    );

    setTickets(merged);
  } catch {
    // Silent — polling should never block operations
  }
}

async function loadCustomers() {
  const { data, error } = await supabase
    .from("customers")
    .select("id, name, customer_type, discount_percent")
    .order("name", { ascending: true });

  if (error) {
    console.log(error);
    return;
  }

  setCustomers((data as Customer[]) || []);
}

// Recibe lo que leyó el lector (o la cámara) y deja seleccionado al cliente.
// Tolera lectores con teclado en español, que cambian el guion por otro signo.
async function usarTarjetaCliente(texto: string) {
  const limpio = (texto || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const m = limpio.match(/cli([0-9a-f]{32})/);
  if (!m) {
    setClientScanMsg("Ese código no es una tarjeta de cliente. Pídele que abra “Mi cuenta” en la página y muestre su tarjeta.");
    return;
  }
  const h = m[1];
  const id = `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  const { data, error } = await supabase.from("customers").select("id, name, customer_type, discount_percent").eq("id", id).maybeSingle();
  if (error || !data) {
    setClientScanMsg("No encontramos a ese cliente. Intenta de nuevo o búscalo por nombre.");
    return;
  }
  const cliente = data as Customer;
  setCustomers((prev) => (prev.some((c) => c.id === cliente.id) ? prev : [...prev, cliente]));
  setCustomerMode("existente");
  setSelectedCustomerId(cliente.id);
  setShowClientScan(false);
  setClientScanCam(false);
  setClientScanMsg("");
}

// Mientras la ventana de escaneo está abierta, lo que "teclea" el lector se captura aquí
useEffect(() => {
  if (!showClientScan || clientScanCam) return;
  let buffer = "";
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") { setShowClientScan(false); setClientScanMsg(""); return; }
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Enter") {
      const leido = buffer;
      buffer = "";
      if (leido.length >= 8) usarTarjetaCliente(leido);
      return;
    }
    if (e.key.length === 1) buffer += e.key;
  };
  window.addEventListener("keydown", onKey, true);
  return () => window.removeEventListener("keydown", onKey, true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
}, [showClientScan, clientScanCam]);

function pullProdOrder(order: Ticket) {
  if (items.length > 0 && !confirm("Ya tienes productos en el carrito. ¿Reemplazar con este pedido?")) return;
  const loadedItems: Item[] = (order.order_items || []).map((oi) => {
    // Si el carnicero ya lo peso, ese peso manda y NO se puede perder:
    // sin el, cobranza volveria a calcular piezas x precio del kilo.
    const pesado = Number((oi as { prepared_kilos?: number | null }).prepared_kilos || 0);
    return {
      id: crypto.randomUUID(),
      product: oi.product,
      kilos: pesado > 0 ? pesado : Number(oi.kilos || 0),
      prepared_kilos: pesado > 0 ? pesado : null,
      price: Number(oi.price || 0),
      quantity: oi.quantity ?? undefined,
      sale_type: oi.sale_type || "kg",
      is_fixed_price_piece: oi.is_fixed_price_piece ?? false,
      // Lo que va por kilo y nadie ha pesado todavía: hay que pesarlo antes del ticket
      falta_pesar: !(oi.is_fixed_price_piece ?? false) && !(pesado > 0),
      kilos_pedidos: Number(oi.kilos || 0),
    };
  });
  setItems(loadedItems);
  setPulledOrderId(order.id);
  setPulledInfo({
    cliente: order.customer_name || "",
    notas: (order as { notes?: string | null }).notes || "",
    origen: (order as { source?: string | null }).source || "",
    entrega: (order as { delivery_address?: string | null }).delivery_address || "",
    repartidor: (order as { driver_notes?: string | null }).driver_notes || "",
  });
  // Cargar cliente del pedido
  if (order.customer_id) {
    setCustomerMode("existente");
    setSelectedCustomerId(order.customer_id);
  } else {
    setCustomerMode("general");
    setSelectedCustomerId("");
  }
  setShowProdOrders(false);
}

async function loadProdOrders() {
  try {
    const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const { data } = await supabase
      .from("orders")
      .select(`id, customer_name, customer_id, status, source, notes, delivery_address, driver_notes, created_at, payment_status, order_items (id, product, kilos, prepared_kilos, price, sale_type, quantity, is_fixed_price_piece)`)
      .not("source", "in", "(mostrador,caja_manual,pedido_mostrador)")
      .or("payment_status.eq.pendiente,payment_status.is.null")
      .not("status", "eq", "cancelado")
      .gte("created_at", since)
      .order("created_at", { ascending: false })
      .limit(30);
    setProdOrders((data as Ticket[]) || []);
  } catch {
    // Silent — polling should never block operations
  }
}

async function loadHeldSales() {
  try {
    const { data } = await supabase
      .from("held_sales")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(10);
    setHeldSales((data as HeldSale[]) || []);
  } catch {
    // Silent — polling should never block operations
  }
}

async function holdCurrentSale() {
  if (items.length === 0) { alert("No hay productos para poner en espera"); return; }
  if (!attendant) { alert("Selecciona quién está atendiendo"); return; }

  const { error } = await supabase.from("held_sales").insert({
    employee_name: attendant,
    items: JSON.stringify(items),
    notes: holdNote.trim() || null,
    contexto: { customerMode, selectedCustomerId, pulledOrderId, pulledInfo },
  });

  if (error) { alert("Error: " + error.message); return; }

  // Al pausar, Mostrador regresa a venta de público en general: el siguiente cliente
  // no hereda el nombre ni el pedido de la venta que se quedó en espera.
  setItems([]);
  setPulledOrderId(null);
  setPulledInfo(null);
  setCustomerMode("general");
  setSelectedCustomerId("");
  setHoldNote("");
  setShowHoldModal(false);
  loadHeldSales();
}

async function resumeHeldSale(sale: HeldSale) {
  // If current cart has items, ask
  if (items.length > 0) {
    if (!confirm("Ya tienes productos en el carrito. ¿Quieres reemplazarlos con la venta en espera?")) return;
  }

  const parsedItems = typeof sale.items === "string" ? JSON.parse(sale.items) : sale.items;
  setItems(parsedItems as Item[]);
  setAttendant(sale.employee_name);
  // Regresa también de quién era: cliente y pedido jalado
  const ctx = sale.contexto || null;
  setPulledOrderId(ctx?.pulledOrderId || null);
  setPulledInfo(ctx?.pulledInfo || null);
  if (ctx?.customerMode === "existente" && ctx.selectedCustomerId) {
    setCustomerMode("existente");
    setSelectedCustomerId(ctx.selectedCustomerId);
  } else {
    setCustomerMode("general");
    setSelectedCustomerId("");
  }

  // Delete held sale
  await supabase.from("held_sales").delete().eq("id", sale.id);
  loadHeldSales();
  setShowHeld(false);
}

async function deleteHeldSale(id: string) {
  if (!confirm("¿Eliminar esta venta en espera?")) return;
  await supabase.from("held_sales").delete().eq("id", id);
  loadHeldSales();
}

  const groupedCategories = useMemo(() => {
    const grouped: Record<string, Product[]> = {};

    for (const product of products) {
      const category = (product.category || "Complementos").trim();

      if (!grouped[category]) {
        grouped[category] = [];
      }

      grouped[category].push(product);
    }

    return grouped;
  }, [products]);

  const categoryNames = useMemo(() => {
    return Object.keys(groupedCategories);
  }, [groupedCategories]);

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();

    if (!q) {
      if (!selectedCategory) return [];
      return groupedCategories[selectedCategory] || [];
    }

    return products.filter((product) =>
      product.name.toLowerCase().includes(q)
    );
  }, [search, selectedCategory, groupedCategories, products]);
  const selectedProductData = useMemo(() => {
  return products.find((p) => p.name === selectedProduct) || null;
}, [products, selectedProduct]);

const isFixedPieceProduct =
  selectedProductData?.fixed_piece_price !== null &&
  selectedProductData?.fixed_piece_price !== undefined;

  // Estado para leyenda de báscula vacía
  const [scaleZeroWarning, setScaleZeroWarning] = useState(false);

  // Aviso breve de "producto agregado": el carnicero ve y oye que sí entró, sin tener que bajar a buscarlo
  const [avisoAgregado, setAvisoAgregado] = useState<{ texto: string; n: number } | null>(null);
  const [ultimoAgregadoId, setUltimoAgregadoId] = useState<string | null>(null);
  const avisoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  function avisarAgregado(id: string, producto: string, detalle: string) {
    setUltimoAgregadoId(id);
    setAvisoAgregado({ texto: `${producto} · ${detalle}`, n: Date.now() });
    if (avisoTimer.current) clearTimeout(avisoTimer.current);
    avisoTimer.current = setTimeout(() => setAvisoAgregado(null), 2200);
    try {
      const AC = (window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext
        || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AC) {
        const ctx = new AC();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.value = 880;
        gain.gain.value = 0.15;
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.12);
        osc.onended = () => { try { ctx.close(); } catch { /* nada */ } };
      }
    } catch { /* sin sonido en este equipo: el letrero sí sale */ }
  }

  function addItem() {
  const product = products.find((p) => p.name === selectedProduct);

  if (!selectedProduct) {
    alert("Selecciona un producto");
    return;
  }

  if (!product) {
    alert("No encontramos el producto");
    return;
  }

  // Limpiar warning de báscula
  setScaleZeroWarning(false);

if (isFixedPieceProduct && !Number.isInteger(Number(kilos))) {
  alert("Este producto se vende por pieza, no por kilos");
  return;
}
  if (isFixedPieceProduct) {
    const cleanQuantity = Number(kilos);

    if (!cleanQuantity || cleanQuantity <= 0 || !Number.isInteger(cleanQuantity)) {
      alert("Captura piezas válidas");
      return;
    }

    const nuevoIdPieza = makeId();
    setItems((prev) => [
      ...prev,
      {
        id: nuevoIdPieza,
        product: product.name,
        kilos: 0,
        price: Number(Number(product.fixed_piece_price || 0).toFixed(2)),
        sale_type: "pieza",
        quantity: cleanQuantity,
        is_fixed_price_piece: true,
        is_excluded_from_discount: Boolean(product.is_excluded_from_discount),
        max_discount_percent: product.max_discount_percent ?? null,
      },
    ]);
    avisarAgregado(nuevoIdPieza, product.name, `${cleanQuantity} pza`);

    setKilos("");
    return;
  }

  // --- Lógica de báscula como principal ---
  // Si la báscula está conectada, usarla automáticamente
  let finalKilos: number;

  if (scaleConnected) {
    // Báscula conectada: usar peso de la báscula
    if (scaleWeight <= 0) {
      // Báscula en 0: mostrar leyenda y no agregar
      setScaleZeroWarning(true);
      return;
    }
    finalKilos = scaleWeight;
  } else {
    // Sin báscula: usar input manual como antes
    finalKilos = Number(kilos);
    if (!finalKilos || finalKilos <= 0) {
      alert("Captura kilos válidos");
      return;
    }
  }

  // Candado de peso mínimo: nada por kilo sale con menos de 50 gramos (lo sin costo no entra)
  const precioRenglon = Number(product.price || 0) > 0 ? Number(product.price) : Number(product.fixed_piece_price || 0);
  if (pesoMuyBajo({ kilos: finalKilos, price: precioRenglon, sale_type: "kg" })) {
    alert(`${scaleConnected ? "La báscula marca" : "Pusiste"} ${gramos(finalKilos)}. No se puede vender menos de 50 gramos: ${scaleConnected ? "pon el producto en la báscula y vuelve a agregarlo" : "revisa el peso"}.`);
    return;
  }

  if (!pesoConfiable(Number(finalKilos.toFixed(3)))) return;

  const nuevoIdKg = makeId();
  avisarAgregado(nuevoIdKg, product.name, `${Number(finalKilos.toFixed(3)).toFixed(3)} kg`);
  setItems((prev) => [
    ...prev,
    {
      id: nuevoIdKg,
      product: product.name,
      kilos: Number(finalKilos.toFixed(3)),
      price: Number((Number(product.price || 0) > 0 ? Number(product.price) : Number(product.fixed_piece_price || 0)).toFixed(2)),
      sale_type: "kg",
      quantity: null,
      is_fixed_price_piece: false,
      is_excluded_from_discount: Boolean(product.is_excluded_from_discount),
      max_discount_percent: product.max_discount_percent ?? null,
    },
  ]);

  setKilos("");
  setScaleZeroWarning(false);
}

  function removeItem(id: string) {
    setItems((prev) => prev.filter((i) => i.id !== id));
  }

  // Candados de báscula (21 dic 2026, pedido de Karina Marín: 5 productos con el mismo peso exacto).
  // 1) Si la báscula lleva segundos sin mandar lectura, el número en pantalla puede ser el de antes.
  // 2) Si el peso es idéntico al gramo al de otro renglón del ticket, casi seguro no se cambió el producto.
  // Son avisos con confirmación, no bloqueos: nunca impiden vender.
  function pesoConfiable(peso: number, idPropio?: string): boolean {
    if (!scaleConnected) return true;
    const ms = getScale().msSinLectura;
    if (!scaleStable || ms > 4000) {
      const seg = ms > 600000 ? "mucho tiempo" : `${Math.round(ms / 1000)} segundos`;
      if (!confirm(`⚠️ La báscula lleva ${seg} sin mandar un peso nuevo.\n\nPuede estar trabada y mostrando el peso de antes (${peso.toFixed(3)} kg).\n\nLevanta el producto y vuelve a ponerlo. Si el número no cambia, desconecta y vuelve a conectar la báscula.\n\n¿Usar de todos modos este peso?`)) return false;
    }
    const igual = items.find((i) => i.id !== idPropio && !i.falta_pesar && !(i.sale_type === "pieza" && i.is_fixed_price_piece) && Number(Number(i.kilos || 0).toFixed(3)) === Number(peso.toFixed(3)));
    if (igual) {
      if (!confirm(`⚠️ ${peso.toFixed(3)} kg es exactamente el mismo peso que ya tiene "${igual.product}" en este ticket.\n\n¿Ya cambiaste el producto en la báscula?\n\nAceptar = sí, pesa lo mismo.\nCancelar = volver a pesar.`)) return false;
    }
    return true;
  }

  // Pesar (o rectificar) un renglón de un pedido jalado
  function pesarItem(id: string) {
    const w = scaleConnected ? scaleWeight : Number(kilos);
    if (!w || w <= 0) {
      alert(scaleConnected ? "Pon el producto en la báscula para pesarlo" : "Escribe el peso real en kilos y vuelve a tocar Pesar");
      return;
    }
    const peso = Number(Number(w).toFixed(3));
    const renglon = items.find((i) => i.id === id);
    if (renglon && pesoMuyBajo({ ...renglon, kilos: peso, prepared_kilos: peso })) {
      alert(`La báscula marca ${gramos(peso)}. No se puede vender menos de 50 gramos: pon el producto en la báscula y vuelve a tocar Pesar.`);
      return;
    }
    if (!pesoConfiable(peso, id)) return;
    setItems((prev) => prev.map((item) => (item.id === id ? { ...item, kilos: peso, prepared_kilos: peso, falta_pesar: false } : item)));
    setKilos("");
  }

  function changePieceQty(id: string, delta: number) {
    setItems((prev) => prev.map((item) => {
      if (item.id !== id) return item;
      const newQty = Math.max(1, Number(item.quantity || 0) + delta);
      return { ...item, quantity: newQty };
    }));
  }
async function deleteTicket(id: string) {
  const pin = prompt("Ingresa el PIN de administrador para eliminar este ticket:");
  if (!pin) return;

  try {
    const verifyRes = await fetch("/api/auth/verify-pin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin }),
    });

    if (!verifyRes.ok) {
      alert("PIN incorrecto");
      return;
    }

    const verifyData = await verifyRes.json();
    if (verifyData.role !== "admin") {
      alert("Solo el administrador puede eliminar tickets");
      return;
    }
  } catch {
    alert("Error verificando PIN");
    return;
  }

  // Un ticket ya entregado o ya pagado NO se puede borrar
  const { data: ord } = await supabase
    .from("orders")
    .select("status, payment_status")
    .eq("id", id)
    .maybeSingle();

  if (ord?.status === "entregado") {
    alert("Este ticket YA FUE ENTREGADO al cliente y no se puede eliminar.");
    return;
  }

  if (ord && ["pagado", "credito", "credito_autorizado"].includes(String(ord.payment_status || ""))) {
    alert(
      "Este ticket ya está cobrado y no se puede eliminar desde mostrador.\n\nSi hay un error, cancélalo desde Caja con el código de cajera para que quede registrado."
    );
    return;
  }

  const motivo = prompt("¿Por qué se elimina este ticket? (queda registrado en Cancelados)");
  if (motivo === null) return;
  if (!motivo.trim()) { alert("Escribe el motivo."); return; }

  // No se borra: se marca como cancelado para que quede rastro
  // (quién, cuándo, por qué y qué llevaba) en Admin > Cancelados.
  const { error } = await supabase
    .from("orders")
    .update({
      status: "cancelado",
      payment_status: "cancelado",
      canceled_at: new Date().toISOString(),
      cancel_reason: `Eliminado desde mostrador: ${motivo.trim()}`,
      cancelled_by: "admin (mostrador)",
    })
    .eq("id", id)
    .neq("status", "entregado");

  if (error) {
    alert("Error al eliminar: " + error.message);
    return;
  }

  setTickets((prev) => prev.filter((t) => t.id !== id));
}

async function deliverTicket(id: string) {
  const { error } = await supabase
    .from("orders")
    .update({ status: "entregado", delivered_at: new Date().toISOString() })
    .eq("id", id);

  if (error) {
    console.log(error);
    alert("Error al entregar: " + error.message);
    return;
  }

  // Actualizar lista local inmediatamente
  setTickets((prev) => prev.map((t) => t.id === id ? { ...t, status: "entregado" } : t));
  await loadTickets();
}
  async function saveTicket() {
    if (items.length === 0) {
      alert("Todavía no agregas productos");
      return;
    }

    // Pedido jalado: no se imprime ticket sin pesar antes lo que va por kilo
    if (pulledOrderId) {
      const sinPesar = items.filter((i) => i.falta_pesar);
      if (sinPesar.length > 0) {
        alert(`PESA PRIMERO LOS ARTÍCULOS\n\nFalta pesar:\n${sinPesar.map((i) => `• ${i.product}`).join("\n")}\n\nPon cada producto en la báscula y toca "Pesar" en su renglón. Así el ticket sale con el peso real.`);
        return;
      }
    }

    // Candado de peso mínimo: nada por kilo sale con menos de 50 gramos
    const pesoBajo = items.filter((i) => !i.falta_pesar && pesoMuyBajo(i));
    if (pesoBajo.length > 0) {
      alert(`PESO DEMASIADO BAJO\n\nEstos productos traen menos de 50 gramos:\n${pesoBajo.map((i) => `• ${i.product} — ${gramos(i.prepared_kilos ?? i.kilos)}`).join("\n")}\n\nParece que la báscula estaba vacía. Quita el renglón y vuelve a pesarlo. No se puede vender menos de 50 gramos.`);
      return;
    }

    setSaving(true);

    // Timeout de 20 segundos para evitar cuelgues
    let timedOut = false;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      setSaving(false);
      alert("La conexión está lenta. Verifica si el ticket se guardó en la lista de abajo antes de reintentar.");
    }, 20000);

    try {

let customerName = "MOSTRADOR";
let customerId: string | null = null;

if (customerMode === "existente" && selectedCustomerId) {
  const selectedCustomer = customers.find((c) => c.id === selectedCustomerId);

  if (selectedCustomer) {
    customerName = selectedCustomer.name;
    customerId = selectedCustomer.id;
  }
}

let orderId: string;

if (pulledOrderId) {
  // ── Actualizar pedido existente de producción ──
  // Conservar datos del cliente original del pedido y buscar su descuento
  const { data: origOrder } = await supabase
    .from("orders")
    .select("customer_id, customer_name, notes, source, captured_by")
    .eq("id", pulledOrderId)
    .single();
  // Conservar las notas y el origen del pedido (quién pidió, entrega, regalo, pago anticipado…)
  const notasOriginales = String(origOrder?.notes || "").trim();
  const origenTxt = origOrder?.source === "telefono" && !notasOriginales.includes("Pedido por teléfono") ? "📞 Pedido por teléfono" : "";
  if (origOrder?.customer_name) customerName = origOrder.customer_name;
  if (origOrder?.customer_id) customerId = origOrder.customer_id;

  // Buscar descuento del cliente original (no depender del UI)
  let pulledDiscount = selectedCustomerIsMayoreo ? mayoreoDiscount : 0;
  let pulledDiscountAmount = selectedCustomerIsMayoreo ? mayoreoDiscountAmount : 0;

  if (pulledDiscount === 0 && origOrder?.customer_id) {
    const { data: origCustomer } = await supabase
      .from("customers")
      .select("customer_type, discount_percent")
      .eq("id", origOrder.customer_id)
      .single();
    if (origCustomer?.customer_type === "mayoreo" && Number(origCustomer.discount_percent || 0) > 0) {
      const pct = Number(origCustomer.discount_percent);
      pulledDiscount = pct;
      // Re-fetch products para validar is_excluded_from_discount con datos FRESCOS de BD
      const productNames = Array.from(new Set(items.map((i) => i.product).filter(Boolean)));
      const { data: freshProducts } = await supabase
        .from("products")
        .select("name, is_excluded_from_discount, max_discount_percent")
        .in("name", productNames);
      const excludedMap = new Map<string, boolean>(
        (freshProducts || []).map((p: { name: string; is_excluded_from_discount: boolean | null }) => [p.name, !!p.is_excluded_from_discount])
      );
      const topes = mapaTopes(freshProducts);
      pulledDiscountAmount = items.reduce((acc, item) => {
        if (excludedMap.get(item.product)) return acc;
        let lineTotal = 0;
        if (item.sale_type === "pieza" && item.is_fixed_price_piece) {
          lineTotal = Number(item.quantity || 0) * Number(item.price || 0);
        } else {
          lineTotal = itemSubtotal(item);
        }
        return acc + lineTotal * (pctConTope(pct, topeDe(topes, item.product)) / 100);
      }, 0);
    }
  }
  // Si el descuento viene del UI (cliente seleccionado en mostrador), re-validar también
  if (pulledDiscount > 0 && selectedCustomerIsMayoreo) {
    const productNames2 = Array.from(new Set(items.map((i) => i.product).filter(Boolean)));
    const { data: freshProducts2 } = await supabase
      .from("products")
      .select("name, is_excluded_from_discount, max_discount_percent")
      .in("name", productNames2);
    const excludedMap2 = new Map<string, boolean>(
      (freshProducts2 || []).map((p: { name: string; is_excluded_from_discount: boolean | null }) => [p.name, !!p.is_excluded_from_discount])
    );
      const topes2 = mapaTopes(freshProducts2);
    pulledDiscountAmount = items.reduce((acc, item) => {
      if (excludedMap2.get(item.product)) return acc;
      let lineTotal = 0;
      if (item.sale_type === "pieza" && item.is_fixed_price_piece) {
        lineTotal = Number(item.quantity || 0) * Number(item.price || 0);
      } else {
        lineTotal = itemSubtotal(item);
      }
      return acc + lineTotal * (pctConTope(pulledDiscount, topeDe(topes2, item.product)) / 100);
    }, 0);
  }

  const { error: updateError } = await supabase
    .from("orders")
    .update({
      source: "pedido_mostrador",
      status: "terminado",
      attendant_name: attendant || null,
      captured_by: origOrder?.captured_by || attendant || "Mostrador",
      discount_percent: pulledDiscount,
      discount_amount: Number(pulledDiscountAmount.toFixed(2)),
      notes: [origenTxt, notasOriginales, pulledDiscount > 0 && !notasOriginales.includes("Descuento mayoreo") ? `Descuento mayoreo ${pulledDiscount}%` : ""].filter(Boolean).join(" | ") || null,
    })
    .eq("id", pulledOrderId);

  if (updateError) {
    console.log(updateError);
    alert("No se pudo actualizar el pedido");
    return;
  }

  // Reemplazar order_items con los pesos reales
  await supabase.from("order_items").delete().eq("order_id", pulledOrderId);

  const itemsPayload = items.map((item) => ({
    order_id: pulledOrderId,
    product: item.product,
    kilos: Number(Number(item.kilos || 0).toFixed(3)),
    prepared_kilos: item.prepared_kilos != null
      ? Number(Number(item.prepared_kilos).toFixed(3))
      : (item.sale_type === "pieza" && !item.is_fixed_price_piece && Number(item.kilos || 0) > 0
          ? Number(Number(item.kilos).toFixed(3))
          : null),
    price: Number(Number(item.price || 0).toFixed(2)),
    sale_type: item.sale_type || "kg",
    quantity: item.sale_type === "pieza" ? Number(item.quantity || 0) : null,
    is_fixed_price_piece: Boolean(item.is_fixed_price_piece),
  }));

  const { error: itemsError } = await supabase.from("order_items").insert(itemsPayload);
  if (itemsError) {
    console.log(itemsError);
    alert("El pedido se actualizó, pero fallaron los renglones");
    return;
  }

  orderId = pulledOrderId;

} else {
  // ── Crear ticket nuevo de mostrador ──
  const appliedDiscount = selectedCustomerIsMayoreo ? mayoreoDiscount : 0;
  // Re-fetch products para validar is_excluded_from_discount con datos FRESCOS de BD
  // (evita bug cuando un producto se marca excluido despues de cargar la pagina)
  let appliedDiscountAmount = 0;
  if (selectedCustomerIsMayoreo && appliedDiscount > 0) {
    const productNamesN = Array.from(new Set(items.map((i) => i.product).filter(Boolean)));
    const { data: freshProductsN } = await supabase
      .from("products")
      .select("name, is_excluded_from_discount, max_discount_percent")
      .in("name", productNamesN);
    const excludedMapN = new Map<string, boolean>(
      (freshProductsN || []).map((p: { name: string; is_excluded_from_discount: boolean | null }) => [p.name, !!p.is_excluded_from_discount])
    );
      const topesN = mapaTopes(freshProductsN);
    appliedDiscountAmount = items.reduce((acc, item) => {
      if (excludedMapN.get(item.product)) return acc;
      let lineTotal = 0;
      if (item.sale_type === "pieza" && item.is_fixed_price_piece) {
        lineTotal = Number(item.quantity || 0) * Number(item.price || 0);
      } else {
        lineTotal = itemSubtotal(item);
      }
      return acc + lineTotal * (pctConTope(appliedDiscount, topeDe(topesN, item.product)) / 100);
    }, 0);
  }

  const { data: orderData, error: orderError } = await supabase
    .from("orders")
    .insert([
      {
        customer_id: customerId,
        customer_name: customerName,
        status: "pendiente",
        source: "mostrador",
        payment_status: "pendiente",
        notes: appliedDiscount > 0 ? `Descuento mayoreo ${appliedDiscount}%` : null,
        attendant_name: attendant || null,
        captured_by: attendant || "Mostrador",
        discount_percent: appliedDiscount,
        discount_amount: Number(appliedDiscountAmount.toFixed(2)),
      },
    ])
        .select()
        .single();

  if (orderError || !orderData) {
    console.log(orderError);
    alert("No se pudo guardar la orden");
    return;
  }

  const itemsPayload = items.map((item) => ({
    order_id: orderData.id,
    product: item.product,
    kilos: Number(Number(item.kilos || 0).toFixed(3)),
    price: Number(Number(item.price || 0).toFixed(2)),
    sale_type: item.sale_type || "kg",
    quantity: item.sale_type === "pieza" ? Number(item.quantity || 0) : null,
    is_fixed_price_piece: Boolean(item.is_fixed_price_piece),
  }));

  const { error: itemsError } = await supabase
    .from("order_items")
    .insert(itemsPayload);

  if (itemsError) {
    console.log(itemsError);
    alert("La orden se guardó, pero fallaron los renglones");
    return;
  }

  orderId = orderData.id;
}

    const folio = ticketFolio(orderId);
    const ticketSubtotal = items.reduce((acc, item) => {
      if (item.sale_type === "pieza" && item.is_fixed_price_piece) {
        return acc + Number(item.quantity || 0) * Number(item.price || 0);
      }
      return acc + itemSubtotal(item);
    }, 0);

    // Calcular descuento al momento de imprimir: leer del ticket recién guardado
    // (evita que la impresión muestre descuento sobre productos excluidos)
    let saveDiscount = 0;
    let saveDiscountAmount = 0;
    try {
      const { data: savedOrder } = await supabase
        .from("orders")
        .select("discount_percent, discount_amount")
        .eq("id", orderId)
        .single();
      if (savedOrder) {
        saveDiscount = Number(savedOrder.discount_percent || 0);
        saveDiscountAmount = Number(savedOrder.discount_amount || 0);
      }
    } catch (e) {
      // Si falla, fallback al cálculo del state (que ya considera is_excluded_from_discount)
      saveDiscount = selectedCustomerIsMayoreo ? mayoreoDiscount : 0;
      saveDiscountAmount = selectedCustomerIsMayoreo ? mayoreoDiscountAmount : 0;
    }
    const ticketTotal = ticketSubtotal - saveDiscountAmount;

   const savedItems = [...items];

   setPrintTicketData({
     folio,
     orderId: orderId,
     customerName: customerName,
     attendant: attendant || "",
     items: savedItems,
     total: ticketTotal,
     entrega: pulledInfo?.entrega || "",
     repartidor: pulledInfo?.repartidor || "",
   });

   // Auto-imprimir inmediatamente (sin doble clic)
   const ticketForPrint: TicketData = {
     folio,
     customerName: customerName,
     attendant: attendant || null,
     items: savedItems.map((item) => ({
       product: item.product,
       kilos: item.kilos,
       price: item.price,
       quantity: item.quantity,
       sale_type: item.sale_type,
       is_fixed_price_piece: item.is_fixed_price_piece,
     })),
     subtotal: ticketSubtotal,
     discount: saveDiscountAmount > 0 ? saveDiscountAmount : undefined,
     total: ticketTotal,
     qrData: orderId,
     type: "venta",
     notes: saveDiscount > 0 ? `Mayoreo ${saveDiscount}%` : undefined,
     deliveryAddress: pulledInfo?.entrega || null,
     driverNotes: pulledInfo?.repartidor || null,
   };
   // Notificar al display del cliente que el ticket está listo (y poner sus puntos en el ticket impreso)
   {
     const cli = customerId ? customers.find((c) => c.id === customerId) : undefined;
     const conDesc = !!cli && (cli.customer_type === "mayoreo" || Number(cli.discount_percent || 0) > 0 || saveDiscount > 0);
     const junta = !!cli && !conDesc;
     const noDan = new Set(products.filter((p) => (p as { is_excluded_from_points?: boolean }).is_excluded_from_points).map((p) => p.name));
     const basePuntos = savedItems.reduce((acc, i) => acc + (noDan.has(i.product) ? 0 : itemSubtotal(i)), 0);
     const puntosDe = (porCada: number) => Math.floor(basePuntos / porCada) * puntosPorBloque({ conDescuento: porCada === 200, aDomicilio: esEntregaADomicilio(pulledInfo?.entrega), conSaldo: false });
     const puntos = junta ? puntosDe(100) : undefined;
     smartPrintTicket({ ...ticketForPrint, puntos: cli ? saldoPuntosCliente : undefined, puntosCompra: cli ? puntosDe(conDesc ? 200 : 100) : undefined });
     sendCfd("mostrador", {
       type: "ticket_listo", total: ticketTotal, folio,
       customerName: cli ? cli.name.trim().split(/\s+/)[0] : customerName,
       puntos, saldoPuntos: junta ? saldoPuntosCliente : undefined,
     });
   }

   setLastSavedFolio(folio);
setItems([]);
setPulledOrderId(null);
setPulledInfo(null);
// La siguiente venta empieza como público en general: así el próximo cliente no hereda
// el nombre (ni los puntos) del que se acaba de atender.
setCustomerMode("general");
setSelectedCustomerId("");
setSelectedProduct("");
setSelectedCategory(null);
setSearch("");
setKilos("");

await loadTickets();

    } catch (err) {
      console.error("saveTicket error:", err);
      if (!timedOut) {
        alert("Error al guardar. Revisa tu conexión e intenta de nuevo.");
      }
    } finally {
      // SIEMPRE resetear cliente y estado de guardado, aunque haya error
      setCustomerMode("general");
      setSelectedCustomerId("");
      setSaving(false);
      clearTimeout(timeoutId);
    }
  }

  // Cliente mayoreo y su % de descuento (configurado en admin/clientes)
  const selectedCustomer = useMemo(() => {
    if (customerMode !== "existente" || !selectedCustomerId) return null;
    return customers.find((c) => c.id === selectedCustomerId) || null;
  }, [customerMode, selectedCustomerId, customers]);

  const selectedCustomerIsMayoreo = selectedCustomer?.customer_type === "mayoreo";
  const mayoreoDiscount = selectedCustomer?.discount_percent || 0;

  // Subtotal sin descuento
  const subtotal = useMemo(() => {
  return items.reduce((acc, item) => {
    if (item.sale_type === "pieza" && item.is_fixed_price_piece) {
      return acc + Number(item.quantity || 0) * Number(item.price || 0);
    }
    return acc + itemSubtotal(item);
  }, 0);
}, [items]);

  // Monto del descuento mayoreo (solo sobre productos elegibles)
  const mayoreoDiscountAmount = useMemo(() => {
    if (!selectedCustomerIsMayoreo || mayoreoDiscount <= 0) return 0;
    return items.reduce((acc, item) => {
      if (item.is_excluded_from_discount) return acc;
      let lineTotal = 0;
      if (item.sale_type === "pieza" && item.is_fixed_price_piece) {
        lineTotal = Number(item.quantity || 0) * Number(item.price || 0);
      } else {
        lineTotal = itemSubtotal(item);
      }
      return acc + lineTotal * (pctConTope(mayoreoDiscount, item.max_discount_percent) / 100);
    }, 0);
  }, [items, selectedCustomerIsMayoreo, mayoreoDiscount]);

  const total = useMemo(() => subtotal - mayoreoDiscountAmount, [subtotal, mayoreoDiscountAmount]);
  const pendingTickets = useMemo(() => {
  return tickets.filter(
    (ticket) =>
      ticket.status !== "entregado" &&
      ticket.payment_status !== "cancelado"
  );
}, [tickets]);

const paidTickets = useMemo(() => {
  return tickets.filter(
    (ticket) =>
      ticket.status !== "entregado" &&
      (ticket.payment_status === "pagado" ||
      ticket.payment_status === "credito" ||
      ticket.payment_status === "credito_autorizado")
  );
}, [tickets]);

  if (loading || loadError) {
    return (
      <div style={pageStyle}>
        <div style={shellStyle}>
          <div style={panelStyle}>
            {loadError ? (
              <div style={{ textAlign: "center", padding: 40 }}>
                <div style={{ fontSize: 18, fontWeight: 700, marginBottom: 16, color: "#7b2218" }}>
                  No se pudo cargar. Revisa tu conexión.
                </div>
                <button
                  onClick={() => { setLoadError(false); setLoading(true); loadProducts(); loadTickets(); loadCustomers(); }}
                  style={{ padding: "14px 36px", borderRadius: 14, border: "none", background: "#7b2218", color: "white", fontWeight: 800, fontSize: 16, cursor: "pointer" }}
                >
                  Reintentar
                </button>
              </div>
            ) : (
              "Cargando productos..."
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div style={pageStyle}>
      <ScaleButton />
      <div style={shellStyle}>
        <div style={headerStyle}>
          <div>
            <h1 style={titleStyle}>Ventas Mostrador</h1>
            <p style={subtitleStyle}>{attendant ? `Atendiendo: ${attendant}` : "Selecciona quién atiende"}</p>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <button
              onClick={() => {
                if (!document.fullscreenElement) {
                  document.documentElement.requestFullscreen?.().then(() => setIsPOS(true)).catch(() => {});
                } else {
                  document.exitFullscreen?.().then(() => setIsPOS(false)).catch(() => {});
                }
              }}
              style={{ padding: "14px 20px", borderRadius: 14, border: `1px solid ${COLORS.border}`, background: isPOS ? COLORS.primary : "white", color: isPOS ? "white" : COLORS.primary, fontWeight: 800, cursor: "pointer", fontSize: 16, minHeight: 48 }}
            >
              {isPOS ? "✕ Salir POS" : "🖥 Modo POS"}
            </button>
            <ProduccionCarne quien={attendant} />
            <button
              onClick={() => { setShowExistencias(true); setExistenciasSearch(""); }}
              style={{ padding: "14px 20px", borderRadius: 14, border: `1px solid ${COLORS.border}`, background: products.some(agotadoHoy) ? "rgba(180,35,24,0.10)" : "white", color: products.some(agotadoHoy) ? COLORS.danger : COLORS.text, fontWeight: 800, cursor: "pointer", fontSize: 16, minHeight: 48 }}
              title="Marca lo que se acabó hoy para que no se pida en línea. Se restablece solo mañana."
            >
              📋 Existencias{products.filter(agotadoHoy).length > 0 ? ` (${products.filter(agotadoHoy).length} agotados)` : ""}
            </button>
            {prodOrders.length > 0 && (
              <button onClick={() => setShowProdOrders(!showProdOrders)} style={{ padding: "14px 20px", borderRadius: 14, border: `1px solid ${COLORS.border}`, background: showProdOrders ? COLORS.success : "rgba(31,122,77,0.10)", color: showProdOrders ? "white" : COLORS.success, fontWeight: 800, cursor: "pointer", fontSize: 16, minHeight: 48 }}>
                📦 Pedidos ({prodOrders.length})
              </button>
            )}
            {heldSales.length > 0 && (
              <button onClick={() => setShowHeld(!showHeld)} style={{ padding: "14px 20px", borderRadius: 14, border: `1px solid ${COLORS.border}`, background: "rgba(166,106,16,0.10)", color: COLORS.warning, fontWeight: 800, cursor: "pointer", fontSize: 16, minHeight: 48 }}>
                En espera ({heldSales.length})
              </button>
            )}
            {items.length > 0 && (
              <button onClick={() => setShowHoldModal(true)} style={{ padding: "14px 20px", borderRadius: 14, border: `1px solid ${COLORS.border}`, background: "white", color: COLORS.text, fontWeight: 800, cursor: "pointer", fontSize: 16, minHeight: 48 }}>
                Pausar venta
              </button>
            )}
          </div>
        </div>

        {/* Panel: pedidos de producción listos para pesar */}
        {showProdOrders && prodOrders.length > 0 && (
          <div style={{ marginBottom: 14, padding: 14, borderRadius: 18, background: "rgba(31,122,77,0.06)", border: `1px solid rgba(31,122,77,0.15)` }}>
            <div style={{ fontWeight: 800, fontSize: 16, color: COLORS.success, marginBottom: 10 }}>📦 Pedidos pendientes — jalar a mostrador</div>
            <div style={{ display: "grid", gap: 8 }}>
              {prodOrders.map((order) => {
                const total = (order.order_items || []).reduce((a, oi) => {
                  return a + itemSubtotal(oi);
                }, 0);
                return (
                  <div key={order.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "10px 14px", borderRadius: 14, background: "rgba(255,255,255,0.9)", border: `1px solid ${COLORS.border}` }}>
                    <div>
                      <div style={{ fontWeight: 700, color: COLORS.text, fontSize: 14 }}>
                        {ticketFolio(order.id)} — {order.customer_name || "Sin cliente"}
                      </div>
                      <div style={{ color: COLORS.muted, fontSize: 12 }}>
                        {(order.order_items || []).length} productos · ${money(total)} · {order.created_at ? new Date(order.created_at).toLocaleDateString("es-MX", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "America/Mexico_City" }) : ""}
                      </div>
                    </div>
                    <button
                      onClick={() => pullProdOrder(order)}
                      style={{
                        padding: "10px 18px", borderRadius: 12, border: "none",
                        background: `linear-gradient(180deg, ${COLORS.success} 0%, #165a38 100%)`,
                        color: "white", fontWeight: 700, fontSize: 14, cursor: "pointer", whiteSpace: "nowrap" as const,
                      }}
                    >
                      Jalar a mostrador
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Indicador de pedido jalado */}
        {pulledOrderId && (
          <div style={{ marginBottom: 10, padding: "10px 16px", borderRadius: 14, background: "rgba(31,122,77,0.10)", border: `1px solid rgba(31,122,77,0.2)`, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <div style={{ fontWeight: 700, fontSize: 14, color: COLORS.success }}>
              📦 Pedido {ticketFolio(pulledOrderId)}{pulledInfo?.cliente ? ` de ${pulledInfo.cliente}` : ""}{pulledInfo?.origen === "telefono" ? " · por teléfono" : pulledInfo?.origen === "cliente" ? " · tienda en línea" : ""}
              {pulledInfo?.notas ? <div style={{ fontWeight: 600, fontSize: 12, color: COLORS.text, marginTop: 4 }}>{pulledInfo.notas}</div> : null}
              {pulledInfo?.repartidor ? <div style={{ fontWeight: 700, fontSize: 12, color: COLORS.text, marginTop: 4 }}>🛵 Repartidor: {pulledInfo.repartidor}</div> : null}
              <div style={{ fontWeight: 800, fontSize: 13, color: items.some((i) => i.falta_pesar) ? COLORS.danger : COLORS.success, marginTop: 4 }}>
                {items.some((i) => i.falta_pesar) ? "⚖ PESA PRIMERO LOS ARTÍCULOS: pon cada uno en la báscula y toca “Pesar”. Sin pesar no se imprime el ticket." : "✓ Todo pesado — ya puedes generar el ticket"}
              </div>
            </div>
            <button onClick={() => { setPulledOrderId(null); setPulledInfo(null); setItems([]); }} style={{ background: "none", border: `1px solid ${COLORS.border}`, borderRadius: 10, padding: "4px 12px", cursor: "pointer", fontSize: 12, color: COLORS.danger, fontWeight: 600 }}>
              Soltar pedido
            </button>
          </div>
        )}

        {/* Selector de empleado */}
        <div style={{ display: "flex", gap: 8, marginBottom: 14, flexWrap: "wrap", padding: "0 4px" }}>
          {CARNICEROS.map((name) => (
            <button key={name} onClick={() => setAttendant(name)} style={{
              padding: "14px 20px", borderRadius: 14, fontWeight: 800, cursor: "pointer", fontSize: 16, minHeight: 48,
              border: attendant === name ? "none" : `1px solid ${COLORS.border}`,
              background: attendant === name ? `linear-gradient(180deg, ${COLORS.primary} 0%, ${COLORS.primaryDark} 100%)` : "white",
              color: attendant === name ? "white" : COLORS.text,
            }}>
              {name}
            </button>
          ))}
        </div>

        {/* Held sales panel */}
        {showHeld && heldSales.length > 0 && (
          <div style={{ background: "rgba(255,255,255,0.92)", borderRadius: 18, padding: 16, marginBottom: 14, border: `1px solid ${COLORS.border}`, boxShadow: COLORS.shadow }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
              <h3 style={{ margin: 0, color: COLORS.text, fontSize: 16 }}>Ventas en espera</h3>
              <button onClick={() => setShowHeld(false)} style={{ border: "none", background: "transparent", color: COLORS.muted, fontWeight: 700, cursor: "pointer" }}>X</button>
            </div>
            {heldSales.map((sale) => {
              const saleItems = typeof sale.items === "string" ? JSON.parse(sale.items) : sale.items;
              const saleTotal = (saleItems as Item[]).reduce((acc: number, it: Item) => {
                if (it.sale_type === "pieza" && it.is_fixed_price_piece) return acc + Number(it.quantity || 0) * Number(it.price || 0);
                return acc + itemSubtotal(it);
              }, 0);
              return (
                <div key={sale.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "10px 0", borderBottom: `1px solid ${COLORS.border}` }}>
                  <div>
                    <div style={{ fontWeight: 700, color: COLORS.text, fontSize: 14 }}>{sale.employee_name} — {(saleItems as Item[]).length} productos{sale.contexto?.pulledInfo?.cliente ? ` · Pedido de ${sale.contexto.pulledInfo.cliente}` : ""}</div>
                    <div style={{ color: COLORS.muted, fontSize: 12 }}>${money(saleTotal)} {sale.notes ? `— ${sale.notes}` : ""}</div>
                    <div style={{ color: COLORS.muted, fontSize: 11 }}>{new Date(sale.created_at).toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit", timeZone: "America/Mexico_City" })}</div>
                  </div>
                  <div style={{ display: "flex", gap: 6 }}>
                    <button onClick={() => resumeHeldSale(sale)} style={{ padding: "8px 14px", borderRadius: 10, border: "none", background: "rgba(31,122,77,0.12)", color: COLORS.success, fontWeight: 700, cursor: "pointer", fontSize: 12 }}>Continuar</button>
                    <button onClick={() => deleteHeldSale(sale.id)} style={{ padding: "8px 14px", borderRadius: 10, border: "none", background: "rgba(180,35,24,0.10)", color: COLORS.danger, fontWeight: 700, cursor: "pointer", fontSize: 12 }}>Eliminar</button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <div style={mainGridStyle}>
          <div style={productsPanelStyle}>
            <h2 style={panelTitleStyle}>Productos</h2>
            <p style={panelSubtitleStyle}>
              Categorías + buscador para encontrar rápido
            </p>

            <input
              placeholder="Buscar producto"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{ ...inputStyle, marginBottom: 14 }}
            />

            {!search.trim() ? (
              <>
                {!selectedCategory ? (
                  <div style={categoryGridStyle}>
                    {categoryNames.length === 0 ? (
                      <div style={emptyBoxStyle}>No hay categorías disponibles</div>
                    ) : (
                      categoryNames.map((cat) => (
                        <button
                          key={cat}
                          onClick={() => {
                            setSelectedCategory(cat);
                            setSelectedProduct("");
                          }}
                          style={categoryButtonStyle}
                        >
                          {cat}
                        </button>
                      ))
                    )}
                  </div>
                ) : (
                  <>
                    <button
                      onClick={() => {
                        setSelectedCategory(null);
                        setSelectedProduct("");
                      }}
                      style={backButtonStyle}
                    >
                      ← Volver a categorías
                    </button>

                    <div style={selectedCategoryStyle}>
                      Categoría: <b>{selectedCategory}</b>
                    </div>

                    <div style={productListStyle}>
                      {(groupedCategories[selectedCategory] || []).length === 0 ? (
                        <div style={emptyBoxStyle}>No hay productos en esta categoría</div>
                      ) : (
                        (groupedCategories[selectedCategory] || []).map((p) => {
                          const isSelected = selectedProduct === p.name;

                          return (
                            <button
                              key={p.id}
                              onClick={() => setSelectedProduct(p.name)}
                              style={{
                                ...productButtonStyle,
                                border: isSelected
                                  ? `2px solid ${COLORS.primary}`
                                  : `1px solid ${COLORS.border}`,
                                background: isSelected ? "#fff7f5" : "white",
                              }}
                            >
                              <div style={productNameStyle}>{p.name}</div>
                              <div style={productMetaStyle}>
                                {p.category || "Complementos"}
                              </div>
                              <div style={productPriceStyle}>${money(p.price)}</div>
                            </button>
                          );
                        })
                      )}
                    </div>
                  </>
                )}
              </>
            ) : (
              <div style={productListStyle}>
                {filteredProducts.length === 0 ? (
                  <div style={emptyBoxStyle}>No encontramos ese producto</div>
                ) : (
                  filteredProducts.map((p) => {
                    const isSelected = selectedProduct === p.name;

                    return (
                      <button
                        key={p.id}
                        onClick={() => {
                          setSelectedCategory(p.category || "Complementos");
                          setSelectedProduct(p.name);
                        }}
                        style={{
                          ...productButtonStyle,
                          border: isSelected
                            ? `2px solid ${COLORS.primary}`
                            : `1px solid ${COLORS.border}`,
                          background: isSelected ? "#fff7f5" : "white",
                        }}
                      >
                        <div style={productNameStyle}>{p.name}</div>
                        <div style={productMetaStyle}>
                          {p.category || "Complementos"}
                        </div>
                        <div style={productPriceStyle}>${money(p.price)}</div>
                      </button>
                    );
                  })
                )}
              </div>
            )}
          </div>

          <div style={rightColumnStyle}>
  <div style={panelStyle}>
    <h2 style={panelTitleStyle}>Orden</h2>
    <p style={panelSubtitleStyle}>Vas armando el pedido en tiempo real</p>
    <div style={fieldBlockStyle}>
      <label style={fieldLabelStyle}>Cliente</label>

      <button
        onClick={() => { setClientScanMsg(""); setClientScanCam(false); setShowClientScan(true); }}
        style={{ width: "100%", minHeight: 52, marginBottom: 10, borderRadius: 14, border: `2px solid ${COLORS.primary}`, background: "white", color: COLORS.primary, fontWeight: 800, fontSize: 16, cursor: "pointer" }}
      >
        📷 Escanear tarjeta de cliente
      </button>

      {showClientScan && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.55)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
          <div style={{ background: "white", borderRadius: 20, padding: 24, width: "min(460px, 100%)", display: "flex", flexDirection: "column", gap: 14, textAlign: "center" }}>
            <div style={{ fontSize: 22, fontWeight: 800, color: COLORS.text }}>Escanear tarjeta de cliente</div>
            {clientScanCam ? (
              <QrScanner onScan={(d) => usarTarjetaCliente(d)} onClose={() => setClientScanCam(false)} />
            ) : (
              <>
                <div style={{ fontSize: 48 }}>📷</div>
                <div style={{ fontSize: 16, color: COLORS.text, fontWeight: 600, lineHeight: 1.5 }}>Lector listo. Pídele al cliente que acerque el código QR de su tarjeta.</div>
                <button onClick={() => { setClientScanMsg(""); setClientScanCam(true); }} style={{ minHeight: 48, borderRadius: 12, border: `1px solid ${COLORS.border}`, background: COLORS.bgSoft, color: COLORS.text, fontWeight: 700, cursor: "pointer" }}>Usar la cámara de este equipo</button>
              </>
            )}
            {clientScanMsg && <div style={{ background: "rgba(180,35,24,0.08)", color: COLORS.danger, borderRadius: 12, padding: 12, fontWeight: 700, fontSize: 14 }}>{clientScanMsg}</div>}
            <button onClick={() => { setShowClientScan(false); setClientScanCam(false); setClientScanMsg(""); }} style={{ minHeight: 48, borderRadius: 12, border: 0, background: COLORS.primary, color: "white", fontWeight: 800, cursor: "pointer" }}>Cancelar</button>
          </div>
        </div>
      )}

      <div style={customerModeWrapStyle}>
        <button
          onClick={() => {
            setCustomerMode("general");
            setSelectedCustomerId("");
          }}
          style={{
            ...customerModeButtonStyle,
            background: customerMode === "general" ? COLORS.primary : "white",
            color: customerMode === "general" ? "white" : COLORS.text,
            border:
              customerMode === "general"
                ? "none"
                : `1px solid ${COLORS.border}`,
          }}
        >
          Público general
        </button>

        <button
          onClick={() => setCustomerMode("existente")}
          style={{
            ...customerModeButtonStyle,
            background: customerMode === "existente" ? COLORS.primary : "white",
            color: customerMode === "existente" ? "white" : COLORS.text,
            border:
              customerMode === "existente"
                ? "none"
                : `1px solid ${COLORS.border}`,
          }}
        >
          Cliente existente
        </button>
      </div>

      {customerMode === "existente" ? (
        <>
          <select
            value={selectedCustomerId}
            onChange={(e) => setSelectedCustomerId(e.target.value)}
            style={inputStyle}
          >
            <option value="">Seleccionar cliente</option>
            {customers.map((customer) => (
              <option key={customer.id} value={customer.id}>
                {customer.name}{customer.customer_type === "mayoreo" ? " (Mayoreo)" : ""}
              </option>
            ))}
          </select>

          {selectedCustomerIsMayoreo && mayoreoDiscount > 0 && (
            <div style={{ marginTop: 8, padding: "10px 12px", borderRadius: 12, background: "rgba(166,106,16,0.08)", border: "1px solid rgba(166,106,16,0.2)" }}>
              <div style={{ fontSize: 13, fontWeight: 800, color: COLORS.warning }}>
                Mayoreo — {mayoreoDiscount}% de descuento
              </div>
              <div style={{ fontSize: 11, color: COLORS.muted, marginTop: 2 }}>
                Se aplica automáticamente (configurado en admin)
              </div>
            </div>
          )}
        </>
      ) : (
        <div style={customerHintStyle}>Se guardará como MOSTRADOR</div>
      )}
    </div>

    <div style={selectedProductCardStyle}>
      <div style={selectedProductLabelStyle}>Producto seleccionado</div>
     <div style={selectedProductValueStyle}>
  {selectedProduct || "Ninguno"}
</div>
{selectedProductData ? (
  <div style={productMetaStyle}>
    {isFixedPieceProduct
      ? `Precio fijo por pieza: $${money(selectedProductData.fixed_piece_price)}`
      : `Precio por kg: $${money(selectedProductData.price)}`}
  </div>
) : null}
    </div>

    <div style={fieldBlockStyle}>
      <label style={fieldLabelStyle}>
  {isFixedPieceProduct ? "Piezas" : "Kilos"}
</label>

      {/* Báscula conectada y producto por kg: mostrar peso como principal */}
      {scaleConnected && !isFixedPieceProduct ? (
        <div>
          <div style={{
            padding: "16px 18px",
            borderRadius: 16,
            border: scaleWeight > 0 ? `2px solid ${COLORS.success}` : `2px dashed ${COLORS.warning}`,
            background: scaleWeight > 0 ? "rgba(31,122,77,0.08)" : "rgba(166,106,16,0.06)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 10,
            marginBottom: 8,
          }}>
            <span style={{ fontSize: 24 }}>⚖</span>
            <span style={{
              fontSize: 32,
              fontWeight: 900,
              color: scaleWeight > 0 ? COLORS.success : COLORS.warning,
            }}>
              {scaleWeight.toFixed(3)} kg
            </span>
            {scaleWeight > 0 && (
              <span style={{ fontSize: 16, color: COLORS.success, fontWeight: 700 }}>
                {scaleStable ? "✓" : "~"}
              </span>
            )}
          </div>
          {scaleWeight > 0 && selectedProductData && !isFixedPieceProduct && (
            <div style={{
              textAlign: "center",
              padding: "8px 0 4px",
              fontSize: 26,
              fontWeight: 900,
              color: COLORS.primary,
              letterSpacing: "-0.5px",
            }}>
              ${money(scaleWeight * selectedProductData.price)}
              <span style={{ fontSize: 13, fontWeight: 600, color: COLORS.muted, marginLeft: 6 }}>
                ({scaleWeight.toFixed(3)} × ${money(selectedProductData.price)})
              </span>
            </div>
          )}

          {/* Warning: báscula en 0 */}
          {scaleZeroWarning && (
            <div style={{
              padding: "10px 14px",
              borderRadius: 12,
              background: "rgba(180,35,24,0.10)",
              color: COLORS.danger,
              fontWeight: 700,
              fontSize: 14,
              textAlign: "center",
              marginBottom: 8,
            }}>
              Sube el artículo a la báscula
            </div>
          )}

          {/* Input manual como respaldo (abre teclado numerico touch al tocar) */}
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <input
              placeholder="Tocar para abrir teclado"
              value={kilos}
              onChange={(e) => setKilos(e.target.value)}
              onFocus={(e) => {
                e.target.blur();
                setKeypadValue(kilos);
                setShowNumKeypad(true);
              }}
              onClick={() => {
                setKeypadValue(kilos);
                setShowNumKeypad(true);
              }}
              readOnly
              style={{ ...inputStyle, flex: 1, fontSize: 14, padding: 10, opacity: 0.85, cursor: "pointer" }}
              inputMode="none"
            />
            {kilos && Number(kilos) > 0 && (
              <button
                onClick={() => {
                  // Forzar usar el manual: desconecta temporalmente la referencia
                  const manualKilos = Number(kilos);
                  if (manualKilos > 0) {
                    const product = products.find((p) => p.name === selectedProduct);
                    if (product) {
                      const nuevoIdManual = makeId();
                      avisarAgregado(nuevoIdManual, product.name, `${Number(manualKilos.toFixed(3)).toFixed(3)} kg`);
                      setItems((prev) => [
                        ...prev,
                        {
                          id: nuevoIdManual,
                          product: product.name,
                          kilos: Number(manualKilos.toFixed(3)),
                          price: Number((Number(product.price || 0) > 0 ? Number(product.price) : Number(product.fixed_piece_price || 0)).toFixed(2)),
                          sale_type: "kg" as const,
                          quantity: null,
                          is_fixed_price_piece: false,
                        },
                      ]);
                      setKilos("");
                      setScaleZeroWarning(false);
                    }
                  }
                }}
                style={{
                  padding: "10px 14px",
                  borderRadius: 12,
                  border: `1px solid ${COLORS.border}`,
                  background: "white",
                  color: COLORS.text,
                  fontWeight: 700,
                  fontSize: 12,
                  cursor: "pointer",
                  whiteSpace: "nowrap",
                }}
              >
                Usar manual
              </button>
            )}
          </div>
        </div>
      ) : (
        /* Sin báscula o producto por pieza */
        isFixedPieceProduct ? (
          /* Botones touch para piezas: -5, -1, [cantidad], +1, +5 */
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, justifyContent: "center" }}>
              <button onClick={() => setKilos(String(Math.max(0, Number(kilos || 0) - 5)))} style={{ ...pieceButtonStyle, background: "rgba(180,35,24,0.10)", color: COLORS.danger, fontSize: 18 }}>-5</button>
              <button onClick={() => setKilos(String(Math.max(0, Number(kilos || 0) - 1)))} style={{ ...pieceButtonStyle, background: "rgba(180,35,24,0.10)", color: COLORS.danger }}>-1</button>
              <div style={{ minWidth: 70, textAlign: "center", fontSize: 36, fontWeight: 900, color: COLORS.text }}>{Number(kilos || 0)}</div>
              <button onClick={() => setKilos(String(Number(kilos || 0) + 1))} style={{ ...pieceButtonStyle, background: "rgba(31,122,77,0.10)", color: COLORS.success }}>+1</button>
              <button onClick={() => setKilos(String(Number(kilos || 0) + 5))} style={{ ...pieceButtonStyle, background: "rgba(31,122,77,0.10)", color: COLORS.success, fontSize: 18 }}>+5</button>
            </div>
            {Number(kilos || 0) > 0 && selectedProductData && (
              <div style={{ textAlign: "center", marginTop: 8, fontSize: 22, fontWeight: 800, color: COLORS.primary }}>
                ${money(Number(kilos || 0) * Number(selectedProductData.fixed_piece_price || 0))}
                <span style={{ fontSize: 12, fontWeight: 600, color: COLORS.muted, marginLeft: 6 }}>
                  ({kilos} × ${money(selectedProductData.fixed_piece_price)})
                </span>
              </div>
            )}
          </div>
        ) : (
        <input
          placeholder="Ejemplo: 1.250"
          value={kilos}
          onChange={(e) => setKilos(e.target.value)}
          style={inputStyle}
          inputMode="decimal"
        />
        )
      )}
    </div>

    <button onClick={addItem} style={addButtonStyle}>
      + Agregar a la orden
    </button>

    {avisoAgregado && (
      <div
        key={avisoAgregado.n}
        role="status"
        style={{ position: "fixed", top: 14, left: "50%", transform: "translateX(-50%)", zIndex: 9999, background: "#1f7a4d", color: "#fff", padding: "14px 22px", borderRadius: 16, fontWeight: 900, fontSize: 20, boxShadow: "0 10px 30px rgba(0,0,0,0.3)", maxWidth: "92vw", textAlign: "center", display: "flex", alignItems: "center", gap: 14, cursor: "pointer" }}
        onClick={() => { if (avisoTimer.current) clearTimeout(avisoTimer.current); setAvisoAgregado(null); }}
      >
        <span>✅ Agregado: {avisoAgregado.texto}</span>
        <button
          type="button"
          style={{ background: "#fff", color: "#1f7a4d", border: "none", borderRadius: 12, padding: "8px 18px", fontWeight: 900, fontSize: 18, cursor: "pointer", fontFamily: "inherit" }}
        >
          OK
        </button>
      </div>
    )}

    <div style={{ marginTop: 18 }}>
      {items.length === 0 ? (
        <div style={emptyBoxStyle}>Todavía no agregas productos</div>
      ) : (
        <div style={orderListStyle}>
          {[...items].reverse().map((item) => (
  <div key={item.id} style={item.id === ultimoAgregadoId ? { ...orderItemCardStyle, border: "2px solid #1f7a4d", boxShadow: "0 0 0 3px rgba(31,122,77,0.15)" } : orderItemCardStyle}>
    <div style={orderItemTopStyle}>
      <div style={orderItemNameStyle}>{item.product}</div>
      <div style={orderItemSubtotalStyle}>
        $
        {money(itemSubtotal(item))}
      </div>
    </div>

    <div style={{ ...orderItemMetaStyle, display: "flex", alignItems: "center", justifyContent: "space-between" }}>
      <span>
        {item.sale_type === "pieza" && item.is_fixed_price_piece
          ? `${item.quantity} pieza(s) × $${money(item.price)}`
          : `${item.kilos} kg × $${money(item.price)}`}
      </span>
      {item.sale_type === "pieza" && item.is_fixed_price_piece && (
        <span style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <button onClick={() => changePieceQty(item.id, -1)} style={{ width: 36, height: 36, borderRadius: 10, border: `1px solid ${COLORS.border}`, background: COLORS.bgSoft, fontSize: 20, fontWeight: 700, cursor: "pointer", color: COLORS.primary, display: "flex", alignItems: "center", justifyContent: "center" }}>−</button>
          <span style={{ fontWeight: 700, fontSize: 16, minWidth: 24, textAlign: "center" as const }}>{item.quantity}</span>
          <button onClick={() => changePieceQty(item.id, 1)} style={{ width: 36, height: 36, borderRadius: 10, border: `1px solid ${COLORS.border}`, background: COLORS.bgSoft, fontSize: 20, fontWeight: 700, cursor: "pointer", color: COLORS.success, display: "flex", alignItems: "center", justifyContent: "center" }}>+</button>
        </span>
      )}
    </div>

              {pulledOrderId && !(item.sale_type === "pieza" && item.is_fixed_price_piece) && (
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, margin: "6px 0", padding: "8px 10px", borderRadius: 10, background: item.falta_pesar ? "rgba(180,35,24,0.08)" : "rgba(31,122,77,0.08)" }}>
                  <span style={{ fontSize: 12, fontWeight: 800, color: item.falta_pesar ? COLORS.danger : COLORS.success }}>
                    {item.falta_pesar ? `⚠ FALTA PESAR · pidió ${Number(item.kilos_pedidos || 0)} kg` : "✓ Pesado"}
                  </span>
                  <button onClick={() => pesarItem(item.id)} style={{ minHeight: 40, padding: "0 14px", borderRadius: 10, border: 0, background: item.falta_pesar ? COLORS.danger : COLORS.bgSoft, color: item.falta_pesar ? "#fff" : COLORS.text, fontWeight: 800, fontSize: 13, cursor: "pointer" }}>
                    ⚖ {item.falta_pesar ? "Pesar" : "Volver a pesar"}
                  </button>
                </div>
              )}

              <button
                onClick={() => removeItem(item.id)}
                style={removeButtonStyle}
              >
                Eliminar
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  </div>

  <div style={panelStyle}>
    <h2 style={panelTitleStyle}>Total</h2>
    <p style={panelSubtitleStyle}>Resumen rápido del pedido</p>

    <div style={totalCardStyle}>
      {selectedCustomerIsMayoreo && mayoreoDiscountAmount > 0 ? (
        <>
          <div style={{ fontSize: 13, color: COLORS.muted, fontWeight: 600, marginBottom: 2 }}>
            Subtotal: ${money(subtotal)}
          </div>
          <div style={{ fontSize: 13, color: COLORS.warning, fontWeight: 700, marginBottom: 4 }}>
            Descuento {mayoreoDiscount}%: -${money(mayoreoDiscountAmount)}
          </div>
        </>
      ) : null}
      <div style={totalLabelStyle}>Importe total</div>
      <div style={totalValueStyle}>${money(total)}</div>
    </div>

    <div style={summaryMiniStyle}>
      <div style={summaryRowStyle}>
        <span>Cliente</span>
        <b>
          {customerMode === "existente"
            ? customers.find((c) => c.id === selectedCustomerId)?.name || "Cliente existente"
            : "MOSTRADOR"}
        </b>
      </div>

      {selectedCustomerIsMayoreo && (
        <div style={summaryRowStyle}>
          <span>Tipo</span>
          <b style={{ color: COLORS.warning }}>Mayoreo {mayoreoDiscount}%</b>
        </div>
      )}

      <div style={summaryRowStyle}>
        <span>Renglones</span>
        <b>{items.length}</b>
      </div>

      <div style={summaryRowStyle}>
        <span>Producto activo</span>
        <b>{selectedProduct || "-"}</b>
      </div>

      <div style={summaryRowStyle}>
        <span>Último folio</span>
        <b>{lastSavedFolio || "-"}</b>
      </div>
    </div>

    <button
      style={{
        ...printButtonStyle,
        opacity: saving ? 0.7 : 1,
      }}
      disabled={saving}
      onClick={saveTicket}
    >
      {saving ? "Guardando..." : "Imprimir ticket"}
    </button>
  </div>

  <div style={panelStyle}>
    <h2 style={panelTitleStyle}>Tickets de mostrador</h2>
    <p style={panelSubtitleStyle}>
      Aquí mismo revisas si ya puedes entregar
    </p>

    <div style={ticketsSectionStyle}>
      <div style={ticketsTitleStyle}>Pendientes de cobro</div>

      {pendingTickets.length === 0 ? (
        <div style={emptyBoxStyle}>No hay tickets pendientes</div>
      ) : (
        <div style={ticketsListStyle}>
          {pendingTickets.map((ticket) => (
            <div key={ticket.id} style={ticketCardStyle}>
              <div style={ticketTopStyle}>
                <div>
                  <div style={ticketFolioStyle}>{ticketFolio(ticket.id)}</div>
                  <div style={ticketMetaStyle}>
                    {ticket.customer_name || "MOSTRADOR"} · {formatHour(ticket.created_at)}
                  </div>
                </div>

                <div
                  style={{
                    ...ticketStatusStyle,
                    ...paymentBadgeStyle(ticket.payment_status),
                  }}
                >
                  {paymentStatusLabel(ticket.payment_status)}
                </div>
              </div>

              <div style={ticketBottomStyle}>
                <b>${money(getTicketTotal(ticket))}</b>

                <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                  {ticket.payment_status === "pagado" ? (
                    <button
                      onClick={() => deliverTicket(ticket.id)}
                      style={deliverButtonStyle}
                    >
                      Entregar pedido
                    </button>
                  ) : (
                    <div style={pendingBadgeStyle}>
                      Pendiente de pago
                    </div>
                  )}
                  <button
                    onClick={() => deleteTicket(ticket.id)}
                    style={{ background: "none", border: `1px solid rgba(180,35,24,0.2)`, borderRadius: 10, padding: "6px 10px", cursor: "pointer", fontSize: 13, color: "#b42318", fontWeight: 600 }}
                    title="Eliminar ticket (admin)"
                  >
                    🗑
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>

    <div style={{ height: 14 }} />

    <div style={ticketsSectionStyle}>
      <div style={ticketsTitleStyle}>Ya pagados / crédito</div>

      {paidTickets.length === 0 ? (
        <div style={emptyBoxStyle}>Todavía no hay tickets pagados</div>
      ) : (
        <div style={ticketsListStyle}>
          {paidTickets.map((ticket) => (
            <div key={ticket.id} style={ticketCardStyle}>
              <div style={ticketTopStyle}>
                <div>
                  <div style={ticketFolioStyle}>{ticketFolio(ticket.id)}</div>
                  <div style={ticketMetaStyle}>
                    {ticket.customer_name || "MOSTRADOR"} · {formatHour(ticket.created_at)}
                  </div>
                </div>

                <div
                  style={{
                    ...ticketStatusStyle,
                    ...paymentBadgeStyle(ticket.payment_status),
                  }}
                >
                  {paymentStatusLabel(ticket.payment_status)}
                </div>
              </div>

              <div style={{ ...ticketBottomStyle, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
                <b style={{ fontSize: 18 }}>${money(getTicketTotal(ticket))}</b>
                <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                  <button onClick={() => deliverTicket(ticket.id)} style={{
                    padding: "14px 24px", borderRadius: 14, border: "none",
                    background: "#1f7a4d", color: "white",
                    fontWeight: 800, cursor: "pointer", fontSize: 16, minHeight: 48,
                  }}>Entregar</button>
                  <button
                    onClick={() => deleteTicket(ticket.id)}
                    style={{ background: "none", border: `1px solid rgba(180,35,24,0.2)`, borderRadius: 10, padding: "6px 10px", cursor: "pointer", fontSize: 13, color: "#b42318", fontWeight: 600 }}
                    title="Eliminar ticket (admin)"
                  >
                    🗑
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  </div>
</div>
        </div>
      </div>

      {/* Modal ticket guardado + impreso */}
      {printTicketData && (
        <div style={{
          position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)",
          display: "flex", alignItems: "center", justifyContent: "center", zIndex: 9999,
        }}>
          <div style={{
            background: "white", borderRadius: 20, padding: 24, maxWidth: 380, width: "90%",
            textAlign: "center",
          }}>
            <div style={{ fontSize: 18, fontWeight: 700, color: "#1f7a4d", marginBottom: 8 }}>
              Ticket guardado e impreso
            </div>
            <div style={{ fontSize: 28, fontWeight: 800, color: COLORS.primary, marginBottom: 4 }}>
              {printTicketData.folio}
            </div>
            <div style={{ fontSize: 14, color: COLORS.muted, marginBottom: 12 }}>
              {printTicketData.customerName} — ${money(printTicketData.total)}
            </div>
            <img
              src={`https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=${encodeURIComponent(printTicketData.orderId)}`}
              alt="QR del ticket"
              style={{ width: 180, height: 180, margin: "0 auto 16px" }}
            />
            <div style={{ display: "flex", gap: 8 }}>
              <button
                onClick={() => setPrintTicketData(null)}
                style={{
                  flex: 2, padding: "14px 16px", borderRadius: 12, border: "none",
                  background: COLORS.primary, color: "white", fontWeight: 700, fontSize: 15, cursor: "pointer",
                }}
              >
                Listo
              </button>
              <button
                onClick={() => {
                  const d = printTicketData;
                  const ticketForPrint: TicketData = {
                    folio: d.folio,
                    customerName: d.customerName,
                    attendant: d.attendant || attendant || null,
                    items: d.items.map((item: any) => ({
                      product: item.product,
                      kilos: item.kilos,
                      price: item.price,
                      quantity: item.quantity,
                      sale_type: item.sale_type,
                      is_fixed_price_piece: item.is_fixed_price_piece,
                    })),
                    subtotal: d.total,
                    total: d.total,
                    qrData: d.orderId,
                    type: "venta",
                    deliveryAddress: d.entrega || null,
                    driverNotes: d.repartidor || null,
                  };
                  smartPrintTicket(ticketForPrint);
                }}
                style={{
                  flex: 1, padding: "14px 16px", borderRadius: 12,
                  border: `1px solid ${COLORS.border}`, background: "white",
                  color: COLORS.text, fontWeight: 600, fontSize: 14, cursor: "pointer",
                }}
              >
                Reimprimir
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Hold sale modal */}
      {/* ═══ EXISTENCIAS: marcar lo que se acabó hoy ═══ */}
      {showExistencias && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.45)", zIndex: 100, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }} onClick={() => setShowExistencias(false)}>
          <div onClick={(e) => e.stopPropagation()} style={{ background: "rgba(255,255,255,0.97)", borderRadius: 22, padding: 20, maxWidth: 560, width: "100%", maxHeight: "85vh", display: "flex", flexDirection: "column", boxShadow: "0 20px 50px rgba(0,0,0,0.2)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
              <h3 style={{ margin: 0, color: COLORS.text, fontSize: 20 }}>Existencias de hoy</h3>
              <button onClick={() => setShowExistencias(false)} style={{ border: "none", background: "transparent", fontSize: 22, cursor: "pointer", color: COLORS.muted }}>✕</button>
            </div>
            <p style={{ margin: "0 0 10px", color: COLORS.muted, fontSize: 13 }}>
              Toca un producto cuando <b>se acabe</b>: la tienda en línea deja de ofrecerlo hoy. Mañana vuelve a estar disponible solo.
              {products.filter(agotadoHoy).length > 0 && (
                <> Agotados hoy: <b style={{ color: COLORS.danger }}>{products.filter(agotadoHoy).map((p) => p.name).join(", ")}</b>.</>
              )}
            </p>
            <input
              value={existenciasSearch}
              onChange={(e) => setExistenciasSearch(e.target.value)}
              placeholder="Buscar producto..."
              style={{ padding: "12px 14px", borderRadius: 12, border: `1px solid ${COLORS.border}`, fontSize: 16, marginBottom: 10 }}
            />
            <div style={{ overflowY: "auto", flex: 1, display: "grid", gap: 6 }}>
              {products
                .filter((p) => p.name.toLowerCase().includes(existenciasSearch.toLowerCase()))
                .sort((a, b) => Number(agotadoHoy(b)) - Number(agotadoHoy(a)) || (a.category || "").localeCompare(b.category || "") || a.name.localeCompare(b.name))
                .map((p) => {
                  const ag = agotadoHoy(p);
                  return (
                    <button
                      key={p.id}
                      onClick={() => toggleAgotadoHoy(p)}
                      style={{
                        display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10,
                        padding: "12px 14px", borderRadius: 12, cursor: "pointer", textAlign: "left",
                        border: `2px solid ${ag ? COLORS.danger : COLORS.border}`,
                        background: ag ? "rgba(180,35,24,0.08)" : "white",
                        minHeight: 48,
                      }}
                    >
                      <span>
                        <span style={{ fontWeight: 800, color: COLORS.text, fontSize: 15 }}>{p.name}</span>
                        <span style={{ color: COLORS.muted, fontSize: 12, marginLeft: 8 }}>{p.category || ""}</span>
                        {(p.availability || "siempre") === "sobre_pedido" && (
                          <span style={{ color: COLORS.warning, fontSize: 11, fontWeight: 700, marginLeft: 8 }}>SOBRE PEDIDO</span>
                        )}
                      </span>
                      <span style={{ fontWeight: 800, fontSize: 13, color: ag ? COLORS.danger : COLORS.success, whiteSpace: "nowrap" }}>
                        {ag ? "AGOTADO HOY ✕" : "Hay ✓"}
                      </span>
                    </button>
                  );
                })}
            </div>
          </div>
        </div>
      )}

      {showHoldModal && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.45)", zIndex: 100, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }} onClick={() => setShowHoldModal(false)}>
          <div onClick={(e) => e.stopPropagation()} style={{ background: "rgba(255,255,255,0.95)", borderRadius: 22, padding: 24, maxWidth: 380, width: "100%", boxShadow: "0 20px 50px rgba(0,0,0,0.2)" }}>
            <h3 style={{ margin: "0 0 12px", color: COLORS.text, fontSize: 18 }}>Poner venta en espera</h3>
            <p style={{ margin: "0 0 12px", color: COLORS.muted, fontSize: 14 }}>{items.length} productos — {attendant || "Sin empleado"}</p>
            {!attendant && (
              <div style={{ marginBottom: 12 }}>
                <label style={{ color: COLORS.muted, fontSize: 12, fontWeight: 700, display: "block", marginBottom: 4 }}>¿Quién atiende?</label>
                <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                  {CARNICEROS.map((n) => (
                    <button key={n} onClick={() => setAttendant(n)} style={{
                      padding: "6px 10px", borderRadius: 8, fontWeight: 700, fontSize: 12, cursor: "pointer",
                      border: attendant === n ? "none" : `1px solid ${COLORS.border}`,
                      background: attendant === n ? COLORS.primary : "white",
                      color: attendant === n ? "white" : COLORS.text,
                    }}>{n}</button>
                  ))}
                </div>
              </div>
            )}
            <label style={{ color: COLORS.muted, fontSize: 12, fontWeight: 700, display: "block", marginBottom: 4 }}>Nota (opcional)</label>
            <input value={holdNote} onChange={(e) => setHoldNote(e.target.value)} placeholder="Ej: Cliente fue por más cosas" style={{ width: "100%", padding: "10px 14px", borderRadius: 12, border: `1px solid ${COLORS.border}`, outline: "none", fontSize: 15, color: COLORS.text, marginBottom: 16 }} />
            <div style={{ display: "flex", gap: 10 }}>
              <button onClick={() => setShowHoldModal(false)} style={{ flex: 1, padding: "12px", borderRadius: 14, border: `1px solid ${COLORS.border}`, background: "white", color: COLORS.text, fontWeight: 700, cursor: "pointer" }}>Cancelar</button>
              <button onClick={holdCurrentSale} style={{ flex: 1, padding: "12px", borderRadius: 14, border: "none", background: `linear-gradient(180deg, ${COLORS.warning} 0%, #8a5500 100%)`, color: "white", fontWeight: 800, cursor: "pointer" }}>Poner en espera</button>
            </div>
          </div>
        </div>
      )}

      {/* Teclado numerico touch para input manual */}
      {showNumKeypad && (
        <div
          onClick={() => setShowNumKeypad(false)}
          style={{
            position: "fixed", inset: 0, background: "rgba(0,0,0,0.55)",
            display: "flex", alignItems: "center", justifyContent: "center",
            zIndex: 9999, padding: 20,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background: "white", borderRadius: 24, padding: 22,
              maxWidth: 380, width: "100%",
              boxShadow: "0 20px 60px rgba(0,0,0,0.4)",
            }}
          >
            <div style={{ marginBottom: 14 }}>
              <div style={{ fontSize: 13, color: "#7a5a52", fontWeight: 700, textAlign: "center", marginBottom: 6 }}>
                Captura manual (kg)
              </div>
              <div style={{
                fontSize: 42, fontWeight: 800, color: "#3b1c16", textAlign: "center",
                background: "#fbf8f3", borderRadius: 14, padding: "16px 12px",
                border: "1px solid rgba(92,27,17,0.10)", minHeight: 70,
                letterSpacing: 2,
              }}>
                {keypadValue || "0"}
                <span style={{ fontSize: 18, color: "#7a5a52", marginLeft: 6 }}>kg</span>
              </div>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 10 }}>
              {["7","8","9","4","5","6","1","2","3"].map((d) => (
                <button
                  key={d}
                  onClick={() => keypadAppend(d)}
                  style={{ padding: "20px 0", fontSize: 26, fontWeight: 800, borderRadius: 14, border: "1px solid rgba(92,27,17,0.10)", background: "white", color: "#3b1c16", cursor: "pointer", userSelect: "none" }}
                >
                  {d}
                </button>
              ))}
              <button
                onClick={() => keypadAppend(".")}
                style={{ padding: "20px 0", fontSize: 26, fontWeight: 800, borderRadius: 14, border: "1px solid rgba(92,27,17,0.10)", background: "white", color: "#3b1c16", cursor: "pointer", userSelect: "none" }}
              >
                .
              </button>
              <button
                onClick={() => keypadAppend("0")}
                style={{ padding: "20px 0", fontSize: 26, fontWeight: 800, borderRadius: 14, border: "1px solid rgba(92,27,17,0.10)", background: "white", color: "#3b1c16", cursor: "pointer", userSelect: "none" }}
              >
                0
              </button>
              <button
                onClick={keypadBackspace}
                style={{ padding: "20px 0", fontSize: 26, fontWeight: 800, borderRadius: 14, border: "1px solid rgba(92,27,17,0.10)", background: "#fbf8f3", color: "#a66a10", cursor: "pointer", userSelect: "none" }}
              >
                {"⌫"}
              </button>

              <button
                onClick={keypadClear}
                style={{ padding: "20px 0", fontSize: 16, fontWeight: 700, borderRadius: 14, border: "1px solid rgba(92,27,17,0.10)", background: "rgba(180,35,24,0.08)", color: "#b42318", cursor: "pointer", userSelect: "none" }}
              >
                Limpiar
              </button>
              <button
                onClick={() => setShowNumKeypad(false)}
                style={{ padding: "20px 0", fontSize: 16, fontWeight: 700, borderRadius: 14, border: "1px solid rgba(92,27,17,0.10)", background: "white", color: "#3b1c16", cursor: "pointer", userSelect: "none" }}
              >
                Cancelar
              </button>
              <button
                onClick={keypadConfirm}
                style={{ padding: "20px 0", fontSize: 16, fontWeight: 700, borderRadius: 14, border: "none", background: "#7b2218", color: "white", cursor: "pointer", userSelect: "none" }}
              >
                Aceptar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const pageStyle: React.CSSProperties = {
  minHeight: "100vh",
  background: `linear-gradient(180deg, ${COLORS.bgSoft} 0%, ${COLORS.bg} 100%)`,
  padding: 16,
  fontFamily: "Arial, sans-serif",
};

const shellStyle: React.CSSProperties = {
  maxWidth: 1480,
  margin: "0 auto",
};

const headerStyle: React.CSSProperties = {
  marginBottom: 20,
};

const titleStyle: React.CSSProperties = {
  margin: 0,
  color: COLORS.text,
  fontSize: 34,
};

const subtitleStyle: React.CSSProperties = {
  margin: "6px 0 0 0",
  color: COLORS.muted,
  fontSize: 18,
};

const mainGridStyle: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "2fr 1fr",
  gap: 20,
  alignItems: "start",
};

const panelStyle: React.CSSProperties = {
  background: COLORS.card,
  border: `1px solid ${COLORS.border}`,
  borderRadius: 24,
  padding: 18,
  boxShadow: COLORS.shadow,
};
const rightColumnStyle: React.CSSProperties = {
  display: "grid",
  gap: 20,
};
const productsPanelStyle: React.CSSProperties = {
  ...panelStyle,
  minHeight: 780,
};

const panelTitleStyle: React.CSSProperties = {
  margin: 0,
  color: COLORS.text,
  fontSize: 24,
};

const panelSubtitleStyle: React.CSSProperties = {
  margin: "6px 0 16px 0",
  color: COLORS.muted,
  fontSize: 14,
};

const categoryGridStyle: React.CSSProperties = {
  display: "grid",
  gap: 12,
};

const categoryButtonStyle: React.CSSProperties = {
  width: "100%",
  padding: "24px 18px",
  borderRadius: 20,
  border: `1px solid ${COLORS.border}`,
  background: "white",
  color: COLORS.text,
  cursor: "pointer",
  fontWeight: 800,
  fontSize: 22,
};

const backButtonStyle: React.CSSProperties = {
  width: "100%",
  padding: "14px 16px",
  borderRadius: 16,
  border: `1px solid ${COLORS.border}`,
  background: "white",
  color: COLORS.text,
  cursor: "pointer",
  fontWeight: 700,
  marginBottom: 12,
};

const selectedCategoryStyle: React.CSSProperties = {
  color: COLORS.muted,
  marginBottom: 12,
  fontSize: 14,
};

const productListStyle: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
  gap: 12,
};

const productButtonStyle: React.CSSProperties = {
  width: "100%",
  padding: "18px 18px",
  borderRadius: 18,
  cursor: "pointer",
  textAlign: "left",
  minHeight: 110,
};

const productNameStyle: React.CSSProperties = {
  fontWeight: 800,
  color: COLORS.text,
  fontSize: 22,
  lineHeight: 1.2,
};

const productMetaStyle: React.CSSProperties = {
  color: COLORS.muted,
  marginTop: 4,
  fontSize: 13,
};

const productPriceStyle: React.CSSProperties = {
  color: COLORS.primary,
  marginTop: 8,
  fontSize: 18,
  fontWeight: 800,
};

const selectedProductCardStyle: React.CSSProperties = {
  border: `1px solid ${COLORS.border}`,
  borderRadius: 18,
  background: COLORS.bgSoft,
  padding: 14,
  marginBottom: 14,
};

const selectedProductLabelStyle: React.CSSProperties = {
  color: COLORS.muted,
  fontSize: 13,
};

const selectedProductValueStyle: React.CSSProperties = {
  color: COLORS.text,
  fontWeight: 800,
  fontSize: 22,
  marginTop: 6,
};

const fieldBlockStyle: React.CSSProperties = {
  display: "grid",
  gap: 8,
  marginBottom: 14,
};

const fieldLabelStyle: React.CSSProperties = {
  color: COLORS.muted,
  fontWeight: 700,
  fontSize: 14,
};

const inputStyle: React.CSSProperties = {
  width: "100%",
  padding: 16,
  borderRadius: 16,
  border: `1px solid ${COLORS.border}`,
  boxSizing: "border-box",
  outline: "none",
  background: "white",
  color: COLORS.text,
  fontSize: 18,
};

const pieceButtonStyle: React.CSSProperties = {
  width: 60,
  height: 60,
  borderRadius: 16,
  border: "none",
  cursor: "pointer",
  fontWeight: 900,
  fontSize: 24,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  userSelect: "none",
  WebkitTapHighlightColor: "transparent",
};

const addButtonStyle: React.CSSProperties = {
  width: "100%",
  padding: "20px 16px",
  borderRadius: 16,
  border: "none",
  background: `linear-gradient(180deg, ${COLORS.primary} 0%, ${COLORS.primaryDark} 100%)`,
  color: "white",
  cursor: "pointer",
  fontWeight: 800,
  fontSize: 20,
  minHeight: 56,
};

const orderListStyle: React.CSSProperties = {
  display: "grid",
  gap: 12,
};

const orderItemCardStyle: React.CSSProperties = {
  border: `1px solid ${COLORS.border}`,
  borderRadius: 18,
  background: COLORS.bgSoft,
  padding: 14,
};

const orderItemTopStyle: React.CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  gap: 12,
  alignItems: "flex-start",
};

const orderItemNameStyle: React.CSSProperties = {
  fontWeight: 800,
  color: COLORS.text,
  fontSize: 18,
};

const orderItemSubtotalStyle: React.CSSProperties = {
  fontWeight: 800,
  color: COLORS.text,
  whiteSpace: "nowrap",
};

const orderItemMetaStyle: React.CSSProperties = {
  color: COLORS.muted,
  marginTop: 8,
  fontSize: 14,
};

const removeButtonStyle: React.CSSProperties = {
  marginTop: 10,
  padding: "14px 16px",
  borderRadius: 14,
  border: "none",
  background: "rgba(180,35,24,0.10)",
  color: COLORS.danger,
  cursor: "pointer",
  fontWeight: 800,
  fontSize: 16,
  minHeight: 48,
};

const totalCardStyle: React.CSSProperties = {
  borderRadius: 22,
  background: COLORS.primary,
  color: "white",
  padding: 18,
  marginBottom: 16,
};

const totalLabelStyle: React.CSSProperties = {
  fontSize: 14,
  opacity: 0.9,
};

const totalValueStyle: React.CSSProperties = {
  fontSize: 36,
  fontWeight: 900,
  marginTop: 8,
};

const summaryMiniStyle: React.CSSProperties = {
  border: `1px solid ${COLORS.border}`,
  borderRadius: 18,
  background: COLORS.bgSoft,
  padding: 14,
  display: "grid",
  gap: 10,
  marginBottom: 16,
};

const summaryRowStyle: React.CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  gap: 12,
  color: COLORS.text,
};

const printButtonStyle: React.CSSProperties = {
  width: "100%",
  padding: "20px 16px",
  borderRadius: 16,
  border: `1px solid ${COLORS.border}`,
  background: "white",
  color: COLORS.text,
  cursor: "pointer",
  fontWeight: 800,
  fontSize: 18,
  minHeight: 56,
};

const emptyBoxStyle: React.CSSProperties = {
  padding: 16,
  borderRadius: 18,
  background: COLORS.bgSoft,
  border: `1px dashed ${COLORS.border}`,
  color: COLORS.muted,
};
const ticketsSectionStyle: React.CSSProperties = {
  display: "grid",
  gap: 10,
};

const ticketsTitleStyle: React.CSSProperties = {
  color: COLORS.text,
  fontWeight: 800,
  fontSize: 16,
};

const ticketsListStyle: React.CSSProperties = {
  display: "grid",
  gap: 10,
};

const ticketCardStyle: React.CSSProperties = {
  border: `1px solid ${COLORS.border}`,
  borderRadius: 18,
  background: COLORS.bgSoft,
  padding: 16,
};

const ticketTopStyle: React.CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  gap: 10,
  alignItems: "flex-start",
};

const ticketFolioStyle: React.CSSProperties = {
  color: COLORS.text,
  fontWeight: 800,
  fontSize: 16,
};

const ticketMetaStyle: React.CSSProperties = {
  color: COLORS.muted,
  fontSize: 13,
  marginTop: 4,
};

const ticketStatusStyle: React.CSSProperties = {
  padding: "8px 14px",
  borderRadius: 999,
  fontSize: 14,
  fontWeight: 800,
  textAlign: "center",
  flexShrink: 0,
};

const ticketBottomStyle: React.CSSProperties = {
  marginTop: 8,
  color: COLORS.text,
};
const deliverButtonStyle: React.CSSProperties = {
  marginTop: 10,
  width: "100%",
  padding: "16px",
  borderRadius: 14,
  border: "none",
  background: "#1f7a4d",
  color: "white",
  fontWeight: 800,
  cursor: "pointer",
  fontSize: 16,
  minHeight: 52,
};

const pendingBadgeStyle: React.CSSProperties = {
  marginTop: 10,
  padding: "10px",
  borderRadius: 12,
  background: "rgba(180,35,24,0.10)",
  color: "#b42318",
  fontWeight: 700,
  textAlign: "center",
};
const customerModeWrapStyle: React.CSSProperties = {
  display: "flex",
  gap: 8,
  flexWrap: "wrap",
};

const customerModeButtonStyle: React.CSSProperties = {
  padding: "10px 14px",
  borderRadius: 12,
  cursor: "pointer",
  fontWeight: 700,
};

const customerHintStyle: React.CSSProperties = {
  color: COLORS.muted,
  fontSize: 13,
  padding: "4px 2px",
};