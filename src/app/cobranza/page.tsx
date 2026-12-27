"use client";

import { pctConTope } from "@/lib/topeDescuento";
import Link from "next/link";
import { descontarInventarioDeVenta, reponerInventarioDeVenta } from "@/lib/inventory";
import { itemsSinPesar, pesoMuyBajo, gramos } from "@/lib/itemSubtotal";
import { itemSubtotal } from "@/lib/itemSubtotal";
import React, { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { getSupabaseClient } from "@/lib/supabase";
import { verificarCodigoEmpleado } from "@/lib/verificar-codigo";
import { resilientQuery } from "@/lib/resilience";
import { logAudit } from "@/lib/audit-log";
import QrScanner from "@/components/QrScanner";
import { enviarPorWhatsApp, textoTicket, textoPagare } from "@/lib/whatsappEnvio";
import { getCaja } from "@/lib/caja";
import SelectorCaja from "@/components/SelectorCaja";
import { puntosPorBloque, esEntregaADomicilio } from "@/lib/puntos";
import { RecargaSaldoModal, PagoSaldoModal, CanjePuntosModal, AdelantoModal, consultarAdelanto } from "@/components/SaldoCaja";
import BolsaRegalo from "@/components/BolsaRegalo";

// Regalos por puntos (1 punto = $1): los únicos productos por los que se cambian puntos.
// `producto` es el nombre exacto en el catálogo; el carnicero lo agrega al ticket.
const REGALOS_PUNTOS: { id: string; etiqueta: string; producto: string; puntos: number }[] = [
  { id: "sal-ahumada", etiqueta: "Sal ahumada", producto: "Sal Ahumada de la casa", puntos: 70 },
  { id: "sal-vino", etiqueta: "Sal de vino tinto", producto: "Sal de Vino Tinto de la casa", puntos: 70 },
  { id: "pastor", etiqueta: "½ kg de pastor", producto: "Pastor", puntos: 80 },
  { id: "tocino", etiqueta: "¼ kg de tocino premium", producto: "Tocino Premium", puntos: 160 },
  { id: "hielo", etiqueta: "Bolsa de hielo", producto: "Hielo", puntos: 28 },
  { id: "carrillera", etiqueta: "½ kg de carrillera", producto: "Carrillera", puntos: 170 },
  { id: "vino-tinto", etiqueta: "Botella de vino tinto", producto: "Vino Tinto", puntos: 220 },
];
import { smartPrintTicket, smartPrintCreditTicket, openCashDrawer, type TicketData } from "@/lib/printer";
import PrinterButton from "@/components/PrinterButton";
import { moneyRound, roundingDiff } from "@/lib/money";
import { sendCfd, type CfdItemLine } from "@/lib/cfd-channel";
import { coincideEnAlguno } from "@/lib/search";

type TabMode = "ticket" | "manual" | "historial";

/** Puntos que tiene el cliente en este momento, para imprimirlos en su ticket. Nunca detiene la impresión. */
async function saldoPuntosDe(customerId?: string | null, nombre?: string | null): Promise<number | null> {
  if (!customerId || nombre === "MOSTRADOR") return null;
  try {
    const { data, error } = await getSupabaseClient().rpc("puntos_de_cliente", { p_customer_id: customerId });
    const r = Array.isArray(data) ? data[0] : data;
    if (error || !r) return null;
    return Number(r.saldo || 0);
  } catch {
    return null;
  }
}
type PaymentMethod = "efectivo" | "tarjeta" | "transferencia" | "credito" | "repartidor" | "saldo";
// Pagar con saldo a favor da puntos dobles (saldo_config.puntos_por_100_con_saldo)
const PUNTOS_POR_100_CON_SALDO = 2;

/** Cobro que se llevó un repartidor y cuyo efectivo aún no entra a caja. */
type PendienteRepartidor = {
  id: string;             // cash_movements.id
  reference_id: string;   // orders.id
  amount: number;
  delivery_person: string;
  delivery_change_out: number; // cambio de caja que se llevó para el cliente
  created_at: string;
  caja?: number | null;        // caja que cobró el ticket y dio el cambio
  customer_name: string;
};

type OrderItem = {
  id?: string;
  product: string;
  kilos: number;
  price: number;
  prepared_kilos?: number | null;
  sale_type?: "kg" | "pieza" | null;
  quantity?: number | null;
  is_fixed_price_piece?: boolean | null;
  fixed_piece_price?: number | null;
  /** La cajera puso el precio a mano: ese renglón ya no lleva descuento */
  precio_manual?: boolean | null;
};

type CatalogProduct = {
  id: string;
  name: string;
  price: number;
  category: string | null;
  fixed_piece_price?: number | null;
  is_excluded_from_discount?: boolean | null;
  max_discount_percent?: number | null;
  is_active?: boolean | null;
};

type Ticket = {
  id: string;
  customer_id?: string | null;
  customer_name?: string | null;
  status?: string | null;
  source?: string | null;
  delivery_address?: string | null;
  notes?: string | null;
  created_at?: string | null;
  payment_status?: string | null;
  payment_method?: string | null;
  paid_at?: string | null;
  canceled_at?: string | null;
  attendant_name?: string | null;
  discount_amount?: number | null;
  discount_percent?: number | null;
  order_items?: OrderItem[];
};

type Customer = {
  id: string;
  name: string;
  credit_enabled?: boolean | null;
  credit_days?: number | null;
  customer_type?: string | null;
};

type ManualLine = {
  id: string;
  product: string;
  kilos: string;      // kilos si es por kilo, piezas si es por pieza
  price: string;
  isPieza?: boolean;  // producto del catálogo con precio fijo por pieza
};

// Renglón de venta manual → campos de order_items.
// Si es pieza: se guarda en quantity (no en kilos) para que los reportes
// por kilo no sumen bolsas de hielo o tacos como si fueran kilos de carne.
function manualLineToItem(line: ManualLine) {
  const qty = Number(Number(line.kilos || 0).toFixed(3));
  const price = Number(Number(line.price || 0).toFixed(2));
  if (line.isPieza) {
    return {
      product: line.product.trim(),
      kilos: null as number | null,
      quantity: qty,
      price,
      sale_type: "pieza" as const,
      is_fixed_price_piece: true,
    };
  }
  return {
    product: line.product.trim(),
    kilos: qty,
    quantity: null as number | null,
    price,
    sale_type: "kg" as const,
    is_fixed_price_piece: false,
  };
}

// Estados en los que un ticket ya NO se puede cobrar ni mandar a crédito
const TICKET_CERRADO = new Set(["pagado", "cancelado", "credito_autorizado", "credito"]);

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
  info: "#355c7d",
  shadow: "0 10px 30px rgba(91, 25, 15, 0.08)",
};

function money(value?: number | null) {
  return String(Math.ceil(Number(value || 0)));
}
// Regalo de la tienda en línea (½ kg de pastor): renglón en $0 de un pedido cuya nota dice "🎁 REGALO".
// No es un producto nuevo: nadie puede elegirlo desde mostrador.
function esRegalo(item: { price?: number | null }, notes?: string | null): boolean {
  return Number(item.price || 0) === 0 && String(notes || "").includes("🎁 REGALO");
}

function shortId(id: string) {
  return id.slice(0, 6);
}

function ticketFolio(id: string) {
  return `TK-${shortId(id)}`;
}

/**
 * Extrae un posible ID de ticket desde cualquier texto ingresado:
 * - UUID completo (ej: "a1b2c3d4-e5f6-7890-abcd-ef1234567890")
 * - Folio TK-xxxxxx (extrae los 6 chars)
 * - Solo los primeros 6 chars del ID
 * - URL que contenga un UUID (ej: texto de QR con URL)
 * - Texto con formato libre del QR
 */
function extractTicketId(raw: string): { full: string | null; short: string | null } {
  const text = raw.trim();
  if (!text) return { full: null, short: null };

  // Patrón UUID (8-4-4-4-12)
  const uuidMatch = text.match(
    /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i
  );
  if (uuidMatch) {
    return { full: uuidMatch[1].toLowerCase(), short: uuidMatch[1].slice(0, 6).toLowerCase() };
  }

  // Patrón TK-xxxxxx
  const tkMatch = text.match(/TK-([0-9a-f]{4,8})/i);
  if (tkMatch) {
    return { full: null, short: tkMatch[1].toLowerCase().slice(0, 6) };
  }

  // Si parece un fragmento hex (6+ chars, solo hex)
  const hexClean = text.replace(/^tk-/i, "").trim();
  if (/^[0-9a-f]{6,}$/i.test(hexClean)) {
    return { full: hexClean.length >= 32 ? hexClean.toLowerCase() : null, short: hexClean.slice(0, 6).toLowerCase() };
  }

  // Fallback: devolver como short para búsqueda parcial
  return { full: null, short: text.toLowerCase().slice(0, 20) };
}

function todayDateString() {
  const d = new Date();
  const y = d.getFullYear();
  const m = `${d.getMonth() + 1}`.padStart(2, "0");
  const day = `${d.getDate()}`.padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function addDaysToDate(dateString: string, days: number) {
  const base = new Date(`${dateString}T12:00:00`);
  if (isNaN(base.getTime())) return dateString;
  base.setDate(base.getDate() + days);
  const y = base.getFullYear();
  const m = `${base.getMonth() + 1}`.padStart(2, "0");
  const d = `${base.getDate()}`.padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function makeLineId() {
  return `line-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export default function CobranzaPage() {
  const supabase = getSupabaseClient();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  // Candado síncrono contra doble clic en cobrar / mixto / crédito.
  // `saving` tarda un render en aplicarse; el ref se cierra al instante,
  // así un segundo clic (o dos pantallas) no alcanza a entrar en paralelo.
  const cobroLockRef = useRef(false);
  async function conCandadoDeCobro(fn: () => Promise<void>) {
    if (cobroLockRef.current) return;
    cobroLockRef.current = true;
    try {
      await fn();
    } finally {
      cobroLockRef.current = false;
    }
  }
  const [tab, setTab] = useState<TabMode>("ticket");

  // Timeout global: si saving lleva >25s, resetear para no quedarse colgado
  useEffect(() => {
    if (!saving) return;
    const t = setTimeout(() => {
      setSaving(false);
      alert("La operación tardó demasiado. Verifica si se completó antes de reintentar.");
    }, 25000);
    return () => clearTimeout(t);
  }, [saving]);

  // Timeout global: si loading lleva >20s, resetear
  useEffect(() => {
    if (!loading) return;
    const t = setTimeout(() => {
      setLoading(false);
      alert("La carga tardó demasiado. Intenta recargar la página.");
    }, 20000);
    return () => clearTimeout(t);
  }, [loading]);

  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [catalogProducts, setCatalogProducts] = useState<CatalogProduct[]>([]);
  const [ticketSearch, setTicketSearch] = useState("");
  const [selectedTicket, setSelectedTicket] = useState<Ticket | null>(null);
  const [extraTickets, setExtraTickets] = useState<Ticket[]>([]);

  const [customerName, setCustomerName] = useState("");
  const [manualNotes, setManualNotes] = useState("");
  const [manualDiscount, setManualDiscount] = useState("");
  const [manualLines, setManualLines] = useState<ManualLine[]>([]);
  const [customerMode, setCustomerMode] = useState<"general" | "existente">("general");
const [selectedCustomerId, setSelectedCustomerId] = useState<string>("");
const [manualCustomerSearch, setManualCustomerSearch] = useState("");
const [showNewCustomer, setShowNewCustomer] = useState(false);
const [newCustomerName, setNewCustomerName] = useState("");
const [newCustomerPhone, setNewCustomerPhone] = useState("");
const [productSearchManual, setProductSearchManual] = useState("");
const [manualDiscountMode, setManualDiscountMode] = useState<"none" | "percent" | "amount">("none");
const [manualDiscountValue, setManualDiscountValue] = useState("");

  // Canje de puntos de lealtad
  const [puntosInfo, setPuntosInfo] = useState<{
    saldo: number; valorPunto: number; minimo: number;
    activo: boolean; pesos: number; puedeCanjear: boolean;
  } | null>(null);
  const [puntosACanjear, setPuntosACanjear] = useState(0);
  // Saldo a favor: recarga y cobro con saldo
  const [showRecargaSaldo, setShowRecargaSaldo] = useState(false);
  // Adelantos para pedidos futuros: registrar uno, y cuánto trae a favor el cliente del ticket abierto
  const [showAdelanto, setShowAdelanto] = useState(false);
  const [adelantoCliente, setAdelantoCliente] = useState<{ customerId: string; monto: number; detalle: string } | null>(null);
  const [showPagoSaldo, setShowPagoSaldo] = useState(false);
  // Venta manual pagada con saldo: el folio se aparta antes para que el cliente lo autorice
  const [pagoSaldoManual, setPagoSaldoManual] = useState<{ orderId: string; monto: number } | null>(null);
  // Regalo que se está canjeando con puntos (los puntos solo se cambian por estos productos)
  const [regaloElegido, setRegaloElegido] = useState<string | null>(null);
  // Regalo elegido que todavía espera el NIP del cliente o la clave del administrador
  const [canjePorAutorizar, setCanjePorAutorizar] = useState<{ id: string; etiqueta: string; puntos: number } | null>(null);
  // Cuántos puntos quiere descontar la cajera ("" = todos los que se puedan en este ticket)
  const [puntosEscritos, setPuntosEscritos] = useState("");
  // Productos que no se pagan con puntos (carne para barbacoa, bistec, molida, envío)
  const [sinPuntos, setSinPuntos] = useState<Set<string>>(new Set());
  useEffect(() => {
    supabase.from("products").select("name").or("no_se_paga_con_puntos.eq.true,is_excluded_from_points.eq.true").then(({ data }) => {
      setSinPuntos(new Set((data || []).map((p) => String(p.name || "").trim().toLowerCase())));
    });
  }, []);

  // Descuento
  const [discountMode, setDiscountMode] = useState<"none" | "percent" | "amount">("none");
  const [discountValue, setDiscountValue] = useState("");
  const [showPrintTicket, setShowPrintTicket] = useState(false);
  // Venta manual recién registrada: aviso con opción de mandar el ticket por WhatsApp
  const [ventaManualLista, setVentaManualLista] = useState<{ id: string; customerId: string | null; nombre: string; total: number; recibido: number; metodo: string } | null>(null);
  // Con cuánto pagó el cliente y su cambio: se queda a la vista después de cobrar
  const [pagoInfo, setPagoInfo] = useState<{ recibido: number; cambio: number } | null>(null);
  const [showCreditPrint, setShowCreditPrint] = useState(false);
  const [creditPrintTicket, setCreditPrintTicket] = useState<TicketData | null>(null);
  const [showQrScanner, setShowQrScanner] = useState(false);
  const [showRemoveDiscount, setShowRemoveDiscount] = useState(false);
  const [removeDiscountCashier, setRemoveDiscountCashier] = useState("");
  const [removingDiscount, setRemovingDiscount] = useState(false);

  // Modo edición de ticket
  const [hideUnprepared, setHideUnprepared] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const [editedItems, setEditedItems] = useState<OrderItem[]>([]);
  const [editProductSearch, setEditProductSearch] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);

  // Cambiar cliente del ticket
  const [changingCustomer, setChangingCustomer] = useState(false);
  const [customerSearch, setCustomerSearch] = useState("");

  // Cancel con motivo obligatorio
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [cancelReasonText, setCancelReasonText] = useState("");
  const [cancelCode, setCancelCode] = useState("");
  const [cancelError, setCancelError] = useState("");

  // Calculadora de cambio (efectivo)
  const [showCashCalc, setShowCashCalc] = useState(false);
  const [cashReceived, setCashReceived] = useState("");
  // Cobro por repartidor: el pedido se va, el efectivo llega después
  const [showRepartidor, setShowRepartidor] = useState(false);
  const [repartidores, setRepartidores] = useState<string[]>([]);
  const [pendientesRepartidor, setPendientesRepartidor] = useState<PendienteRepartidor[]>([]);
  const [entregandoId, setEntregandoId] = useState<string | null>(null);
  // Paso 2 del modal repartidor: ya se eligió quién, ¿se lleva cambio de caja?
  const [repartidorElegido, setRepartidorElegido] = useState<string | null>(null);
  const [repCambio, setRepCambio] = useState("");

  // Calculadora de cambio (venta manual)
  const [showManualCashCalc, setShowManualCashCalc] = useState(false);
  const [manualCashReceived, setManualCashReceived] = useState("");

  // Pago mixto
  const [showMixedPay, setShowMixedPay] = useState(false);
  const [mixedEfectivo, setMixedEfectivo] = useState("");
  const [mixedTarjeta, setMixedTarjeta] = useState("");
  const [mixedTransferencia, setMixedTransferencia] = useState("");
  // Parte del pago mixto que sale del saldo a favor del cliente (la autoriza con su NIP)
  const [mixedSaldo, setMixedSaldo] = useState("");
  const [showSaldoMixto, setShowSaldoMixto] = useState(false);

  // Al abrir un ticket con cliente, ver si dejó adelanto para descontárselo
  useEffect(() => {
    const cid = selectedTicket?.customer_id || null;
    if (!cid || selectedTicket?.customer_name === "MOSTRADOR") { setAdelantoCliente(null); return; }
    let vivo = true;
    consultarAdelanto(cid).then((r) => {
      if (!vivo) return;
      if (!r || r.adelanto <= 0) { setAdelantoCliente(null); return; }
      const detalle = r.lista.map((a) => `${a.concepto || "Adelanto"} (${new Date(a.created_at).toLocaleDateString("es-MX", { day: "numeric", month: "short", timeZone: "America/Mexico_City" })})`).join(" · ");
      setAdelantoCliente({ customerId: cid, monto: r.adelanto, detalle });
    });
    return () => { vivo = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedTicket?.id, selectedTicket?.customer_id, showAdelanto]);

  // Reset edit mode cuando cambia el ticket seleccionado
  useEffect(() => {
    setEditMode(false);
    setEditedItems([]);
    setChangingCustomer(false);
    setCustomerSearch("");
  }, [selectedTicket?.id]);

  // Modo fullscreen POS
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    function onFsChange() {
      setIsFullscreen(!!document.fullscreenElement);
    }
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  function toggleFullscreen() {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => {});
    } else {
      document.exitFullscreen().catch(() => {});
    }
  }

  // ─── Emitir al display del cliente en caja (BroadcastChannel) ───
  useEffect(() => {
    if (!selectedTicket) {
      sendCfd("caja", { type: "idle" });
      return;
    }
    const allItems = allSelectedTickets().flatMap((t) => t.order_items || []);
    const cfdItems: CfdItemLine[] = allItems.map((i) => ({
      product: i.product,
      kilos: i.kilos,
      price: i.price,
      sale_type: (i.sale_type as "kg" | "pieza") || undefined,
      quantity: i.quantity,
      is_fixed_price_piece: i.is_fixed_price_piece || undefined,
    }));
    const total = combinedFinalTotal();
    sendCfd("caja", {
      type: "venta_activa",
      items: cfdItems,
      total,
      customerName: selectedTicket.customer_name || undefined,
    });
  }, [selectedTicket?.id, extraTickets.length, discountMode, discountValue, puntosACanjear]);

  // Saldo de puntos del cliente del ticket seleccionado
  useEffect(() => {
    let vivo = true;
    setPuntosACanjear(0);
    setCanjePorAutorizar(null);
    const cid = selectedTicket?.customer_id;

    if (!cid || selectedTicket?.customer_name === "MOSTRADOR") {
      setPuntosInfo(null);
      return;
    }

    (async () => {
      const { data, error } = await supabase.rpc("puntos_de_cliente", { p_customer_id: cid });
      if (!vivo) return;
      const r = Array.isArray(data) ? data[0] : data;
      if (error || !r) { setPuntosInfo(null); return; }
      setPuntosInfo({
        saldo: Number(r.saldo || 0),
        valorPunto: Number(r.valor_punto || 0),
        minimo: Number(r.minimo_canje || 0),
        activo: Boolean(r.canje_activo),
        pesos: Number(r.pesos_disponibles || 0),
        puedeCanjear: Boolean(r.puede_canjear),
      });
    })();

    return () => { vivo = false; };
  }, [supabase, selectedTicket?.id, selectedTicket?.customer_id, selectedTicket?.customer_name]);

  // Heartbeat cada 5s
  useEffect(() => {
    const hb = setInterval(() => sendCfd("caja", { type: "heartbeat" }), 5000);
    return () => clearInterval(hb);
  }, []);

  // Historial reimpresión
  const [historialSearch, setHistorialSearch] = useState("");
  const [historialResults, setHistorialResults] = useState<Ticket[]>([]);
  const [historialLoading, setHistorialLoading] = useState(false);
  const [historialTicket, setHistorialTicket] = useState<Ticket | null>(null);
  const [historialRecentsLoaded, setHistorialRecentsLoaded] = useState(false);

  // Identificación cajera
  const [cashierName, setCashierName] = useState("");
  const [cashierCode, setCashierCode] = useState("");
  const [cashierVerified, setCashierVerified] = useState(false);
  const [cashierError, setCashierError] = useState("");

  async function verifyCashier() {
    if (!cashierCode.trim()) { setCashierError("Ingresa tu código"); return; }
    const data = await verificarCodigoEmpleado(cashierCode.trim(), ["cajera"]);
    if (!data) { setCashierError("Código incorrecto"); return; }
    setCashierName(data.name);
    setCashierVerified(true);
    setCashierError("");
  }

  // Scanner detection: el escáner USB escribe muy rápido (< 50ms entre chars)
  // Celular del cliente para mandarle su ticket por WhatsApp (gratis, desde el WhatsApp de la carnicería)
  async function celularDeCliente(customerId?: string | null): Promise<string | null> {
    if (!customerId) return null;
    const { data } = await supabase.from("customers").select("phone").eq("id", customerId).maybeSingle();
    return (data?.phone as string | null) || null;
  }

  async function celularDePedido(orderId: string): Promise<string | null> {
    const { data } = await supabase.from("orders").select("customer_id").eq("id", orderId).maybeSingle();
    return celularDeCliente((data?.customer_id as string | null) || null);
  }

  // Si el celular se tuvo que pedir, se guarda en el cliente (solo si no tenía uno; nunca se pisa).
  // Si el ticket trae un nombre escrito a mano (sin ficha de cliente), se le crea la ficha con su
  // celular y se liga el ticket, para que la próxima vez ya no se pida. (Sergio, 23 dic 2026)
  function guardarCelular(customerId?: string | null, ticket?: { nombre?: string | null; ids?: string[] }) {
    return async (tel: string) => {
      if (!customerId) {
        try {
          const nombre = String(ticket?.nombre || "").replace(/\s+/g, " ").trim();
          const d10 = String(tel || "").replace(/\D/g, "").slice(-10);
          if (!nombre || nombre.length < 3 || /^(mostrador|publico|público|cliente)( en general)?$/i.test(nombre) || d10.length !== 10) return;
          // Si ese celular ya es de un cliente, no se duplica ni se mueve nada
          const { data: yaTel } = await supabase.from("customers").select("id").or(`phone.ilike.%${d10},phone2.ilike.%${d10}`).limit(1);
          if (yaTel && yaTel.length > 0) return;
          let idCliente = "";
          const { data: mismos } = await supabase.from("customers").select("id, name, phone").ilike("name", nombre.replace(/[%_,()]/g, " ").replace(/ /g, "%")).limit(5);
          const igual = (mismos || []).find((c) => String(c.name || "").replace(/\s+/g, " ").trim().toLowerCase() === nombre.toLowerCase());
          if (igual) {
            if (String(igual.phone || "").replace(/\D/g, "")) return; // ya tiene otro celular: no se pisa
            const { error } = await supabase.from("customers").update({ phone: d10 }).eq("id", igual.id);
            if (error) return;
            idCliente = String(igual.id);
          } else {
            const { data: nuevo, error } = await supabase.from("customers").insert([{ name: nombre, phone: d10 }]).select("id").single();
            if (error || !nuevo) { window.alert("El mensaje sí se manda, pero el celular NO se pudo guardar. Anótalo y avísale a Sergio."); return; }
            idCliente = String(nuevo.id);
          }
          const ids = (ticket?.ids || []).filter(Boolean);
          if (idCliente && ids.length > 0) await supabase.from("orders").update({ customer_id: idCliente }).in("id", ids).is("customer_id", null);
        } catch { /* nunca estorba el envío */ }
        return;
      }
      const { data } = await supabase.from("customers").select("phone").eq("id", customerId).maybeSingle();
      if (data && !String(data.phone || "").replace(/\D/g, "")) {
        await supabase.from("customers").update({ phone: tel }).eq("id", customerId);
      }
    };
  }
  function guardarCelularDePedido(orderId: string) {
    return async (tel: string) => {
      const { data } = await supabase.from("orders").select("customer_id, customer_name").eq("id", orderId).maybeSingle();
      await guardarCelular((data?.customer_id as string | null) || null, { nombre: data?.customer_name as string | null, ids: [orderId] })(tel);
    };
  }

  const scanBufferRef = useRef("");
  const scanTimerRef = useRef<NodeJS.Timeout | null>(null);

  const handleScannerInput = useCallback(async (scannedText: string) => {
    const trimmed = scannedText.trim();
    if (!trimmed || trimmed.length < 4) return;

    // Detectar QR de cliente: formato "CLI-<uuid>"
    const clientMatch = trimmed.match(/^CLI-([0-9a-f-]{36})$/i);
    if (clientMatch) {
      const custId = clientMatch[1].toLowerCase();
      // Filtrar tickets del cliente
      // Solo tickets realmente abiertos: los cobrados, cancelados y los que
      // ya están en crédito NO se juntan a la cuenta.
      const customerTickets = tickets.filter(
        (t) => t.customer_id?.toLowerCase() === custId && !TICKET_CERRADO.has(t.payment_status || "")
      );
      if (customerTickets.length === 1) {
        openTicket(customerTickets[0].id);
      } else if (customerTickets.length > 1) {
        // Mostrar tickets filtrados por cliente
        setTicketSearch(custId.slice(0, 8));
      } else {
        // Buscar nombre del cliente para mostrar mensaje
        const cust = customers.find((c) => c.id?.toLowerCase() === custId);
        setTicketSearch(cust ? cust.name : custId.slice(0, 8));
      }
      return;
    }

    // Buscar ticket con el texto escaneado
    const { full, short: shortCode } = extractTicketId(trimmed);

    // Primero buscar en tickets locales. Si viene el UUID completo, SOLO se
    // acepta coincidencia exacta (la lista local incluye tickets ya cobrados
    // de las últimas 24 h y no queremos abrir uno por parecido de folio).
    let localMatch: Ticket | undefined;
    if (full) {
      localMatch = tickets.find((t) => String(t.id).toLowerCase() === full);
    } else if (shortCode) {
      const candidatos = tickets.filter((t) => String(t.id).toLowerCase().slice(0, 6) === shortCode);
      // Si hay varios con el mismo folio corto, preferir el que sigue abierto
      localMatch =
        candidatos.find((t) => !TICKET_CERRADO.has(t.payment_status || "")) ||
        (candidatos.length === 1 ? candidatos[0] : undefined);
    }

    if (localMatch) {
      openTicket(localMatch.id);
      setTicketSearch("");
      return;
    }

    // Si no hay match local, buscar en Supabase
    const found = await searchTicketDirect(trimmed);
    if (found) {
      setTicketSearch("");
    }
  }, [tickets, customers]);

  // Handler para cámara QR
  function handleQrScan(data: string) {
    setShowQrScanner(false);
    handleScannerInput(data);
  }

  useEffect(() => {
    loadData();
  }, []);

  async function loadData() {
    setLoading(true);

    // Cargar tickets pendientes (últimos 30 días) + últimos 30 pagados (últimas 24h)
    const pendientesSince = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const pagadosSince = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const [pendientesRes, pagadosRes] = await Promise.all([
      supabase
        .from("orders")
        .select("id, customer_id, customer_name, status, source, delivery_address, notes, created_at, payment_status, payment_method, paid_at, canceled_at, attendant_name, discount_amount, discount_percent, order_items(*)")
        .or("payment_status.eq.pendiente,payment_status.is.null")
        .gte("created_at", pendientesSince)
        .order("created_at", { ascending: false })
        .limit(100),
      supabase
        .from("orders")
        .select("id, customer_id, customer_name, status, source, delivery_address, notes, created_at, payment_status, payment_method, paid_at, canceled_at, attendant_name, discount_amount, discount_percent, order_items(*)")
        .eq("payment_status", "pagado")
        .gte("created_at", pagadosSince)
        .order("created_at", { ascending: false })
        .limit(30),
    ]);
    const pendientes = (pendientesRes.data || []) as Ticket[];
    const pagados = (pagadosRes.data || []) as Ticket[];
    const seen = new Set(pendientes.map((t) => t.id));
    const ticketsData = [...pendientes, ...pagados.filter((t) => !seen.has(t.id))];
    const ticketsError = pendientesRes.error || pagadosRes.error;

    const [customersRes, productsRes] = await Promise.all([
      resilientQuery(
        () => supabase.from("customers").select("id, name, credit_enabled, credit_days, customer_type").order("name", { ascending: true }),
        "cobranza_customers"
      ),
      resilientQuery(
        () => supabase.from("products").select("id, name, price, category, fixed_piece_price, is_excluded_from_discount, max_discount_percent, is_active").order("name", { ascending: true }),
        "cobranza_products"
      ),
    ]);

    // Quién puede llevarse pedidos (todo el personal activo que no es de caja)
    // y qué efectivo traen pendiente de entregar.
    const [repRes, pendRes] = await Promise.all([
      supabase.from("employees").select("name, position").eq("is_active", true).order("name"),
      supabase
        .from("cash_movements")
        .select("id, reference_id, amount, delivery_person, delivery_change_out, created_at, caja")
        .eq("payment_method", "repartidor")
        .is("delivery_cash_received_at", null)
        .eq("is_cancelled", false)
        .order("created_at", { ascending: false }),
    ]);
    setRepartidores(
      ((repRes.data || []) as { name: string; position: string | null }[])
        .filter((e) => !/cajera|secretaria/i.test(e.position || ""))
        .map((e) => e.name)
    );
    {
      const movs = (pendRes.data || []) as Omit<PendienteRepartidor, "customer_name">[];
      const ids = movs.map((m) => m.reference_id).filter(Boolean);
      const nombres = new Map<string, string>();
      if (ids.length > 0) {
        const { data: ords } = await supabase.from("orders").select("id, customer_name").in("id", ids);
        for (const o of ords || []) nombres.set(o.id, o.customer_name || "Mostrador");
      }
      setPendientesRepartidor(movs.map((m) => ({ ...m, amount: Number(m.amount || 0), delivery_change_out: Number(m.delivery_change_out || 0), customer_name: nombres.get(m.reference_id) || "Mostrador" })));
    }

    if (customersRes.fromCache) console.log("[Resilience] Clientes cargados desde cache");
    if (productsRes.fromCache) console.log("[Resilience] Productos cargados desde cache");

    if (ticketsError || (customersRes.error && !customersRes.data)) {
      console.log(ticketsError || customersRes.error);
      alert("No se pudo cargar cobranza");
      setLoading(false);
      return;
    }

    const pending = ((ticketsData as Ticket[]) || []).filter((ticket) => {
      return (
        ticket.payment_status !== "pagado" &&
        ticket.payment_status !== "cancelado" &&
        ticket.payment_status !== "credito_autorizado" &&
        ticket.payment_status !== "credito"
      );
    });

    setTickets(pending);
    setCustomers((customersRes.data as Customer[]) || []);
    setCatalogProducts((productsRes.data as CatalogProduct[]) || []);
    setLoading(false);
  }

  /**
   * Un producto POR KILO que se pidio en piezas no se puede cobrar hasta que
   * el carnicero lo pese: el gramaje varia y cobrar piezas x precio del kilo
   * sale carisimo. Devuelve true (y avisa) si hay que detener el cobro.
   */
  function bloquearSiFaltaPeso(): boolean {
    const sinPesar = allSelectedTickets().flatMap((t) =>
      itemsSinPesar(t.order_items || []).map((it) => ({
        folio: ticketFolio(t.id),
        producto: it.product || "(sin nombre)",
        piezas: Number(it.quantity || 0),
      }))
    );

    // Candado de peso mínimo: un renglón por kilo con menos de 50 g casi siempre es la báscula vacía
    const pesoBajo = allSelectedTickets().flatMap((t) =>
      (t.order_items || []).filter(pesoMuyBajo).map((it) => `• ${it.product || "(sin nombre)"} — ${gramos(it.prepared_kilos ?? it.kilos)} (${ticketFolio(t.id)})`)
    );
    if (pesoBajo.length > 0) {
      alert(
        "No se puede cobrar este ticket.\n\n" +
        "Estos productos traen menos de 50 gramos, parece que se pesaron con la báscula vacía:\n\n" + pesoBajo.join("\n") + "\n\n" +
        "Regresa el ticket con el carnicero para que lo pese de nuevo."
      );
      return true;
    }

    if (sinPesar.length === 0) return false;

    const lista = sinPesar
      .map((x) => `• ${x.producto} — ${x.piezas} pza${x.piezas === 1 ? "" : "s"} (${x.folio})`)
      .join("\n");

    alert(
      "No se puede cobrar todavía.\n\n" +
      "Estos productos se pidieron por piezas pero se venden por kilo, " +
      "y nadie los ha pesado:\n\n" + lista + "\n\n" +
      "Pídele al carnicero que capture el peso en Producción y vuelve a intentar."
    );
    return true;
  }

  /**
   * Antes de cobrar o mandar a crédito, vuelve a leer el estado REAL de los
   * tickets en la base. Si alguno ya está pagado, cancelado o en crédito
   * (p. ej. se pasó dos veces, o hay otra pantalla abierta), avisa y detiene.
   * Devuelve true si hay que detener.
   */
  async function bloquearSiTicketCerrado(): Promise<boolean> {
    const ids = allSelectedTickets().map((t) => t.id);
    if (ids.length === 0) return false;

    const { data, error } = await supabase
      .from("orders")
      .select("id, payment_status, payment_method, customer_name")
      .in("id", ids);

    if (error || !data) {
      alert("No se pudo verificar el estado del ticket. Intenta de nuevo.");
      return true;
    }

    const cerrados = data.filter((o) => TICKET_CERRADO.has(o.payment_status || ""));
    if (cerrados.length === 0) return false;

    const describe = (s: string | null) =>
      s === "pagado" ? "ya fue COBRADO"
      : s === "cancelado" ? "está CANCELADO"
      : "ya se mandó a CRÉDITO";

    const lista = cerrados
      .map((o) => `• ${ticketFolio(o.id)} ${describe(o.payment_status)}${o.customer_name ? ` (${o.customer_name})` : ""}`)
      .join("\n");

    alert(
      "Este ticket ya no se puede cobrar:\n\n" + lista + "\n\n" +
      "Si está en crédito, se cobra desde Cuentas por Cobrar."
    );

    // Refrescar para que la pantalla muestre el estado real
    setSelectedTicket(null);
    setExtraTickets([]);
    loadData();
    return true;
  }

  function ticketTotal(ticket: Ticket | null) {
    if (!ticket) return 0;
    return (ticket.order_items || []).reduce((acc, item) => acc + itemSubtotal(item), 0);
  }

  // Calcula el total de una línea respetando pieza vs kilo
  function itemLineTotal(item: OrderItem): number {
    return itemSubtotal(item);
  }

  // Texto descriptivo de cantidad para una línea
  function itemQtyLabel(item: OrderItem): string {
    if (item.sale_type === "pieza" && item.is_fixed_price_piece) {
      return `${item.quantity || 0} pza`;
    }
    const kg = item.prepared_kilos || item.kilos || 0;
    const extra = (item.prepared_kilos && item.prepared_kilos !== item.kilos) ? ` (pedido: ${item.kilos} kg)` : "";
    return `${kg} kg${extra}`;
  }

  function getCustomerType(ticket: Ticket | null): string | null {
    if (!ticket?.customer_id) return null;
    const c = customers.find((cu) => cu.id === ticket.customer_id);
    return c?.customer_type || null;
  }

  // Verifica si un producto está excluido de descuento
  function isProductExcludedFromDiscount(productName: string): boolean {
    const p = catalogProducts.find((cp) => cp.name.toLowerCase() === productName.toLowerCase());
    return !!p?.is_excluded_from_discount;
  }

  /** Precio de lista del renglón, o null si el producto ya no está en el catálogo */
  function precioDeLista(item: OrderItem): number | null {
    const p = catalogProducts.find((cp) => cp.name.toLowerCase() === String(item.product || "").toLowerCase());
    if (!p) return null;
    return item.sale_type === "pieza" && item.is_fixed_price_piece ? Number(p.fixed_piece_price || 0) : Number(p.price || 0);
  }

  /** Regla de Sergio (18 dic 2026): si la cajera pone el precio a mano, ese precio se queda y el renglón ya no recibe descuento. */
  function esPrecioManual(item: OrderItem): boolean {
    if (item.precio_manual) return true;
    const lista = precioDeLista(item);
    return lista !== null && lista > 0 && Math.abs(Number(item.price || 0) - lista) > 0.01;
  }

  // Subtotal solo de productos que SÍ permiten descuento
  function discountableSubtotal(tickets: Ticket[]): number {
    return tickets.reduce((acc, t) => {
      return acc + (t.order_items || []).reduce((sum, item) => {
        if (isProductExcludedFromDiscount(item.product) || item.precio_manual) return sum;
        if (item.sale_type === "pieza" && item.is_fixed_price_piece) {
          return sum + Number(item.quantity || 0) * Number(item.price || 0);
        }
        const kg = Number(item.prepared_kilos || item.kilos || 0);
        return sum + kg * Number(item.price || 0);
      }, 0);
    }, 0);
  }

  /** Tope de descuento del producto (ej. filete 10%), o null si no tiene */
  function topeDescuentoDe(productName: string): number | null {
    const p = catalogProducts.find((cp) => cp.name.toLowerCase() === String(productName || "").toLowerCase());
    return p?.max_discount_percent === null || p?.max_discount_percent === undefined ? null : Number(p.max_discount_percent);
  }

  /** Descuento de un porcentaje sobre lo que sí admite descuento, respetando el tope de cada producto */
  function descuentoPorcentual(tickets: Ticket[], pct: number): number {
    return tickets.reduce((acc, t) => {
      return acc + (t.order_items || []).reduce((sum, item) => {
        if (isProductExcludedFromDiscount(item.product) || item.precio_manual) return sum;
        const linea = item.sale_type === "pieza" && item.is_fixed_price_piece
          ? Number(item.quantity || 0) * Number(item.price || 0)
          : Number(item.prepared_kilos || item.kilos || 0) * Number(item.price || 0);
        return sum + linea * (pctConTope(pct, topeDescuentoDe(item.product)) / 100);
      }, 0);
    }, 0);
  }

  // Subtotal de productos EXCLUIDOS de descuento
  function excludedSubtotal(tickets: Ticket[]): number {
    return tickets.reduce((acc, t) => {
      return acc + (t.order_items || []).reduce((sum, item) => {
        if (!isProductExcludedFromDiscount(item.product) && !item.precio_manual) return sum;
        if (item.sale_type === "pieza" && item.is_fixed_price_piece) {
          return sum + Number(item.quantity || 0) * Number(item.price || 0);
        }
        const kg = Number(item.prepared_kilos || item.kilos || 0);
        return sum + kg * Number(item.price || 0);
      }, 0);
    }, 0);
  }

  /**
   * REGLA: no hay descuento sobre descuento. Si algún ticket de la cuenta ya
   * trae descuento (mayoreo / cliente, grabado desde Ventas) o se está
   * canjeando puntos, el descuento manual queda bloqueado. Devuelve el motivo
   * o null si sí se permite.
   */
  function motivoBloqueoDescuento(): string | null {
    const ts = allSelectedTickets();
    const yaConDescuento = ts.some(
      (t) => Number(t.discount_amount || 0) > 0 || Number(t.discount_percent || 0) > 0
    );
    if (yaConDescuento) return "Este ticket ya trae un descuento aplicado. No se permite descuento sobre descuento.";
    // Regla de Sergio (17 dic 2026): no hay descuento manual a un ticket sin nombre. La cajera elige primero al cliente.
    const sinNombre = (t: Ticket) => !t.customer_id || String(t.customer_name || "").trim().toUpperCase() === "MOSTRADOR";
    if (selectedTicket && sinNombre(selectedTicket)) return "Para dar descuento, primero ponle nombre al ticket: toca “Cambiar” junto al cliente y elige quién es. A “MOSTRADOR” no se le puede hacer descuento.";
    if (puntosACanjear > 0) return "Se están canjeando puntos. No se puede combinar con descuento manual.";
    if (ts.length > 0 && discountableSubtotal(ts) <= 0) return "Ningún producto de este ticket admite descuento.";
    return null;
  }

  function calcDiscount(subtotal: number): number {
    if (discountMode === "none" || !discountValue) return 0;
    if (motivoBloqueoDescuento()) return 0;
    const val = Number(discountValue.replace(",", "."));
    if (!val || val <= 0) return 0;
    // Solo aplicar descuento sobre la parte descontable
    const discountable = discountableSubtotal(allSelectedTickets());
    if (discountable <= 0) return 0;
    if (discountMode === "percent") return Math.min(discountable, descuentoPorcentual(allSelectedTickets(), val));
    // En pesos: tampoco puede pasar del tope de cada producto (ej. filete 10%)
    return Math.min(descuentoPorcentual(allSelectedTickets(), 100), val);
  }

  function ticketFinalTotal(ticket: Ticket | null): number {
    if (!ticket) return 0;
    const sub = ticketTotal(ticket);
    const mayoreo = Number(ticket.discount_amount || 0);
    return moneyRound(Math.max(0, sub - mayoreo - calcDiscount(sub)));
  }

  const filteredTickets = useMemo(() => {
  let result = tickets;

  // Ocultar pendientes de preparación si el toggle está activo
  if (hideUnprepared) {
    result = result.filter((t) => t.status === "terminado" || t.source === "mostrador");
  }

  const qRaw = ticketSearch.trim();
  if (!qRaw) return result;

  const q = qRaw.toLowerCase();
  const { full, short: shortCode } = extractTicketId(qRaw);

  return result.filter((ticket) => {
    const id = String(ticket.id).toLowerCase();
    const short = id.slice(0, 6);
    const folio = `tk-${short}`;
    const name = (ticket.customer_name || "").toLowerCase();

    // Match por UUID completo
    if (full && id === full) return true;
    // Match por short code
    if (shortCode && short.includes(shortCode)) return true;
    // Match por folio
    if (folio.includes(q)) return true;
    // Match por nombre de cliente
    if (name.includes(q)) return true;
    // Match parcial por ID
    if (id.includes(q)) return true;

    return false;
  });
}, [tickets, ticketSearch, hideUnprepared]);

  /**
   * ÚNICO punto por donde se pone un ticket en pantalla. Limpia TODO lo que
   * pertenece al ticket anterior (descuento manual, puntos a canjear, tickets
   * agrupados, montos de mixto/efectivo, modo edición). Antes el descuento se
   * quedaba "pegado" de un ticket al siguiente.
   */
  function seleccionarTicket(t: Ticket | null) {
    setSelectedTicket(t);
    setExtraTickets([]);
    setDiscountMode("none");
    setDiscountValue("");
    setPuntosACanjear(0);
    setCanjePorAutorizar(null);
    setCashReceived("");
    setMixedEfectivo("");
    setMixedTarjeta("");
    setMixedTransferencia(""); setMixedSaldo("");
    setShowMixedPay(false);
    setShowCashCalc(false);
    setEditMode(false);
    setChangingCustomer(false);
    setRepartidorElegido(null);
    setRepCambio("");
  }

  async function openTicket(id: string) {
    const { data, error } = await supabase
      .from("orders")
      .select(
        "id, customer_id, customer_name, status, source, delivery_address, notes, created_at, payment_status, payment_method, paid_at, canceled_at, attendant_name, discount_amount, discount_percent, order_items(*)"
      )
      .eq("id", id)
      .single();

    if (error || !data) {
      console.log(error);
      alert("No se pudo abrir el ticket");
      return;
    }

    seleccionarTicket(data as Ticket);
  }

  // Agregar otro ticket a la cuenta (multi-cobro)
  async function addTicketToGroup(id: string) {
    if (selectedTicket && id === selectedTicket.id) return;
    if (extraTickets.some((t) => t.id === id)) return;
    const { data, error } = await supabase
      .from("orders")
      .select("id, customer_id, customer_name, status, source, delivery_address, notes, created_at, payment_status, payment_method, paid_at, canceled_at, attendant_name, discount_amount, discount_percent, order_items(*)")
      .eq("id", id)
      .single();
    if (error || !data) { alert("No se pudo agregar el ticket"); return; }
    // Nunca juntar a la cuenta un ticket que ya está cobrado, cancelado o en crédito
    if (TICKET_CERRADO.has((data as Ticket).payment_status || "")) {
      const st = (data as Ticket).payment_status;
      alert(
        `El ticket ${ticketFolio(id)} ${st === "pagado" ? "ya está cobrado" : st === "cancelado" ? "está cancelado" : "ya está en crédito"} ` +
        `y no se puede juntar a esta cuenta.`
      );
      return;
    }
    setExtraTickets((prev) => [...prev, data as Ticket]);
  }

  function removeTicketFromGroup(id: string) {
    setExtraTickets((prev) => prev.filter((t) => t.id !== id));
  }

  // Total combinado de todos los tickets seleccionados
  function allSelectedTickets(): Ticket[] {
    if (!selectedTicket) return [];
    return [selectedTicket, ...extraTickets];
  }

  function combinedTotal(): number {
    return allSelectedTickets().reduce((acc, t) => acc + ticketTotal(t), 0);
  }

  // Descuento mayoreo que ya viene grabado en la orden (desde Ventas)
  function combinedMayoreoDiscount(): number {
    return allSelectedTickets().reduce((acc, t) => acc + Number(t.discount_amount || 0), 0);
  }

  /**
   * Ejecuta el canje en la base ANTES de marcar el ticket como pagado.
   * Si falla, devuelve null y el cobro se detiene: nunca se descuenta
   * del ticket sin haber restado los puntos.
   */
  /** Devuelve los puntos si el cobro se cayó después de canjear */
  async function revertirCanje(orderId: string) {
    if (puntosACanjear <= 0) return;
    try {
      await supabase.rpc("revertir_canje", { p_order_id: orderId });
    } catch (e) {
      console.log("No se pudo revertir el canje:", e);
    }
  }

  async function ejecutarCanje(orderId: string): Promise<number | null> {
    if (puntosACanjear <= 0 || !selectedTicket?.customer_id) return 0;

    const { data, error } = await supabase.rpc("canjear_puntos", {
      p_customer_id: selectedTicket.customer_id,
      p_puntos: puntosACanjear,
      p_order_id: orderId,
      p_created_by: cashierName || "cajera",
    });

    if (error) {
      console.log(error);
      alert("No se pudo canjear los puntos: " + (error.message || "error desconocido"));
      return null;
    }

    const r = Array.isArray(data) ? data[0] : data;
    return Number(r?.pesos_descuento || 0);
  }

  /** Lo que suma en el ticket el producto de un regalo (0 si el carnicero no lo agregó) */
  function subtotalDeRegalo(producto: string): number {
    const buscado = producto.trim().toLowerCase();
    return (selectedTicket?.order_items || [])
      .filter((it) => String(it.product || "").trim().toLowerCase() === buscado)
      .reduce((acc, it) => acc + itemSubtotal(it), 0);
  }

  /** Lo que suman en el ticket los productos que no se pueden pagar con puntos (carne para barbacoa, envío) */
  function subtotalSinPuntos(): number {
    return allSelectedTickets().reduce((acc, t) => acc + (t.order_items || [])
      .filter((it) => sinPuntos.has(String(it.product || "").trim().toLowerCase()))
      .reduce((a, it) => a + itemSubtotal(it), 0), 0);
  }

  /** Pesos del ticket que sí se pueden pagar con puntos: lo que falta por pagar, menos carne para barbacoa y envío */
  function pesosPagablesConPuntos(): number {
    const sub = combinedTotal();
    return Math.max(0, sub - combinedMayoreoDiscount() - calcDiscount(sub) - subtotalSinPuntos());
  }

  /** Lo más que se puede descontar con puntos en este ticket: sin pasarse de lo que tiene ni de lo que se puede pagar con puntos. */
  function maxPuntosParaDescontar(): number {
    if (!puntosInfo || puntosInfo.valorPunto <= 0) return 0;
    const restante = pesosPagablesConPuntos();
    return Math.max(0, Math.min(Math.floor(puntosInfo.saldo), Math.floor(restante / puntosInfo.valorPunto)));
  }

  /** Pesos de descuento por los puntos que la cajera eligió canjear */
  function descuentoPorPuntos(): number {
    if (!puntosInfo || puntosACanjear <= 0) return 0;
    const sub = combinedTotal();
    const mayoreo = combinedMayoreoDiscount();
    const manual = calcDiscount(sub);
    const restante = Math.max(0, sub - mayoreo - manual);
    // Nunca dejar el ticket en negativo
    let tope = Math.min(restante, pesosPagablesConPuntos(), moneyRound(puntosACanjear * puntosInfo.valorPunto));
    // Los puntos pagan el regalo, no el resto del ticket: nunca descuentan más de lo que vale ese producto
    const regalo = REGALOS_PUNTOS.find((r) => r.id === regaloElegido);
    if (regalo) tope = Math.min(tope, moneyRound(subtotalDeRegalo(regalo.producto)));
    return tope;
  }

  function combinedFinalTotal(): number {
    const sub = combinedTotal();
    const mayoreo = combinedMayoreoDiscount();
    const manual = calcDiscount(sub);
    return moneyRound(Math.max(0, sub - mayoreo - manual - descuentoPorPuntos()));
  }

  /**
   * Búsqueda directa en Supabase cuando no hay match local.
   * Acepta UUID completo, folio TK-xxx, o short ID.
   * Retorna true si encontró y abrió el ticket.
   */
  async function searchTicketDirect(rawInput: string): Promise<boolean> {
    const { full, short: shortCode } = extractTicketId(rawInput);

    // 1) Si tenemos UUID completo, buscar directo por ID
    if (full) {
      const { data, error } = await supabase
        .from("orders")
        .select(
          "id, customer_id, customer_name, status, source, delivery_address, notes, created_at, payment_status, payment_method, paid_at, canceled_at, attendant_name, discount_amount, discount_percent, order_items(*)"
        )
        .eq("id", full)
        .single();

      if (!error && data) {
        seleccionarTicket(data as Ticket);
        return true;
      }
    }

    // 2) Si tenemos short code, buscar tickets cuyo ID empiece con ese código
    if (shortCode && shortCode.length >= 4) {
      const { data, error } = await supabase
        .from("orders")
        .select(
          "id, customer_id, customer_name, status, source, delivery_address, notes, created_at, payment_status, payment_method, paid_at, canceled_at, attendant_name, discount_amount, discount_percent, order_items(*)"
        )
        .ilike("id", `${shortCode}%`)
        .order("created_at", { ascending: false })
        .limit(5);

      if (!error && data && data.length === 1) {
        seleccionarTicket(data[0] as Ticket);
        return true;
      }

      if (!error && data && data.length > 1) {
        // Múltiples resultados — no abrir automáticamente
        alert(`Se encontraron ${data.length} tickets con ese folio. Intenta con el ID completo.`);
        return false;
      }
    }

    return false;
  }

  /**
   * El repartidor ya entregó el efectivo en caja. A partir de este momento
   * ese dinero cuenta como efectivo del día (entra al corte de HOY, que es
   * cuando físicamente llegó al cajón), y el pedido sale de la lista.
   */
  async function marcarDineroEntregado(pend: PendienteRepartidor) {
    const debeEntregar = pend.amount + (pend.delivery_change_out || 0);
    const detalle = pend.delivery_change_out > 0
      ? ` (ticket $${money(pend.amount)} + cambio que se llevó $${money(pend.delivery_change_out)})`
      : "";
    if (!confirm(`¿${pend.delivery_person} ya entregó los $${money(debeEntregar)} de ${pend.customer_name}?${detalle}`)) return;
    setEntregandoId(pend.id);
    const ahora = new Date();
    const fechaLocal = (d: Date) => d.toLocaleDateString("es-MX", { timeZone: "America/Mexico_City" });
    const mismoDia = fechaLocal(new Date(pend.created_at)) === fechaLocal(ahora);
    // El cobro solo "se convierte" en efectivo si el dinero llega a la MISMA caja que lo
    // cobró y esa caja no ha hecho corte desde entonces. Si lo recibe la otra caja, o ya
    // hubo corte, entra como ingreso aparte en ESTA caja para que cada cajón cuadre.
    const cajaAqui = getCaja();
    const mismaCaja = Number(pend.caja || 1) === cajaAqui;
    let huboCorte = false;
    if (mismoDia && mismaCaja) {
      const { data: cortes, error: errCorte } = await supabase
        .from("cash_closures").select("id").eq("caja", cajaAqui)
        // Solo cuenta un corte DE HOY: un cierre de un día anterior registrado después no es corte del turno
        .eq("closure_date", new Date().toLocaleDateString("en-CA", { timeZone: "America/Mexico_City" }))
        .gt("created_at", pend.created_at).limit(1);
      if (errCorte) { setEntregandoId(null); alert("No se pudo verificar el corte. Intenta de nuevo."); return; }
      huboCorte = (cortes || []).length > 0;
    }
    let error: { message: string } | null = null;
    if (mismoDia && mismaCaja && !huboCorte) {
      // Mismo día: el cobro pasa a efectivo normal y entra al corte de hoy.
      const res = await supabase
        .from("cash_movements")
        .update({
          payment_method: "efectivo",
          payment_method_original: "repartidor",
          delivery_cash_received_at: ahora.toISOString(),
        })
        .eq("id", pend.id);
      error = res.error;
    } else {
      // Se llevó el dinero de un día anterior (salió al cierre). El corte de ese
      // día ya quedó con la venta "pendiente con repartidor"; el efectivo entra
      // HOY como un ingreso aparte (ticket + cambio) para que cuadre el cajón de hoy.
      const res1 = await supabase
        .from("cash_movements")
        .update({ delivery_cash_received_at: ahora.toISOString() })
        .eq("id", pend.id);
      error = res1.error;
      if (!error) {
        const res2 = await supabase.from("cash_movements").insert([{
          type: "entrega_repartidor",
          source: "cobranza",
          amount: moneyRound(debeEntregar),
          payment_method: "efectivo",
          reference_id: pend.reference_id,
          cashier_name: cashierName || null,
          delivery_person: pend.delivery_person,
          delivery_cash_received_at: ahora.toISOString(),
          caja: cajaAqui,
        }]);
        error = res2.error;
      }
    }
    setEntregandoId(null);
    if (error) { alert("No se pudo registrar la entrega: " + error.message); return; }
    logAudit({
      action: "cobro_efectivo",
      amount: pend.amount,
      entity_type: "cash_movement",
      entity_id: pend.id,
      user_label: cashierName || undefined,
      details: { descripcion: `Repartidor ${pend.delivery_person} entregó $${money(debeEntregar)} de ${pend.customer_name}${detalle}` },
    });
    setPendientesRepartidor((prev) => prev.filter((x) => x.id !== pend.id));
  }

  /** Reimprime el ticket (ya con descuento y método repartidor) de un pendiente. */
  async function reimprimirTicketRepartidor(pend: PendienteRepartidor) {
    const { data: o, error } = await supabase
      .from("orders")
      .select("id, customer_name, discount_amount, order_items(product, kilos, price, quantity, sale_type, is_fixed_price_piece, prepared_kilos)")
      .eq("id", pend.reference_id)
      .maybeSingle();
    if (error || !o) { alert("No se encontró el ticket"); return; }
    const items = (o.order_items || []) as any[];
    const subtotal = items.reduce((a, it) => a + itemSubtotal(it), 0);
    const disc = Number(o.discount_amount || 0);
    smartPrintTicket({
      folio: ticketFolio(o.id),
      customerName: o.customer_name,
      cashier: cashierName || null,
      items: items.map((it) => ({
        product: it.product, kilos: it.kilos, price: it.price, quantity: it.quantity,
        sale_type: it.sale_type, is_fixed_price_piece: it.is_fixed_price_piece, prepared_kilos: it.prepared_kilos,
      })),
      subtotal,
      discount: disc > 0 ? disc : undefined,
      total: moneyRound(Math.max(0, subtotal - disc)),
      qrData: o.id,
      type: "cobro",
      paymentMethod: "efectivo",
    });
  }

  /**
   * extra.cashReceived: con cuánto pagó el cliente (solo efectivo) → se guarda el cambio.
   * extra.deliveryPerson: quién se lleva el efectivo (solo método "repartidor").
   */
  async function markTicketPaid(
    method: Exclude<PaymentMethod, "credito">,
    extra: { cashReceived?: number; deliveryPerson?: string; changeOut?: number } = {}
  ) {
    await conCandadoDeCobro(() => markTicketPaidInner(method, extra));
  }

  async function markTicketPaidInner(
    method: Exclude<PaymentMethod, "credito">,
    extra: { cashReceived?: number; deliveryPerson?: string; changeOut?: number } = {}
  ) {
    if (!selectedTicket) return;
    if (method === "repartidor" && !extra.deliveryPerson) {
      alert("Elige qué repartidor se lleva el pedido.");
      return;
    }

    if (bloquearSiFaltaPeso()) return;
    if (await bloquearSiTicketCerrado()) return;

    const allTickets = allSelectedTickets();
    setSaving(true);
    const subtotal = combinedTotal();
    const mayoreoDesc = combinedMayoreoDiscount();
    const descuento = calcDiscount(subtotal);
    const finalTotal = Math.max(0, subtotal - mayoreoDesc - descuento - descuentoPorPuntos());

    // El canje va PRIMERO: si falla, no se cobra nada
    const canjePesos = await ejecutarCanje(selectedTicket.id);
    if (canjePesos === null) { setSaving(false); return; }

    const paidAt = new Date().toISOString();
    const isMulti = allTickets.length > 1;
    const groupNote = isMulti ? `Cobro agrupado (${allTickets.length} tickets)` : "";

    // Marcar cada ticket como pagado
    for (const ticket of allTickets) {
      const orderUpdate: any = {
        payment_status: "pagado",
        payment_method: method,
        paid_at: paidAt,
        cashier_name: cashierName || null,
      };

      // Los puntos canjeados se registran en el ticket principal
      if (puntosACanjear > 0 && ticket.id === selectedTicket.id) {
        orderUpdate.loyalty_points_redeemed = puntosACanjear;
      }

      // Distribuir descuento manual proporcionalmente entre tickets del lote
      if (descuento > 0) {
        const tTotalForDisc = ticketTotal(ticket);
        const propForDisc = subtotal > 0 ? tTotalForDisc / subtotal : 1 / allTickets.length;
        const ticketManualDiscount = moneyRound(propForDisc * descuento);
        if (ticketManualDiscount > 0) {
          const existingDiscount = Number(ticket.discount_amount || 0);
          orderUpdate.discount_amount = moneyRound(existingDiscount + ticketManualDiscount);
        }
      }

      // Descuento solo en nota del ticket principal
      if (puntosACanjear > 0 && ticket.id === selectedTicket.id) {
        const canjeNote = `Canje ${puntosACanjear} pts = -$${Math.ceil(descuentoPorPuntos())}`;
        const partes = [ticket.notes || "", canjeNote, groupNote].filter(Boolean);
        orderUpdate.notes = partes.join(" | ");
      } else if (descuento > 0 && ticket.id === selectedTicket.id) {
        const discountNote = discountMode === "percent"
          ? `Descuento ${discountValue}% = -$${Math.ceil(descuento)}`
          : `Descuento -$${Math.ceil(descuento)}`;
        const existing = ticket.notes || "";
        const parts = [existing, discountNote, groupNote].filter(Boolean);
        orderUpdate.notes = parts.join(" | ");
      } else if (groupNote) {
        const existing = ticket.notes || "";
        orderUpdate.notes = existing ? `${existing} | ${groupNote}` : groupNote;
      }

      // UPDATE condicional: solo si el ticket sigue abierto en la BD.
      // Si otra pantalla lo cobró un instante antes, no se escribe nada.
      const { data: updRows, error } = await supabase
        .from("orders")
        .update(orderUpdate)
        .eq("id", ticket.id)
        .or("payment_status.eq.pendiente,payment_status.is.null")
        .select("id");
      if (error || !updRows || updRows.length === 0) {
        if (error) console.log(error);
        alert(
          error
            ? `No se pudo registrar el pago del ticket ${ticket.id.slice(0, 6)}`
            : `El ticket ${ticket.id.slice(0, 6)} ya fue cobrado, cancelado o mandado a crédito desde otra pantalla. No se cobró de nuevo.`
        );
        // El canje ya restó puntos: devolverlos para que el cliente no
        // se quede sin puntos y sin descuento.
        await revertirCanje(selectedTicket.id);
        setSaving(false);
        loadData();
        return;
      }
    }

    // Un movimiento de caja por cada ticket (trazabilidad individual)
    const ticketMovements = allTickets.map((ticket, idx) => {
      const tTotal = ticketTotal(ticket);
      const proportion = subtotal > 0 ? tTotal / subtotal : 1 / allTickets.length;
      const ticketAmount = moneyRound(proportion * finalTotal);
      const mov: Record<string, unknown> = {
        type: "venta",
        source: "cobranza",
        amount: ticketAmount,
        rounding_amount: idx === 0 ? roundingDiff(finalTotal) : 0,
        payment_method: method,
        reference_id: ticket.id,
        cashier_name: cashierName || null,
        caja: getCaja(),
      };
      // Con qué pagó y cuánto cambio se dio: queda en el historial de caja
      // por si después hay duda. Se registra en el primer ticket del cobro.
      if (method === "efectivo" && idx === 0 && extra.cashReceived && extra.cashReceived > 0) {
        mov.cash_received = moneyRound(extra.cashReceived);
        // El cliente paga el total REDONDEADO (el que ve en pantalla); el cambio
        // se calcula contra ese mismo número. Antes se restaba el total con
        // centavos y quedaba registrado $1 de más en casi todos los cobros.
        mov.change_given = Math.max(0, moneyRound(extra.cashReceived) - moneyRound(finalTotal));
      }
      // Repartidor: el efectivo todavía no está en caja. Queda a nombre de quien
      // se lo llevó hasta que lo entregue (delivery_cash_received_at).
      if (method === "repartidor") {
        mov.delivery_person = extra.deliveryPerson;
        mov.delivery_cash_received_at = null;
        // Cambio que la cajera le dio de caja para el cliente: sale del cajón
        // y el repartidor debe regresar ticket + cambio. Va en el primer ticket.
        mov.delivery_change_out = idx === 0 && extra.changeOut && extra.changeOut > 0 ? moneyRound(extra.changeOut) : 0;
      }
      return mov;
    });
    // Ajustar último para que la suma sea exacta (evitar diferencias de centavos)
    if (ticketMovements.length > 1) {
      const sumOthers = ticketMovements.slice(0, -1).reduce((s, m) => s + Number(m.amount || 0), 0);
      ticketMovements[ticketMovements.length - 1].amount = moneyRound(finalTotal - sumOthers);
    }

    const { error: cashError } = await supabase
      .from("cash_movements")
      .insert(ticketMovements);

    if (cashError) {
      console.log(cashError);
      alert("Se marcó como pagado, pero falló el movimiento de caja");
      setSaving(false);
      return;
    }

    // Descontar inventario de complementos (productos por pieza) para todos los tickets
    for (const ticket of allTickets) {
      if (ticket.order_items) {
        for (const item of ticket.order_items) {
          if (item.sale_type === "pieza" ? item.quantity : (item.kilos && item.kilos > 0)) {
            const { data: prod } = await supabase
              .from("products")
              .select("id, name, stock, category, fixed_piece_price, inventory_link_product_id")
              .eq("name", item.product)
              .single();
            if (prod && (prod.category === "Complementos" || (prod.fixed_piece_price !== null && prod.fixed_piece_price > 0))) {
              // Si el producto tiene inventario VINCULADO a otro, descontar del producto maestro
              let invTargetId = prod.id;
              let invTargetName = prod.name;
              let invPrevStock = prod.stock || 0;
              if (prod.inventory_link_product_id) {
                const { data: master } = await supabase
                  .from("products")
                  .select("id, name, stock")
                  .eq("id", prod.inventory_link_product_id)
                  .single();
                if (master) {
                  invTargetId = master.id;
                  invTargetName = master.name;
                  invPrevStock = master.stock || 0;
                }
              }
              const qty = Number(item.quantity ?? item.kilos ?? 0);
              const newStock = invPrevStock - qty;
              await supabase.from("products").update({ stock: newStock }).eq("id", invTargetId);
              await supabase.from("inventory_movements").insert({
                item_type: "complemento",
                item_id: invTargetId,
                movement_type: "salida",
                quantity: qty,
                previous_stock: invPrevStock,
                new_stock: newStock,
                notes: prod.id === invTargetId
                  ? `Venta ticket ${ticket.id.slice(0, 6)}`
                  : `Venta ticket ${ticket.id.slice(0, 6)} (vendido como ${prod.name})`,
                created_by: cashierName || "cajera",
              });
            }
          }
        }
      }
    }

    // ─── Puntos de lealtad ───
    // NO acumula puntos si: hay descuento manual, es cliente mayoreo, o tiene descuento por perfil
    const clienteConDescuento = await (async () => {
      if (!selectedTicket.customer_id) return false;
      const { data: cust } = await supabase
        .from("customers")
        .select("customer_type, discount_percent")
        .eq("id", selectedTicket.customer_id)
        .maybeSingle();
      if (!cust) return false;
      return cust.customer_type === "mayoreo" || Number(cust.discount_percent || 0) > 0;
    })();

    // Clientes de mayoreo o con descuento también juntan puntos, pero a la mitad: 1 punto por cada $200
    const pesosPorPunto = descuento > 0 || clienteConDescuento ? 200 : 100;
    if (puntosACanjear <= 0 && selectedTicket.customer_id && selectedTicket.customer_name !== "MOSTRADOR") {
      // Excluir del calculo los productos marcados como "no dan puntos"
      const baseParaPuntos = await (async () => {
        const nombres = (selectedTicket.order_items || []).map((it) => it.product).filter(Boolean);
        if (nombres.length === 0) return finalTotal;
        const { data: prods } = await supabase
          .from("products")
          .select("name, is_excluded_from_points")
          .in("name", nombres as string[]);
        const excluidos = new Set(
          (prods || []).filter((p) => p.is_excluded_from_points).map((p) => p.name)
        );
        if (excluidos.size === 0) return finalTotal;
        const montoExcluido = (selectedTicket.order_items || []).reduce((acc, it) => {
          if (!excluidos.has(it.product)) return acc;
          return acc + itemSubtotal(it);
        }, 0);
        return Math.max(0, finalTotal - montoExcluido);
      })();

      const pointsEarned = Math.floor(baseParaPuntos / pesosPorPunto) * puntosPorBloque({ conDescuento: pesosPorPunto === 200, aDomicilio: method === "repartidor" || esEntregaADomicilio(selectedTicket.delivery_address), conSaldo: method === "saldo", puntosConSaldo: PUNTOS_POR_100_CON_SALDO });
      if (pointsEarned > 0) {
        const { data: acct } = await supabase
          .from("loyalty_accounts")
          .select("id, points_balance, total_points_earned")
          .eq("customer_id", selectedTicket.customer_id)
          .maybeSingle();
        if (acct) {
          await supabase.from("loyalty_accounts").update({
            points_balance: (acct.points_balance || 0) + pointsEarned,
            total_points_earned: (acct.total_points_earned || 0) + pointsEarned,
          }).eq("id", acct.id);
        } else {
          await supabase.from("loyalty_accounts").insert({
            customer_id: selectedTicket.customer_id,
            points_balance: pointsEarned,
            total_points_earned: pointsEarned,
            total_points_redeemed: 0,
          });
        }
        await supabase.from("loyalty_transactions").insert({
          customer_id: selectedTicket.customer_id,
          order_id: selectedTicket.id,
          movement_type: "earn",
          points: pointsEarned,
          notes: `Compra $${moneyRound(finalTotal)} → ${pointsEarned} pts`,
        });
      }
    }

    // Notificar al display del cliente que el pago fue confirmado
    sendCfd("caja", {
      type: "pago_confirmado",
      total: moneyRound(finalTotal),
      customerName: selectedTicket.customer_name || undefined,
      method,
    });

    // Mostrar ticket imprimible
    {
      const rec = method === "efectivo" ? moneyRound(Number(extra.cashReceived || 0)) : 0;
      setPagoInfo(rec > 0 ? { recibido: rec, cambio: Math.max(0, rec - moneyRound(finalTotal)) } : null);
    }
    setShowPrintTicket(true);
    setSaving(false);
  }

  async function markTicketPaidMixed() {
    await conCandadoDeCobro(markTicketPaidMixedInner);
  }

  async function markTicketPaidMixedInner() {
    if (!selectedTicket) return;
    if (bloquearSiFaltaPeso()) return;
    if (await bloquearSiTicketCerrado()) return;

    const mEf = Number(mixedEfectivo || 0);
    const mTa = Number(mixedTarjeta || 0);
    const mTr = Number(mixedTransferencia || 0);
    const mSa = Number(mixedSaldo || 0);
    const mixedSum = mEf + mTa + mTr + mSa;
    const finalTotal = combinedFinalTotal();

    // Validar ANTES de tocar los puntos: si los montos no cuadran la cajera
    // corrige y vuelve a picar, y no queremos restar el saldo dos veces.
    if (Math.abs(mixedSum - finalTotal) > 1) {
      alert(`La suma de los métodos ($${mixedSum.toLocaleString("es-MX")}) no coincide con el total ($${Math.ceil(finalTotal).toLocaleString("es-MX")})`);
      return;
    }

    setSaving(true);

    const canjeMixto = await ejecutarCanje(selectedTicket.id);
    if (canjeMixto === null) { setSaving(false); return; }
    const allTickets = allSelectedTickets();
    const subtotal = combinedTotal();
    const descuento = calcDiscount(subtotal);
    const paidAt = new Date().toISOString();
    const isMulti = allTickets.length > 1;
    const groupNote = isMulti ? `Cobro agrupado (${allTickets.length} tickets)` : "";

    // Construir detalle del pago mixto
    const parts: string[] = [];
    if (mEf > 0) parts.push(`Efectivo $${Math.ceil(mEf)}`);
    if (mTa > 0) parts.push(`Tarjeta $${Math.ceil(mTa)}`);
    if (mTr > 0) parts.push(`Transfer. $${Math.ceil(mTr)}`);
    if (mSa > 0) parts.push(`Saldo a favor $${moneyRound(mSa)}`);
    const mixedDetail = `Pago mixto: ${parts.join(" + ")}`;

    // Marcar tickets como pagados
    for (const ticket of allTickets) {
      const orderUpdate: any = {
        payment_status: "pagado",
        payment_method: "mixto",
        paid_at: paidAt,
        cashier_name: cashierName || null,
      };

      if (puntosACanjear > 0 && ticket.id === selectedTicket.id) {
        orderUpdate.loyalty_points_redeemed = puntosACanjear;
      }

      // Distribuir descuento manual proporcionalmente entre tickets del lote
      if (descuento > 0) {
        const tTotalForDisc = ticketTotal(ticket);
        const propForDisc = subtotal > 0 ? tTotalForDisc / subtotal : 1 / allTickets.length;
        const ticketManualDiscount = moneyRound(propForDisc * descuento);
        if (ticketManualDiscount > 0) {
          const existingDiscount = Number(ticket.discount_amount || 0);
          orderUpdate.discount_amount = moneyRound(existingDiscount + ticketManualDiscount);
        }
      }

      if (ticket.id === selectedTicket.id) {
        const canjeNota = puntosACanjear > 0
          ? `Canje ${puntosACanjear} pts = -$${Math.ceil(descuentoPorPuntos())}`
          : "";
        const noteParts = [ticket.notes || "", canjeNota, descuento > 0 ? (discountMode === "percent" ? `Descuento ${discountValue}% = -$${Math.ceil(descuento)}` : `Descuento -$${Math.ceil(descuento)}`) : "", mixedDetail, groupNote].filter(Boolean);
        orderUpdate.notes = noteParts.join(" | ");
      } else if (groupNote || mixedDetail) {
        const existing = ticket.notes || "";
        orderUpdate.notes = [existing, mixedDetail, groupNote].filter(Boolean).join(" | ");
      }

      const { data: updRows, error } = await supabase
        .from("orders")
        .update(orderUpdate)
        .eq("id", ticket.id)
        .or("payment_status.eq.pendiente,payment_status.is.null")
        .select("id");
      if (error || !updRows || updRows.length === 0) {
        alert(
          error
            ? `No se pudo registrar el pago del ticket ${ticket.id.slice(0, 6)}`
            : `El ticket ${ticket.id.slice(0, 6)} ya fue cobrado, cancelado o mandado a crédito desde otra pantalla. No se cobró de nuevo.`
        );
        // El canje ya restó puntos: devolverlos para que el cliente no
        // se quede sin puntos y sin descuento.
        await revertirCanje(selectedTicket.id);
        setSaving(false);
        loadData();
        return;
      }
    }

    // Un cash_movement por cada ticket × método (trazabilidad individual)
    const movements: any[] = [];
    for (const ticket of allTickets) {
      const tTotal = ticketTotal(ticket);
      const proportion = subtotal > 0 ? tTotal / subtotal : 1 / allTickets.length;
      const tEf = moneyRound(proportion * mEf);
      const tTa = moneyRound(proportion * mTa);
      const tTr = moneyRound(proportion * mTr);
      // El saldo va completo al ticket principal: es el que autorizó el cliente
      if (mSa > 0 && ticket.id === selectedTicket.id) movements.push({ type: "venta", source: "cobranza", amount: moneyRound(mSa), rounding_amount: 0, payment_method: "saldo", reference_id: ticket.id, cashier_name: cashierName || null, caja: getCaja() });
      if (tEf > 0) movements.push({ type: "venta", source: "cobranza", amount: tEf, rounding_amount: 0, payment_method: "efectivo", reference_id: ticket.id, cashier_name: cashierName || null, caja: getCaja() });
      if (tTa > 0) movements.push({ type: "venta", source: "cobranza", amount: tTa, rounding_amount: 0, payment_method: "tarjeta", reference_id: ticket.id, cashier_name: cashierName || null, caja: getCaja() });
      if (tTr > 0) movements.push({ type: "venta", source: "cobranza", amount: tTr, rounding_amount: 0, payment_method: "transferencia", reference_id: ticket.id, cashier_name: cashierName || null, caja: getCaja() });
    }
    // Aplicar redondeo al primer movimiento
    if (movements.length > 0) movements[0].rounding_amount = roundingDiff(finalTotal);

    const { error: cashError } = await supabase.from("cash_movements").insert(movements);
    if (cashError) {
      alert("Se marcó como pagado, pero falló el movimiento de caja");
      setSaving(false);
      return;
    }

    // Descontar inventario de complementos
    for (const ticket of allTickets) {
      if (ticket.order_items) {
        for (const item of ticket.order_items) {
          if (item.sale_type === "pieza" ? item.quantity : (item.kilos && item.kilos > 0)) {
            const { data: prod } = await supabase.from("products").select("id, name, stock, category, fixed_piece_price, inventory_link_product_id").eq("name", item.product).single();
            if (prod && (prod.category === "Complementos" || (prod.fixed_piece_price !== null && prod.fixed_piece_price > 0))) {
              let invTargetId = prod.id;
              let invPrevStock = prod.stock || 0;
              if (prod.inventory_link_product_id) {
                const { data: master } = await supabase.from("products").select("id, stock").eq("id", prod.inventory_link_product_id).single();
                if (master) {
                  invTargetId = master.id;
                  invPrevStock = master.stock || 0;
                }
              }
              const qty = Number(item.quantity ?? item.kilos ?? 0);
              const newStock = invPrevStock - qty;
              await supabase.from("products").update({ stock: newStock }).eq("id", invTargetId);
              await supabase.from("inventory_movements").insert({ item_type: "complemento", item_id: invTargetId, movement_type: "salida", quantity: qty, previous_stock: invPrevStock, new_stock: newStock, notes: prod.id === invTargetId ? `Venta ticket ${ticket.id.slice(0, 6)}` : `Venta ticket ${ticket.id.slice(0, 6)} (vendido como ${prod.name})`, created_by: cashierName || "cajera" });
            }
          }
        }
      }
    }

    // ─── Puntos de lealtad ───
    // NO acumula puntos si: hay descuento manual, es cliente mayoreo, o tiene descuento por perfil
    const clienteConDescuento = await (async () => {
      if (!selectedTicket.customer_id) return false;
      const { data: cust } = await supabase
        .from("customers")
        .select("customer_type, discount_percent")
        .eq("id", selectedTicket.customer_id)
        .maybeSingle();
      if (!cust) return false;
      return cust.customer_type === "mayoreo" || Number(cust.discount_percent || 0) > 0;
    })();

    // Clientes de mayoreo o con descuento también juntan puntos, pero a la mitad: 1 punto por cada $200
    const pesosPorPunto = descuento > 0 || clienteConDescuento ? 200 : 100;
    if (puntosACanjear <= 0 && selectedTicket.customer_id && selectedTicket.customer_name !== "MOSTRADOR") {
      // Excluir del calculo los productos marcados como "no dan puntos"
      const baseParaPuntos = await (async () => {
        const nombres = (selectedTicket.order_items || []).map((it) => it.product).filter(Boolean);
        if (nombres.length === 0) return finalTotal;
        const { data: prods } = await supabase
          .from("products")
          .select("name, is_excluded_from_points")
          .in("name", nombres as string[]);
        const excluidos = new Set(
          (prods || []).filter((p) => p.is_excluded_from_points).map((p) => p.name)
        );
        if (excluidos.size === 0) return finalTotal;
        const montoExcluido = (selectedTicket.order_items || []).reduce((acc, it) => {
          if (!excluidos.has(it.product)) return acc;
          return acc + itemSubtotal(it);
        }, 0);
        return Math.max(0, finalTotal - montoExcluido);
      })();

      const pointsEarned = Math.floor(baseParaPuntos / pesosPorPunto) * puntosPorBloque({ conDescuento: pesosPorPunto === 200, aDomicilio: esEntregaADomicilio(selectedTicket.delivery_address), conSaldo: false });
      if (pointsEarned > 0) {
        const { data: acct } = await supabase
          .from("loyalty_accounts")
          .select("id, points_balance, total_points_earned")
          .eq("customer_id", selectedTicket.customer_id)
          .maybeSingle();
        if (acct) {
          await supabase.from("loyalty_accounts").update({
            points_balance: (acct.points_balance || 0) + pointsEarned,
            total_points_earned: (acct.total_points_earned || 0) + pointsEarned,
          }).eq("id", acct.id);
        } else {
          await supabase.from("loyalty_accounts").insert({
            customer_id: selectedTicket.customer_id,
            points_balance: pointsEarned,
            total_points_earned: pointsEarned,
            total_points_redeemed: 0,
          });
        }
        await supabase.from("loyalty_transactions").insert({
          customer_id: selectedTicket.customer_id,
          order_id: selectedTicket.id,
          movement_type: "earn",
          points: pointsEarned,
          notes: `Compra $${moneyRound(finalTotal)} → ${pointsEarned} pts`,
        });
      }
    }

    sendCfd("caja", { type: "pago_confirmado", total: moneyRound(finalTotal), customerName: selectedTicket.customer_name || undefined, method: "mixto" });

    setShowMixedPay(false);
    setPagoInfo(null);
    setShowPrintTicket(true);
    setSaving(false);
  }

  function closePrintAndReset() {
    setShowPrintTicket(false);
    setPagoInfo(null);
    setSelectedTicket(null);
    setExtraTickets([]);
    setDiscountMode("none");
    setDiscountValue("");
    setShowMixedPay(false);
    setMixedEfectivo("");
    setMixedTarjeta("");
    setMixedTransferencia(""); setMixedSaldo("");
    loadData();
  }

  async function cancelTicket() {
    if (!selectedTicket) return;
    if (!cancelCode.trim()) {
      setCancelError("Ingresa tu código de cajera");
      return;
    }

    if (!cancelReasonText.trim()) {
      setCancelError("Escribe el motivo de cancelación");
      return;
    }

    setSaving(true);
    setCancelError("");

    // El nombre de quien cancela sale de la lista de empleados, no de la
    // sesión abierta en la tablet: así nadie cancela a nombre de otra.
    const emp = await verificarCodigoEmpleado(cancelCode.trim(), ["cajera"]);

    if (!emp) {
      setCancelError("Código de cajera incorrecto");
      setSaving(false);
      return;
    }

    // Releer el estado real desde la BD: nadie puede cancelar un ticket ya entregado
    const { data: fresh, error: freshError } = await supabase
      .from("orders")
      .select("status, payment_status")
      .eq("id", selectedTicket.id)
      .maybeSingle();

    if (freshError || !fresh) {
      setCancelError("No pudimos verificar el estado del ticket. Intenta de nuevo.");
      setSaving(false);
      return;
    }

    if (fresh.status === "entregado") {
      setCancelError(
        "Este ticket YA FUE ENTREGADO al cliente y no se puede cancelar. Si hay un error, avisa al administrador."
      );
      setSaving(false);
      return;
    }

    if (fresh.payment_status === "cancelado") {
      setCancelError("Este ticket ya estaba cancelado.");
      setSaving(false);
      return;
    }

    // Un ticket ya cobrado se cancela en la caja que lo cobró: de ese cajón sale el dinero.
    {
      const { data: movsTicket } = await supabase
        .from("cash_movements").select("caja").eq("reference_id", selectedTicket.id).eq("is_cancelled", false);
      const otra = (movsTicket || []).find((m: { caja: number | null }) => Number(m.caja || 1) !== getCaja());
      if (otra) {
        setCancelError(`Este ticket se cobró en la Caja ${Number(otra.caja || 1)}. Cancélalo desde esa caja: de ese cajón debe salir el dinero.`);
        setSaving(false);
        return;
      }
    }

    const cancellerName = emp.name;

    const { error } = await supabase
      .from("orders")
      .update({
        status: "cancelado",
        payment_status: "cancelado",
        canceled_at: new Date().toISOString(),
        // Un ticket cancelado antes de cobrarse no genera movimiento de caja,
        // asi que el motivo tiene que quedar guardado aqui o se pierde.
        cancel_reason: cancelReasonText.trim(),
        cancelled_by: cancellerName,
      })
      .eq("id", selectedTicket.id);

    if (error) {
      console.log(error);
      alert("No se pudo cancelar");
      setSaving(false);
      return;
    }

    // Also update the associated cash_movement if it exists
    await supabase
      .from("cash_movements")
      .update({
        is_cancelled: true,
        cancel_reason: cancelReasonText.trim(),
        cancelled_by: cancellerName,
        cancelled_at: new Date().toISOString(),
      })
      .eq("reference_id", selectedTicket.id);

    // Devolver al inventario lo que se habia descontado (si es que se descontó)
    if (fresh.payment_status === "pagado" || fresh.status === "terminado") {
      try {
        const { data: itemsDevueltos } = await supabase
          .from("order_items")
          .select("product, sale_type, quantity, kilos, is_fixed_price_piece")
          .eq("order_id", selectedTicket.id);

        if (itemsDevueltos && itemsDevueltos.length > 0) {
          await reponerInventarioDeVenta(supabase, itemsDevueltos, {
            referencia: `ticket ${selectedTicket.id.slice(0, 6)}`,
            createdBy: cancellerName,
          });
        }
      } catch (e) {
        console.log("Error devolviendo inventario al cancelar:", e);
      }
    }

    alert("Ticket cancelado. Motivo: " + cancelReasonText.trim());
    setShowCancelModal(false);
    setCancelReasonText("");
    setSelectedTicket(null);
    await loadData();
    setSaving(false);
  }

  // ── Edición de ticket ──────────────────────────────────────
  function startEditMode() {
    if (!selectedTicket?.order_items) return;
    setEditedItems(selectedTicket.order_items.map((item) => ({ ...item })));
    setEditProductSearch("");
    setEditMode(true);
  }

  function cancelEditMode() {
    setEditMode(false);
    setEditedItems([]);
  }

  function updateEditedItem(index: number, field: "kilos" | "price" | "quantity", value: string) {
    setEditedItems((prev) => {
      const copy = [...prev];
      const item = { ...copy[index] };
      if (field === "quantity") {
        // Producto por pieza — actualizar quantity
        item.quantity = Math.max(1, Math.round(Number(value) || 1));
      } else if (field === "kilos") {
        item.kilos = Number(value) || 0;
        item.prepared_kilos = Number(value) || 0;
      } else {
        item[field] = Number(value) || 0;
      }
      copy[index] = item;
      return copy;
    });
  }

  function removeEditedItem(index: number) {
    setEditedItems((prev) => prev.filter((_, i) => i !== index));
  }

  function updateEditedItemProduct(index: number, value: string) {
    setEditedItems((prev) => {
      const copy = [...prev];
      copy[index] = { ...copy[index], product: value };
      return copy;
    });
  }

  function addFreeEditLine() {
    setEditedItems((prev) => [...prev, { product: "", kilos: 1, price: 0, sale_type: "kg" as const }]);
  }

  function addCatalogProductToEdit(p: CatalogProduct) {
    const isPieza = !!p.fixed_piece_price;
    setEditedItems((prev) => [...prev, {
      product: p.name,
      kilos: isPieza ? 0 : 1,
      price: isPieza ? (p.fixed_piece_price || 0) : p.price,
      sale_type: (isPieza ? "pieza" : "kg") as "kg" | "pieza",
      quantity: isPieza ? 1 : null,
      is_fixed_price_piece: isPieza,
    }]);
    setEditProductSearch("");
  }

  function editedTotal() {
    return editedItems.reduce((sum, item) => sum + itemLineTotal(item), 0);
  }

  async function saveTicketEdits() {
    if (!selectedTicket) return;
    if (editedItems.length === 0) {
      alert("No puedes dejar el ticket sin productos. Mejor cancélalo.");
      return;
    }

    setSavingEdit(true);

    try {
      const originalItems = selectedTicket.order_items || [];

      // 1. Borrar items actuales de este order
      await supabase.from("order_items").delete().eq("order_id", selectedTicket.id);

      // 2. Insertar items editados
      const itemsFinales: OrderItem[] = editedItems.map((item) => ({ ...item, precio_manual: esPrecioManual(item) }));
      const newItems = itemsFinales.map((item) => ({
        order_id: selectedTicket.id,
        product: item.product,
        kilos: item.kilos,
        price: item.price,
        precio_manual: Boolean(item.precio_manual),
        prepared_kilos: item.prepared_kilos || null,
        sale_type: item.sale_type || null,
        quantity: item.quantity ?? null,
        is_fixed_price_piece: item.is_fixed_price_piece ?? null,
      }));

      const { error: insertError } = await supabase.from("order_items").insert(newItems);

      if (insertError) {
        alert("Error guardando items: " + insertError.message);
        setSavingEdit(false);
        return;
      }

      // 3. Marcar orden como editada + guardar snapshot original
      await supabase
        .from("orders")
        .update({
          edited_at: new Date().toISOString(),
          edited_by: cashierName || "cajera",
          original_items: originalItems,
        })
        .eq("id", selectedTicket.id);

      // 3b. Si el ticket trae descuento de mayoreo, se recalcula solo sobre los renglones a precio de lista:
      // lo que lleva precio manual (o no admite descuento) se queda tal cual.
      const pctMayoreo = Number(selectedTicket.discount_percent || 0);
      let descuentoNuevo = Number(selectedTicket.discount_amount || 0);
      if (pctMayoreo > 0) {
        descuentoNuevo = moneyRound(descuentoPorcentual([{ ...selectedTicket, order_items: itemsFinales }], pctMayoreo));
        await supabase.from("orders").update({ discount_amount: descuentoNuevo }).eq("id", selectedTicket.id);
      }

      // 4. Registrar en audit_log
      logAudit({
        action: "orden_editada",
        user_role: "cajera",
        user_label: cashierName || "cajera",
        entity_type: "order",
        entity_id: selectedTicket.id,
        amount: editedTotal(),
        details: {
          original_items: originalItems.map((i) => ({
            product: i.product,
            kilos: i.kilos,
            price: i.price,
            prepared_kilos: i.prepared_kilos,
          })),
          edited_items: editedItems.map((i) => ({
            product: i.product,
            kilos: i.kilos,
            price: i.price,
            prepared_kilos: i.prepared_kilos,
          })),
          original_total: ticketTotal(selectedTicket),
          new_total: editedTotal(),
          difference: editedTotal() - ticketTotal(selectedTicket),
        },
      });

      // 5. Actualizar estado local
      const updatedTicket: Ticket = {
        ...selectedTicket,
        order_items: itemsFinales,
        discount_amount: descuentoNuevo,
      };
      setSelectedTicket(updatedTicket);
      setEditMode(false);
      setEditedItems([]);
      await loadData();

      const manuales = itemsFinales.filter((i) => i.precio_manual).map((i) => i.product);
      alert(manuales.length > 0
        ? `Ticket actualizado.\n\nCon precio manual (sin descuento): ${Array.from(new Set(manuales)).join(", ")}.`
        : "Ticket actualizado correctamente");
    } catch (err) {
      alert("Error al guardar: " + String(err));
    } finally {
      setSavingEdit(false);
    }
  }

  async function changeTicketCustomer(customerId: string | null, customerNameVal: string) {
    if (!selectedTicket) return;
    const { error } = await supabase
      .from("orders")
      .update({ customer_id: customerId, customer_name: customerNameVal })
      .eq("id", selectedTicket.id);
    if (error) { alert("Error al cambiar cliente: " + error.message); return; }
    setSelectedTicket({ ...selectedTicket, customer_id: customerId, customer_name: customerNameVal });
    setTickets((prev) => prev.map((t) => t.id === selectedTicket.id ? { ...t, customer_id: customerId, customer_name: customerNameVal } : t));
    setChangingCustomer(false);
    setCustomerSearch("");
  }

  async function sendTicketToCredit() {
    await conCandadoDeCobro(sendTicketToCreditInner);
  }

  async function sendTicketToCreditInner() {
    if (!selectedTicket) return;
    if (bloquearSiFaltaPeso()) return;
    if (await bloquearSiTicketCerrado()) return;

    // El canje solo aplica cuando el cliente paga. Si se manda a crédito,
    // la nota se genera SIN ese descuento; mejor avisar que cobrarle de más.
    if (puntosACanjear > 0) {
      alert(
        "No se puede mandar a crédito con un canje de puntos aplicado.\n\n" +
        "Los puntos se canjean al momento de pagar. Quita el canje y vuelve a intentar, " +
        "o cóbralo de contado."
      );
      return;
    }

    if (!selectedTicket.customer_id) {
      alert("Este ticket no tiene cliente ligado");
      return;
    }

    const customer = customers.find((c) => c.id === selectedTicket.customer_id);

    if (!customer) {
      alert("No encontramos el cliente del ticket");
      return;
    }

    if (!customer.credit_enabled) {
      alert("Ese cliente no tiene crédito activo");
      return;
    }

    setSaving(true);

    // 1) RESERVAR los tickets con un UPDATE condicional (solo si siguen
    //    pendientes). Es la compuerta atómica: si otra pantalla ya los
    //    cobró o ya los mandó a crédito, aquí no se escribe nada y no se
    //    crea ninguna nota duplicada.
    const idsAReservar = allSelectedTickets().map((t) => t.id);
    const { data: reservados, error: reservaError } = await supabase
      .from("orders")
      .update({
        payment_status: "credito_autorizado",
        payment_method: "credito",
        paid_at: new Date().toISOString(),
      })
      .in("id", idsAReservar)
      .or("payment_status.eq.pendiente,payment_status.is.null")
      .select("id");

    if (reservaError || !reservados || reservados.length !== idsAReservar.length) {
      if (reservaError) console.log(reservaError);
      // Si solo se reservó una parte (grupo de tickets), regresar esos a pendiente
      if (reservados && reservados.length > 0 && reservados.length !== idsAReservar.length) {
        await supabase
          .from("orders")
          .update({ payment_status: "pendiente", payment_method: null, paid_at: null })
          .in("id", reservados.map((r) => r.id));
      }
      alert(
        reservaError
          ? "No se pudo mandar a crédito. Intenta de nuevo."
          : "Alguno de los tickets ya fue cobrado, cancelado o mandado a crédito desde otra pantalla. No se generó nota."
      );
      setSaving(false);
      setSelectedTicket(null);
      setExtraTickets([]);
      loadData();
      return;
    }

    const noteDate = todayDateString();
    const dueDate = addDaysToDate(
      noteDate,
      Number(customer.credit_days || 0) > 0 ? Number(customer.credit_days) : 7
    );
    const subtotal = combinedTotal();
    const mayoreoDesc = combinedMayoreoDiscount();
    const descuento = calcDiscount(subtotal);
    const finalTotal = Math.max(0, subtotal - mayoreoDesc - descuento);

    // Guardar info de descuento en notes del ticket
    if (descuento > 0) {
      const discountNote = discountMode === "percent"
        ? `Descuento ${discountValue}% = -$${Math.ceil(descuento)}`
        : `Descuento -$${Math.ceil(descuento)}`;
      const existing = selectedTicket.notes || "";
      const newNotes = existing ? `${existing} | ${discountNote}` : discountNote;
      await supabase.from("orders").update({ notes: newNotes }).eq("id", selectedTicket.id);
    }

    const { data: noteData, error: noteError } = await supabase
      .from("cxc_notes")
      .insert([
        {
          customer_id: customer.id,
          customer_name: customer.name,
          note_number: `TK-${selectedTicket.id}`,
          source_id: selectedTicket.id,
          note_date: noteDate,
          due_date: dueDate,
          source_type: "ticket",
          subtotal: moneyRound(subtotal),
          // Incluye el descuento de mayoreo: así subtotal − descuento = total
          discount_amount: moneyRound(descuento + mayoreoDesc),
          total_amount: moneyRound(finalTotal),
          balance_due: moneyRound(finalTotal),
          status: "abierta",
          notes: selectedTicket.notes || null,
        },
      ])
      .select("*")
      .single();

    if (noteError || !noteData) {
      console.log(noteError);
      // Devolver los tickets a pendiente: no quedó nota, no deben quedar en crédito
      await supabase
        .from("orders")
        .update({ payment_status: "pendiente", payment_method: null, paid_at: null })
        .in("id", idsAReservar);
      alert("No se pudo generar la nota de crédito. El ticket sigue pendiente.");
      setSaving(false);
      return;
    }

    const allTickets = allSelectedTickets();
    const noteItems = allTickets.flatMap((t) =>
      (t.order_items || []).map((item) => {
        const isPieza = Boolean(item.is_fixed_price_piece);
        const unitPrice = isPieza
          ? Number(item.fixed_piece_price || item.price || 0)
          : Number(item.price || 0);
        // La cantidad se deduce del importe canonico para que la nota de CxC
        // diga exactamente lo mismo que cobro la caja.
        const importe = itemSubtotal(item);
        const qty = unitPrice > 0 ? importe / unitPrice : 0;
        return {
          cxc_note_id: noteData.id,
          product: item.product,
          quantity: isPieza ? qty : Number(qty.toFixed(3)),
          unit: isPieza ? "pieza" : "kg",
          price: Number(unitPrice.toFixed(2)),
          line_total: Number((qty * unitPrice).toFixed(2)),
        };
      })
    );

    if (noteItems.length > 0) {
      const { error: noteItemsError } = await supabase
        .from("cxc_note_items")
        .insert(noteItems);

      if (noteItemsError) {
        console.log(noteItemsError);
        alert("La nota se creó, pero fallaron los renglones");
        setSaving(false);
        return;
      }
    }

    // (Los tickets ya quedaron en credito_autorizado desde la reserva de arriba.)
    const allTicketIds = allTickets.map((t) => t.id);

    // Imprimir 2 tickets con pagaré integrado
    // Descuento total (mayoreo/cliente + manual) repartido solo entre los
    // productos que SÍ admiten descuento, para imprimir en la nota a cuánto
    // le salió cada kilo / pieza.
    const descTotalNota = moneyRound(descuento + mayoreoDesc);
    const baseDescontable = discountableSubtotal(allTickets);
    const fraccionDesc = descTotalNota > 0 && baseDescontable > 0 ? Math.min(1, descTotalNota / baseDescontable) : 0;
    const allPrintItems = allTickets.flatMap((t) =>
      (t.order_items || []).map((item) => ({
        product: esRegalo(item, t.notes) ? `${item.product} (REGALO)` : item.product,
        kilos: item.kilos,
        price: item.price,
        quantity: item.quantity,
        sale_type: item.sale_type,
        is_fixed_price_piece: item.is_fixed_price_piece,
        fixed_piece_price: item.fixed_piece_price,
        prepared_kilos: item.prepared_kilos,
        discountedPrice:
          fraccionDesc > 0 && !isProductExcludedFromDiscount(item.product)
            ? Number((Number(item.price || 0) * (1 - fraccionDesc)).toFixed(2))
            : null,
      }))
    );
    const creditTicket: TicketData = {
      folio: ticketFolio(selectedTicket.id) + (extraTickets.length > 0 ? ` +${extraTickets.length}` : ""),
      customerName: customer.name,
      attendant: null,
      cashier: null,
      items: allPrintItems,
      subtotal: subtotal,
      discount: descTotalNota,
      total: moneyRound(finalTotal),
      paymentMethod: "credito",
      qrData: selectedTicket.id,
      type: "cobro",
      dueDate: dueDate,
      creditDays: Number(customer.credit_days || 7),
    };
    // ─── Descontar inventario de complementos/piezas (igual que en cobro normal) ───
    // Respeta inventory_link_product_id para inventario unificado (cabezas, etc.)
    for (const ticket of allTickets) {
      if (ticket.order_items) {
        for (const item of ticket.order_items) {
          if (item.sale_type === "pieza" ? item.quantity : (item.kilos && item.kilos > 0)) {
            const { data: prod } = await supabase
              .from("products")
              .select("id, name, stock, category, fixed_piece_price, inventory_link_product_id")
              .eq("name", item.product)
              .single();
            if (prod && (prod.category === "Complementos" || (prod.fixed_piece_price !== null && prod.fixed_piece_price > 0))) {
              let invTargetId = prod.id;
              let invPrevStock = prod.stock || 0;
              if (prod.inventory_link_product_id) {
                const { data: master } = await supabase
                  .from("products")
                  .select("id, stock")
                  .eq("id", prod.inventory_link_product_id)
                  .single();
                if (master) {
                  invTargetId = master.id;
                  invPrevStock = master.stock || 0;
                }
              }
              const qty = Number(item.quantity ?? item.kilos ?? 0);
              const newStock = invPrevStock - qty;
              await supabase.from("products").update({ stock: newStock }).eq("id", invTargetId);
              await supabase.from("inventory_movements").insert({
                item_type: "complemento",
                item_id: invTargetId,
                movement_type: "salida",
                quantity: qty,
                previous_stock: invPrevStock,
                new_stock: newStock,
                notes: prod.id === invTargetId
                  ? `Venta a credito ticket ${ticket.id.slice(0, 6)}`
                  : `Venta a credito ticket ${ticket.id.slice(0, 6)} (vendido como ${prod.name})`,
                created_by: "credito",
              });
            }
          }
        }
      }
    }

    // Mostrar modal de impresión de crédito con pagaré
    setCreditPrintTicket(creditTicket);
    setShowCreditPrint(true);

    await loadData();
    setSaving(false);
  }

  function addManualLine() {
    setManualLines((prev) => [
      ...prev,
      { id: makeLineId(), product: "", kilos: "1", price: "0" },
    ]);
  }

  function updateManualLine(
    id: string,
    field: "product" | "kilos" | "price",
    value: string
  ) {
    setManualLines((prev) =>
      prev.map((line) => (line.id === id ? { ...line, [field]: value } : line))
    );
  }

  function removeManualLine(id: string) {
    setManualLines((prev) => prev.filter((line) => line.id !== id));
  }

  function clearManualSale() {
  setCustomerMode("general");
  setSelectedCustomerId("");
  setManualCustomerSearch("");
  setCustomerName("");
  setManualNotes("");
  setManualDiscount("");
  setManualDiscountMode("none");
  setManualDiscountValue("");
  setProductSearchManual("");
  setManualLines([]);
}
async function createNewCustomer() {
  if (!newCustomerName.trim()) {
    alert("El nombre es obligatorio");
    return;
  }

  const { data, error } = await supabase
    .from("customers")
    .insert([
      {
        name: newCustomerName.trim(),
        phone: newCustomerPhone.trim() || null,
      },
    ])
    .select()
    .single();

  if (error || !data) {
    console.log(error);
    alert("No se pudo crear el cliente");
    return;
  }

  setCustomers((prev) => [...prev, data as Customer]);
  setSelectedCustomerId(data.id);
  setCustomerMode("existente");
  setShowNewCustomer(false);
  setNewCustomerName("");
  setNewCustomerPhone("");

  alert("Cliente creado correctamente");
}
async function saveManualCredit() {
  if (manualLines.length === 0) {
    alert("Agrega al menos un renglón");
    return;
  }

  if (customerMode !== "existente" || !selectedCustomerId) {
    alert("Para mandar a crédito debes seleccionar un cliente existente");
    return;
  }

  const selected = customers.find((c) => c.id === selectedCustomerId);

  if (!selected) {
    alert("No encontramos el cliente seleccionado");
    return;
  }

  if (!selected.credit_enabled) {
    alert("Ese cliente no tiene crédito activo");
    return;
  }

  const validLines = manualLines.every((line) => {
    return (
      line.product.trim() &&
      Number(line.kilos || 0) > 0 &&
      Number(line.price || 0) >= 0
    );
  });

  if (!validLines) {
    alert("Revisa producto, kilos y precio en todos los renglones");
    return;
  }

  setSaving(true);

  const cleanCustomerName = selected.name;
  const customerId = selected.id;

  const { data: orderData, error: orderError } = await supabase
    .from("orders")
    .insert([
      {
        customer_id: customerId,
        customer_name: cleanCustomerName,
        status: "terminado",
        source: "caja_manual",
        notes: manualNotes.trim() || null,
        payment_status: "credito_autorizado",
        payment_method: "credito",
        paid_at: new Date().toISOString(),
        cashier_name: cashierName || null,
      },
    ])
    .select()
    .single();

  if (orderError || !orderData) {
    console.log(orderError);
    alert("No se pudo guardar la venta a crédito");
    setSaving(false);
    return;
  }

  const itemsPayload = manualLines.map((line) => ({
    order_id: orderData.id,
    ...manualLineToItem(line),
  }));

  const { error: itemsError } = await supabase
    .from("order_items")
    .insert(itemsPayload);

  if (itemsError) {
    console.log(itemsError);
    alert("La venta se guardó, pero fallaron los renglones");
    setSaving(false);
    return;
  }

  const noteDate = todayDateString();
  const dueDate = addDaysToDate(
    noteDate,
    Number(selected.credit_days || 0) > 0 ? Number(selected.credit_days) : 7
  );

  const { data: noteData, error: noteError } = await supabase
    .from("cxc_notes")
    .insert([
      {
        customer_id: customerId,
        customer_name: cleanCustomerName,
        note_number: `VM-${orderData.id}`,
        source_id: orderData.id,
        note_date: noteDate,
        due_date: dueDate,
        source_type: "venta_manual",
        subtotal: moneyRound(manualSubtotal),
        discount_amount: moneyRound(manualDiscountAmount),
        total_amount: moneyRound(manualTotal),
        balance_due: moneyRound(manualTotal),
        status: "abierta",
        notes: manualNotes.trim() || null,
      },
    ])
    .select("*")
    .single();

  if (noteError || !noteData) {
    console.log(noteError);
    alert("La venta se guardó, pero no se pudo crear la nota de crédito");
    setSaving(false);
    return;
  }

  const noteItems = manualLines.map((line) => ({
    cxc_note_id: noteData.id,
    product: line.product.trim(),
    quantity: Number(Number(line.kilos || 0).toFixed(3)),
    unit: line.isPieza ? "pieza" : "kg",
    price: Number(Number(line.price || 0).toFixed(2)),
    line_total: Number(
      (Number(line.kilos || 0) * Number(line.price || 0)).toFixed(2)
    ),
  }));

  const { error: noteItemsError } = await supabase
    .from("cxc_note_items")
    .insert(noteItems);

  if (noteItemsError) {
    console.log(noteItemsError);
    alert("La nota se creó, pero fallaron los renglones de CxC");
    setSaving(false);
    return;
  }

  // Descontar inventario de complementos/piezas vendidas a credito
  try {
    await descontarInventarioDeVenta(
      supabase,
      itemsPayload.map((it) => ({
        product: it.product,
        kilos: it.kilos,
        quantity: it.quantity,
        sale_type: it.sale_type,
        is_fixed_price_piece: it.is_fixed_price_piece,
      })),
      {
        referencia: `venta manual credito ${orderData.id.slice(0, 6)}`,
        createdBy: cashierName || "credito",
      }
    );
  } catch (e) {
    console.log("Error descontando inventario (venta manual credito):", e);
  }

  // Imprimir 2 tickets con pagaré integrado
  const creditTicket: TicketData = {
    folio: ticketFolio(orderData.id),
    customerName: cleanCustomerName,
    attendant: null,
    cashier: cashierName || null,
    items: manualLines.map((ln) => {
      const it = manualLineToItem(ln);
      return {
        product: it.product,
        kilos: it.kilos ?? 0,
        price: it.price,
        quantity: it.quantity,
        sale_type: it.sale_type,
        is_fixed_price_piece: it.is_fixed_price_piece,
        prepared_kilos: null,
      };
    }),
    subtotal: manualSubtotal,
    discount: manualDiscountAmount,
    total: manualTotal,
    paymentMethod: "credito",
    qrData: orderData.id,
    type: "cobro",
    dueDate: dueDate,
    creditDays: Number(selected.credit_days || 7),
  };
  // Mostrar modal de impresión de crédito con pagaré
  setCreditPrintTicket(creditTicket);
  setShowCreditPrint(true);

  clearManualSale();
  await loadData();
  setSaving(false);
}
async function saveManualSale(method: Exclude<PaymentMethod, "credito">, idFijo?: string) {
  if (manualLines.length === 0) {
    alert("Agrega al menos un renglón");
    return;
  }

  const validLines = manualLines.every((line) => {
    return (
      line.product.trim() &&
      Number(line.kilos || 0) > 0 &&
      Number(line.price || 0) >= 0
    );
  });

  if (!validLines) {
    alert("Revisa producto, kilos y precio en todos los renglones");
    return;
  }

  setSaving(true);

  let cleanCustomerName = "PUBLICO GENERAL";
let customerId: string | null = null;

if (customerMode === "existente" && selectedCustomerId) {
  const selected = customers.find(c => c.id === selectedCustomerId);

  if (selected) {
    cleanCustomerName = selected.name;
    customerId = selected.id;
  }
}

  const { data: orderData, error: orderError } = await supabase
    .from("orders")
    .insert([
      {
        ...(idFijo ? { id: idFijo } : {}),
  customer_id: customerId,
  customer_name: cleanCustomerName,
        status: "terminado",
        source: "caja_manual",
        notes: manualNotes.trim() || null,
        payment_status: "pagado",
        payment_method: method,
        paid_at: new Date().toISOString(),
        cashier_name: cashierName || null,
        discount_amount: manualDiscountAmount > 0 ? moneyRound(manualDiscountAmount) : null,
      },
    ])
    .select()
    .single();

  if (orderError || !orderData) {
    console.log(orderError);
    alert("No se pudo guardar la venta manual");
    setSaving(false);
    return;
  }

  const itemsPayload = manualLines.map((line) => ({
    order_id: orderData.id,
    ...manualLineToItem(line),
  }));

  const { error: itemsError } = await supabase
    .from("order_items")
    .insert(itemsPayload);

  if (itemsError) {
    console.log(itemsError);
    alert("La venta se guardó, pero fallaron los renglones");
    setSaving(false);
    return;
  }

  // Descontar inventario de complementos/piezas vendidas manualmente
  try {
    await descontarInventarioDeVenta(
      supabase,
      itemsPayload.map((it) => ({
        product: it.product,
        kilos: it.kilos,
        quantity: it.quantity,
        sale_type: it.sale_type,
        is_fixed_price_piece: it.is_fixed_price_piece,
      })),
      { referencia: `venta manual ${orderData.id.slice(0, 6)}`, createdBy: cashierName || "cajera" }
    );
  } catch (e) {
    console.log("Error descontando inventario (venta manual):", e);
  }

  const { error: cashError } = await supabase
  .from("cash_movements")
  .insert([
    {
      type: "venta",
      source: "cobranza",
      amount: moneyRound(manualTotal),
      rounding_amount: roundingDiff(manualTotal),
      payment_method: method,
      reference_id: orderData.id,
      cashier_name: cashierName || null,
      caja: getCaja(),
    },
  ]);

if (cashError) {
  console.log(cashError);
  alert("La venta se guardó, pero falló el movimiento de caja");
  setSaving(false);
  return;
}
  // Auto-imprimir ticket de venta manual
  try {
    const manualItems = manualLines.map((line) => {
      const it = manualLineToItem(line);
      return {
        product: it.product,
        kilos: it.kilos ?? 0,
        price: it.price,
        quantity: it.quantity,
        sale_type: it.sale_type,
        is_fixed_price_piece: it.is_fixed_price_piece,
      };
    });
    const printSubtotal = manualLines.reduce((a, l) => a + Number(l.kilos || 0) * Number(l.price || 0), 0);
    const printDiscount = manualDiscountAmount;
    const ticketForPrint: TicketData = {
      folio: orderData.id,
      customerName: cleanCustomerName,
      items: manualItems,
      subtotal: printSubtotal,
      discount: printDiscount,
      total: moneyRound(Math.max(0, printSubtotal - printDiscount)),
      qrData: orderData.id,
      type: "cobro",
      paymentMethod: method,
    };
    // La Caja 2 no tiene impresora ni cajón: su ticket se manda por WhatsApp desde el historial.
    if (getCaja() !== 2) {
      saldoPuntosDe(customerId, cleanCustomerName).then((p) => smartPrintTicket({ ...ticketForPrint, puntos: p }));
      openCashDrawer().catch(() => {});
    }
  } catch (printErr) {
    console.log("Error al imprimir ticket manual:", printErr);
  }

  {
    const totalVenta = moneyRound(Math.max(0, manualLines.reduce((a, l) => a + Number(l.kilos || 0) * Number(l.price || 0), 0) - manualDiscountAmount));
    setVentaManualLista({
      id: orderData.id,
      customerId: customerId || null,
      nombre: cleanCustomerName,
      total: totalVenta,
      recibido: method === "efectivo" ? moneyRound(Number(manualCashReceived || 0)) : 0,
      metodo: method,
    });
  }

  clearManualSale();
  await loadData();
  setSaving(false);
}

  // Cargar últimos 25 tickets cobrados para reimpresión rápida
  async function loadRecentTickets() {
    if (historialRecentsLoaded && historialResults.length > 0 && !historialSearch.trim()) return;
    setHistorialLoading(true);
    setHistorialTicket(null);
    try {
      const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      const { data } = await supabase
        .from("orders")
        .select("id, customer_id, customer_name, status, source, delivery_address, notes, created_at, payment_status, payment_method, paid_at, canceled_at, attendant_name, discount_amount, discount_percent, order_items(*)")
        .in("payment_status", ["pagado", "credito_autorizado", "credito"])
        .gte("created_at", since)
        .order("paid_at", { ascending: false })
        .limit(25);
      setHistorialResults((data as Ticket[]) || []);
      setHistorialRecentsLoaded(true);
    } catch (err) {
      console.log("Error loading recent tickets:", err);
    } finally {
      setHistorialLoading(false);
    }
  }

  // Buscar tickets pagados para reimpresión
  async function searchHistorial() {
    const q = historialSearch.trim();
    if (!q) {
      setHistorialRecentsLoaded(false);
      loadRecentTickets();
      return;
    }
    setHistorialLoading(true);
    setHistorialTicket(null);

    const { full, short: shortCode } = extractTicketId(q);

    // Buscar por ID exacto
    if (full) {
      const { data } = await supabase
        .from("orders")
        .select("id, customer_id, customer_name, status, source, delivery_address, notes, created_at, payment_status, payment_method, paid_at, canceled_at, attendant_name, discount_amount, discount_percent, order_items(*)")
        .eq("id", full)
        .single();
      if (data) {
        setHistorialResults([data as Ticket]);
        setHistorialLoading(false);
        return;
      }
    }

    // Buscar por folio parcial o nombre
    const { data } = await supabase
      .from("orders")
      .select("id, customer_id, customer_name, status, source, delivery_address, notes, created_at, payment_status, payment_method, paid_at, canceled_at, attendant_name, discount_amount, discount_percent, order_items(*)")
      .or(`id.ilike.${shortCode || q}%,customer_name.ilike.%${q}%`)
      .in("payment_status", ["pagado", "credito_autorizado", "credito", "cancelado"])
      .order("created_at", { ascending: false })
      .limit(10);

    setHistorialResults((data as Ticket[]) || []);
    setHistorialLoading(false);
  }

  function selectHistorialTicket(ticket: Ticket) {
    setHistorialTicket(ticket);
  }

  const manualSubtotal = useMemo(() => {
    return manualLines.reduce((acc, line) => {
      return acc + Number(line.kilos || 0) * Number(line.price || 0);
    }, 0);
  }, [manualLines]);

  // Regla de Sergio (17 dic 2026): sin cliente elegido no hay descuento en la venta manual
  const manualConCliente = customerMode === "existente" && Boolean(selectedCustomerId);
  const manualDiscountAmount = useMemo(() => {
    if (!manualConCliente) return 0;
    if (manualDiscountMode === "none" || !manualDiscountValue) return 0;
    const val = Number(manualDiscountValue || 0);
    if (val <= 0) return 0;
    // Respeta el tope de cada producto (ej. filete 10%)
    const conTope = (pct: number) => manualLines.reduce((acc, line) => {
      const p = catalogProducts.find((cp) => cp.name.toLowerCase() === String(line.product || "").toLowerCase());
      const tope = p?.max_discount_percent === null || p?.max_discount_percent === undefined ? null : Number(p.max_discount_percent);
      return acc + Number(line.kilos || 0) * Number(line.price || 0) * (pctConTope(pct, tope) / 100);
    }, 0);
    if (manualDiscountMode === "percent") return Math.min(manualSubtotal, conTope(val));
    return Math.min(conTope(100), val);
  }, [manualSubtotal, manualDiscountMode, manualDiscountValue, manualConCliente, manualLines, catalogProducts]);

  const manualTotal = useMemo(() => {
    return Math.max(0, manualSubtotal - manualDiscountAmount);
  }, [manualSubtotal, manualDiscountAmount]);

  if (loading) {
    return (
      <div style={loadingPageStyle}>
        <div style={loadingCardStyle}>Cargando cobranza...</div>
      </div>
    );
  }

  // Pantalla de verificación de cajera
  if (!cashierVerified) {
    return (
      <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: `linear-gradient(180deg, #fbf8f3 0%, #f7f1e8 100%)`, fontFamily: "Arial, sans-serif" }}>
        <div style={{ background: "rgba(255,255,255,0.92)", borderRadius: 22, padding: 32, maxWidth: 380, width: "90%", boxShadow: "0 10px 30px rgba(91,25,15,0.08)", border: `1px solid rgba(92,27,17,0.10)`, textAlign: "center" }}>
          <img src="/logo.png" alt="Sergios" style={{ width: 80, marginBottom: 16 }} />
          <h2 style={{ margin: "0 0 6px", color: COLORS.text }}>Identificación de cajera</h2>
          <p style={{ margin: "0 0 20px", color: COLORS.muted, fontSize: 14 }}>Ingresa tu código para acceder a cobranza</p>
          <input
            value={cashierCode}
            onChange={(e) => { setCashierCode(e.target.value); setCashierError(""); }}
            onKeyDown={(e) => e.key === "Enter" && verifyCashier()}
            type="password"
            placeholder="Tu código"
            autoFocus
            style={{ width: "100%", padding: "18px 16px", borderRadius: 16, border: `1px solid rgba(92,27,17,0.10)`, outline: "none", fontSize: 22, textAlign: "center", letterSpacing: 8, marginBottom: 12, background: "rgba(255,255,255,0.85)", color: COLORS.text, minHeight: 60 }}
          />
          {cashierError && <p style={{ color: COLORS.danger, fontSize: 14, margin: "0 0 10px", fontWeight: 700 }}>{cashierError}</p>}
          <button onClick={verifyCashier} style={{ width: "100%", padding: "18px", borderRadius: 16, border: "none", background: `linear-gradient(180deg, ${COLORS.primary} 0%, ${COLORS.primaryDark} 100%)`, color: "white", fontWeight: 800, fontSize: 18, cursor: "pointer", minHeight: 60 }}>
            Entrar
          </button>
          <Link href="/" style={{ display: "block", marginTop: 16, color: COLORS.muted, fontSize: 13, textDecoration: "none" }}>Volver al inicio</Link>
        </div>
      </div>
    );
  }

  return (
    <div style={pageStyle}>
      <PrinterButton />
      <div style={glowTopLeft} />
      <div style={glowTopRight} />

      <div style={shellStyle}>
        <div style={topBarStyle}>
          <div>
            <h1 style={{ margin: 0, color: COLORS.text }}>Cobranza <SelectorCaja /></h1>
            <p style={{ margin: "6px 0 0 0", color: COLORS.muted }}>
              Cajera: <strong>{cashierName}</strong>
            </p>
          </div>

          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
            {/* Modo fullscreen POS */}
            <button
              onClick={toggleFullscreen}
              style={{
                ...secondaryButtonStyle,
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                cursor: "pointer",
              }}
            >
              {isFullscreen ? "⬜ Salir" : "🖥️ POS"}
            </button>
            <Link href="/" style={secondaryButtonStyle}>Inicio</Link>
            <Link href="/pedidos" style={secondaryButtonStyle}>Pedidos</Link>
            <BolsaRegalo quien={cashierName} estiloBoton={{ ...secondaryButtonStyle, fontWeight: 800, cursor: "pointer" }} />
            <Link href="/rutas" style={{ ...secondaryButtonStyle, fontWeight: 800 }}>🚚 Próximas rutas</Link>
            <Link href="/rutas/orden" style={{ ...secondaryButtonStyle, fontWeight: 800 }}>🔀 Modificar orden de ruta</Link>
            <Link href="/cxc" style={secondaryButtonStyle}>CxC</Link>
            <Link href="/admin/dashboard" style={secondaryButtonStyle}>Dashboard</Link>
            <Link href="/admin/caja" style={secondaryButtonStyle}>Caja</Link>
          </div>
        </div>

        <div style={tabsCardStyle}>
          <button
            onClick={() => setTab("ticket")}
            style={{
              ...tabButtonStyle,
              background: tab === "ticket" ? COLORS.primary : "white",
              color: tab === "ticket" ? "white" : COLORS.text,
            }}
          >
            Ticket existente
          </button>

          <button
            onClick={() => setTab("manual")}
            style={{
              ...tabButtonStyle,
              background: tab === "manual" ? COLORS.primary : "white",
              color: tab === "manual" ? "white" : COLORS.text,
            }}
          >
            Venta manual
          </button>

          <button
            onClick={() => { setTab("historial"); loadRecentTickets(); }}
            style={{
              ...tabButtonStyle,
              background: tab === "historial" ? COLORS.primary : "white",
              color: tab === "historial" ? "white" : COLORS.text,
            }}
          >
            🧾 Reimprimir
          </button>
          <button
            onClick={() => setShowRecargaSaldo(true)}
            style={{ ...tabButtonStyle, background: "white", color: COLORS.text }}
          >
            💰 Recargar saldo
          </button>
          <button
            onClick={() => setShowAdelanto(true)}
            style={{ ...tabButtonStyle, background: "white", color: COLORS.text }}
          >
            💵 Adelanto de pedido
          </button>
        </div>

        {tab === "ticket" ? (
          <div style={mainGridStyle}>
            <div style={leftColumnStyle}>
              <div style={panelStyle}>
                <div style={panelHeaderStyle}>
                  <div>
                    <h2 style={panelTitleStyle}>Buscar ticket</h2>
                    <p style={panelSubtitleStyle}>
                      Ya conectado a órdenes reales
                    </p>
                  </div>
                </div>

                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <input
  placeholder="Escanea QR, folio TK-xxx, ID o nombre"
  value={ticketSearch}
  onChange={(e) => {
    const val = e.target.value;
    setTicketSearch(val);

    // Detección de scanner: acumula caracteres rápidos
    // El scanner "escribe" todo en < 100ms, un humano tarda mucho más
    scanBufferRef.current += val.slice(-1);
    if (scanTimerRef.current) clearTimeout(scanTimerRef.current);
    scanTimerRef.current = setTimeout(() => {
      const buffer = scanBufferRef.current;
      scanBufferRef.current = "";
      // Si se acumularon 8+ chars en < 100ms, es scanner
      if (buffer.length >= 8) {
        handleScannerInput(val);
      }
    }, 100);
  }}
  autoFocus
  onKeyDown={async (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      // Limpiar buffer del scanner
      scanBufferRef.current = "";
      if (scanTimerRef.current) clearTimeout(scanTimerRef.current);

      const raw = ticketSearch.trim();
      if (!raw) return;

      const { full, short: shortCode } = extractTicketId(raw);

      // 1) Buscar match local primero (rápido)
      const localMatch = tickets.find((ticket) => {
        const id = String(ticket.id).toLowerCase();
        const short = id.slice(0, 6);
        if (full && id === full) return true;
        if (shortCode && short === shortCode) return true;
        if (id.includes(raw.toLowerCase())) return true;
        return false;
      });

      if (localMatch) {
        openTicket(localMatch.id);
        setTicketSearch("");
        return;
      }

      // 2) Si no hay match local, buscar directo en Supabase
      const found = await searchTicketDirect(raw);
      if (found) {
        setTicketSearch("");
      } else {
        // 3) Si tampoco hay en Supabase, puede ser nombre de cliente
        if (!full && !shortCode) return;
        alert("No se encontró ticket con ese folio o ID");
      }
    }
  }}
  style={{ ...inputStyle, flex: 1 }}
/>
                <button
                  onClick={() => setShowQrScanner(true)}
                  title="Escanear QR con cámara"
                  style={{
                    padding: "14px 18px",
                    borderRadius: 14,
                    border: `1px solid ${COLORS.border}`,
                    background: COLORS.primary,
                    color: "white",
                    fontWeight: 800,
                    fontSize: 22,
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                    minHeight: 52,
                    minWidth: 52,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  📷
                </button>
                </div>
                {pendientesRepartidor.length > 0 && (
                  <div style={{ marginTop: 14 }}>
                    <div style={{ ...miniTitleStyle, color: "#b86a0f" }}>
                      🛵 Efectivo con repartidores · ${money(pendientesRepartidor.reduce((a, x) => a + x.amount + (x.delivery_change_out || 0), 0))}
                    </div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 8 }}>
                      {pendientesRepartidor.map((pend) => (
                        <div key={pend.id} style={{
                          display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10,
                          padding: "12px 14px", borderRadius: 14,
                          background: "rgba(184,106,15,0.10)", border: "1.5px solid rgba(184,106,15,0.35)",
                        }}>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontWeight: 800, color: COLORS.text, fontSize: 15 }}>{pend.customer_name}</div>
                            <div style={{ fontSize: 12.5, color: "#8a5410", fontWeight: 700 }}>
                              Se lo llevó <b>{pend.delivery_person}</b> · {new Date(pend.created_at).toLocaleString("es-MX", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}
                            </div>
                          </div>
                          <div style={{ textAlign: "right", flexShrink: 0 }}>
                            <div style={{ fontWeight: 900, color: "#b86a0f", fontSize: 18 }}>${money(pend.amount + (pend.delivery_change_out || 0))}</div>
                            {pend.delivery_change_out > 0 && (
                              <div style={{ fontSize: 11.5, color: "#8a5410", fontWeight: 700 }}>
                                Ticket ${money(pend.amount)} + cambio ${money(pend.delivery_change_out)}
                              </div>
                            )}
                            <button
                              onClick={() => marcarDineroEntregado(pend)}
                              disabled={entregandoId === pend.id}
                              style={{
                                marginTop: 4, padding: "7px 12px", borderRadius: 10, border: "none",
                                background: COLORS.success, color: "white", fontWeight: 800, fontSize: 12,
                                cursor: entregandoId === pend.id ? "wait" : "pointer",
                                opacity: entregandoId === pend.id ? 0.6 : 1,
                              }}
                            >
                              {entregandoId === pend.id ? "..." : "✅ Dinero entregado"}
                            </button>
                            <button
                              onClick={() => reimprimirTicketRepartidor(pend)}
                              title="Reimprimir ticket con descuento"
                              style={{
                                marginTop: 4, marginLeft: 6, padding: "7px 10px", borderRadius: 10,
                                border: "1.5px solid rgba(184,106,15,0.35)", background: "white",
                                color: "#8a5410", fontWeight: 800, fontSize: 12, cursor: "pointer",
                              }}
                            >
                              🖨️
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div style={{ marginTop: 14 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <div style={miniTitleStyle}>Pendientes recientes</div>
                    <button
                      onClick={() => setHideUnprepared(!hideUnprepared)}
                      style={{
                        background: hideUnprepared ? COLORS.primary : "rgba(166,106,16,0.12)",
                        color: hideUnprepared ? "#fff" : COLORS.warning,
                        border: "none",
                        borderRadius: 999,
                        padding: "6px 14px",
                        fontSize: 12,
                        fontWeight: 700,
                        cursor: "pointer",
                      }}
                    >
                      {hideUnprepared ? "👁 Mostrar no preparados" : "🙈 Ocultar no preparados"}
                    </button>
                  </div>

                  <div style={listWrapStyle}>
                    {filteredTickets.length === 0 ? (
                      <div style={emptyBoxStyle}>No hay tickets pendientes</div>
                    ) : (
                      filteredTickets.map((ticket) => {
                        const isSelected = selectedTicket?.id === ticket.id;
                        const isExtra = extraTickets.some((t) => t.id === ticket.id);
                        const isInGroup = isSelected || isExtra;
                        return (
                        <button
                          key={ticket.id}
                          onClick={() => {
                            if (isInGroup) return;
                            if (selectedTicket && !isSelected) {
                              addTicketToGroup(ticket.id);
                            } else {
                              openTicket(ticket.id);
                            }
                          }}
                          style={{ ...searchResultCardStyle, ...(isInGroup ? { background: "rgba(22,163,74,0.08)", border: `2px solid ${COLORS.success}` } : {}) }}
                        >
                          <div style={{ textAlign: "left", minWidth: 0 }}>
                            <div style={searchTitleStyle}>{ticketFolio(ticket.id)}</div>
                            {ticket.status !== "terminado" && ticket.source !== "mostrador" && (
                              <div style={{ display: "inline-block", padding: "3px 10px", borderRadius: 999, fontSize: 11, fontWeight: 700, background: "rgba(166,106,16,0.15)", color: COLORS.warning, marginTop: 4, marginBottom: 2 }}>
                                Pendiente de preparación
                              </div>
                            )}
                            <div style={searchMetaStyle}>
                              Cliente: {ticket.customer_name || "Mostrador"}
                            </div>
                            <div style={searchMetaStyle}>
                              Total: ${money(ticketTotal(ticket) - Number(ticket.discount_amount || 0))}
                              {Number(ticket.discount_amount || 0) > 0 ? ` (${ticket.discount_percent || 0}% dto)` : ""}
                            </div>
                          </div>

                          <div style={badgeStyle}>
                            {isInGroup ? "✓" : selectedTicket ? "+ Sumar" : "Abrir"}
                          </div>
                        </button>
                        );
                      })
                    )}
                  </div>
                </div>
              </div>
            </div>

            <div style={rightColumnStyle}>
              <div style={panelStyle}>
                <div style={panelHeaderStyle}>
                  <div>
                    <h2 style={panelTitleStyle}>Detalle del ticket</h2>
                    <p style={panelSubtitleStyle}>Cobro real del ticket</p>
                  </div>
                </div>

                {!selectedTicket ? (
                  <div style={emptyBoxStyle}>Selecciona un ticket para verlo aquí</div>
                ) : (
                  <>
                    <div style={ticketHeaderStyle}>
                      <div>
                        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                          <div style={ticketTitleStyle}>{ticketFolio(selectedTicket.id)}</div>
                          <button
                            onClick={() => { setSelectedTicket(null); setExtraTickets([]); setDiscountMode("none"); setDiscountValue(""); }}
                            style={{ background: "none", border: `1px solid ${COLORS.border}`, borderRadius: 8, padding: "4px 12px", cursor: "pointer", fontSize: 12, color: COLORS.muted, fontWeight: 600 }}
                          >
                            ✕ Deseleccionar
                          </button>
                        </div>
                        <div style={ticketMetaStyle}>
                          Cliente: <b>{selectedTicket.customer_name || "Mostrador"}</b>
                          {!editMode && !TICKET_CERRADO.has(selectedTicket.payment_status || "") && (
                            <button
                              onClick={() => { setChangingCustomer(!changingCustomer); setCustomerSearch(""); }}
                              style={{ marginLeft: 8, background: "none", border: `1px solid ${COLORS.border}`, borderRadius: 8, padding: "2px 10px", cursor: "pointer", fontSize: 12, color: COLORS.primary, fontWeight: 600 }}
                            >
                              {changingCustomer ? "✕" : "Cambiar"}
                            </button>
                          )}
                        </div>
                        {selectedTicket.attendant_name && (
                          <div style={{ fontSize: 13, color: COLORS.muted, marginTop: 2 }}>
                            Carnicero: <b style={{ color: COLORS.text }}>{selectedTicket.attendant_name}</b>
                          </div>
                        )}
                        {changingCustomer && (
                          <div style={{ margin: "6px 0 8px", padding: 10, background: COLORS.bgSoft, borderRadius: 12, border: `1px solid ${COLORS.border}` }}>
                            <input
                              type="text"
                              placeholder="Buscar cliente..."
                              value={customerSearch}
                              onChange={(e) => setCustomerSearch(e.target.value)}
                              autoFocus
                              style={{ width: "100%", padding: "8px 12px", borderRadius: 10, border: `1px solid ${COLORS.border}`, fontSize: 14, marginBottom: 6, boxSizing: "border-box" }}
                            />
                            <div style={{ maxHeight: 150, overflowY: "auto" }}>
                              <button
                                onClick={() => changeTicketCustomer(null, "")}
                                style={{ display: "block", width: "100%", textAlign: "left", padding: "7px 10px", border: "none", background: "transparent", cursor: "pointer", fontSize: 13, borderRadius: 8, color: COLORS.muted }}
                              >
                                Mostrador (sin cliente)
                              </button>
                              {customers
                                .filter((c) => coincideEnAlguno([c.name], customerSearch))
                                .slice(0, 15)
                                .map((c) => (
                                  <button
                                    key={c.id}
                                    onClick={() => changeTicketCustomer(c.id, c.name)}
                                    style={{ display: "block", width: "100%", textAlign: "left", padding: "7px 10px", border: "none", background: selectedTicket.customer_id === c.id ? "rgba(123,34,24,0.10)" : "transparent", cursor: "pointer", fontSize: 13, borderRadius: 8, fontWeight: selectedTicket.customer_id === c.id ? 700 : 400 }}
                                  >
                                    {c.name}
                                  </button>
                                ))}
                            </div>
                          </div>
                        )}
                        <div style={ticketMetaStyle}>
                          Estado: <b>{selectedTicket.payment_status || "pendiente"}</b>
                        </div>
                        {selectedTicket.created_at && (
                          <div style={ticketMetaStyle}>
                            Creado: <b>{new Date(selectedTicket.created_at).toLocaleDateString("es-MX", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "America/Mexico_City" })}</b>
                          </div>
                        )}
                        {selectedTicket.status !== "terminado" && selectedTicket.source !== "mostrador" && (
                          <div style={{ display: "inline-block", padding: "5px 14px", borderRadius: 999, fontSize: 13, fontWeight: 700, background: "rgba(166,106,16,0.15)", color: COLORS.warning, marginTop: 6 }}>
                            Pendiente de preparación
                          </div>
                        )}
                      </div>

                      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        <div style={ticketTotalStyle}>
                          ${money(editMode ? editedTotal() : ticketFinalTotal(selectedTicket))}
                        </div>
                        {!editMode && (
                          <button
                            onClick={startEditMode}
                            style={{ background: "none", border: `1px solid ${COLORS.border}`, borderRadius: 10, padding: "6px 14px", cursor: "pointer", fontSize: 14, fontWeight: 600, color: COLORS.primary }}
                            title="Editar ticket"
                          >
                            ✏️ Editar
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Barra de edición activa */}
                    {editMode && (
                      <div style={{ background: "rgba(37,99,235,0.08)", border: `1px solid ${COLORS.primary}`, borderRadius: 12, padding: "10px 16px", marginTop: 10, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <span style={{ fontWeight: 700, color: COLORS.primary, fontSize: 14 }}>Modo edición activo</span>
                        <div style={{ display: "flex", gap: 8 }}>
                          <button onClick={cancelEditMode} style={{ background: "white", border: `1px solid ${COLORS.border}`, borderRadius: 8, padding: "6px 14px", cursor: "pointer", fontSize: 13, fontWeight: 600 }}>
                            Cancelar
                          </button>
                          <button onClick={saveTicketEdits} disabled={savingEdit} style={{ background: COLORS.success, color: "white", border: "none", borderRadius: 8, padding: "6px 14px", cursor: "pointer", fontSize: 13, fontWeight: 700 }}>
                            {savingEdit ? "Guardando..." : "Guardar cambios"}
                          </button>
                        </div>
                      </div>
                    )}

                    <div style={{ marginTop: 12 }}>
                      {editMode ? (
                        /* ── Items en modo edición ── */
                        <>
                        {editedItems.length === 0 ? (
                          <div style={emptyBoxStyle}>Sin productos — agrega al menos uno</div>
                        ) : (
                          editedItems.map((item, index) => (
                            <div key={index} style={{ ...itemRowStyle, flexDirection: "column", gap: 8 }}>
                              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%" }}>
                                {item.product ? (
                                  <div style={itemNameStyle}>{item.product}</div>
                                ) : (
                                  <input
                                    value={item.product}
                                    onChange={(e) => updateEditedItemProduct(index, e.target.value)}
                                    placeholder="Nombre del producto"
                                    style={{ flex: 1, padding: "6px 10px", borderRadius: 8, border: `1px solid ${COLORS.border}`, fontSize: 14, fontWeight: 700 }}
                                  />
                                )}
                                <button
                                  onClick={() => removeEditedItem(index)}
                                  style={{ background: "rgba(220,38,38,0.1)", color: COLORS.danger, border: "none", borderRadius: 8, padding: "4px 10px", cursor: "pointer", fontSize: 13, fontWeight: 700 }}
                                >
                                  Quitar
                                </button>
                              </div>
                              <div style={{ display: "flex", gap: 8, alignItems: "center", width: "100%" }}>
                                <div style={{ flex: 1 }}>
                                  <label style={{ fontSize: 11, color: COLORS.muted, fontWeight: 600 }}>
                                    {item.sale_type === "pieza" || item.is_fixed_price_piece ? "Cantidad (pzas)" : "Kilos"}
                                  </label>
                                  {item.sale_type === "pieza" || item.is_fixed_price_piece ? (
                                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                      <button
                                        onClick={() => updateEditedItem(index, "quantity", String(Math.max(1, (item.quantity || 1) - 1)))}
                                        style={{ width: 40, height: 40, borderRadius: 10, border: `1px solid ${COLORS.border}`, background: "#fff", fontSize: 20, fontWeight: 700, cursor: "pointer" }}
                                      >−</button>
                                      <input
                                        type="number"
                                        step="1"
                                        min="1"
                                        value={item.quantity || 1}
                                        onChange={(e) => updateEditedItem(index, "quantity", e.target.value)}
                                        style={{ width: 60, padding: "8px 6px", borderRadius: 8, border: `1px solid ${COLORS.border}`, fontSize: 16, fontWeight: 600, textAlign: "center" as const }}
                                      />
                                      <button
                                        onClick={() => updateEditedItem(index, "quantity", String((item.quantity || 1) + 1))}
                                        style={{ width: 40, height: 40, borderRadius: 10, border: `1px solid ${COLORS.border}`, background: "#fff", fontSize: 20, fontWeight: 700, cursor: "pointer" }}
                                      >+</button>
                                    </div>
                                  ) : (
                                    <input
                                      type="number"
                                      step="0.01"
                                      min="0"
                                      value={item.prepared_kilos ?? item.kilos}
                                      onChange={(e) => updateEditedItem(index, "kilos", e.target.value)}
                                      style={{ width: "100%", padding: "8px 10px", borderRadius: 8, border: `1px solid ${COLORS.border}`, fontSize: 16, fontWeight: 600 }}
                                    />
                                  )}
                                </div>
                                <div style={{ flex: 1 }}>
                                  <label style={{ fontSize: 11, color: COLORS.muted, fontWeight: 600 }}>Precio</label>
                                  <input
                                    type="number"
                                    step="0.01"
                                    min="0"
                                    value={item.price}
                                    onChange={(e) => updateEditedItem(index, "price", e.target.value)}
                                    style={{ width: "100%", padding: "8px 10px", borderRadius: 8, border: `1px solid ${COLORS.border}`, fontSize: 16, fontWeight: 600 }}
                                  />
                                </div>
                                <div style={{ minWidth: 80, textAlign: "right", fontWeight: 800, fontSize: 16 }}>
                                  ${money(itemLineTotal(item))}
                                </div>
                              </div>
                            </div>
                          ))
                        )}
                        {/* Agregar producto al ticket */}
                        <div style={{ marginTop: 12, display: "flex", gap: 8, flexWrap: "wrap" as const, alignItems: "flex-start" }}>
                          <button
                            onClick={addFreeEditLine}
                            style={{ background: COLORS.primary, color: "white", border: "none", borderRadius: 10, padding: "8px 14px", cursor: "pointer", fontSize: 13, fontWeight: 700, whiteSpace: "nowrap" as const }}
                          >
                            + Renglón libre
                          </button>
                          {catalogProducts.length > 0 && (
                            <div style={{ position: "relative" as const, flex: 1, minWidth: 160 }}>
                              <input
                                value={editProductSearch}
                                onChange={(e) => setEditProductSearch(e.target.value)}
                                placeholder="Buscar producto del catálogo..."
                                style={{ width: "100%", padding: "8px 12px", borderRadius: 10, border: `1px solid ${COLORS.border}`, fontSize: 14, boxSizing: "border-box" as const }}
                              />
                              {editProductSearch.trim() && (
                                <div style={{ position: "absolute" as const, top: "100%", left: 0, right: 0, zIndex: 50, background: "#fff", border: `1px solid ${COLORS.border}`, borderRadius: 10, maxHeight: 200, overflowY: "auto" as const, boxShadow: "0 4px 12px rgba(0,0,0,0.12)" }}>
                                  {catalogProducts.filter((p) => p.is_active !== false && p.name.toLowerCase().includes(editProductSearch.toLowerCase())).slice(0, 15).map((p) => (
                                    <div key={p.id} onClick={() => addCatalogProductToEdit(p)} style={{ padding: "10px 14px", cursor: "pointer", borderBottom: `1px solid ${COLORS.border}`, fontSize: 14 }}>
                                      {p.name} — {p.fixed_piece_price ? `${money(p.fixed_piece_price)}/pza` : `${money(p.price)}/kg`}
                                    </div>
                                  ))}
                                  {catalogProducts.filter((p) => p.is_active !== false && p.name.toLowerCase().includes(editProductSearch.toLowerCase())).length === 0 && (
                                    <div style={{ padding: "10px 14px", color: COLORS.muted, fontSize: 14 }}>Sin resultados</div>
                                  )}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                        </>
                      ) : (
                        /* ── Items en modo lectura ── */
                        (selectedTicket.order_items || []).length === 0 ? (
                          <div style={emptyBoxStyle}>Este ticket no tiene artículos</div>
                        ) : (
                          (selectedTicket.order_items || []).map((item, index) => (
                            <div key={index} style={itemRowStyle}>
                              <div>
                                <div style={itemNameStyle}>
                                  {item.product}
                                  {esRegalo(item, selectedTicket.notes) && (
                                    <span style={{ marginLeft: 8, padding: "2px 8px", borderRadius: 10, background: "#e8f3ec", color: "#1f5c3b", fontSize: 12, fontWeight: 800 }}>🎁 REGALO · no se cobra</span>
                                  )}
                                </div>
                                <div style={itemMetaStyle}>
                                  {itemQtyLabel(item)} · ${money(item.price)}
                                </div>
                              </div>

                              <div style={itemTotalStyle}>
                                ${money(itemLineTotal(item))}
                              </div>
                            </div>
                          ))
                        )
                      )}
                    </div>

                    {/* Badge mayoreo con descuento del ticket */}
                    {(getCustomerType(selectedTicket) === "mayoreo" || (selectedTicket.discount_percent && selectedTicket.discount_percent > 0)) && (
                      <div style={mayoreoBadgeStyle}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                          <div>
                            Cliente <b>mayoreo</b> — descuento {selectedTicket.discount_percent || 0}%
                            {selectedTicket.discount_amount && selectedTicket.discount_amount > 0 ? ` (-$${money(selectedTicket.discount_amount)})` : ""}
                          </div>
                          {!editMode && selectedTicket.payment_status === "pendiente" && Number(selectedTicket.discount_amount || 0) > 0 && (
                            <button
                              onClick={() => { setRemoveDiscountCashier(""); setShowRemoveDiscount(true); }}
                              style={{
                                padding: "6px 12px",
                                fontSize: 13,
                                fontWeight: 700,
                                background: "#fff",
                                color: COLORS.danger,
                                border: `1.5px solid ${COLORS.danger}`,
                                borderRadius: 8,
                                cursor: "pointer",
                              }}
                            >
                              Quitar descuento
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                    {/* Modal: quitar descuento preestablecido */}
                    {showRemoveDiscount && selectedTicket && (
                      <div
                        onClick={() => !removingDiscount && setShowRemoveDiscount(false)}
                        style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.55)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000, padding: 20 }}
                      >
                        <div onClick={(e) => e.stopPropagation()} style={{ background: "#fff", borderRadius: 18, padding: 24, maxWidth: 460, width: "100%", boxShadow: "0 20px 60px rgba(0,0,0,0.3)" }}>
                          <h2 style={{ margin: 0, marginBottom: 8, color: COLORS.danger, fontSize: 22 }}>Quitar descuento preestablecido</h2>
                          <p style={{ color: COLORS.muted, fontSize: 14, marginBottom: 16 }}>
                            Vas a eliminar el descuento del <b>{selectedTicket.discount_percent || 0}%</b> (-${money(Number(selectedTicket.discount_amount || 0))}) de este ticket. Esto NO se puede deshacer desde la UI.
                          </p>
                          <label style={{ display: "block", fontSize: 13, fontWeight: 700, marginBottom: 6, color: COLORS.text }}>
                            Identificación de cajera (nombre)
                          </label>
                          <input
                            type="text"
                            value={removeDiscountCashier}
                            onChange={(e) => setRemoveDiscountCashier(e.target.value)}
                            placeholder="Ej. Maria, Sergio, etc."
                            autoFocus
                            style={{ width: "100%", padding: "10px 12px", fontSize: 15, border: `1px solid ${COLORS.border}`, borderRadius: 10, marginBottom: 16 }}
                          />
                          <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
                            <button
                              onClick={() => setShowRemoveDiscount(false)}
                              disabled={removingDiscount}
                              style={{ padding: "10px 18px", fontSize: 14, fontWeight: 600, background: "#f3f3f3", color: COLORS.text, border: "none", borderRadius: 10, cursor: "pointer" }}
                            >
                              Cancelar
                            </button>
                            <button
                              onClick={async () => {
                                if (!removeDiscountCashier.trim()) {
                                  alert("Escribe el nombre de la cajera para continuar");
                                  return;
                                }
                                if (!selectedTicket) return;
                                if (selectedTicket.payment_status !== "pendiente") {
                                  alert("Solo se puede quitar descuento de tickets pendientes");
                                  return;
                                }
                                setRemovingDiscount(true);
                                try {
                                  const prevPct = selectedTicket.discount_percent || 0;
                                  const prevAmt = Number(selectedTicket.discount_amount || 0);
                                  const prevNotes = selectedTicket.notes || "";
                                  const stamp = new Date().toLocaleString("es-MX", { timeZone: "America/Mexico_City" });
                                  const newNotes = `${prevNotes ? prevNotes + " | " : ""}Descuento removido por ${removeDiscountCashier.trim()} (${stamp}) — era ${prevPct}% (-$${money(prevAmt)})`;
                                  const { error } = await supabase
                                    .from("orders")
                                    .update({ discount_percent: 0, discount_amount: 0, notes: newNotes })
                                    .eq("id", selectedTicket.id);
                                  if (error) throw error;
                                  setShowRemoveDiscount(false);
                                  setRemoveDiscountCashier("");
                                  // Refrescar ticket
                                  const { data: refreshed } = await supabase
                                    .from("orders")
                                    .select("id, customer_id, customer_name, status, source, delivery_address, notes, created_at, payment_status, payment_method, paid_at, canceled_at, attendant_name, discount_amount, discount_percent, order_items(*)")
                                    .eq("id", selectedTicket.id)
                                    .single();
                                  if (refreshed) setSelectedTicket(refreshed as Ticket);
                                  alert("Descuento removido. Registrado en notas del ticket.");
                                } catch (err) {
                                  console.error(err);
                                  alert("Error al quitar el descuento");
                                } finally {
                                  setRemovingDiscount(false);
                                }
                              }}
                              disabled={removingDiscount || !removeDiscountCashier.trim()}
                              style={{ padding: "10px 18px", fontSize: 14, fontWeight: 700, background: COLORS.danger, color: "#fff", border: "none", borderRadius: 10, cursor: removingDiscount ? "wait" : "pointer", opacity: !removeDiscountCashier.trim() ? 0.5 : 1 }}
                            >
                              {removingDiscount ? "Quitando..." : "Confirmar"}
                            </button>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Sección de descuento y cobro — ocultar en modo edición */}
                    {!editMode && selectedTicket.payment_status === "pagado" && (
                      <div style={{
                        padding: "20px 16px",
                        borderRadius: 18,
                        background: "rgba(31,122,77,0.10)",
                        border: `2px solid ${COLORS.success}`,
                        textAlign: "center",
                        marginTop: 12,
                      }}>
                        <div style={{ fontSize: 32, marginBottom: 8 }}>✅</div>
                        <div style={{ fontSize: 20, fontWeight: 800, color: COLORS.success, marginBottom: 4 }}>
                          Ticket ya cobrado
                        </div>
                        <div style={{ fontSize: 14, color: COLORS.muted }}>
                          Método: <b>{selectedTicket.payment_method || "—"}</b>
                          {selectedTicket.paid_at ? ` · ${new Date(selectedTicket.paid_at).toLocaleString("es-MX", { timeZone: "America/Mexico_City" })}` : ""}
                        </div>
                      </div>
                    )}

                    {!editMode && (selectedTicket.payment_status === "credito_autorizado" || selectedTicket.payment_status === "credito") && (
                      <div style={{
                        padding: "20px 16px",
                        borderRadius: 18,
                        background: "rgba(217,119,6,0.10)",
                        border: `2px solid ${COLORS.warning}`,
                        textAlign: "center",
                        marginTop: 12,
                      }}>
                        <div style={{ fontSize: 32, marginBottom: 8 }}>📋</div>
                        <div style={{ fontSize: 20, fontWeight: 800, color: COLORS.warning, marginBottom: 4 }}>
                          Ticket enviado a crédito
                        </div>
                        <div style={{ fontSize: 14, color: COLORS.muted }}>
                          Cliente: <b>{selectedTicket.customer_name || "—"}</b>
                          {selectedTicket.paid_at ? ` · ${new Date(selectedTicket.paid_at).toLocaleString("es-MX", { timeZone: "America/Mexico_City" })}` : ""}
                        </div>
                        <div style={{ fontSize: 13, color: COLORS.muted, marginTop: 6 }}>
                          Se cobra desde Cuentas por Cobrar.
                        </div>
                      </div>
                    )}

                    {!editMode && selectedTicket.payment_status === "cancelado" && (
                      <div style={{
                        padding: "20px 16px",
                        borderRadius: 18,
                        background: "rgba(180,35,24,0.08)",
                        border: `2px solid ${COLORS.danger}`,
                        textAlign: "center",
                        marginTop: 12,
                      }}>
                        <div style={{ fontSize: 32, marginBottom: 8 }}>❌</div>
                        <div style={{ fontSize: 20, fontWeight: 800, color: COLORS.danger }}>
                          Ticket cancelado
                        </div>
                      </div>
                    )}

                    {!editMode && !TICKET_CERRADO.has(selectedTicket.payment_status || "") && (<>
                    <div style={discountSectionStyle}>
                      <div style={{ fontWeight: 700, color: COLORS.text, marginBottom: 8 }}>
                        Descuento adicional
                      </div>

                      {motivoBloqueoDescuento() ? (
                        <div style={{
                          padding: "10px 12px", borderRadius: 10, fontSize: 13,
                          background: "rgba(166,106,16,0.10)", border: `1px solid ${COLORS.warning}`, color: COLORS.text,
                        }}>
                          🔒 {motivoBloqueoDescuento()}
                        </div>
                      ) : (<>
                      {excludedSubtotal(allSelectedTickets()) > 0 && (
                        <div style={{ fontSize: 12, color: COLORS.muted, marginBottom: 8 }}>
                          Hay ${money(excludedSubtotal(allSelectedTickets()))} en productos sin descuento; el descuento solo aplica al resto.
                        </div>
                      )}
                      {(() => {
                        const conTope = Array.from(new Set(allSelectedTickets().flatMap((t) => (t.order_items || [])
                          .filter((i) => topeDescuentoDe(i.product) !== null && !isProductExcludedFromDiscount(i.product) && !i.precio_manual)
                          .map((i) => `${i.product} (máx. ${topeDescuentoDe(i.product)}%)`))));
                        return conTope.length > 0 ? (
                          <div style={{ fontSize: 12, color: COLORS.muted, marginBottom: 8 }}>
                            🔒 Descuento limitado en: {conTope.join(", ")}.
                          </div>
                        ) : null;
                      })()}

                      <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
                        <button
                          onClick={() => { setDiscountMode("none"); setDiscountValue(""); }}
                          style={{
                            ...discountTabStyle,
                            background: discountMode === "none" ? COLORS.primary : "white",
                            color: discountMode === "none" ? "white" : COLORS.text,
                          }}
                        >
                          Sin descuento
                        </button>
                        <button
                          onClick={() => setDiscountMode("percent")}
                          style={{
                            ...discountTabStyle,
                            background: discountMode === "percent" ? COLORS.primary : "white",
                            color: discountMode === "percent" ? "white" : COLORS.text,
                          }}
                        >
                          % Porcentaje
                        </button>
                        <button
                          onClick={() => setDiscountMode("amount")}
                          style={{
                            ...discountTabStyle,
                            background: discountMode === "amount" ? COLORS.primary : "white",
                            color: discountMode === "amount" ? "white" : COLORS.text,
                          }}
                        >
                          $ Cantidad
                        </button>
                      </div>

                      {discountMode !== "none" && (
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          placeholder={discountMode === "percent" ? "Ej: 10" : "Ej: 50.00"}
                          value={discountValue}
                          onChange={(e) => setDiscountValue(e.target.value)}
                          style={inputStyle}
                        />
                      )}
                      </>)}
                    </div>

                    {/* Tickets agrupados — desglose completo */}
                    {extraTickets.length > 0 && (
                      <div style={{ marginBottom: 12 }}>
                        <div style={{ background: "rgba(22,163,74,0.06)", borderRadius: 12, padding: 12, marginBottom: 8, border: `1px solid rgba(22,163,74,0.2)` }}>
                          <div style={{ fontWeight: 700, fontSize: 14, color: COLORS.success, marginBottom: 4 }}>
                            Cobro agrupado ({allSelectedTickets().length} tickets)
                          </div>
                        </div>
                        {extraTickets.map((t) => (
                          <div key={t.id} style={{ background: COLORS.card, borderRadius: 12, padding: 12, marginBottom: 8, border: `1px solid ${COLORS.border}` }}>
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                              <div>
                                <span style={{ fontWeight: 700, fontSize: 14 }}>{ticketFolio(t.id)}</span>
                                <span style={{ color: COLORS.muted, fontSize: 12, marginLeft: 8 }}>{t.customer_name || "Mostrador"}</span>
                              </div>
                              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                <span style={{ fontWeight: 800, fontSize: 15 }}>${money(ticketTotal(t))}</span>
                                <button onClick={() => removeTicketFromGroup(t.id)} style={{ background: "none", border: "none", color: COLORS.danger, cursor: "pointer", fontSize: 16, padding: "0 4px" }}>✕</button>
                              </div>
                            </div>
                            {(t.order_items || []).map((item, idx) => (
                              <div key={idx} style={{ display: "flex", justifyContent: "space-between", padding: "3px 0", fontSize: 13, color: COLORS.text }}>
                                <span>{item.product}{esRegalo(item, t.notes) ? " 🎁 REGALO" : ""} — {itemQtyLabel(item)} · ${money(item.price)}</span>
                                <span style={{ fontWeight: 600 }}>${money(itemLineTotal(item))}</span>
                              </div>
                            ))}
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Adelanto que el cliente ya dejó pagado para este pedido */}
                    {adelantoCliente && selectedTicket?.customer_id === adelantoCliente.customerId && adelantoCliente.monto > 0 && !TICKET_CERRADO.has(String(selectedTicket.payment_status || "")) && (
                      <div style={{ background: "rgba(31,122,77,0.10)", border: "2px solid #1f7a4d", borderRadius: 14, padding: 14, marginBottom: 12 }}>
                        <div style={{ fontWeight: 900, fontSize: 17, color: "#1f5c3b" }}>💵 Este cliente dejó ${money(adelantoCliente.monto)} de adelanto</div>
                        {adelantoCliente.detalle && <div style={{ fontSize: 14, color: "#1f5c3b", marginTop: 2 }}>{adelantoCliente.detalle}</div>}
                        <button
                          onClick={() => {
                            if (!selectedTicket) return;
                            if (extraTickets.length > 0) { alert("El adelanto se descuenta de un ticket a la vez. Quita los tickets extra."); return; }
                            if (bloquearSiFaltaPeso()) return;
                            const total = combinedFinalTotal();
                            if (adelantoCliente.monto + 0.005 >= total) { setShowPagoSaldo(true); return; }
                            // No alcanza para todo: se descuenta el adelanto y el resto se cobra normal
                            setMixedEfectivo(""); setMixedTarjeta(""); setMixedTransferencia("");
                            setMixedSaldo(String(adelantoCliente.monto));
                            setShowMixedPay(true);
                          }}
                          disabled={saving}
                          style={{ marginTop: 10, width: "100%", padding: "12px 14px", borderRadius: 12, border: "none", background: "#1f7a4d", color: "white", fontWeight: 800, fontSize: 15, cursor: "pointer" }}
                        >
                          {adelantoCliente.monto + 0.005 >= combinedFinalTotal()
                            ? `Descontar adelanto: paga $0`
                            : `Descontar adelanto y cobrar solo $${money(Math.max(0, combinedFinalTotal() - adelantoCliente.monto))}`}
                        </button>
                      </div>
                    )}

                    {/* Puntos de lealtad del cliente */}
                    {puntosInfo && puntosInfo.saldo > 0 && (
                      <div style={{
                        background: puntosInfo.puedeCanjear ? "rgba(31,122,77,0.07)" : "rgba(0,0,0,0.03)",
                        border: `1.5px solid ${puntosInfo.puedeCanjear ? "rgba(31,122,77,0.30)" : COLORS.border}`,
                        borderRadius: 14, padding: 14, marginBottom: 12,
                      }}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                          <div>
                            <div style={{ fontWeight: 800, color: COLORS.text, fontSize: 15 }}>
                              ⭐ {puntosInfo.saldo.toLocaleString("es-MX")} puntos
                            </div>
                            <div style={{ fontSize: 12.5, color: COLORS.muted, marginTop: 2 }}>
                              {!puntosInfo.activo
                                ? "El canje está desactivado"
                                : puntosInfo.puedeCanjear
                                  ? `Valen $${money(puntosInfo.saldo * puntosInfo.valorPunto)} de descuento`
                                  : `Le faltan ${(puntosInfo.minimo - puntosInfo.saldo).toLocaleString("es-MX")} pts para llegar al mínimo de ${puntosInfo.minimo.toLocaleString("es-MX")}`}
                            </div>
                          </div>

                          {puntosInfo.puedeCanjear && (
                            puntosACanjear > 0 ? (
                              <button
                                onClick={() => { setPuntosACanjear(0); setRegaloElegido(null); }}
                                style={{
                                  padding: "9px 16px", borderRadius: 10, cursor: "pointer",
                                  border: `1.5px solid rgba(180,35,24,0.30)`,
                                  background: "white", color: COLORS.danger,
                                  fontWeight: 700, fontSize: 13.5,
                                }}
                              >
                                Quitar descuento de puntos
                              </button>
                            ) : null
                          )}
                        </div>

                        {/* Los puntos son dinero: cada punto descuenta $1 de cualquier producto del ticket */}
                        {puntosInfo.puedeCanjear && puntosACanjear <= 0 && (() => {
                          const maximo = maxPuntosParaDescontar();
                          const elegidos = Math.max(0, Math.min(maximo, Math.floor(Number(puntosEscritos === "" ? maximo : puntosEscritos) || 0)));
                          return (
                            <div style={{ marginTop: 10, display: "grid", gap: 8 }}>
                              <div style={{ fontSize: 12.5, fontWeight: 700, color: COLORS.muted }}>Descontar puntos de esta compra (1 punto = $1). Máximo en este ticket: {maximo.toLocaleString("es-MX")}{subtotalSinPuntos() > 0 ? " · Barbacoa, bistec y molida no se pagan con puntos" : ""}</div>
                              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                                <input
                                  type="number" inputMode="numeric" min={puntosInfo.minimo} max={maximo}
                                  value={puntosEscritos === "" ? String(maximo) : puntosEscritos}
                                  onChange={(e) => setPuntosEscritos(e.target.value.replace(/[^0-9]/g, ""))}
                                  style={{ width: 120, padding: "10px 12px", borderRadius: 10, border: `1.5px solid ${COLORS.border}`, fontSize: 16, fontWeight: 800, textAlign: "center" }}
                                />
                                <button
                                  disabled={maximo < puntosInfo.minimo}
                                  onClick={() => {
                                    if (calcDiscount(combinedTotal()) > 0) { alert("Este ticket ya tiene un descuento manual. Quítalo para poder descontar puntos."); return; }
                                    if (elegidos < puntosInfo.minimo) { alert(`El mínimo para descontar son ${puntosInfo.minimo} puntos.`); return; }
                                    setCanjePorAutorizar({ id: "descuento", etiqueta: `Descuento de $${elegidos.toLocaleString("es-MX")} en esta compra`, puntos: elegidos });
                                  }}
                                  style={{
                                    padding: "11px 16px", borderRadius: 10, border: "none", fontWeight: 800, fontSize: 14,
                                    background: maximo < puntosInfo.minimo ? "rgba(0,0,0,0.08)" : COLORS.success, color: maximo < puntosInfo.minimo ? COLORS.muted : "white",
                                    cursor: maximo < puntosInfo.minimo ? "not-allowed" : "pointer",
                                  }}
                                >
                                  ⭐ Descontar {elegidos.toLocaleString("es-MX")} puntos (−${money(elegidos * puntosInfo.valorPunto)})
                                </button>
                              </div>
                              <div style={{ fontSize: 12, color: COLORS.muted }}>Lo autoriza el cliente con su NIP en el celular, o el administrador con su clave.</div>
                            </div>
                          );
                        })()}

                        {puntosACanjear > 0 && (
                          <div style={{ marginTop: 10, fontSize: 12.5, color: COLORS.muted }}>
                            {(() => { const r = REGALOS_PUNTOS.find((x) => x.id === regaloElegido); return r ? <div style={{ fontWeight: 800, color: COLORS.success, marginBottom: 4 }}>🎁 Regalo: {r.etiqueta} (−${money(descuentoPorPuntos())})</div> : null; })()}
                            Se usarán <b>{puntosACanjear.toLocaleString("es-MX")} pts</b>. Le quedan{" "}
                            <b>{(puntosInfo.saldo - puntosACanjear).toLocaleString("es-MX")}</b>.
                            <div style={{ color: "#a66a10", marginTop: 4 }}>
                              Ojo: al canjear, este ticket no acumula puntos nuevos.
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Resumen de cobro */}
                    <div style={discountSummaryStyle}>
                      <div style={summaryRowStyle}>
                        <span>Subtotal{extraTickets.length > 0 ? ` (${allSelectedTickets().length} tickets)` : ""}</span>
                        <span>${money(combinedTotal())}</span>
                      </div>
                      {combinedMayoreoDiscount() > 0 && (
                        <div style={{ ...summaryRowStyle, color: "#a66a10" }}>
                          <span>Descuento mayoreo ({selectedTicket?.discount_percent || 0}%)</span>
                          <span>-${money(combinedMayoreoDiscount())}</span>
                        </div>
                      )}
                      {calcDiscount(combinedTotal()) > 0 && (
                        <div style={{ ...summaryRowStyle, color: COLORS.success }}>
                          <span>Descuento {discountMode === "percent" ? `(${discountValue}%)` : ""}</span>
                          <span>-${money(calcDiscount(combinedTotal()))}</span>
                        </div>
                      )}
                      {descuentoPorPuntos() > 0 && (
                        <div style={{ ...summaryRowStyle, color: COLORS.success }}>
                          <span>⭐ Canje de {puntosACanjear.toLocaleString("es-MX")} puntos</span>
                          <span>-${money(descuentoPorPuntos())}</span>
                        </div>
                      )}
                      <div style={{ ...summaryRowStyle, fontWeight: 800, fontSize: 22 }}>
                        <span>Total a cobrar</span>
                        <span>${money(combinedFinalTotal())}</span>
                      </div>
                    </div>

                    <div style={actionsGridStyle}>
                      <button
                        onClick={() => { setShowCashCalc(true); setCashReceived(""); }}
                        style={successButtonStyle}
                        disabled={saving}
                      >
                        💵 Cobrar efectivo
                      </button>

                      <button
                        onClick={() => markTicketPaid("tarjeta")}
                        style={infoButtonStyle}
                        disabled={saving}
                      >
                        💳 Cobrar tarjeta
                      </button>

                      <button
                        onClick={() => markTicketPaid("transferencia")}
                        style={secondaryActionButtonStyle}
                        disabled={saving}
                      >
                        📲 Transferencia
                      </button>

                      <button
                        onClick={() => {
                          if (!selectedTicket) return;
                          if (extraTickets.length > 0) { alert("El cobro con saldo es de un ticket a la vez. Quita los tickets extra."); return; }
                          if (bloquearSiFaltaPeso()) return;
                          setShowPagoSaldo(true);
                        }}
                        style={secondaryActionButtonStyle}
                        disabled={saving}
                      >
                        💰 Saldo del cliente
                      </button>

                      <button
                        onClick={() => {
                          const ft = combinedFinalTotal();
                          setMixedEfectivo("");
                          setMixedTarjeta("");
                          setMixedTransferencia(""); setMixedSaldo("");
                          setShowMixedPay(true);
                        }}
                        style={{ ...secondaryActionButtonStyle, background: "#6b4c9a", color: "white", borderColor: "#6b4c9a" }}
                        disabled={saving}
                      >
                        🔀 Pago mixto
                      </button>

                      <button
                        onClick={() => setShowRepartidor(true)}
                        style={{ ...secondaryActionButtonStyle, background: "#b86a0f", color: "white", borderColor: "#b86a0f" }}
                        disabled={saving}
                        title="El repartidor se lleva el pedido y cobra en efectivo al entregar"
                      >
                        🛵 Repartidor
                      </button>

                      <button
                        onClick={sendTicketToCredit}
                        style={warningButtonStyle}
                        disabled={saving}
                      >
                        📋 Mandar a crédito
                      </button>
                    </div>

                    <button
                      onClick={() => { setShowCancelModal(true); setCancelReasonText(""); setCancelCode(""); setCancelError(""); }}
                      style={dangerButtonStyle}
                      disabled={saving}
                    >
                      ❌ Cancelar ticket
                    </button>
                    </>)}

                    {/* Modal cancelacion con motivo obligatorio */}
                    {showCancelModal && selectedTicket && (
                      <div style={{
                        position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)",
                        display: "flex", alignItems: "center", justifyContent: "center",
                        zIndex: 10000, padding: 16,
                      }}>
                        <div style={{
                          width: "100%", maxWidth: 420, background: "white",
                          borderRadius: 18, padding: 22, boxShadow: COLORS.shadow,
                          border: `1px solid ${COLORS.border}`,
                        }}>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
                            <h3 style={{ margin: 0, color: COLORS.danger, fontSize: 18 }}>Cancelar ticket</h3>
                            <button
                              onClick={() => setShowCancelModal(false)}
                              style={{ width: 36, height: 36, borderRadius: 999, border: "none", background: "#efe8df", color: COLORS.text, fontWeight: 800, fontSize: 16, cursor: "pointer" }}
                            >✕</button>
                          </div>

                          <div style={{ padding: 10, borderRadius: 12, background: "rgba(180,35,24,0.06)", border: `1px solid rgba(180,35,24,0.12)`, marginBottom: 14 }}>
                            <div style={{ fontWeight: 700, color: COLORS.text, fontSize: 14 }}>
                              {ticketFolio(selectedTicket.id)} — ${money(ticketTotal(selectedTicket))}
                            </div>
                            <div style={{ color: COLORS.muted, fontSize: 12, marginTop: 4 }}>
                              {selectedTicket.customer_name || "Cliente general"}
                            </div>
                          </div>

                          {cancelError && (
                            <div style={{ padding: 10, borderRadius: 10, background: "rgba(180,35,24,0.08)", color: COLORS.danger, fontSize: 13, fontWeight: 600, marginBottom: 12 }}>
                              {cancelError}
                            </div>
                          )}

                          <div style={{ marginBottom: 14 }}>
                            <div style={{ color: COLORS.muted, fontSize: 13, fontWeight: 700, marginBottom: 6 }}>Tu código de cajera *</div>
                            <input
                              value={cancelCode}
                              onChange={(e) => setCancelCode(e.target.value)}
                              type="password"
                              inputMode="numeric"
                              placeholder="••••"
                              style={{
                                width: "100%", padding: 12, borderRadius: 12,
                                border: `1px solid ${COLORS.border}`, boxSizing: "border-box" as const,
                                outline: "none", background: "rgba(255,255,255,0.9)", color: COLORS.text,
                                fontSize: 18, letterSpacing: 4, textAlign: "center" as const,
                              }}
                            />
                            <div style={{ fontSize: 11.5, color: COLORS.muted, marginTop: 5 }}>
                              Queda registrado quién cancela y por qué.
                            </div>
                          </div>

                          <div style={{ marginBottom: 14 }}>
                            <div style={{ color: COLORS.muted, fontSize: 13, fontWeight: 700, marginBottom: 6 }}>Motivo de cancelación *</div>
                            <textarea
                              value={cancelReasonText}
                              onChange={(e) => setCancelReasonText(e.target.value)}
                              placeholder="Escribe por que se cancela este ticket..."
                              style={{
                                width: "100%", minHeight: 80, padding: 12, borderRadius: 12,
                                border: `1px solid ${COLORS.border}`, boxSizing: "border-box" as const,
                                outline: "none", background: "rgba(255,255,255,0.9)", color: COLORS.text,
                                fontSize: 14, resize: "vertical" as const,
                              }}
                            />
                          </div>

                          <div style={{ display: "flex", gap: 10 }}>
                            <button
                              onClick={cancelTicket}
                              disabled={saving}
                              style={{
                                flex: 1, padding: "12px 16px", borderRadius: 12, border: "none",
                                background: `linear-gradient(180deg, ${COLORS.danger} 0%, #8b1a12 100%)`,
                                color: "white", fontWeight: 700, fontSize: 14, cursor: "pointer",
                                opacity: saving ? 0.65 : 1,
                              }}
                            >
                              {saving ? "Cancelando..." : "Confirmar cancelacion"}
                            </button>
                            <button
                              onClick={() => setShowCancelModal(false)}
                              style={{
                                flex: 1, padding: "12px 16px", borderRadius: 12,
                                border: `1px solid ${COLORS.border}`, background: "white",
                                color: COLORS.text, fontWeight: 700, fontSize: 14, cursor: "pointer",
                              }}
                            >
                              Volver
                            </button>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Modal: ¿qué repartidor se lo lleva? */}
                    {showRepartidor && selectedTicket && (
                      <div style={{
                        position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)",
                        display: "flex", alignItems: "center", justifyContent: "center", zIndex: 10000, padding: 16,
                      }}>
                        <div style={{ width: "100%", maxWidth: 420, background: "white", borderRadius: 18, padding: 22, boxShadow: COLORS.shadow, border: `1px solid ${COLORS.border}` }}>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                            <h3 style={{ margin: 0, color: "#b86a0f", fontSize: 18 }}>🛵 ¿Quién se lo lleva?</h3>
                            <button onClick={() => { setShowRepartidor(false); setRepartidorElegido(null); setRepCambio(""); }} style={{ width: 36, height: 36, borderRadius: 999, border: "none", background: "#efe8df", color: COLORS.text, fontWeight: 800, fontSize: 16, cursor: "pointer" }}>✕</button>
                          </div>
                          <p style={{ margin: "0 0 14px", color: COLORS.muted, fontSize: 13.5, lineHeight: 1.5 }}>
                            El pedido queda como cobrado por <b>${money(combinedFinalTotal())}</b>, pero el efectivo se registra a nombre del repartidor hasta que lo entregue en caja.
                          </p>
                          {repartidorElegido ? (() => {
                            const totalTicket = combinedFinalTotal();
                            const cambio = Math.max(0, Number(repCambio || 0));
                            const debeTraer = totalTicket + cambio;
                            const confirmar = () => {
                              const nombre = repartidorElegido;
                              setShowRepartidor(false); setRepartidorElegido(null); setRepCambio("");
                              markTicketPaid("repartidor", { deliveryPerson: nombre, changeOut: cambio });
                            };
                            return (
                              <div>
                                <div style={{ fontWeight: 800, fontSize: 16, marginBottom: 10 }}>
                                  Se lo lleva <span style={{ color: "#b86a0f" }}>{repartidorElegido}</span>
                                  <button onClick={() => setRepartidorElegido(null)} style={{ marginLeft: 10, border: "none", background: "transparent", color: COLORS.muted, fontSize: 12.5, cursor: "pointer", textDecoration: "underline" }}>cambiar</button>
                                </div>
                                <div style={{ fontSize: 13.5, color: COLORS.muted, marginBottom: 6 }}>¿Se lleva cambio de caja para el cliente?</div>
                                <input
                                  type="number" inputMode="decimal" min={0} step={1} placeholder="$0 = sin cambio"
                                  value={repCambio} onChange={(e) => setRepCambio(e.target.value)} autoFocus
                                  style={{ width: "100%", padding: "14px", borderRadius: 12, border: `1.5px solid ${COLORS.border}`, fontSize: 22, fontWeight: 800, textAlign: "center", boxSizing: "border-box" }}
                                />
                                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
                                  {[20, 50, 100, 200].map((q) => (
                                    <button key={q} onClick={() => setRepCambio(String(q))} style={{ flex: 1, padding: "10px 6px", borderRadius: 10, border: `1.5px solid rgba(184,106,15,0.35)`, background: Number(repCambio) === q ? "rgba(184,106,15,0.25)" : "white", fontWeight: 800, cursor: "pointer" }}>${q}</button>
                                  ))}
                                </div>
                                <div style={{ marginTop: 14, padding: 12, borderRadius: 12, background: "rgba(184,106,15,0.10)", fontSize: 14, lineHeight: 1.6 }}>
                                  Ticket <b>${money(totalTicket)}</b>{cambio > 0 && <> + cambio <b>${money(cambio)}</b></>}
                                  <br />Debe regresar a caja: <b style={{ fontSize: 18, color: "#b86a0f" }}>${money(debeTraer)}</b>
                                </div>
                                <button disabled={saving} onClick={confirmar} style={{ marginTop: 14, width: "100%", padding: "16px", borderRadius: 14, border: "none", background: "#b86a0f", color: "white", fontWeight: 900, fontSize: 16, cursor: "pointer" }}>
                                  {cambio > 0 ? `Confirmar · se lleva $${money(cambio)} de cambio` : "Confirmar · sin cambio"}
                                </button>
                              </div>
                            );
                          })() : repartidores.length === 0 ? (
                            <div style={emptyBoxStyle}>No hay personal activo registrado</div>
                          ) : (
                            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                              {repartidores.map((nombre) => (
                                <button
                                  key={nombre}
                                  disabled={saving}
                                  onClick={() => { setRepartidorElegido(nombre); setRepCambio(""); }}
                                  style={{
                                    padding: "16px 10px", borderRadius: 14, border: "1.5px solid rgba(184,106,15,0.35)",
                                    background: "rgba(184,106,15,0.08)", color: COLORS.text, fontWeight: 800, fontSize: 16, cursor: "pointer",
                                  }}
                                >
                                  {nombre}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Modal calculadora de cambio */}
                    {showCashCalc && selectedTicket && (() => {
                      const totalCobrar = combinedFinalTotal();
                      const recibido = Number(cashReceived || 0);
                      const cambio = recibido - totalCobrar;
                      const QUICK_AMOUNTS = [50, 100, 200, 500, 1000];
                      return (
                        <div style={{
                          position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)",
                          display: "flex", alignItems: "center", justifyContent: "center",
                          zIndex: 10000, padding: 16,
                        }}>
                          <div style={{
                            width: "100%", maxWidth: 400, background: "white",
                            borderRadius: 18, padding: 22, boxShadow: COLORS.shadow,
                            border: `1px solid ${COLORS.border}`,
                          }}>
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
                              <h3 style={{ margin: 0, color: COLORS.success, fontSize: 18 }}>Cobro en efectivo</h3>
                              <button
                                onClick={() => setShowCashCalc(false)}
                                style={{ width: 36, height: 36, borderRadius: 999, border: "none", background: "#efe8df", color: COLORS.text, fontWeight: 800, fontSize: 16, cursor: "pointer" }}
                              >✕</button>
                            </div>

                            <div style={{ padding: 14, borderRadius: 14, background: "rgba(31,122,77,0.08)", border: `1px solid rgba(31,122,77,0.15)`, marginBottom: 14, textAlign: "center" as const }}>
                              <div style={{ color: COLORS.muted, fontSize: 13 }}>Total a cobrar</div>
                              <div style={{ fontSize: 36, fontWeight: 800, color: COLORS.success }}>${money(totalCobrar)}</div>
                            </div>

                            <div style={{ marginBottom: 10 }}>
                              <div style={{ color: COLORS.muted, fontSize: 13, fontWeight: 700, marginBottom: 6 }}>¿Con cuánto paga el cliente?</div>
                              <input
                                type="number"
                                inputMode="decimal"
                                value={cashReceived}
                                onChange={(e) => setCashReceived(e.target.value)}
                                placeholder="0"
                                autoFocus
                                style={{
                                  width: "100%", padding: 14, borderRadius: 14,
                                  border: `2px solid ${COLORS.success}`, boxSizing: "border-box" as const,
                                  fontSize: 24, fontWeight: 700, textAlign: "center" as const,
                                  outline: "none", color: COLORS.text,
                                }}
                              />
                            </div>

                            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" as const, marginBottom: 14, justifyContent: "center" }}>
                              {QUICK_AMOUNTS.map((amt) => (
                                <button
                                  key={amt}
                                  onClick={() => setCashReceived(String(amt))}
                                  style={{
                                    padding: "8px 16px", borderRadius: 10, fontSize: 15, fontWeight: 700,
                                    border: `1px solid ${COLORS.border}`, background: cashReceived === String(amt) ? COLORS.success : COLORS.bgSoft,
                                    color: cashReceived === String(amt) ? "white" : COLORS.text, cursor: "pointer",
                                    minWidth: 60,
                                  }}
                                >
                                  ${amt}
                                </button>
                              ))}
                            </div>

                            {recibido > 0 && (
                              <div style={{
                                padding: 14, borderRadius: 14, marginBottom: 14, textAlign: "center" as const,
                                background: cambio >= 0 ? "rgba(31,122,77,0.10)" : "rgba(180,35,24,0.10)",
                                border: `1px solid ${cambio >= 0 ? "rgba(31,122,77,0.2)" : "rgba(180,35,24,0.2)"}`,
                              }}>
                                <div style={{ color: COLORS.muted, fontSize: 13 }}>
                                  {cambio >= 0 ? "Cambio a devolver" : "Falta por cobrar"}
                                </div>
                                <div style={{
                                  fontSize: 32, fontWeight: 800,
                                  color: cambio >= 0 ? COLORS.success : COLORS.danger,
                                }}>
                                  ${money(Math.abs(cambio))}
                                </div>
                              </div>
                            )}

                            <div style={{ display: "flex", gap: 10 }}>
                              <button
                                onClick={() => { setShowCashCalc(false); markTicketPaid("efectivo", { cashReceived: Number(cashReceived || 0) }); }}
                                disabled={saving}
                                style={{
                                  flex: 1, padding: "14px 16px", borderRadius: 12, border: "none",
                                  background: `linear-gradient(180deg, ${COLORS.success} 0%, #165a38 100%)`,
                                  color: "white", fontWeight: 700, fontSize: 15, cursor: "pointer",
                                  opacity: saving ? 0.65 : 1,
                                }}
                              >
                                {saving ? "Cobrando..." : "✅ Confirmar cobro"}
                              </button>
                              <button
                                onClick={() => setShowCashCalc(false)}
                                style={{
                                  padding: "14px 16px", borderRadius: 12,
                                  border: `1px solid ${COLORS.border}`, background: "white",
                                  color: COLORS.text, fontWeight: 700, fontSize: 15, cursor: "pointer",
                                }}
                              >
                                Volver
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })()}

                    {/* Modal pago mixto */}
                    {showMixedPay && selectedTicket && (() => {
                      const totalCobrar = combinedFinalTotal();
                      const mEf = Number(mixedEfectivo || 0);
                      const mTa = Number(mixedTarjeta || 0);
                      const mTr = Number(mixedTransferencia || 0);
                      const mSa = Number(mixedSaldo || 0);
                      const sumMixed = mEf + mTa + mTr + mSa;
                      const restante = totalCobrar - sumMixed;
                      const isValid = Math.abs(restante) < 1;

                      return (
                        <div style={{
                          position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)",
                          display: "flex", alignItems: "center", justifyContent: "center",
                          zIndex: 10000, padding: 16,
                        }}>
                          <div style={{
                            width: "100%", maxWidth: 420, background: "white",
                            borderRadius: 18, padding: 22, boxShadow: COLORS.shadow,
                            border: `1px solid ${COLORS.border}`,
                          }}>
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
                              <h3 style={{ margin: 0, color: "#6b4c9a", fontSize: 18 }}>🔀 Pago mixto</h3>
                              <button
                                onClick={() => setShowMixedPay(false)}
                                style={{ width: 36, height: 36, borderRadius: 999, border: "none", background: "#efe8df", color: COLORS.text, fontWeight: 800, fontSize: 16, cursor: "pointer" }}
                              >✕</button>
                            </div>

                            <div style={{ padding: 14, borderRadius: 14, background: "rgba(107,76,154,0.08)", border: "1px solid rgba(107,76,154,0.15)", marginBottom: 16, textAlign: "center" as const }}>
                              <div style={{ color: COLORS.muted, fontSize: 13 }}>Total a cobrar</div>
                              <div style={{ fontSize: 36, fontWeight: 800, color: "#6b4c9a" }}>${money(totalCobrar)}</div>
                            </div>

                            <div style={{ display: "flex", flexDirection: "column" as const, gap: 12, marginBottom: 16 }}>
                              <div>
                                <div style={{ color: COLORS.muted, fontSize: 13, fontWeight: 700, marginBottom: 4 }}>💵 Efectivo</div>
                                <input
                                  type="number" inputMode="decimal" value={mixedEfectivo}
                                  onChange={(e) => setMixedEfectivo(e.target.value)}
                                  placeholder="0" autoFocus
                                  style={{ width: "100%", padding: 12, borderRadius: 12, border: `2px solid ${COLORS.success}`, boxSizing: "border-box" as const, fontSize: 20, fontWeight: 700, textAlign: "center" as const, outline: "none", color: COLORS.text }}
                                />
                              </div>
                              <div>
                                <div style={{ color: COLORS.muted, fontSize: 13, fontWeight: 700, marginBottom: 4 }}>💳 Tarjeta</div>
                                <input
                                  type="number" inputMode="decimal" value={mixedTarjeta}
                                  onChange={(e) => setMixedTarjeta(e.target.value)}
                                  placeholder="0"
                                  style={{ width: "100%", padding: 12, borderRadius: 12, border: `2px solid ${COLORS.info}`, boxSizing: "border-box" as const, fontSize: 20, fontWeight: 700, textAlign: "center" as const, outline: "none", color: COLORS.text }}
                                />
                              </div>
                              <div>
                                <div style={{ color: COLORS.muted, fontSize: 13, fontWeight: 700, marginBottom: 4 }}>📲 Transferencia</div>
                                <input
                                  type="number" inputMode="decimal" value={mixedTransferencia}
                                  onChange={(e) => setMixedTransferencia(e.target.value)}
                                  placeholder="0"
                                  style={{ width: "100%", padding: 12, borderRadius: 12, border: `2px solid ${COLORS.warning}`, boxSizing: "border-box" as const, fontSize: 20, fontWeight: 700, textAlign: "center" as const, outline: "none", color: COLORS.text }}
                                />
                              </div>
                              <div>
                                <div style={{ color: COLORS.muted, fontSize: 13, fontWeight: 700, marginBottom: 4 }}>💰 Saldo a favor del cliente</div>
                                <input
                                  type="number" inputMode="decimal" value={mixedSaldo}
                                  onChange={(e) => setMixedSaldo(e.target.value)}
                                  placeholder="0"
                                  style={{ width: "100%", padding: 12, borderRadius: 12, border: "2px solid #1f7a4d", boxSizing: "border-box" as const, fontSize: 20, fontWeight: 700, textAlign: "center" as const, outline: "none" }}
                                />
                                <div style={{ color: COLORS.muted, fontSize: 12, marginTop: 4 }}>Pon aquí lo que se paga con su saldo. Lo autoriza con su NIP o el administrador con su clave.</div>
                              </div>
                            </div>

                            {/* Resumen */}
                            <div style={{
                              padding: 14, borderRadius: 14, marginBottom: 14, textAlign: "center" as const,
                              background: isValid ? "rgba(31,122,77,0.10)" : "rgba(180,35,24,0.06)",
                              border: `1px solid ${isValid ? "rgba(31,122,77,0.2)" : "rgba(180,35,24,0.15)"}`,
                            }}>
                              <div style={{ display: "flex", justifyContent: "space-between", padding: "4px 8px", fontSize: 14 }}>
                                <span style={{ color: COLORS.muted }}>Suma métodos:</span>
                                <span style={{ fontWeight: 700, color: COLORS.text }}>${money(sumMixed)}</span>
                              </div>
                              <div style={{ display: "flex", justifyContent: "space-between", padding: "4px 8px", fontSize: 14 }}>
                                <span style={{ color: COLORS.muted }}>Restante:</span>
                                <span style={{ fontWeight: 700, color: isValid ? COLORS.success : COLORS.danger }}>
                                  {isValid ? "✅ Cuadra" : `$${money(Math.abs(restante))} ${restante > 0 ? "falta" : "sobra"}`}
                                </span>
                              </div>
                            </div>

                            <div style={{ display: "flex", gap: 10 }}>
                              <button
                                onClick={() => {
                                  if (mSa <= 0) { markTicketPaidMixed(); return; }
                                  if (allSelectedTickets().length > 1) { alert("El saldo a favor solo se puede usar cobrando un ticket a la vez. Quita los tickets agrupados."); return; }
                                  // Primero autoriza el cliente; el cobro se hace cuando ya autorizó
                                  setShowMixedPay(false);
                                  setShowSaldoMixto(true);
                                }}
                                disabled={saving || !isValid}
                                style={{
                                  flex: 1, padding: "14px 16px", borderRadius: 12, border: "none",
                                  background: isValid ? "linear-gradient(180deg, #6b4c9a 0%, #4a3570 100%)" : "#ccc",
                                  color: "white", fontWeight: 700, fontSize: 15, cursor: isValid ? "pointer" : "not-allowed",
                                  opacity: saving ? 0.65 : 1,
                                }}
                              >
                                {saving ? "Cobrando..." : "✅ Confirmar pago mixto"}
                              </button>
                              <button
                                onClick={() => setShowMixedPay(false)}
                                style={{
                                  padding: "14px 16px", borderRadius: 12,
                                  border: `1px solid ${COLORS.border}`, background: "white",
                                  color: COLORS.text, fontWeight: 700, fontSize: 15, cursor: "pointer",
                                }}
                              >
                                Volver
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })()}

                    {/* Modal escáner QR */}
                    {showQrScanner && (
                      <QrScanner
                        onScan={handleQrScan}
                        onClose={() => setShowQrScanner(false)}
                      />
                    )}

                    {/* Modal ticket imprimible */}
                    {showPrintTicket && selectedTicket && (
                      <div style={printOverlayStyle}>
                        <div style={printModalStyle}>
                          <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 12 }}>
                            <button
                              onClick={() => {
                                if (!selectedTicket) return;
                                const allItems = allSelectedTickets().flatMap((t) =>
                                  (t.order_items || []).map((item: any) => ({
                                    product: item.product,
                                    kilos: item.kilos,
                                    price: item.price,
                                    quantity: item.quantity,
                                    sale_type: item.sale_type,
                                    is_fixed_price_piece: item.is_fixed_price_piece,
                                    prepared_kilos: item.prepared_kilos,
                                  }))
                                );
                                const disc = calcDiscount(combinedTotal());
                                const ticketForPrint: TicketData = {
                                  folio: ticketFolio(selectedTicket.id) + (extraTickets.length > 0 ? ` +${extraTickets.length}` : ""),
                                  customerName: selectedTicket.customer_name,
                                  cashier: cashierName || null,
                                  items: allItems,
                                  subtotal: combinedTotal(),
                                  discount: disc,
                                  total: combinedFinalTotal(),
                                  qrData: selectedTicket.id,
                                  type: "cobro",
                                  cashReceived: pagoInfo?.recibido,
                                  change: pagoInfo?.cambio,
                                };
                                saldoPuntosDe(selectedTicket.customer_id, selectedTicket.customer_name).then((p) => smartPrintTicket({ ...ticketForPrint, puntos: p }));
                                openCashDrawer().catch(() => {});
                              }}
                              style={successButtonStyle}
                            >
                              Imprimir ticket
                            </button>
                            <button
                              onClick={() => {
                                if (!selectedTicket) return;
                                enviarPorWhatsApp(
                                  celularDeCliente(selectedTicket.customer_id),
                                  textoTicket({
                                    nombre: selectedTicket.customer_name,
                                    folio: ticketFolio(selectedTicket.id) + (extraTickets.length > 0 ? ` +${extraTickets.length}` : ""),
                                    total: combinedFinalTotal(),
                                    ids: [selectedTicket.id, ...extraTickets.map((t) => t.id)],
                                  }),
                                  guardarCelular(selectedTicket.customer_id, { nombre: selectedTicket.customer_name, ids: [selectedTicket.id] })
                                );
                              }}
                              style={secondaryActionButtonStyle}
                            >
                              📲 Enviar por WhatsApp
                            </button>
                            <button onClick={closePrintAndReset} style={secondaryActionButtonStyle}>
                              Cerrar
                            </button>
                          </div>

                          <div id="printable-ticket" style={{ fontFamily: "monospace", fontSize: 12, maxWidth: 300 }}>
                            <div style={{ textAlign: "center", marginBottom: 8 }}>
                              <img
                                src="/logo.png"
                                alt="Sergio's Carnicería"
                                style={{ width: 120, height: "auto", marginBottom: 4 }}
                                data-print-src={`${typeof window !== "undefined" ? window.location.origin : ""}/logo.png`}
                              />
                              <div style={{ fontWeight: 800, fontSize: 14 }}>SERGIO&apos;S CARNICERÍA</div>
                              <div style={{ fontSize: 11, color: "#666" }}>sergioscarniceria.com</div>
                            </div>

                            <div style={{ borderTop: "1px dashed #000", margin: "6px 0" }} />

                            <div style={{ marginBottom: 4 }}>
                              <b>Folio:</b> {ticketFolio(selectedTicket.id)}
                            </div>
                            <div style={{ marginBottom: 4 }}>
                              <b>Cliente:</b> {selectedTicket.customer_name || "Mostrador"}
                            </div>
                            <div style={{ marginBottom: 4 }}>
                              <b>Fecha:</b> {new Date().toLocaleDateString("es-MX")} {new Date().toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" })}
                            </div>

                            {getCustomerType(selectedTicket) === "mayoreo" && (
                              <div style={{ background: "#f0e6d0", padding: "3px 6px", borderRadius: 4, fontSize: 11, margin: "4px 0" }}>
                                Cliente mayoreo — precios con 10% desc.
                              </div>
                            )}

                            <div style={{ borderTop: "1px dashed #000", margin: "6px 0" }} />

                            {allSelectedTickets().flatMap((t) => (t.order_items || []).map((item, i) => {
                              const isPieza = item.sale_type === "pieza" && item.is_fixed_price_piece;
                              const qty = isPieza ? Number(item.quantity || 0) : Number(item.prepared_kilos || item.kilos || 0);
                              const lineTotal = qty * Number(item.price || 0);
                              return (
                                <div key={`${t.id}-${i}`} style={{ marginBottom: 6 }}>
                                  <div style={{ fontWeight: 700 }}>{item.product}{esRegalo(item, t.notes) ? " (REGALO)" : ""}</div>
                                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                                    <span>
                                      {isPieza ? `${qty} pza` : `${qty} kg`} x ${money(item.price)}
                                      {!isPieza && item.prepared_kilos && item.prepared_kilos !== item.kilos
                                        ? ` (ped: ${item.kilos})`
                                        : ""}
                                    </span>
                                    <span>${money(lineTotal)}</span>
                                  </div>
                                </div>
                              );
                            }))}

                            <div style={{ borderTop: "1px dashed #000", margin: "6px 0" }} />

                            <div style={{ display: "flex", justifyContent: "space-between", margin: "2px 0" }}>
                              <span>Subtotal</span>
                              <span>${money(combinedTotal())}</span>
                            </div>

                            {calcDiscount(combinedTotal()) > 0 && (
                              <div style={{ display: "flex", justifyContent: "space-between", margin: "2px 0", color: "#1f7a4d" }}>
                                <span>Descuento {discountMode === "percent" ? `(${discountValue}%)` : ""}</span>
                                <span>-${money(calcDiscount(combinedTotal()))}</span>
                              </div>
                            )}

                            <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 800, fontSize: 16, margin: "8px 0" }}>
                              <span>TOTAL</span>
                              <span>${money(combinedFinalTotal())}</span>
                            </div>
                            {pagoInfo && (
                              <>
                                <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700, fontSize: 15, margin: "4px 0" }}>
                                  <span>PAGADO CON</span>
                                  <span>${money(pagoInfo.recibido)}</span>
                                </div>
                                <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 900, fontSize: 22, margin: "6px 0", padding: "8px 10px", borderRadius: 8, background: "#e8f3ec", color: "#1f5c3b" }}>
                                  <span>CAMBIO</span>
                                  <span>${money(pagoInfo.cambio)}</span>
                                </div>
                              </>
                            )}

                            <div style={{ textAlign: "center", margin: "8px 0" }}>
                              <img
                                src={`https://api.qrserver.com/v1/create-qr-code/?size=120x120&data=${encodeURIComponent(selectedTicket.id)}`}
                                alt="QR"
                                style={{ width: 100, height: 100 }}
                              />
                            </div>

                            <div style={{ borderTop: "1px dashed #000", margin: "6px 0" }} />

                            <div style={{ textAlign: "center", fontSize: 11, color: "#666" }}>
                              ¡Gracias por su compra!
                            </div>
                          </div>
                        </div>
                      </div>
                    )}

                  </>
                )}
              </div>
            </div>
          </div>
        ) : tab === "manual" ? (
          <div style={mainGridStyle}>
            <div style={leftColumnStyle}>
              <div style={panelStyle}>
                <div style={panelHeaderStyle}>
                  <div>
                    <h2 style={panelTitleStyle}>Venta manual</h2>
                    <p style={panelSubtitleStyle}>Respaldo temporal de caja</p>
                  </div>
                </div>

                <div style={fieldBlockStyle}>
  <div style={fieldLabelStyle}>Cliente</div>

  <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
    <button
      onClick={() => setCustomerMode("general")}
      style={{
        ...tabButtonStyle,
        background: customerMode === "general" ? COLORS.primary : "white",
        color: customerMode === "general" ? "white" : COLORS.text,
      }}
    >
      Público en general
    </button>

    <button
      onClick={() => setCustomerMode("existente")}
      style={{
        ...tabButtonStyle,
        background: customerMode === "existente" ? COLORS.primary : "white",
        color: customerMode === "existente" ? "white" : COLORS.text,
      }}
    >
      Cliente existente
    </button>
  </div>
{showNewCustomer && (
  <div
    style={{
      position: "fixed",
      inset: 0,
      background: "rgba(0,0,0,0.35)",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      zIndex: 9999,
      padding: 16,
    }}
  >
    <div
      style={{
        width: "100%",
        maxWidth: 420,
        background: "white",
        borderRadius: 20,
        padding: 20,
        boxShadow: COLORS.shadow,
        border: `1px solid ${COLORS.border}`,
      }}
    >
      <h3 style={{ marginTop: 0, color: COLORS.text }}>Cliente nuevo</h3>

      <div style={fieldBlockStyle}>
        <div style={fieldLabelStyle}>Nombre</div>
        <input
          value={newCustomerName}
          onChange={(e) => setNewCustomerName(e.target.value)}
          placeholder="Nombre del cliente"
          style={inputStyle}
        />
      </div>

      <div style={fieldBlockStyle}>
        <div style={fieldLabelStyle}>Teléfono</div>
        <input
          value={newCustomerPhone}
          onChange={(e) => setNewCustomerPhone(e.target.value)}
          placeholder="Teléfono"
          style={inputStyle}
        />
      </div>

      <div style={{ display: "flex", gap: 10, marginTop: 12 }}>
        <button
          onClick={createNewCustomer}
          style={successButtonStyle}
        >
          Guardar cliente
        </button>

        <button
          onClick={() => setShowNewCustomer(false)}
          style={secondaryActionButtonStyle}
        >
          Cancelar
        </button>
      </div>
    </div>
  </div>
)}
  {customerMode === "existente" ? (
    <>
      <div style={{ position: "relative" as const }}>
        <input
          value={manualCustomerSearch}
          onChange={(e) => { setManualCustomerSearch(e.target.value); setSelectedCustomerId(""); }}
          placeholder="Buscar cliente por nombre..."
          style={inputStyle}
        />
        {manualCustomerSearch.trim() && !selectedCustomerId && (
          <div style={{ position: "absolute" as const, top: "100%", left: 0, right: 0, zIndex: 50, background: "#fff", border: `1px solid ${COLORS.border}`, borderRadius: 10, maxHeight: 200, overflowY: "auto" as const, boxShadow: "0 4px 12px rgba(0,0,0,0.12)" }}>
            {customers.filter((c) => c.name.toLowerCase().includes(manualCustomerSearch.toLowerCase())).slice(0, 20).map((c) => (
              <div key={c.id} onClick={() => { setSelectedCustomerId(c.id); setManualCustomerSearch(c.name); }} style={{ padding: "10px 14px", cursor: "pointer", borderBottom: `1px solid ${COLORS.border}`, fontSize: 14 }}>
                {c.name}{c.credit_enabled ? " (crédito)" : ""}
              </div>
            ))}
            {customers.filter((c) => c.name.toLowerCase().includes(manualCustomerSearch.toLowerCase())).length === 0 && (
              <div style={{ padding: "10px 14px", color: COLORS.muted, fontSize: 14 }}>Sin resultados</div>
            )}
          </div>
        )}
      </div>
      {selectedCustomerId && <div style={{ color: COLORS.success, fontSize: 13, marginTop: 4 }}>Cliente: {manualCustomerSearch}</div>}

      <button
        onClick={() => setShowNewCustomer(true)}
        style={secondaryActionButtonStyle}
      >
        + Cliente nuevo
      </button>
    </>
  ) : (
    <div style={{ color: COLORS.muted }}>
      Se registrará como público en general
    </div>
  )}
</div>

                <div style={fieldBlockStyle}>
                  <div style={fieldLabelStyle}>Notas</div>
                  <textarea
                    placeholder="Observaciones"
                    value={manualNotes}
                    onChange={(e) => setManualNotes(e.target.value)}
                    style={textareaStyle}
                  />
                </div>

                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" as const, alignItems: "flex-start" }}>
                  <button onClick={addManualLine} style={{ ...primaryActionButtonStyle, whiteSpace: "nowrap" as const }}>
                    + Renglón libre
                  </button>
                  {catalogProducts.length > 0 && (
                    <div style={{ position: "relative" as const, flex: 1, minWidth: 180 }}>
                      <input
                        value={productSearchManual}
                        onChange={(e) => setProductSearchManual(e.target.value)}
                        placeholder="Buscar producto del catálogo..."
                        style={inputStyle}
                      />
                      {productSearchManual.trim() && (
                        <div style={{ position: "absolute" as const, top: "100%", left: 0, right: 0, zIndex: 50, background: "#fff", border: `1px solid ${COLORS.border}`, borderRadius: 10, maxHeight: 220, overflowY: "auto" as const, boxShadow: "0 4px 12px rgba(0,0,0,0.12)" }}>
                          {catalogProducts.filter((p) => p.is_active !== false && p.name.toLowerCase().includes(productSearchManual.toLowerCase())).slice(0, 15).map((p) => (
                            <div key={p.id} onClick={() => {
                              const isPieza = !!p.fixed_piece_price;
                              setManualLines((prev) => [...prev, {
                                id: makeLineId(),
                                product: p.name,
                                kilos: "1",
                                price: String(isPieza ? p.fixed_piece_price : p.price),
                                isPieza,
                              }]);
                              setProductSearchManual("");
                            }} style={{ padding: "10px 14px", cursor: "pointer", borderBottom: `1px solid ${COLORS.border}`, fontSize: 14 }}>
                              {p.name} — {p.fixed_piece_price ? `$${p.fixed_piece_price}/pza` : `$${p.price}/kg`}
                            </div>
                          ))}
                          {catalogProducts.filter((p) => p.is_active !== false && p.name.toLowerCase().includes(productSearchManual.toLowerCase())).length === 0 && (
                            <div style={{ padding: "10px 14px", color: COLORS.muted, fontSize: 14 }}>Sin resultados — usa "Renglón libre"</div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div style={{ marginTop: 14 }}>
                  {manualLines.length === 0 ? (
                    <div style={emptyBoxStyle}>Todavía no agregas renglones</div>
                  ) : (
                    manualLines.map((line) => (
                      <div key={line.id} style={manualRowStyle}>
                        <input
                          value={line.product}
                          onChange={(e) =>
                            updateManualLine(line.id, "product", e.target.value)
                          }
                          placeholder="Producto"
                          style={inputMiniStyle}
                        />

                        <input
                          value={line.kilos}
                          onChange={(e) =>
                            updateManualLine(line.id, "kilos", e.target.value)
                          }
                          placeholder={line.isPieza ? "Piezas" : "Kilos"}
                          style={inputMiniStyle}
                        />

                        <input
                          value={line.price}
                          onChange={(e) =>
                            updateManualLine(line.id, "price", e.target.value)
                          }
                          placeholder="Precio"
                          style={inputMiniStyle}
                        />

                        <button
                          onClick={() => removeManualLine(line.id)}
                          style={dangerMiniButtonStyle}
                        >
                          X
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>

            <div style={rightColumnStyle}>
              <div style={panelStyle}>
                <div style={panelHeaderStyle}>
                  <div>
                    <h2 style={panelTitleStyle}>Resumen venta manual</h2>
                    <p style={panelSubtitleStyle}>Solo visual por ahora</p>
                  </div>
                </div>

                <div style={summaryCardStyle}>
                  <div style={summaryRowStyle}>
                    <span>Cliente</span>
                    <b>{customerMode === "existente"
  ? customers.find((c) => c.id === selectedCustomerId)?.name || "Cliente existente"
  : "Público general"}</b>
                  </div>

                  <div style={summaryRowStyle}>
                    <span>Renglones</span>
                    <b>{manualLines.length}</b>
                  </div>

                  <div style={summaryRowStyle}>
                    <span>Subtotal</span>
                    <b>${money(manualSubtotal)}</b>
                  </div>

                  {!manualConCliente && (
                    <div style={{ padding: "10px 12px", borderRadius: 10, fontSize: 13, background: "rgba(166,106,16,0.10)", border: `1px solid ${COLORS.warning}`, color: COLORS.text }}>
                      🔒 Para dar descuento, primero elige al cliente arriba. A “público general” no se le puede hacer descuento.
                    </div>
                  )}
                  <div style={{ ...summaryRowStyle, flexDirection: "column", alignItems: "stretch", gap: 8, display: manualConCliente ? "flex" : "none" }}>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button
                        onClick={() => { setManualDiscountMode("none"); setManualDiscountValue(""); }}
                        style={{ flex: 1, padding: "8px 0", borderRadius: 10, border: `1px solid ${COLORS.border}`, cursor: "pointer", fontWeight: 700, fontSize: 13, background: manualDiscountMode === "none" ? COLORS.primary : "white", color: manualDiscountMode === "none" ? "white" : COLORS.text }}
                      >Sin descuento</button>
                      <button
                        onClick={() => setManualDiscountMode("percent")}
                        style={{ flex: 1, padding: "8px 0", borderRadius: 10, border: `1px solid ${COLORS.border}`, cursor: "pointer", fontWeight: 700, fontSize: 13, background: manualDiscountMode === "percent" ? COLORS.primary : "white", color: manualDiscountMode === "percent" ? "white" : COLORS.text }}
                      >% Porcentaje</button>
                      <button
                        onClick={() => setManualDiscountMode("amount")}
                        style={{ flex: 1, padding: "8px 0", borderRadius: 10, border: `1px solid ${COLORS.border}`, cursor: "pointer", fontWeight: 700, fontSize: 13, background: manualDiscountMode === "amount" ? COLORS.primary : "white", color: manualDiscountMode === "amount" ? "white" : COLORS.text }}
                      >$ Pesos</button>
                    </div>
                    {manualDiscountMode !== "none" && (
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <span style={{ fontWeight: 600, fontSize: 14 }}>Descuento {manualDiscountMode === "percent" ? "%" : "$"}</span>
                        <input
                          type="number"
                          inputMode="decimal"
                          value={manualDiscountValue}
                          onChange={(e) => setManualDiscountValue(e.target.value)}
                          placeholder={manualDiscountMode === "percent" ? "Ej: 10" : "Ej: 50"}
                          style={{ flex: 1, padding: "8px 10px", borderRadius: 10, border: `1px solid ${COLORS.border}`, textAlign: "center" as const, fontSize: 15, fontWeight: 700 }}
                        />
                        {manualDiscountMode === "percent" && manualDiscountAmount > 0 && (
                          <span style={{ fontSize: 13, color: COLORS.muted }}>= ${money(manualDiscountAmount)}</span>
                        )}
                      </div>
                    )}
                  </div>

                  <div style={{ ...summaryRowStyle, fontSize: 18, fontWeight: 800, color: COLORS.success }}>
                    <span>Total</span>
                    <b>${money(manualTotal)}</b>
                  </div>
                </div>
                <div style={actionsGridStyle}>
  <button
    onClick={() => { setShowManualCashCalc(true); setManualCashReceived(""); }}
    style={successButtonStyle}
    disabled={saving}
  >
    💵 Cobrar efectivo
  </button>

  <button
    onClick={() => saveManualSale("tarjeta")}
    style={infoButtonStyle}
    disabled={saving}
  >
    💳 Cobrar tarjeta
  </button>

  <button
    onClick={() => saveManualSale("transferencia")}
    style={secondaryActionButtonStyle}
    disabled={saving}
  >
    📲 Transferencia
  </button>

  <button
    onClick={() => {
      const lineasOk = manualLines.length > 0 && manualLines.every((l) => l.product.trim() && Number(l.kilos || 0) > 0 && Number(l.price || 0) >= 0);
      if (!lineasOk) { alert("Revisa producto, kilos y precio en todos los renglones"); return; }
      const monto = moneyRound(manualTotal);
      if (monto <= 0) { alert("La venta no tiene monto"); return; }
      setPagoSaldoManual({ orderId: crypto.randomUUID(), monto });
    }}
    style={secondaryActionButtonStyle}
    disabled={saving}
  >
    💰 Saldo del cliente
  </button>

  <button
    onClick={saveManualCredit}
    style={warningButtonStyle}
    disabled={saving}
  >
    📋 Crédito
  </button>
</div>

                <button onClick={clearManualSale} style={dangerButtonStyle}>
                  🗑️ Limpiar venta manual
                </button>

                {/* Modal calculadora de cambio — venta manual */}
                {showManualCashCalc && (() => {
                  const totalCobrar = moneyRound(manualTotal);
                  const recibido = Number(manualCashReceived || 0);
                  const cambio = recibido - totalCobrar;
                  const QUICK_AMOUNTS = [50, 100, 200, 500, 1000];
                  return (
                    <div style={{
                      position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)",
                      display: "flex", alignItems: "center", justifyContent: "center",
                      zIndex: 10000, padding: 16,
                    }}>
                      <div style={{
                        width: "100%", maxWidth: 400, background: "white",
                        borderRadius: 18, padding: 22, boxShadow: COLORS.shadow,
                        border: `1px solid ${COLORS.border}`,
                      }}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
                          <h3 style={{ margin: 0, color: COLORS.success, fontSize: 18 }}>Cobro en efectivo</h3>
                          <button
                            onClick={() => setShowManualCashCalc(false)}
                            style={{ width: 36, height: 36, borderRadius: 999, border: "none", background: "#efe8df", color: COLORS.text, fontWeight: 800, fontSize: 16, cursor: "pointer" }}
                          >✕</button>
                        </div>

                        <div style={{ padding: 14, borderRadius: 14, background: "rgba(31,122,77,0.08)", border: `1px solid rgba(31,122,77,0.15)`, marginBottom: 14, textAlign: "center" as const }}>
                          <div style={{ color: COLORS.muted, fontSize: 13 }}>Total a cobrar</div>
                          <div style={{ fontSize: 36, fontWeight: 800, color: COLORS.success }}>${money(totalCobrar)}</div>
                        </div>

                        <div style={{ marginBottom: 10 }}>
                          <div style={{ color: COLORS.muted, fontSize: 13, fontWeight: 700, marginBottom: 6 }}>¿Con cuánto paga el cliente?</div>
                          <input
                            type="number"
                            inputMode="decimal"
                            value={manualCashReceived}
                            onChange={(e) => setManualCashReceived(e.target.value)}
                            placeholder="0"
                            autoFocus
                            style={{
                              width: "100%", padding: 14, borderRadius: 14,
                              border: `2px solid ${COLORS.success}`, boxSizing: "border-box" as const,
                              fontSize: 24, fontWeight: 700, textAlign: "center" as const,
                              outline: "none", color: COLORS.text,
                            }}
                          />
                        </div>

                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" as const, marginBottom: 14, justifyContent: "center" }}>
                          {QUICK_AMOUNTS.map((amt) => (
                            <button
                              key={amt}
                              onClick={() => setManualCashReceived(String(amt))}
                              style={{
                                padding: "8px 16px", borderRadius: 10, fontSize: 15, fontWeight: 700,
                                border: `1px solid ${COLORS.border}`, background: manualCashReceived === String(amt) ? COLORS.success : COLORS.bgSoft,
                                color: manualCashReceived === String(amt) ? "white" : COLORS.text, cursor: "pointer",
                                minWidth: 60,
                              }}
                            >
                              ${amt}
                            </button>
                          ))}
                        </div>

                        {recibido > 0 && (
                          <div style={{
                            padding: 14, borderRadius: 14, marginBottom: 14, textAlign: "center" as const,
                            background: cambio >= 0 ? "rgba(31,122,77,0.10)" : "rgba(180,35,24,0.10)",
                            border: `1px solid ${cambio >= 0 ? "rgba(31,122,77,0.2)" : "rgba(180,35,24,0.2)"}`,
                          }}>
                            <div style={{ color: COLORS.muted, fontSize: 13 }}>
                              {cambio >= 0 ? "Cambio a devolver" : "Falta por cobrar"}
                            </div>
                            <div style={{
                              fontSize: 32, fontWeight: 800,
                              color: cambio >= 0 ? COLORS.success : COLORS.danger,
                            }}>
                              ${money(Math.abs(cambio))}
                            </div>
                          </div>
                        )}

                        <div style={{ display: "flex", gap: 10 }}>
                          <button
                            onClick={() => { setShowManualCashCalc(false); saveManualSale("efectivo"); }}
                            disabled={saving}
                            style={{
                              flex: 1, padding: "14px 16px", borderRadius: 12, border: "none",
                              background: `linear-gradient(180deg, ${COLORS.success} 0%, #165a38 100%)`,
                              color: "white", fontWeight: 700, fontSize: 15, cursor: "pointer",
                              opacity: saving ? 0.65 : 1,
                            }}
                          >
                            {saving ? "Cobrando..." : "✅ Confirmar cobro"}
                          </button>
                          <button
                            onClick={() => setShowManualCashCalc(false)}
                            style={{
                              padding: "14px 16px", borderRadius: 12,
                              border: `1px solid ${COLORS.border}`, background: "white",
                              color: COLORS.text, fontWeight: 700, fontSize: 15, cursor: "pointer",
                            }}
                          >
                            Volver
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })()}
              </div>
            </div>
          </div>
        ) : tab === "historial" ? (
          <div style={mainGridStyle}>
            <div style={leftColumnStyle}>
              <div style={panelStyle}>
                <div style={panelHeaderStyle}>
                  <div>
                    <h2 style={panelTitleStyle}>Buscar ticket pagado</h2>
                    <p style={panelSubtitleStyle}>Busca por folio, ID o nombre del cliente</p>
                  </div>
                </div>

                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <input
                    placeholder="Folio TK-xxx, ID o nombre..."
                    value={historialSearch}
                    onChange={(e) => setHistorialSearch(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && searchHistorial()}
                    style={{ ...inputStyle, flex: 1 }}
                  />
                  <button
                    onClick={searchHistorial}
                    disabled={historialLoading}
                    style={{ ...primaryActionButtonStyle, whiteSpace: "nowrap" }}
                  >
                    {historialLoading ? "⏳" : "🔍 Buscar"}
                  </button>
                </div>

                <div style={{ marginTop: 14 }}>
                  <div style={miniTitleStyle}>{historialSearch.trim() ? "Resultados" : "Últimos tickets cobrados"}</div>
                  <div style={listWrapStyle}>
                    {historialResults.length === 0 ? (
                      <div style={emptyBoxStyle}>
                        {historialLoading ? "Cargando..." : "No se encontraron tickets"}
                      </div>
                    ) : (
                      historialResults.map((ticket) => (
                        <button
                          key={ticket.id}
                          onClick={() => selectHistorialTicket(ticket)}
                          style={{
                            ...searchResultCardStyle,
                            border: historialTicket?.id === ticket.id
                              ? `2px solid ${COLORS.primary}`
                              : `1px solid ${COLORS.border}`,
                          }}
                        >
                          <div style={{ textAlign: "left", minWidth: 0 }}>
                            <div style={searchTitleStyle}>{ticketFolio(ticket.id)}</div>
                            <div style={searchMetaStyle}>
                              {ticket.customer_name || "Mostrador"} · ${money(ticketTotal(ticket))}
                            </div>
                            <div style={searchMetaStyle}>
                              {ticket.paid_at
                                ? new Date(ticket.paid_at).toLocaleDateString("es-MX", {
                                    day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "America/Mexico_City"
                                  })
                                : ticket.created_at
                                ? new Date(ticket.created_at).toLocaleDateString("es-MX", {
                                    day: "2-digit", month: "short", year: "numeric", timeZone: "America/Mexico_City"
                                  })
                                : ""}
                            </div>
                          </div>
                          <div style={{
                            ...badgeStyle,
                            background: ticket.payment_status === "pagado"
                              ? "rgba(31,122,77,0.10)"
                              : ticket.payment_status === "cancelado"
                              ? "rgba(180,35,24,0.10)"
                              : "rgba(166,106,16,0.10)",
                            color: ticket.payment_status === "pagado"
                              ? COLORS.success
                              : ticket.payment_status === "cancelado"
                              ? COLORS.danger
                              : COLORS.warning,
                          }}>
                            {ticket.payment_status === "pagado" ? "💰 Pagado"
                              : ticket.payment_status === "cancelado" ? "❌ Cancelado"
                              : "📋 Crédito"}
                          </div>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </div>

            <div style={rightColumnStyle}>
              <div style={panelStyle}>
                <div style={panelHeaderStyle}>
                  <div>
                    <h2 style={panelTitleStyle}>Vista previa</h2>
                    <p style={panelSubtitleStyle}>Revisa y reimprime el ticket</p>
                  </div>
                </div>

                {!historialTicket ? (
                  <div style={emptyBoxStyle}>Selecciona un ticket para ver el detalle</div>
                ) : (
                  <>
                    <div style={ticketHeaderStyle}>
                      <div>
                        <div style={ticketTitleStyle}>{ticketFolio(historialTicket.id)}</div>
                        <div style={ticketMetaStyle}>
                          Cliente: <b>{historialTicket.customer_name || "Mostrador"}</b>
                        </div>
                        <div style={ticketMetaStyle}>
                          Estado: <b>{historialTicket.payment_status || "—"}</b>
                        </div>
                        <div style={ticketMetaStyle}>
                          Método: <b>{historialTicket.payment_method || "—"}</b>
                        </div>
                      </div>
                      <div style={ticketTotalStyle}>
                        {(historialTicket.discount_amount && historialTicket.discount_amount > 0) ? (
                          <div>
                            <div style={{ fontSize: 13, color: COLORS.muted, textDecoration: "line-through" }}>
                              ${money(ticketTotal(historialTicket))}
                            </div>
                            <div style={{ fontSize: 11, color: COLORS.danger }}>
                              -${money(historialTicket.discount_amount)} desc.
                            </div>
                            <div>${money(moneyRound(Math.max(0, ticketTotal(historialTicket) - historialTicket.discount_amount)))}</div>
                          </div>
                        ) : (
                          <>${money(ticketTotal(historialTicket))}</>
                        )}
                      </div>
                    </div>

                    <div style={{ marginTop: 12 }}>
                      {(historialTicket.order_items || []).map((item, index) => (
                        <div key={index} style={itemRowStyle}>
                          <div>
                            <div style={itemNameStyle}>{item.product}{esRegalo(item, historialTicket.notes) ? " 🎁 REGALO" : ""}</div>
                            <div style={itemMetaStyle}>
                              {itemQtyLabel(item)} · ${money(item.price)}
                            </div>
                          </div>
                          <div style={itemTotalStyle}>
                            ${money(itemLineTotal(item))}
                          </div>
                        </div>
                      ))}
                    </div>

                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14, marginTop: 16 }}>
                      <button
                        onClick={() => {
                          if (!historialTicket) return;
                          const subtotal = ticketTotal(historialTicket);
                          const disc = Number(historialTicket.discount_amount || 0);
                          const finalTotal = moneyRound(Math.max(0, subtotal - disc));
                          const ticketForPrint: TicketData = {
                            folio: ticketFolio(historialTicket.id),
                            customerName: historialTicket.customer_name,
                            cashier: cashierName || null,
                            items: (historialTicket.order_items || []).map((item: any) => ({
                              product: item.product,
                              kilos: item.kilos,
                              price: item.price,
                              quantity: item.quantity,
                              sale_type: item.sale_type,
                              is_fixed_price_piece: item.is_fixed_price_piece,
                              prepared_kilos: item.prepared_kilos,
                            })),
                            subtotal: subtotal,
                            discount: disc > 0 ? disc : undefined,
                            total: finalTotal,
                            qrData: historialTicket.id,
                            type: "cobro",
                          };
                          saldoPuntosDe(historialTicket.customer_id, historialTicket.customer_name).then((p) => smartPrintTicket({ ...ticketForPrint, puntos: p }));
                        }}
                        style={successButtonStyle}
                      >
                        🖨️ Reimprimir ticket
                      </button>

                      <button
                        onClick={() => {
                          if (!historialTicket) return;
                          const totalW = moneyRound(Math.max(0, ticketTotal(historialTicket) - Number(historialTicket.discount_amount || 0)));
                          const esCredito = ["credito", "credito_autorizado"].includes(String(historialTicket.payment_status || ""));
                          enviarPorWhatsApp(
                            celularDeCliente(historialTicket.customer_id),
                            esCredito
                              ? textoPagare({ nombre: historialTicket.customer_name, folio: ticketFolio(historialTicket.id), total: totalW, id: historialTicket.id })
                              : textoTicket({ nombre: historialTicket.customer_name, folio: ticketFolio(historialTicket.id), total: totalW, ids: [historialTicket.id] }),
                            guardarCelular(historialTicket.customer_id, { nombre: historialTicket.customer_name, ids: [historialTicket.id] })
                          );
                        }}
                        style={secondaryActionButtonStyle}
                      >
                        📲 Enviar por WhatsApp
                      </button>

                      <button
                        onClick={() => {
                          if (!historialTicket) return;
                          const subtotal2 = ticketTotal(historialTicket);
                          const disc2 = Number(historialTicket.discount_amount || 0);
                          const finalTotal2 = moneyRound(Math.max(0, subtotal2 - disc2));
                          const creditTicket: TicketData = {
                            folio: ticketFolio(historialTicket.id),
                            customerName: historialTicket.customer_name,
                            cashier: cashierName || null,
                            attendant: null,
                            items: (historialTicket.order_items || []).map((item: any) => ({
                              product: item.product,
                              kilos: item.kilos,
                              price: item.price,
                              quantity: item.quantity,
                              sale_type: item.sale_type,
                              is_fixed_price_piece: item.is_fixed_price_piece,
                              prepared_kilos: item.prepared_kilos,
                            })),
                            subtotal: subtotal2,
                            discount: disc2 > 0 ? disc2 : undefined,
                            total: finalTotal2,
                            paymentMethod: historialTicket.payment_method || "efectivo",
                            qrData: historialTicket.id,
                            type: "cobro",
                          };
                          smartPrintCreditTicket(creditTicket);
                        }}
                        style={infoButtonStyle}
                      >
                        🧾 Reimprimir con pagaré
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>
        ) : null}

        {showRecargaSaldo && <RecargaSaldoModal clientes={customers} onClose={() => setShowRecargaSaldo(false)} />}
        {showAdelanto && <AdelantoModal clientes={customers} cajera={cashierName} onClose={() => setShowAdelanto(false)} />}
        {canjePorAutorizar && selectedTicket?.customer_id && (
          <CanjePuntosModal
            customerId={selectedTicket.customer_id}
            customerName={selectedTicket.customer_name || "Cliente"}
            orderId={selectedTicket.id}
            puntos={canjePorAutorizar.puntos}
            regalo={canjePorAutorizar.etiqueta}
            onAutorizado={() => { setRegaloElegido(null); setPuntosACanjear(canjePorAutorizar.puntos); setCanjePorAutorizar(null); setPuntosEscritos(""); }}
            onClose={() => setCanjePorAutorizar(null)}
          />
        )}
        {showSaldoMixto && selectedTicket && Number(mixedSaldo || 0) > 0 && (
          <PagoSaldoModal
            clientes={customers}
            clienteDelTicket={selectedTicket.customer_id && selectedTicket.customer_name !== "MOSTRADOR" ? { id: selectedTicket.customer_id, name: selectedTicket.customer_name || "Cliente" } : null}
            orderId={selectedTicket.id}
            monto={moneyRound(Number(mixedSaldo || 0))}
            cobrar={async () => {
              const id = selectedTicket.id;
              await markTicketPaidMixed();
              // Se confirma contra la base de datos que el ticket quedó cobrado como pago mixto
              for (let intento = 0; intento < 3; intento++) {
                const { data, error } = await supabase.from("orders").select("payment_status, payment_method").eq("id", id).maybeSingle();
                if (!error && data) return data.payment_status === "pagado" && data.payment_method === "mixto" ? "pagado" : "no_pagado";
                await new Promise((r) => setTimeout(r, 800));
              }
              return "desconocido";
            }}
            onClose={() => setShowSaldoMixto(false)}
          />
        )}
        {showPagoSaldo && selectedTicket && (
          <PagoSaldoModal
            clientes={customers}
            clienteDelTicket={selectedTicket.customer_id && selectedTicket.customer_name !== "MOSTRADOR" ? { id: selectedTicket.customer_id, name: selectedTicket.customer_name || "Cliente" } : null}
            orderId={selectedTicket.id}
            monto={moneyRound(combinedFinalTotal())}
            cobrar={async () => {
              const id = selectedTicket.id;
              await markTicketPaid("saldo");
              // Se confirma contra la base de datos cómo quedó el ticket
              for (let intento = 0; intento < 3; intento++) {
                const { data, error } = await supabase.from("orders").select("payment_status, payment_method").eq("id", id).maybeSingle();
                if (!error && data) return data.payment_status === "pagado" && data.payment_method === "saldo" ? "pagado" : "no_pagado";
                await new Promise((r) => setTimeout(r, 800));
              }
              return "desconocido";
            }}
            onClose={() => setShowPagoSaldo(false)}
          />
        )}

        {pagoSaldoManual && (
          <PagoSaldoModal
            clientes={customers}
            clienteDelTicket={customerMode === "existente" && selectedCustomerId ? (() => { const c = customers.find((x) => x.id === selectedCustomerId); return c ? { id: c.id, name: c.name } : null; })() : null}
            orderId={pagoSaldoManual.orderId}
            monto={pagoSaldoManual.monto}
            cobrar={async () => {
              const id = pagoSaldoManual.orderId;
              await saveManualSale("saldo", id);
              for (let intento = 0; intento < 3; intento++) {
                const { data, error } = await supabase.from("orders").select("payment_status, payment_method").eq("id", id).maybeSingle();
                if (!error) return data && data.payment_status === "pagado" && data.payment_method === "saldo" ? "pagado" : "no_pagado";
                await new Promise((r) => setTimeout(r, 800));
              }
              return "desconocido";
            }}
            onClose={() => setPagoSaldoManual(null)}
          />
        )}

        {/* Venta manual registrada: total, cambio y envío del ticket por WhatsApp */}
        {ventaManualLista && (
          <div style={printOverlayStyle}>
            <div style={{ ...printModalStyle, maxWidth: 420, display: "grid", gap: 12 }}>
              <div style={{ fontSize: 22, fontWeight: 900, color: COLORS.text }}>✅ Venta manual registrada</div>
              <div style={{ color: COLORS.muted }}>{ventaManualLista.nombre} · {ticketFolio(ventaManualLista.id)}</div>
              <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 900, fontSize: 20, color: COLORS.text }}>
                <span>TOTAL</span><span>${money(ventaManualLista.total)}</span>
              </div>
              {ventaManualLista.recibido > 0 && (
                <>
                  <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700, color: COLORS.text }}>
                    <span>PAGADO CON</span><span>${money(ventaManualLista.recibido)}</span>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 900, fontSize: 22, padding: "8px 10px", borderRadius: 8, background: "#e8f3ec", color: "#1f5c3b" }}>
                    <span>CAMBIO</span><span>${money(Math.max(0, ventaManualLista.recibido - ventaManualLista.total))}</span>
                  </div>
                </>
              )}
              <button
                onClick={() => {
                  const v = ventaManualLista;
                  enviarPorWhatsApp(celularDeCliente(v.customerId), textoTicket({ nombre: v.nombre, folio: ticketFolio(v.id), total: v.total, ids: [v.id] }), guardarCelular(v.customerId, { nombre: v.nombre, ids: [v.id] }));
                }}
                style={successButtonStyle}
              >
                📲 Enviar ticket por WhatsApp
              </button>
              <button onClick={() => setVentaManualLista(null)} style={secondaryActionButtonStyle}>Cerrar</button>
            </div>
          </div>
        )}

        {/* Modal ticket crédito con pagaré — global, funciona desde cualquier tab */}
        {showCreditPrint && creditPrintTicket && (
          <div style={printOverlayStyle}>
            <div style={{ ...printModalStyle, maxWidth: 440 }}>
              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 12 }}>
                <button
                  onClick={async () => {
                    if (!creditPrintTicket) return;
                    await smartPrintCreditTicket(creditPrintTicket);
                  }}
                  style={successButtonStyle}
                >
                  Imprimir pagaré
                </button>
                <button
                  onClick={() => {
                    if (!creditPrintTicket) return;
                    // qrData trae el id real del pedido (folio es el texto corto TK-…)
                    const idPedido = String(creditPrintTicket.qrData || "");
                    if (!idPedido) { alert("No se encontró el pedido de este pagaré."); return; }
                    enviarPorWhatsApp(
                      celularDePedido(idPedido),
                      textoPagare({ nombre: creditPrintTicket.customerName, folio: ticketFolio(idPedido), total: Number(creditPrintTicket.total || 0), id: idPedido }),
                      guardarCelularDePedido(idPedido)
                    );
                  }}
                  style={secondaryActionButtonStyle}
                >
                  📲 Mandar pagaré por WhatsApp
                </button>
                <button
                  onClick={() => {
                    setShowCreditPrint(false);
                    setCreditPrintTicket(null);
                    setSelectedTicket(null);
                  }}
                  style={secondaryActionButtonStyle}
                >
                  Cerrar
                </button>
              </div>

              {["NEGOCIO", "CLIENTE"].map((copy) => (
                <div key={copy} style={{ fontFamily: "monospace", fontSize: 13, color: "#000", maxWidth: 320, margin: "0 auto 16px", padding: 14, border: "2px dashed #999", borderRadius: 8, background: "#fff" }}>
                  <div style={{ textAlign: "center", marginBottom: 8 }}>
                    <img
                      src="/logo.png"
                      alt="Sergio's Carnicería"
                      style={{ width: 120, height: "auto", marginBottom: 4 }}
                    />
                    <div style={{ fontWeight: 900, fontSize: 15, color: "#000" }}>SERGIO&apos;S CARNICERÍA</div>
                    <div style={{ fontSize: 11, color: "#333" }}>sergioscarniceria.com</div>
                  </div>

                  <div style={{ textAlign: "center", background: "#e8e8e8", padding: "5px 8px", borderRadius: 4, fontWeight: 800, fontSize: 14, margin: "6px 0", color: "#000" }}>
                    CRÉDITO ({copy})
                  </div>

                  <div style={{ borderTop: "1px dashed #000", margin: "6px 0" }} />

                  <div style={{ marginBottom: 4, color: "#000" }}>
                    <b>Folio:</b> {creditPrintTicket.folio}
                  </div>
                  <div style={{ marginBottom: 4, color: "#000" }}>
                    <b>Cliente:</b> {creditPrintTicket.customerName || "—"}
                  </div>
                  <div style={{ marginBottom: 4, color: "#000" }}>
                    <b>Fecha:</b> {new Date().toLocaleDateString("es-MX")}
                  </div>
                  {creditPrintTicket.dueDate && (
                    <div style={{ marginBottom: 4, color: "#000" }}>
                      <b>Vence:</b> {creditPrintTicket.dueDate} ({creditPrintTicket.creditDays || 7} días)
                    </div>
                  )}

                  <div style={{ borderTop: "1px dashed #000", margin: "6px 0" }} />

                  {(creditPrintTicket.items || []).map((item, i) => {
                    const isPieza = item.sale_type === "pieza" && item.is_fixed_price_piece;
                    const qty = isPieza ? Number(item.quantity || 0) : Number(item.prepared_kilos || item.kilos || 0);
                    const lineTotal = qty * Number(item.price || 0);
                    return (
                      <div key={i} style={{ marginBottom: 6, color: "#000" }}>
                        <div style={{ fontWeight: 800 }}>{item.product}</div>
                        <div style={{ display: "flex", justifyContent: "space-between" }}>
                          <span>{qty} {isPieza ? "pza" : "kg"} x ${money(item.price)}</span>
                          <span style={{ fontWeight: 700 }}>${money(lineTotal)}</span>
                        </div>
                        {item.discountedPrice != null && (
                          <div style={{ fontWeight: 800 }}>Con descuento: ${item.discountedPrice.toFixed(2)}/{isPieza ? "pza" : "kg"}</div>
                        )}
                      </div>
                    );
                  })}
                  {Number(creditPrintTicket.discount || 0) > 0 && (
                    <div style={{ color: "#000", marginBottom: 4 }}>
                      <div style={{ display: "flex", justifyContent: "space-between" }}><span>Subtotal</span><span>${money(creditPrintTicket.subtotal)}</span></div>
                      <div style={{ display: "flex", justifyContent: "space-between" }}><span>Descuento</span><span>-${money(Number(creditPrintTicket.discount || 0))}</span></div>
                    </div>
                  )}

                  <div style={{ borderTop: "1px dashed #000", margin: "6px 0" }} />

                  <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 900, fontSize: 18, margin: "8px 0", color: "#000" }}>
                    <span>TOTAL</span>
                    <span>${money(creditPrintTicket.total)}</span>
                  </div>

                  <div style={{ display: "flex", justifyContent: "space-between", margin: "2px 0", color: "#000" }}>
                    <span>Método:</span>
                    <span style={{ fontWeight: 800 }}>CRÉDITO</span>
                  </div>

                  {/* PAGARÉ */}
                  <div style={{ borderTop: "3px solid #000", margin: "12px 0 6px" }} />
                  <div style={{ textAlign: "center", fontSize: 18, fontWeight: 900, letterSpacing: 3, margin: "6px 0", color: "#000" }}>
                    PAGARÉ
                  </div>
                  <div style={{ borderTop: "3px solid #000", margin: "6px 0" }} />

                  <p style={{ margin: "6px 0", fontSize: 12, color: "#000" }}>
                    Debo y pagaré incondicionalmente a la orden de:
                  </p>
                  <p style={{ fontWeight: 900, fontSize: 14, margin: "4px 0", color: "#000" }}>
                    SERGIO VEGA MARIN
                  </p>
                  <p style={{ margin: "4px 0", fontSize: 12, color: "#000" }}>
                    La cantidad de:
                  </p>
                  <p style={{ fontWeight: 900, fontSize: 20, margin: "6px 0", textAlign: "center", color: "#000" }}>
                    ${money(creditPrintTicket.total)} MXN
                  </p>
                  <p style={{ margin: "4px 0", fontSize: 11, color: "#000" }}>
                    Pagadero a más tardar el día <b>{creditPrintTicket.dueDate || "—"}</b> en el domicilio del acreedor.
                  </p>

                  <div style={{ margin: "24px 0 8px", textAlign: "center" }}>
                    <div style={{ width: "70%", margin: "0 auto 4px", borderBottom: "2px solid #000", height: 35 }} />
                    <div style={{ fontSize: 12, color: "#000" }}>Firma del deudor</div>
                    <div style={{ fontSize: 12, fontWeight: 800, color: "#000" }}>{creditPrintTicket.customerName || "—"}</div>
                  </div>

                  <div style={{ textAlign: "center", margin: "8px 0" }}>
                    <img
                      src={`https://api.qrserver.com/v1/create-qr-code/?size=120x120&data=${encodeURIComponent(creditPrintTicket.qrData || "")}`}
                      alt="QR"
                      style={{ width: 90, height: 90 }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

const loadingPageStyle: React.CSSProperties = {
  minHeight: "100vh",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  background: `linear-gradient(180deg, ${COLORS.bgSoft} 0%, ${COLORS.bg} 100%)`,
  fontFamily: "Arial, sans-serif",
};

const loadingCardStyle: React.CSSProperties = {
  padding: 20,
  borderRadius: 18,
  background: COLORS.card,
  border: `1px solid ${COLORS.border}`,
  boxShadow: COLORS.shadow,
};

const pageStyle: React.CSSProperties = {
  minHeight: "100vh",
  padding: 16,
  background: `linear-gradient(180deg, ${COLORS.bgSoft} 0%, ${COLORS.bg} 100%)`,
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
  maxWidth: 1480,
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

const tabsCardStyle: React.CSSProperties = {
  display: "flex",
  gap: 10,
  flexWrap: "wrap",
  background: COLORS.card,
  border: `1px solid ${COLORS.border}`,
  borderRadius: 22,
  padding: 12,
  boxShadow: COLORS.shadow,
  marginBottom: 20,
};

const tabButtonStyle: React.CSSProperties = {
  padding: "16px 24px",
  borderRadius: 14,
  border: "none",
  cursor: "pointer",
  fontWeight: 800,
  fontSize: 16,
  minHeight: 52,
};

const mainGridStyle: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "minmax(0, 1.1fr) minmax(360px, 0.9fr)",
  gap: 20,
  alignItems: "start",
};

const leftColumnStyle: React.CSSProperties = {
  display: "grid",
  gap: 20,
};

const rightColumnStyle: React.CSSProperties = {
  display: "grid",
  gap: 20,
};

const panelStyle: React.CSSProperties = {
  background: COLORS.card,
  border: `1px solid ${COLORS.border}`,
  borderRadius: 24,
  padding: 18,
  boxShadow: COLORS.shadow,
};

const panelHeaderStyle: React.CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "flex-start",
  gap: 12,
  marginBottom: 14,
};

const panelTitleStyle: React.CSSProperties = {
  margin: 0,
  color: COLORS.text,
};

const panelSubtitleStyle: React.CSSProperties = {
  margin: "6px 0 0 0",
  color: COLORS.muted,
  fontSize: 14,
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

const primaryActionButtonStyle: React.CSSProperties = {
  padding: "18px 20px",
  borderRadius: 16,
  border: "none",
  background: `linear-gradient(180deg, ${COLORS.primary} 0%, ${COLORS.primaryDark} 100%)`,
  color: "white",
  cursor: "pointer",
  fontWeight: 800,
  fontSize: 16,
  minHeight: 56,
  boxShadow: "0 8px 18px rgba(123, 34, 24, 0.20)",
};

const secondaryActionButtonStyle: React.CSSProperties = {
  padding: "16px 20px",
  borderRadius: 16,
  border: `1px solid ${COLORS.border}`,
  background: "white",
  color: COLORS.text,
  cursor: "pointer",
  fontWeight: 700,
  fontSize: 15,
  minHeight: 52,
};

const successButtonStyle: React.CSSProperties = {
  padding: "18px 20px",
  borderRadius: 16,
  border: "none",
  background: "rgba(31,122,77,0.15)",
  color: COLORS.success,
  cursor: "pointer",
  fontWeight: 800,
  fontSize: 16,
  minHeight: 56,
};

const infoButtonStyle: React.CSSProperties = {
  padding: "18px 20px",
  borderRadius: 16,
  border: "none",
  background: "rgba(53,92,125,0.15)",
  color: COLORS.info,
  cursor: "pointer",
  fontWeight: 800,
  fontSize: 16,
  minHeight: 56,
};

const warningButtonStyle: React.CSSProperties = {
  padding: "18px 20px",
  borderRadius: 16,
  border: "none",
  background: "rgba(166,106,16,0.15)",
  color: COLORS.warning,
  cursor: "pointer",
  fontWeight: 800,
  fontSize: 16,
  minHeight: 56,
};

const dangerButtonStyle: React.CSSProperties = {
  width: "100%",
  marginTop: 12,
  padding: "18px 20px",
  borderRadius: 16,
  border: "none",
  background: "rgba(180,35,24,0.10)",
  color: COLORS.danger,
  cursor: "pointer",
  fontWeight: 800,
  fontSize: 16,
  minHeight: 56,
};

const secondaryButtonStyle: React.CSSProperties = {
  display: "inline-block",
  padding: "14px 20px",
  borderRadius: 14,
  border: `1px solid ${COLORS.border}`,
  background: "rgba(255,255,255,0.75)",
  color: COLORS.text,
  textDecoration: "none",
  fontWeight: 700,
  fontSize: 15,
  minHeight: 48,
};

const listWrapStyle: React.CSSProperties = {
  display: "grid",
  gap: 10,
};

const searchResultCardStyle: React.CSSProperties = {
  width: "100%",
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  gap: 12,
  padding: 18,
  borderRadius: 16,
  border: `1px solid ${COLORS.border}`,
  background: COLORS.bgSoft,
  cursor: "pointer",
  minHeight: 72,
};

const searchTitleStyle: React.CSSProperties = {
  fontWeight: 800,
  color: COLORS.text,
  fontSize: 17,
};

const searchMetaStyle: React.CSSProperties = {
  color: COLORS.muted,
  fontSize: 14,
  marginTop: 4,
};

const badgeStyle: React.CSSProperties = {
  display: "inline-block",
  padding: "10px 16px",
  borderRadius: 999,
  fontSize: 14,
  fontWeight: 700,
  background: "rgba(123, 34, 24, 0.10)",
  color: COLORS.primary,
  flexShrink: 0,
  minHeight: 40,
};

const miniTitleStyle: React.CSSProperties = {
  color: COLORS.text,
  fontWeight: 800,
  marginBottom: 10,
  fontSize: 18,
};

const ticketHeaderStyle: React.CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "flex-start",
  gap: 12,
  padding: 14,
  borderRadius: 18,
  background: COLORS.bgSoft,
  border: `1px solid ${COLORS.border}`,
  marginBottom: 14,
};

const ticketTitleStyle: React.CSSProperties = {
  color: COLORS.text,
  fontWeight: 800,
  fontSize: 22,
  lineHeight: 1.1,
};

const ticketMetaStyle: React.CSSProperties = {
  color: COLORS.muted,
  fontSize: 14,
  marginTop: 6,
};

const ticketTotalStyle: React.CSSProperties = {
  padding: "16px 20px",
  borderRadius: 16,
  background: COLORS.primary,
  color: "white",
  fontWeight: 800,
  fontSize: 26,
  whiteSpace: "nowrap",
};

const itemRowStyle: React.CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "flex-start",
  gap: 12,
  padding: 14,
  background: COLORS.bgSoft,
  border: `1px solid ${COLORS.border}`,
  borderRadius: 16,
  marginBottom: 10,
};

const itemNameStyle: React.CSSProperties = {
  color: COLORS.text,
  fontWeight: 700,
  fontSize: 16,
};

const itemMetaStyle: React.CSSProperties = {
  color: COLORS.muted,
  fontSize: 13,
  marginTop: 4,
};

const itemTotalStyle: React.CSSProperties = {
  color: COLORS.text,
  fontWeight: 800,
  whiteSpace: "nowrap",
};

const summaryCardStyle: React.CSSProperties = {
  background: COLORS.bgSoft,
  border: `1px solid ${COLORS.border}`,
  borderRadius: 18,
  padding: 14,
  display: "grid",
  gap: 10,
};

const summaryRowStyle: React.CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  gap: 12,
  color: COLORS.text,
};

const inputStyle: React.CSSProperties = {
  width: "100%",
  padding: 16,
  borderRadius: 16,
  border: `1px solid ${COLORS.border}`,
  boxSizing: "border-box",
  outline: "none",
  background: "rgba(255,255,255,0.82)",
  color: COLORS.text,
  fontSize: 17,
  minHeight: 52,
};

const textareaStyle: React.CSSProperties = {
  width: "100%",
  minHeight: 110,
  padding: 14,
  borderRadius: 16,
  border: `1px solid ${COLORS.border}`,
  boxSizing: "border-box",
  outline: "none",
  background: "rgba(255,255,255,0.82)",
  color: COLORS.text,
  fontSize: 15,
  resize: "vertical",
};

const manualRowStyle: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "minmax(0, 1.4fr) 120px 120px auto",
  gap: 10,
  alignItems: "center",
  padding: 12,
  background: COLORS.bgSoft,
  border: `1px solid ${COLORS.border}`,
  borderRadius: 16,
  marginBottom: 10,
};

const inputMiniStyle: React.CSSProperties = {
  width: "100%",
  padding: 14,
  borderRadius: 14,
  border: `1px solid ${COLORS.border}`,
  boxSizing: "border-box",
  outline: "none",
  background: "white",
  color: COLORS.text,
  fontSize: 16,
  minHeight: 48,
};

const dangerMiniButtonStyle: React.CSSProperties = {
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

const emptyBoxStyle: React.CSSProperties = {
  padding: 16,
  borderRadius: 18,
  background: COLORS.bgSoft,
  border: `1px dashed ${COLORS.border}`,
  color: COLORS.muted,
};

const actionsGridStyle: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "1fr 1fr",
  gap: 14,
  marginTop: 16,
};

const mayoreoBadgeStyle: React.CSSProperties = {
  padding: "10px 14px",
  borderRadius: 14,
  background: "rgba(166,106,16,0.12)",
  color: COLORS.warning,
  fontWeight: 600,
  fontSize: 14,
  marginTop: 12,
};

const discountSectionStyle: React.CSSProperties = {
  marginTop: 14,
  padding: 14,
  borderRadius: 18,
  background: COLORS.bgSoft,
  border: `1px solid ${COLORS.border}`,
};

const discountTabStyle: React.CSSProperties = {
  padding: "12px 16px",
  borderRadius: 14,
  border: `1px solid ${COLORS.border}`,
  cursor: "pointer",
  fontWeight: 700,
  fontSize: 14,
  minHeight: 48,
};

const discountSummaryStyle: React.CSSProperties = {
  marginTop: 14,
  padding: 14,
  borderRadius: 18,
  background: COLORS.bgSoft,
  border: `1px solid ${COLORS.border}`,
  display: "grid",
  gap: 8,
};

const printOverlayStyle: React.CSSProperties = {
  position: "fixed",
  inset: 0,
  background: "rgba(0,0,0,0.4)",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  zIndex: 9999,
  padding: 16,
};

const printModalStyle: React.CSSProperties = {
  width: "100%",
  maxWidth: 420,
  maxHeight: "90vh",
  overflowY: "auto",
  background: "white",
  borderRadius: 20,
  padding: 20,
  boxShadow: COLORS.shadow,
  border: `1px solid ${COLORS.border}`,
};