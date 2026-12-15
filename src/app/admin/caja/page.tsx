"use client";

import Link from "next/link";
import { itemSubtotal } from "@/lib/itemSubtotal";
import { reponerInventarioDeVenta } from "@/lib/inventory";
import { useEffect, useMemo, useState, useCallback, useRef } from "react";
import { getSupabaseClient } from "@/lib/supabase";
import { verificarCodigoEmpleado } from "@/lib/verificar-codigo";
import { getCaja, setCajaEquipo, otraCaja, esClaveAdmin, type NumCaja } from "@/lib/caja";
import { getModoWhatsApp, setModoWhatsApp, type ModoWhatsApp } from "@/lib/whatsappEnvio";
import * as XLSX from "xlsx";
import { printCashCut, smartPrintTicket, type CashCutData, type TicketData } from "@/lib/printer";
import { logAudit } from "@/lib/audit-log";
import PrinterButton from "@/components/PrinterButton";
import { moneyRound } from "@/lib/money";
// jsPDF se carga desde CDN (el paquete npm falla en build con Turbopack/fflate)
function loadJsPDF(): Promise<any> {
  return new Promise((resolve, reject) => {
    if ((window as any).jspdf) { resolve((window as any).jspdf.jsPDF); return; }
    const cdns = [
      "https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.2/jspdf.umd.min.js",
      "https://unpkg.com/jspdf@2.5.2/dist/jspdf.umd.min.js",
      "https://cdn.jsdelivr.net/npm/jspdf@2.5.2/dist/jspdf.umd.min.js",
    ];
    let idx = 0;
    function tryNext() {
      if (idx >= cdns.length) { reject(new Error("No se pudo cargar jsPDF desde ningún CDN")); return; }
      const s = document.createElement("script");
      s.src = cdns[idx++];
      s.onload = () => {
        if ((window as any).jspdf) resolve((window as any).jspdf.jsPDF);
        else tryNext();
      };
      s.onerror = () => tryNext();
      document.head.appendChild(s);
    }
    tryNext();
  });
}

// ─── Types ─────────────────────────────────────────────────────
type Movement = {
  id: string;
  type: string | null;
  source: string | null;
  amount: number | null;
  payment_method: string | null;
  created_at: string | null;
  reference_id?: string | null;
  cashier_name?: string | null;
  is_cancelled?: boolean | null;
  cancel_reason?: string | null;
  cancelled_by?: string | null;
  cancelled_at?: string | null;
  payment_method_original?: string | null;
  payment_method_changed_at?: string | null;
  payment_method_changed_by?: string | null;
  payment_method_change_reason?: string | null;
  cash_received?: number | null;
  change_given?: number | null;
  delivery_person?: string | null;
  delivery_cash_received_at?: string | null;
  delivery_change_out?: number | null;
  caja?: number | null;
};

type OrderItem = {
  id: string;
  product: string;
  kilos?: number | null;
  price?: number | null;
  quantity?: number | null;
  sale_type?: string | null;
  prepared_kilos?: number | null;
  is_fixed_price_piece?: boolean | null;
};

type CashClosure = {
  id: string;
  caja?: number | null;
  closure_date: string;
  expected_cash: number | null;
  counted_cash: number | null;
  difference: number | null;
  notes?: string | null;
  created_at?: string | null;
  total_sales?: number | null;
  total_cxc?: number | null;
  total_card?: number | null;
  total_transfer?: number | null;
  total_general?: number | null;
  // Denominaciones (Fase 1)
  bills_1000?: number | null;
  bills_500?: number | null;
  bills_200?: number | null;
  bills_100?: number | null;
  bills_50?: number | null;
  bills_20?: number | null;
  coins_20?: number | null;
  coins_10?: number | null;
  coins_5?: number | null;
  coins_2?: number | null;
  coins_1?: number | null;
  coins_050?: number | null;
  total_expenses?: number | null;
  initial_amount?: number | null;
  closed_by?: string | null;
};

type CashOpening = {
  id: string;
  opening_date: string;
  initial_amount: number;
  bills_1000: number;
  bills_500: number;
  bills_200: number;
  bills_100: number;
  bills_50: number;
  bills_20: number;
  coins_20: number;
  coins_10: number;
  coins_5: number;
  coins_2: number;
  coins_1: number;
  coins_050: number;
  notes?: string | null;
};

type CashExpense = {
  id: string;
  expense_date: string;
  concept: string;
  amount: number;
  category: string;
  notes?: string | null;
  created_at?: string | null;
  payment_method?: string | null;
};

type Tab = "resumen" | "apertura" | "gastos" | "reconteo" | "cierre" | "historial" | "reportes";

// ─── Colors ────────────────────────────────────────────────────
const C = {
  bg: "#f7f1e8",
  bgSoft: "#fbf8f3",
  card: "rgba(255,255,255,0.82)",
  cardStrong: "rgba(255,255,255,0.92)",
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

// ─── Helpers ───────────────────────────────────────────────────
function money(v?: number | null) {
  return String(Math.ceil(Number(v || 0)));
}

function browserPrintCashCut(data: CashCutData) {
  const row = (label: string, value: string, bold = false) =>
    `<tr><td${bold ? ' style="font-weight:900"' : ""}>${label}</td><td style="text-align:right;${bold ? "font-weight:900" : ""}">${value}</td></tr>`;
  const sep = `<tr><td colspan="2" style="border-top:2px dashed #000;padding:4px 0"></td></tr>`;
  const header = (title: string) => `<tr><td colspan="2" style="font-weight:900;font-size:14px;padding:8px 0 4px">${title}</td></tr>${sep}`;

  let expensesHtml = "";
  if (data.expensesList && data.expensesList.length > 0) {
    for (const e of data.expensesList) {
      expensesHtml += row(e.concept, `-$${money(e.amount)}`);
    }
    expensesHtml += sep;
  }

  const html = `<!DOCTYPE html><html><head><title>Corte de Caja</title>
<style>
  @page{size:80mm auto;margin:0}
  *{margin:0;padding:0;box-sizing:border-box}
  body{font-family:'Courier New',Consolas,monospace;font-size:13px;font-weight:700;width:80mm;padding:4mm;color:#000;-webkit-print-color-adjust:exact}
  h1{font-size:20px;text-align:center;margin-bottom:2px;font-weight:900}
  h2{font-size:16px;text-align:center;margin-bottom:8px;font-weight:800}
  table{width:100%;border-collapse:collapse}
  td{padding:3px 0;vertical-align:top;font-weight:700}
  .sep2{border-top:3px double #000;margin:6px 0}
</style></head><body>
  <h1>SERGIO'S CARNICERIA</h1>
  <h2>${data.type === "cierre" ? "CORTE DE CAJA" : "CORTE PARCIAL"}</h2>
  <div class="sep2"></div>
  <table>
    ${row("Fecha:", data.date)}
    ${row("Hora:", data.time)}
    ${data.cashier ? row("Cajera:", data.cashier) : ""}
  </table>
  <div class="sep2"></div>
  ${data.fondoInicial != null ? `<table>${row("Fondo inicial:", "$" + money(data.fondoInicial))}${sep}</table>` : ""}
  <table>
    ${header("RESUMEN DE VENTAS")}
    ${row("Tickets:", String(data.ticketCount))}
    ${row("Total ventas:", "$" + money(data.totalSales), true)}
  </table>
  <table>
    ${header("DESGLOSE POR METODO")}
    ${row("Efectivo:", "$" + money(data.totalCash))}
    ${row("Tarjeta:", "$" + money(data.totalCard))}
    ${row("Transferencia:", "$" + money(data.totalTransfer))}
  </table>
  <table>
    ${header("CREDITO (CxC)")}
    ${data.creditoNuevo != null ? row("Credito nuevo:", "$" + money(data.creditoNuevo)) : ""}
    ${data.cobrosCxC != null ? row("Cobros CxC:", "$" + money(data.cobrosCxC)) : ""}
    ${data.creditoNuevo == null && data.cobrosCxC == null ? row("Total CxC:", "$" + money(data.totalCxC)) : ""}
  </table>
  ${data.cancelaciones && data.cancelaciones > 0 ? `<table>
    ${header("CANCELACIONES")}
    ${row("Tickets cancelados:", String(data.cancelaciones))}
    ${row("Monto cancelado:", "$" + money(data.montoCancelado ?? 0))}
  </table>` : ""}
  <table>
    ${header("GASTOS / SALIDAS")}
    ${expensesHtml}
    ${row("Total gastos:", "-$" + money(data.totalExpenses), true)}
  </table>
  ${data.retiros && data.retiros.length > 0 ? `<table>
    ${header("RETIROS DE EFECTIVO")}
    ${data.retiros.map((r) => row(`${r.hora}${r.nota ? " " + r.nota : ""}`, "-$" + money(r.monto))).join("")}
    ${row("Total retirado:", "-$" + money(data.totalRetiros ?? 0), true)}
  </table>` : ""}
  <table>
    ${header("CAJA")}
    ${row("Efectivo esperado:", "$" + money(data.expectedCash))}
    ${data.countedCash !== undefined ? row("Efectivo contado:", "$" + money(data.countedCash)) : ""}
    ${data.countedCash !== undefined ? row("Diferencia:", ((data.difference ?? 0) >= 0 ? "+" : "") + "$" + money(data.difference ?? 0), true) : ""}
  </table>
  <div class="sep2"></div>
  <div style="text-align:center;font-weight:900;font-size:16px;margin:8px 0">
    ${data.type === "cierre" ? "CAJA CERRADA" : "CORTE PARCIAL"}
  </div>
</body></html>`;

  const win = window.open("", "_blank", "width=350,height=700");
  if (win) {
    win.document.write(html);
    win.document.close();
    win.addEventListener("afterprint", () => win.close());
    setTimeout(() => win.print(), 300);
  }
}

function todayStr() {
  const n = new Date();
  return `${n.getFullYear()}-${`${n.getMonth() + 1}`.padStart(2, "0")}-${`${n.getDate()}`.padStart(2, "0")}`;
}

// Convierte "YYYY-MM-DD" a ISO UTC respetando zona horaria de México (UTC-6, sin horario de verano desde 2022)
function mxToISO(dateStr: string, time: "start" | "end") {
  const clock = time === "start" ? "00:00:00" : "23:59:59";
  return new Date(`${dateStr}T${clock}-06:00`).toISOString();
}

// Normaliza un timestamp de Supabase a Date correcto.
// cash_movements usa "timestamp without time zone" → llega sin "Z", JS lo parsea como local del navegador.
// Agregamos "Z" para que lo trate como UTC (Supabase lo guarda en UTC).
function safeDate(v?: string | null): Date | null {
  if (!v) return null;
  const s = String(v);
  // Si ya tiene offset (Z, +, -06:00, etc.) no tocar
  const d = new Date(s.match(/[Z+]|(?<!\d)-\d{2}:\d{2}$/) ? s : s + "Z");
  return isNaN(d.getTime()) ? null : d;
}

// Hora en formato México: "02:35 p.m."
function mxTime(v?: string | null): string {
  const d = safeDate(v);
  if (!d) return "—";
  return d.toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit", timeZone: "America/Mexico_City" });
}

// Hora en formato 24h "HH:MM" para comparaciones
function mxTime24(v?: string | null): string {
  const d = safeDate(v);
  if (!d) return "";
  return d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "America/Mexico_City" });
}

function fmtDateTime(v?: string | null) {
  const d = safeDate(v);
  if (!d) return "—";
  return d.toLocaleString("es-MX", { timeZone: "America/Mexico_City" });
}

function fmtDate(v?: string | null) {
  if (!v) return "—";
  const d = new Date(v + "T12:00:00");
  return isNaN(d.getTime()) ? v : d.toLocaleDateString("es-MX", { weekday: "short", day: "numeric", month: "short", timeZone: "America/Mexico_City" });
}

/** Lo que se escribió como nota al registrar un retiro (sin el prefijo fijo). */
function notaRetiro(v?: string | null): string {
  return String(v || "").replace(/^Retiro de efectivo:?\s*/i, "").trim();
}

function typeName(t?: string | null) {
  if (t === "cxc_pago") return "Cobro CxC";
  if (t === "venta") return "Venta";
  if (t === "gasto") return "Gasto";
  if (t === "entrega_repartidor") return "Repartidor entregó efectivo (de otro día o de la otra caja)";
  if (t === "recarga_saldo") return "Recarga de saldo de cliente";
  if (t === "traspaso_salida") return "Traspaso enviado a la otra caja";
  if (t === "traspaso_entrada") return "Traspaso recibido de la otra caja";
  if (t === "traspaso_retiro") return "Retiro de efectivo";
  if (t === "traspaso_retiro_anulado") return "Retiro de efectivo ANULADO (no cuenta)";
  if (t === "reconteo") return "Reconteo";
  return t || "Movimiento";
}

function methodName(m?: string | null) {
  if (!m) return "—";
  if (m === "efectivo") return "Efectivo";
  if (m === "tarjeta") return "Tarjeta";
  if (m === "transferencia") return "Transferencia";
  if (m === "mercado_pago" || m === "tarjeta_mp") return "Mercado Pago";
  if (m === "repartidor") return "Repartidor (efectivo pendiente)";
  if (m === "saldo") return "Saldo del cliente";
  return m;
}

const EXPENSE_CATS = [
  { value: "prestamos", label: "Préstamo (NO es gasto)", desc: "Dinero prestado que será devuelto. Sale del cajón pero no afecta utilidad" },
  { value: "materia_prima", label: "Materia prima", desc: "Carne, pollo, especias, etc." },
  { value: "sueldos", label: "Sueldos / Nómina", desc: "Pago a empleados" },
  { value: "proveedor", label: "Pago a proveedor", desc: "Abono o liquidación a proveedores" },
  { value: "insumos", label: "Insumos operativos", desc: "Bolsas, papel, charolas, gas" },
  { value: "limpieza", label: "Limpieza", desc: "Productos y servicio de limpieza" },
  { value: "comida", label: "Comida empleados", desc: "Refrescos, comida del personal" },
  { value: "transporte", label: "Transporte / Fletes", desc: "Gasolina, envíos, fletes" },
  { value: "servicios", label: "Servicios", desc: "Luz, agua, teléfono, internet" },
  { value: "reparacion", label: "Reparación / Mantenimiento", desc: "Equipo, instalaciones" },
  { value: "impuestos", label: "Impuestos / Trámites", desc: "SAT, permisos, licencias" },
  { value: "varios", label: "Varios", desc: "Otros gastos no clasificados" },
];

const DENOMINATIONS = [
  { key: "bills_1000", label: "$1,000", value: 1000 },
  { key: "bills_500", label: "$500", value: 500 },
  { key: "bills_200", label: "$200", value: 200 },
  { key: "bills_100", label: "$100", value: 100 },
  { key: "bills_50", label: "$50", value: 50 },
  { key: "bills_20", label: "$20", value: 20 },
  { key: "coins_20", label: "$20 m", value: 20 },
  { key: "coins_10", label: "$10", value: 10 },
  { key: "coins_5", label: "$5", value: 5 },
  { key: "coins_2", label: "$2", value: 2 },
  { key: "coins_1", label: "$1", value: 1 },
  { key: "coins_050", label: "$0.50", value: 0.5 },
] as const;

// ─── Component ─────────────────────────────────────────────────
export default function CajaPage() {
  const supabase = getSupabaseClient();
  const today = todayStr();

  // Role check
  const [userRole, setUserRole] = useState<string>("");
  useEffect(() => {
    try { setUserRole(sessionStorage.getItem("pin_role") || ""); } catch {}
  }, []);

  // ─── Caja 1 / Caja 2 ───
  // cajaEquipo: la caja de ESTA computadora (lo que registre va a ese cajón).
  // cajaVista: la caja que se está viendo; la otra caja es solo de consulta.
  const [cajaEquipo, setCajaEquipoState] = useState<NumCaja>(() => (typeof window !== "undefined" ? getCaja() : 1));
  const [cajaVista, setCajaVista] = useState<NumCaja>(() => (typeof window !== "undefined" ? getCaja() : 1));
  const soloConsulta = cajaVista !== cajaEquipo;
  const quienEsta = () => { try { return sessionStorage.getItem("pin_name") || sessionStorage.getItem("pin_role") || null; } catch { return null; } };
  function avisoSoloConsulta(): boolean {
    if (!soloConsulta) return false;
    alert(`Estás viendo la Caja ${cajaVista}, pero esta computadora es la Caja ${cajaEquipo}.\n\nPara registrar algo, regresa a la pestaña de la Caja ${cajaEquipo}.`);
    return true;
  }
  // Cómo manda WhatsApp este equipo: app instalada (sin ventanas nuevas) o WhatsApp Web
  const [modoWa, setModoWa] = useState<ModoWhatsApp | null>(() => (typeof window !== "undefined" ? getModoWhatsApp() : null));
  const [showTraspaso, setShowTraspaso] = useState(false);
  const [traspasoMonto, setTraspasoMonto] = useState("");
  const [traspasoNota, setTraspasoNota] = useState("");
  const [traspasoPin, setTraspasoPin] = useState("");
  const [traspasoError, setTraspasoError] = useState("");
  const [traspasoGuardando, setTraspasoGuardando] = useState(false);
  // Retiro de efectivo del cajón (lo avala la clave de administrador)
  const [showRetiro, setShowRetiro] = useState(false);
  const [retiroMonto, setRetiroMonto] = useState("");
  const [retiroNota, setRetiroNota] = useState("");
  const [retiroPin, setRetiroPin] = useState("");
  const [retiroError, setRetiroError] = useState("");
  const [retiroGuardando, setRetiroGuardando] = useState(false);
  // Anular un retiro mal capturado (también con clave de administrador)
  const [retiroPorAnular, setRetiroPorAnular] = useState<Movement | null>(null);
  const [anularMotivo, setAnularMotivo] = useState("");
  const [anularPin, setAnularPin] = useState("");
  const [anularError, setAnularError] = useState("");
  const [anularGuardando, setAnularGuardando] = useState(false);
  const [showCambiarCaja, setShowCambiarCaja] = useState(false);
  const [cambiarCajaPin, setCambiarCajaPin] = useState("");
  const [cambiarCajaError, setCambiarCajaError] = useState("");

  // State
  const [tab, setTab] = useState<Tab>("resumen");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  // Candado síncrono contra doble clic en "Guardar corte": el estado React
  // tarda un render en aplicarse, el ref se bloquea al instante.
  const closureLockRef = useRef(false);
  const [dateFrom, setDateFrom] = useState(today);
  const [dateTo, setDateTo] = useState(today);

  // Data
  const [movements, setMovements] = useState<Movement[]>([]);
  const [movementCustomerMap, setMovementCustomerMap] = useState<Record<string, string>>({});
  const [todayClosure, setTodayClosure] = useState<CashClosure | null>(null);
  const [closureHistory, setClosureHistory] = useState<CashClosure[]>([]);
  const [todayOpening, setTodayOpening] = useState<CashOpening | null>(null);
  const [expenses, setExpenses] = useState<CashExpense[]>([]);
  // Canje de puntos del dia: no es efectivo que salio del cajon, pero si
  // dinero que la carniceria regalo, y tiene que verse en el corte.
  const [canjePuntos, setCanjePuntos] = useState({ canjes: 0, puntos: 0, pesos: 0 });
  const [weekData, setWeekData] = useState<Movement[]>([]);
  const [weekExpenses, setWeekExpenses] = useState<CashExpense[]>([]);

  // Closure form
  const [countedCash, setCountedCash] = useState("");
  const [closureNotes, setClosureNotes] = useState("");
  const [closureDenoms, setClosureDenoms] = useState<Record<string, string>>({});
  const [useDenoms, setUseDenoms] = useState(true); // modo conteo por denominaciones (default)

  // Reconteo a medio turno
  const [reconteoDenoms, setReconteoDenoms] = useState<Record<string, string>>({});
  const [reconteoNotes, setReconteoNotes] = useState("");
  const [reconteoSaved, setReconteoSaved] = useState(false);

  // Opening form
  const [denomDrafts, setDenomDrafts] = useState<Record<string, string>>({});
  const [openingNotes, setOpeningNotes] = useState("");

  // Expense form
  const [expConcept, setExpConcept] = useState("");
  const [expAmount, setExpAmount] = useState("");
  const [expCategory, setExpCategory] = useState("varios");
  const [expNotes, setExpNotes] = useState("");
  const [expPaymentMethod, setExpPaymentMethod] = useState<"efectivo" | "tarjeta" | "transferencia">("efectivo");

  // Desglose modal
  const [desgloseMovement, setDesgloseMovement] = useState<Movement | null>(null);
  const [desgloseItems, setDesgloseItems] = useState<OrderItem[]>([]);
  const [desgloseLoading, setDesgloseLoading] = useState(false);
  const [desgloseEditInfo, setDesgloseEditInfo] = useState<{ edited_at: string; edited_by: string; original_items: OrderItem[] } | null>(null);
  const [desgloseCxcInfo, setDesgloseCxcInfo] = useState<{ customer_name: string; applied_notes: { noteNumber: string; applied: number; newBalance: number }[]; notes_text?: string | null } | null>(null);
  const [editedOrderIds, setEditedOrderIds] = useState<Set<string>>(new Set());

  // Cancel modal
  const [cancelMovement, setCancelMovement] = useState<Movement | null>(null);
  // Modal cambio metodo de pago
  const [changeMethodMovement, setChangeMethodMovement] = useState<Movement | null>(null);
  const [newPaymentMethod, setNewPaymentMethod] = useState<string>("efectivo");
  const [changeMethodReason, setChangeMethodReason] = useState<string>("");
  const [changeMethodCode, setChangeMethodCode] = useState<string>("");
  const [changingMethod, setChangingMethod] = useState(false);
  const [changeMethodError, setChangeMethodError] = useState<string>("");
  const [showMethodChangePanel, setShowMethodChangePanel] = useState(false);
  // Modo mixto al cambiar metodo
  const [changeMethodMixto, setChangeMethodMixto] = useState(false);
  const [mixMethodA, setMixMethodA] = useState("efectivo");
  const [mixAmountA, setMixAmountA] = useState("");
  const [mixMethodB, setMixMethodB] = useState("tarjeta");
  const [reprintingId, setReprintingId] = useState<string | null>(null);
  const [cancelCode, setCancelCode] = useState("");
  // Devolución / cambio de un ticket YA ENTREGADO: solo con PIN de administrador
  const [devolucionMode, setDevolucionMode] = useState(false);
  const [cambioFolio, setCambioFolio] = useState("");
  const [cancelReason, setCancelReason] = useState("");
  const [cancelSaving, setCancelSaving] = useState(false);
  const [cancelError, setCancelError] = useState("");

  // Cancelled view
  const [showCancelled, setShowCancelled] = useState(false);
  const [showCancelPanel, setShowCancelPanel] = useState(false);

  // Fase 2 — Filtros de turno/cajera
  const [filterCashier, setFilterCashier] = useState<string>("__all__");
  const [filterTimeFrom, setFilterTimeFrom] = useState<string>(""); // "HH:MM"
  const [filterTimeTo, setFilterTimeTo] = useState<string>("");
  const [showPartialTicket, setShowPartialTicket] = useState(false);

  useEffect(() => {
    const onAfter = () => setShowPartialTicket(false);
    window.addEventListener("afterprint", onAfter);
    return () => window.removeEventListener("afterprint", onAfter);
  }, []);

  // ─── Loaders ───────────────────────────────────────────────
  const loadMovements = useCallback(async () => {
    try {
      const start = mxToISO(dateFrom, "start");
      const end = mxToISO(dateTo, "end");
      // Se trae por páginas: un tope fijo cortaba la lista en silencio en días/rangos grandes.
      const todos: Movement[] = [];
      for (let desde = 0; desde < 20000; desde += 1000) {
        const { data, error } = await supabase
          .from("cash_movements")
          .select("*")
          .eq("caja", cajaVista)
          .gte("created_at", start)
          .lte("created_at", end)
          .order("created_at", { ascending: false })
          .order("id", { ascending: true })
          .range(desde, desde + 999);
        if (error) { console.log("Error loading movements:", error); break; }
        todos.push(...((data as Movement[]) || []));
        if (!data || data.length < 1000) break;
      }
    setMovements(todos);

      // Cargar IDs de órdenes editadas en el mismo rango
      const { data: editedOrders } = await supabase
        .from("orders")
        .select("id")
        .not("edited_at", "is", null)
        .gte("created_at", start)
        .lte("created_at", end);
      setEditedOrderIds(new Set((editedOrders || []).map((o: { id: string }) => o.id)));
    } catch (err) {
      console.log("Error loading movements:", err);
    }
  }, [dateFrom, dateTo, cajaVista]);

  const loadTodayClosure = useCallback(async () => {
    try {
      const { data } = await supabase
        .from("cash_closures")
        .select("*")
        .eq("closure_date", today)
        .eq("caja", cajaVista)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      const c = (data as CashClosure | null) || null;
      setTodayClosure(c);
      if (c) {
        setCountedCash(String(Number(c.counted_cash || 0)));
        setClosureNotes(c.notes || "");
        const drafts: Record<string, string> = {};
        let anyDenom = false;
        for (const d of DENOMINATIONS) {
          const val = Number((c as any)[d.key] || 0);
          if (val > 0) { drafts[d.key] = String(val); anyDenom = true; }
        }
        setClosureDenoms(drafts);
        setUseDenoms(anyDenom || true);
      }
    } catch (err) {
      console.log("Error loading closure:", err);
    }
  }, [today, cajaVista]);

  const loadClosureHistory = useCallback(async () => {
    try {
      const { data } = await supabase
        .from("cash_closures")
        .select("*")
        .order("closure_date", { ascending: false })
        .limit(30);
      setClosureHistory((data as CashClosure[]) || []);
    } catch (err) {
      console.log("Error loading closure history:", err);
    }
  }, []);

  const loadOpening = useCallback(async () => {
    try {
      const { data } = await supabase
        .from("cash_openings")
        .select("*")
        .eq("opening_date", today)
        .eq("caja", cajaVista)
        .maybeSingle();
      const op = (data as CashOpening | null) || null;
      setTodayOpening(op);
      if (op) {
        const drafts: Record<string, string> = {};
        for (const d of DENOMINATIONS) {
          const val = (op as any)[d.key] || 0;
          if (val > 0) drafts[d.key] = String(val);
        }
        setDenomDrafts(drafts);
        setOpeningNotes(op.notes || "");
      }
    } catch {
      // Table may not exist yet
    }
  }, [today, cajaVista]);

  const loadCanjePuntos = useCallback(async () => {
    const { data, error } = await supabase.rpc("puntos_canjeados_rango", {
      p_from: dateFrom || today, p_to: dateTo || today,
    });
    if (error) { console.log(error); return; }
    const r = Array.isArray(data) ? data[0] : data;
    setCanjePuntos({
      canjes: Number(r?.canjes || 0),
      puntos: Number(r?.puntos || 0),
      pesos: Number(r?.pesos || 0),
    });
  }, [supabase, today, dateFrom, dateTo]);

  const loadExpenses = useCallback(async () => {
    try {
      const start = mxToISO(dateFrom, "start");
      const end = mxToISO(dateTo, "end");
      const { data } = await supabase
        .from("cash_expenses")
        .select("*")
        .eq("caja", cajaVista)
        .gte("created_at", start)
        .lte("created_at", end)
        .order("created_at", { ascending: false });
      setExpenses((data as CashExpense[]) || []);
    } catch {
      // Table may not exist yet
    }
  }, [dateFrom, dateTo, cajaVista]);

  async function openDesglose(m: Movement) {
    if (!m.reference_id) {
      alert("Este movimiento no tiene ticket asociado");
      return;
    }
    setDesgloseMovement(m);
    setDesgloseLoading(true);
    setDesgloseItems([]);
    setDesgloseEditInfo(null);
    setDesgloseCxcInfo(null);

    // Si es cobro CxC, traer info del pago + notas aplicadas
    if (m.type === "cxc_pago") {
      const { data: payData } = await supabase
        .from("cxc_payments")
        .select("customer_name, applied_notes, notes")
        .eq("id", m.reference_id)
        .maybeSingle();
      if (payData) {
        setDesgloseCxcInfo({
          customer_name: payData.customer_name || "Sin nombre",
          applied_notes: (payData.applied_notes as { noteNumber: string; applied: number; newBalance: number }[]) || [],
          notes_text: payData.notes,
        });
      }
      setDesgloseLoading(false);
      return;
    }

    const { data } = await supabase
      .from("order_items")
      .select("*")
      .eq("order_id", m.reference_id);

    setDesgloseItems((data as OrderItem[]) || []);

    // Traer info de edición de la orden
    const { data: orderData } = await supabase
      .from("orders")
      .select("edited_at, edited_by, original_items")
      .eq("id", m.reference_id)
      .maybeSingle();

    if (orderData?.edited_at) {
      setDesgloseEditInfo({
        edited_at: orderData.edited_at,
        edited_by: orderData.edited_by || "cajera",
        original_items: (orderData.original_items as OrderItem[]) || [],
      });
    }

    setDesgloseLoading(false);
  }

  /**
   * Reimprime el comprobante de un abono a Cuentas por Cobrar.
   *
   * Reconstruye el recibo desde `cxc_payments`, incluyendo el desglose de
   * notas guardado en `applied_notes`. Va marcado como COPIA para que no se
   * confunda con el original y nadie lo cobre dos veces.
   */
  async function reimprimirAbonoCxC(m: Movement) {
    const { data: pago, error } = await supabase
      .from("cxc_payments")
      .select("id, customer_id, customer_name, payment_date, amount, payment_method, reference, notes, applied_notes, created_at")
      .eq("id", m.reference_id)
      .single();

    if (error || !pago) {
      alert("No se encontró el registro del abono en Cuentas por Cobrar.");
      return;
    }

    // Saldo actual del cliente, para que el recibo diga la verdad de hoy
    let saldoActual: number | null = null;
    if (pago.customer_id) {
      const { data: notas } = await supabase
        .from("cxc_notes")
        .select("balance_due")
        .eq("customer_id", pago.customer_id);
      if (notas) {
        saldoActual = notas.reduce(
          (acc: number, n: { balance_due: number | null }) => acc + Number(n.balance_due || 0),
          0
        );
      }
    }

    const metodos: Record<string, string> = {
      efectivo: "Efectivo",
      tarjeta: "Tarjeta",
      transferencia: "Transferencia",
    };

    const aplicadas = Array.isArray(pago.applied_notes)
      ? (pago.applied_notes as { noteNumber: string; applied: number; newBalance: number }[])
      : [];

    const filas = aplicadas
      .map(
        (d) =>
          `<tr>
            <td style="padding:2px 6px;border-bottom:1px dashed #ccc">${d.noteNumber}</td>
            <td style="padding:2px 6px;border-bottom:1px dashed #ccc;text-align:right">$${Number(d.applied).toFixed(2)}</td>
            <td style="padding:2px 6px;border-bottom:1px dashed #ccc;text-align:right">$${Number(d.newBalance).toFixed(2)}</td>
          </tr>`
      )
      .join("");

    const folio = `AB-${String(pago.id).slice(0, 6).toUpperCase()}`;
    const fechaPago = pago.payment_date
      ? new Date(`${pago.payment_date}T12:00:00`).toLocaleDateString("es-MX")
      : new Date(pago.created_at).toLocaleDateString("es-MX");

    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"/>
      <title>${folio}</title>
      <style>
        @page { margin: 0; }
        body { font-family: 'Courier New', monospace; font-size: 12px; width: 280px; margin: 0 auto; padding: 8px; font-weight: 700; }
        h2 { text-align: center; margin: 4px 0; font-size: 15px; }
        .center { text-align: center; }
        .copia { text-align:center; border:2px solid #000; padding:3px; margin:6px 0; font-size:13px; letter-spacing:1px; }
        .line { border-top: 1px dashed #000; margin: 6px 0; }
        table { width: 100%; border-collapse: collapse; }
        th { text-align: left; padding: 2px 6px; font-size: 11px; border-bottom: 1px solid #000; }
        th:nth-child(2), th:nth-child(3) { text-align: right; }
        .total-row { font-weight: 900; font-size: 14px; }
      </style></head><body>
      <h2>SERGIO'S CARNICERÍA</h2>
      <p class="center" style="margin:2px 0">RECIBO DE ABONO</p>
      <p class="center" style="margin:2px 0;font-size:10px">H. Colegio Militar No. 122, Ezequiel Montes, Qro.</p>
      <div class="copia">** COPIA / REIMPRESIÓN **</div>
      <div class="line"></div>
      <p><strong>Folio:</strong> ${folio}</p>
      <p><strong>Cliente:</strong> ${pago.customer_name || "---"}</p>
      <p><strong>Fecha del pago:</strong> ${fechaPago}</p>
      <p><strong>Método:</strong> ${metodos[pago.payment_method] || pago.payment_method || "---"}</p>
      ${pago.reference ? `<p><strong>Referencia:</strong> ${pago.reference}</p>` : ""}
      <p class="total-row"><strong>Abono:</strong> $${Number(pago.amount || 0).toFixed(2)}</p>
      <div class="line"></div>
      ${
        filas
          ? `<p style="font-size:11px;margin-bottom:2px"><strong>Aplicado a:</strong></p>
             <table>
               <tr><th>Nota</th><th>Abonado</th><th>Resta</th></tr>
               ${filas}
             </table>
             <div class="line"></div>`
          : ""
      }
      ${
        saldoActual !== null
          ? `<p class="total-row center">SALDO ACTUAL: $${saldoActual.toFixed(2)}</p>
             <p class="center" style="font-size:9px">(saldo al día de hoy, no al día del pago)</p>
             <div class="line"></div>`
          : ""
      }
      ${pago.notes ? `<p style="font-size:10px">Nota: ${pago.notes}</p>` : ""}
      <p class="center" style="font-size:10px;margin-top:6px">Reimpreso el ${new Date().toLocaleString("es-MX")}</p>
      <p class="center" style="font-size:10px">sergioscarniceria.com</p>
      <p class="center" style="font-size:11px;margin-top:4px">¡Gracias por su pago!</p>
    </body></html>`;

    const win = window.open("", "_blank", "width=320,height=600");
    if (!win) {
      alert(
        "El navegador bloqueó la ventana del recibo.\n\n" +
        "Permite las ventanas emergentes para sergioscarniceria.com y vuelve a intentar."
      );
      return;
    }

    win.document.write(html);
    win.document.close();
    win.addEventListener("afterprint", () => win.close());
    setTimeout(() => win.print(), 300);
  }

  async function reimprimirTicket(m: Movement) {
    if (!m.reference_id) {
      alert("Este movimiento no tiene ticket asociado");
      return;
    }
    setReprintingId(m.id);
    try {
      // Un cobro de CxC NO vive en la tabla `orders`: su reference_id apunta
      // a `cxc_payments`. Por eso antes siempre decía "No se encontró el
      // ticket original" y no había forma de darle comprobante al cliente.
      if (m.type === "cxc_pago") {
        await reimprimirAbonoCxC(m);
        setReprintingId(null);
        return;
      }

      const { data: order, error } = await supabase
        .from("orders")
        .select("id, customer_name, captured_by, butcher_name, discount_amount, rounding_amount, notes, payment_method, order_items(product, kilos, price, quantity, sale_type, is_fixed_price_piece, prepared_kilos)")
        .eq("id", m.reference_id)
        .single();

      if (error || !order) {
        alert("No se encontró el ticket original");
        setReprintingId(null);
        return;
      }

      const items = (order.order_items || []) as {
        product: string; kilos: number | null; price: number | null;
        quantity: number | null; sale_type: string | null;
        is_fixed_price_piece: boolean | null; prepared_kilos: number | null;
      }[];

      const subtotal = items.reduce((acc, it) => acc + itemSubtotal(it as never), 0);

      const descuento = Number(order.discount_amount || 0);
      const total = Number(m.amount || 0) || (subtotal - descuento);

      const ticket: TicketData = {
        folio: `TK-${String(order.id).slice(0, 6).toUpperCase()}`,
        customerName: order.customer_name || null,
        attendant: order.butcher_name || null,
        cashier: order.captured_by || m.cashier_name || null,
        items: items.map((it) => ({
          product: it.product,
          kilos: it.kilos,
          price: it.price,
          quantity: it.quantity,
          sale_type: it.sale_type,
          is_fixed_price_piece: it.is_fixed_price_piece,
          prepared_kilos: it.prepared_kilos,
        })),
        subtotal,
        discount: descuento,
        total,
        paymentMethod: order.payment_method || m.payment_method || null,
        qrData: String(order.id),
        notes: order.notes || null,
        type: "venta",
      };

      await smartPrintTicket(ticket);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "desconocido";
      alert("Error al reimprimir: " + msg);
    } finally {
      setReprintingId(null);
    }
  }

  async function changeMethodSaveMixto() {
    if (!changeMethodMovement) return;
    if (!changeMethodCode.trim()) { setChangeMethodError("Ingresa tu código de cajera"); return; }
    if (!changeMethodReason.trim()) { setChangeMethodError("Pon una razón del cambio"); return; }

    const total = Number(changeMethodMovement.amount || 0);
    const montoA = Number(mixAmountA || 0);
    const montoB = total - montoA;

    if (montoA <= 0 || montoA >= total) {
      setChangeMethodError(`El monto del primer método debe estar entre $1 y $${money(total - 1)}`);
      return;
    }
    if (mixMethodA === mixMethodB) {
      setChangeMethodError("Los dos métodos deben ser distintos");
      return;
    }

    setChangingMethod(true);
    setChangeMethodError("");

    // Validar codigo de cajera
    const emp = await verificarCodigoEmpleado(changeMethodCode.trim(), ["cajera"]);

    if (!emp) {
      setChangeMethodError("Código de cajera incorrecto");
      setChangingMethod(false);
      return;
    }

    const original = changeMethodMovement.payment_method_original || changeMethodMovement.payment_method;
    const ahora = new Date().toISOString();
    const razonBase = changeMethodReason.trim();

    // 1) Convertir el movimiento existente en la parte A
    const { error: errA } = await supabase.from("cash_movements").update({
      amount: montoA,
      payment_method: mixMethodA,
      payment_method_original: original,
      payment_method_changed_at: ahora,
      payment_method_changed_by: emp.name,
      payment_method_change_reason: `${razonBase} (pago mixto 1/2: $${money(montoA)} ${methodName(mixMethodA)})`,
    }).eq("id", changeMethodMovement.id);

    if (errA) {
      setChangeMethodError("Error: " + errA.message);
      setChangingMethod(false);
      return;
    }

    // 2) Crear el movimiento de la parte B
    const { error: errB } = await supabase.from("cash_movements").insert([{
      type: changeMethodMovement.type,
      source: changeMethodMovement.source,
      amount: montoB,
      payment_method: mixMethodB,
      reference_id: changeMethodMovement.reference_id,
      cashier_name: changeMethodMovement.cashier_name,
      caja: Number(changeMethodMovement.caja || 1),
      created_at: changeMethodMovement.created_at,
      payment_method_original: original,
      payment_method_changed_at: ahora,
      payment_method_changed_by: emp.name,
      payment_method_change_reason: `${razonBase} (pago mixto 2/2: $${money(montoB)} ${methodName(mixMethodB)})`,
    }]);

    if (errB) {
      setChangeMethodError("Se actualizó la primera parte pero falló la segunda: " + errB.message);
      setChangingMethod(false);
      await loadMovements();
      return;
    }

    // 3) Actualizar el ticket con nota de pago mixto
    if (changeMethodMovement.reference_id) {
      await supabase.from("orders").update({
        payment_method: "mixto",
      }).eq("id", changeMethodMovement.reference_id);
    }

    setChangingMethod(false);
    setChangeMethodMovement(null);
    setChangeMethodCode("");
    setChangeMethodReason("");
    setChangeMethodMixto(false);
    setMixAmountA("");
    await loadMovements();
  }

  async function changeMethodSave() {
    if (!changeMethodMovement) return;
    if (!changeMethodCode.trim()) { setChangeMethodError("Ingresa tu código de cajera"); return; }
    if (!changeMethodReason.trim()) { setChangeMethodError("Pon una razón del cambio"); return; }
    if (newPaymentMethod === changeMethodMovement.payment_method) {
      setChangeMethodError("El método nuevo es igual al actual");
      return;
    }
    setChangingMethod(true);
    setChangeMethodError("");

    // Validar codigo de cajera
    const emp = await verificarCodigoEmpleado(changeMethodCode.trim(), ["cajera"]);

    if (!emp) {
      setChangeMethodError("Código de cajera incorrecto");
      setChangingMethod(false);
      return;
    }

    const original = changeMethodMovement.payment_method_original || changeMethodMovement.payment_method;
    const { error } = await supabase.from("cash_movements").update({
      payment_method: newPaymentMethod,
      payment_method_original: original,
      payment_method_changed_at: new Date().toISOString(),
      payment_method_changed_by: emp.name,
      payment_method_change_reason: changeMethodReason.trim(),
    }).eq("id", changeMethodMovement.id);

    if (error) {
      setChangeMethodError("Error: " + error.message);
      setChangingMethod(false);
      return;
    }

    // Si el movimiento tiene referencia a ticket, actualizar también payment_method del ticket
    if (changeMethodMovement.reference_id) {
      await supabase.from("orders").update({
        payment_method: newPaymentMethod,
      }).eq("id", changeMethodMovement.reference_id);
    }

    setChangingMethod(false);
    setChangeMethodMovement(null);
    setChangeMethodCode("");
    setChangeMethodReason("");
    setNewPaymentMethod("efectivo");
    await loadMovements();
  }

  async function cancelMovement_fn() {
    if (!cancelMovement) return;
    if (!cancelCode.trim()) {
      setCancelError("Ingresa el código de cajera");
      return;
    }
    if (!cancelReason.trim()) {
      setCancelError("Escribe el motivo de cancelación");
      return;
    }

    setCancelSaving(true);
    setCancelError("");

    // ¿Quién autoriza? Cancelación normal: código de cajera.
    // Devolución / cambio de ticket entregado: SOLO PIN de administrador.
    let emp: { name: string } | null = null;

    if (devolucionMode) {
      try {
        const res = await fetch("/api/auth/verify-pin", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pin: cancelCode.trim() }),
        });
        const data = res.ok ? await res.json() : null;
        if (!data || data.role !== "admin") {
          setCancelError("Solo el administrador puede autorizar una devolución. PIN incorrecto o sin permiso.");
          setCancelSaving(false);
          return;
        }
        emp = { name: `${data.name || data.label || "Administrador"} (admin)` };
      } catch {
        setCancelError("No se pudo verificar el PIN. Intenta de nuevo.");
        setCancelSaving(false);
        return;
      }
    } else {
      emp = await verificarCodigoEmpleado(cancelCode.trim(), ["cajera"]);
      if (!emp) {
        setCancelError("Código de cajera incorrecto");
        setCancelSaving(false);
        return;
      }
    }

    // Un ticket YA ENTREGADO no se cancela con código de cajera: la mercancía
    // ya salió. Solo se puede registrar como devolución con PIN de admin.
    if (cancelMovement.reference_id && !devolucionMode) {
      const { data: ord } = await supabase
        .from("orders")
        .select("status")
        .eq("id", cancelMovement.reference_id)
        .maybeSingle();

      if (ord && ord.status === "entregado") {
        setCancelError(
          "Este ticket YA FUE ENTREGADO al cliente. Si el cliente regresó la mercancía, márcalo abajo como \"Devolución / cambio\" y pide el PIN de administrador."
        );
        setCancelSaving(false);
        return;
      }
    }

    // Motivo final (en devolución se deja rastro del ticket de cambio)
    const motivoFinal = devolucionMode
      ? `Devolución: ${cancelReason.trim()}${cambioFolio.trim() ? ` (cambiado por ${cambioFolio.trim()})` : ""}`
      : cancelReason.trim();

    // Update cash_movement as cancelled (condicional: solo si no estaba ya cancelado)
    const { data: updRows, error } = await supabase
      .from("cash_movements")
      .update({
        is_cancelled: true,
        cancel_reason: motivoFinal,
        cancelled_by: emp.name,
        cancelled_at: new Date().toISOString(),
      })
      .eq("id", cancelMovement.id)
      .eq("is_cancelled", false)
      .select("id");

    if (!error && (!updRows || updRows.length === 0)) {
      setCancelError("Este movimiento ya estaba cancelado.");
      setCancelSaving(false);
      await loadMovements();
      return;
    }

    if (error) {
      console.error(error);
      setCancelError("No se pudo cancelar. Verifica que las columnas existan en la base de datos.");
      setCancelSaving(false);
      return;
    }

    // Cancelar un cobro es de las acciones más delicadas: queda registrado
    // con nombre, monto y motivo para poder rastrearlo después.
    logAudit({
      action: devolucionMode ? "devolucion_ticket" : "cancelar_ticket",
      amount: Number(cancelMovement.amount || 0),
      entity_type: "cash_movement",
      entity_id: cancelMovement.id,
      user_label: emp.name,
      details: {
        motivo: motivoFinal,
        metodo: cancelMovement.payment_method || null,
        tipo: cancelMovement.type || null,
        cambiado_por: devolucionMode ? (cambioFolio.trim() || null) : null,
      },
    });

    // If there's an associated order, mark it as cancelled too
    if (cancelMovement.reference_id) {
      await supabase
        .from("orders")
        .update({
          status: "cancelado",
          payment_status: "cancelado",
          canceled_at: new Date().toISOString(),
          cancel_reason: motivoFinal,
          cancelled_by: emp.name,
        })
        .eq("id", cancelMovement.reference_id);

      // Devolver al inventario lo que se habia descontado en la venta
      try {
        const { data: itemsDevueltos } = await supabase
          .from("order_items")
          .select("product, sale_type, quantity, kilos, is_fixed_price_piece")
          .eq("order_id", cancelMovement.reference_id);

        if (itemsDevueltos && itemsDevueltos.length > 0) {
          await reponerInventarioDeVenta(supabase, itemsDevueltos, {
            referencia: `ticket ${String(cancelMovement.reference_id).slice(0, 6)}`,
            createdBy: emp.name,
          });
        }
      } catch (e) {
        console.log("Error devolviendo inventario al cancelar:", e);
      }
    }

    alert(devolucionMode
      ? `Devolución registrada por ${emp.name}. ${motivoFinal}`
      : `Movimiento cancelado por ${emp.name}. Motivo: ${cancelReason.trim()}`);

    // Refresh
    setCancelMovement(null);
    setCancelCode("");
    setCancelReason("");
    setDevolucionMode(false);
    setCambioFolio("");
    setCancelSaving(false);
    await loadMovements();
  }

  const methodChangedMovements = useMemo(() => {
    return movements.filter((m) => m.payment_method_changed_at && m.payment_method_original);
  }, [movements]);

  const cancelledMovements = useMemo(() => {
    return movements.filter((m) => m.is_cancelled);
  }, [movements]);

  const loadWeekData = useCallback(async () => {
    const endDate = new Date();
    const startDate = new Date();
    startDate.setDate(startDate.getDate() - 6);
    const fmtD = (d: Date) => `${d.getFullYear()}-${`${d.getMonth()+1}`.padStart(2,"0")}-${`${d.getDate()}`.padStart(2,"0")}`;
    const start = mxToISO(fmtD(startDate), "start");
    const end = mxToISO(fmtD(endDate), "end");
    const { data } = await supabase
      .from("cash_movements")
      .select("*")
      .gte("created_at", start)
      .lte("created_at", end)
      .order("created_at", { ascending: true });
    setWeekData((data as Movement[]) || []);
  }, []);

  const loadWeekExpenses = useCallback(async () => {
    try {
      const endDate = new Date();
      const startDate = new Date();
      startDate.setDate(startDate.getDate() - 6);
      const fmtD2 = (d: Date) => `${d.getFullYear()}-${`${d.getMonth()+1}`.padStart(2,"0")}-${`${d.getDate()}`.padStart(2,"0")}`;
      const start = mxToISO(fmtD2(startDate), "start");
      const end = mxToISO(fmtD2(endDate), "end");
      const { data } = await supabase
        .from("cash_expenses")
        .select("*")
        .gte("created_at", start)
        .lte("created_at", end)
        .order("created_at", { ascending: true });
      setWeekExpenses((data as CashExpense[]) || []);
    } catch {}
  }, []);

  useEffect(() => {
    (async () => {
      setLoading(true);
      await Promise.all([loadMovements(), loadTodayClosure(), loadClosureHistory(), loadOpening(), loadExpenses(), loadWeekData(), loadWeekExpenses(), loadCanjePuntos()]);
      setLoading(false);
    })();
  }, [dateFrom, dateTo, cajaVista]);

  // ─── Computed stats ────────────────────────────────────────
  // Todos los movimientos activos del rango (para la lista visible)
  const allActiveMovements = useMemo(() => {
    return movements.filter((m) => !m.is_cancelled);
  }, [movements]);

  // Solo movimientos DESPUÉS del último corte (para stats del cierre actual)
  const activeMovements = useMemo(() => {
    if (todayClosure?.created_at) {
      const cutoff = todayClosure.created_at;
      return allActiveMovements.filter((m) => m.created_at && m.created_at > cutoff);
    }
    return allActiveMovements;
  }, [allActiveMovements, todayClosure]);

  // Retiros de efectivo de todo el rango visible (para listarlos con su hora en el corte)
  const retirosDelDia = useMemo(() => allActiveMovements.filter((m) => m.type === "traspaso_retiro").sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))), [allActiveMovements]);

  const stats = useMemo(() => {
    const active = activeMovements;
    const ventas = active.filter((m) => m.type === "venta");
    const cxc = active.filter((m) => m.type === "cxc_pago");

    const sum = (arr: Movement[], method: string) =>
      arr.filter((m) => m.payment_method === method).reduce((a, m) => a + Number(m.amount || 0), 0);

    const ventasEfectivo = sum(ventas, "efectivo");
    const ventasTarjeta = sum(ventas, "tarjeta");
    const ventasTransferencia = sum(ventas, "transferencia");
    const ventasMercadoPago = sum(ventas, "mercado_pago") + sum(ventas, "tarjeta_mp");
    // Cobros que se llevó un repartidor y aún no entrega el efectivo:
    // cuentan como venta del día, pero NO están en el cajón todavía.
    const ventasRepartidor = sum(ventas, "repartidor");
    // Cambio que la cajera dio de caja a repartidores que aún no regresan: salió del cajón.
    // Si el cobro sigue como "repartidor", ese efectivo nunca entró a ESTE cajón (aunque ya
    // lo haya entregado otro día o en la otra caja, donde entra como ingreso aparte con todo
    // y cambio), así que el cambio que salió de aquí se sigue restando.
    const cambioRepartidorPendiente = ventas
      .filter((m) => m.payment_method === "repartidor")
      .reduce((a, m) => a + Number(m.delivery_change_out || 0), 0);
    // Traspasos entre cajas: mueven efectivo de un cajón a otro, no son venta ni gasto.
    const traspasosEntrada = active.filter((m) => m.type === "traspaso_entrada").reduce((a, m) => a + Number(m.amount || 0), 0);
    const traspasosSalida = active.filter((m) => m.type === "traspaso_salida").reduce((a, m) => a + Number(m.amount || 0), 0);
    // Retiros de efectivo: el dueño saca dinero del cajón. No es venta ni gasto, solo baja el efectivo.
    const retirosEfectivo = active.filter((m) => m.type === "traspaso_retiro").reduce((a, m) => a + Number(m.amount || 0), 0);
    // Repartidor que trajo hoy el efectivo de un cobro de otro día: entra al cajón de hoy, no es venta nueva.
    const entregasRepartidor = active
      .filter((m) => m.type === "entrega_repartidor")
      .reduce((a, m) => a + Number(m.amount || 0), 0);
    const cxcEfectivo = sum(cxc, "efectivo");
    const cxcTarjeta = sum(cxc, "tarjeta");
    const cxcTransferencia = sum(cxc, "transferencia");
    const cxcMercadoPago = sum(cxc, "mercado_pago") + sum(cxc, "tarjeta_mp");

    // Saldo a favor: la RECARGA es el dinero que entra (va al corte de la caja que la recibió).
    // La venta pagada con saldo no vuelve a contarse: ese dinero ya entró cuando se recargó.
    const recargas = active.filter((m) => m.type === "recarga_saldo");
    const recargasEfectivo = sum(recargas, "efectivo");
    const recargasTarjeta = sum(recargas, "tarjeta");
    const recargasTransferencia = sum(recargas, "transferencia");
    const recargasMercadoPago = sum(recargas, "mercado_pago");
    const totalRecargasSaldo = recargasEfectivo + recargasTarjeta + recargasTransferencia + recargasMercadoPago;
    const ventasConSaldo = sum(ventas, "saldo");

    const totalVentas = ventasEfectivo + ventasTarjeta + ventasTransferencia + ventasMercadoPago + ventasRepartidor;
    const totalCxc = cxcEfectivo + cxcTarjeta + cxcTransferencia + cxcMercadoPago;
    const totalEfectivoIngreso = ventasEfectivo + cxcEfectivo + entregasRepartidor + recargasEfectivo;
    const totalTarjeta = ventasTarjeta + cxcTarjeta + recargasTarjeta;
    const totalTransferencia = ventasTransferencia + cxcTransferencia + recargasTransferencia;
    const totalMercadoPago = ventasMercadoPago + cxcMercadoPago + recargasMercadoPago;
    const totalGeneral = totalEfectivoIngreso + totalTarjeta + totalTransferencia + totalMercadoPago + ventasRepartidor;

    // Filtrar gastos posteriores al último corte (si existe)
    const activeExpenses = todayClosure?.created_at
      ? expenses.filter((e) => e.created_at && e.created_at > todayClosure.created_at!)
      : expenses;
    // Préstamos: dinero que sale del cajón pero NO es gasto real (será devuelto)
    const totalPrestamos = activeExpenses
      .filter((e) => e.category === "prestamos")
      .reduce((a, e) => a + Number(e.amount || 0), 0);
    // Gastos reales del negocio (excluyendo préstamos) - afectan utilidad/contabilidad
    const totalGastos = activeExpenses
      .filter((e) => e.category !== "prestamos")
      .reduce((a, e) => a + Number(e.amount || 0), 0);
    // Solo lo que sale del cajón EN EFECTIVO afecta el cajón físico (INCLUYE préstamos)
    const totalGastosEfectivo = activeExpenses
      .filter((e) => (e.payment_method || "efectivo") === "efectivo")
      .reduce((a, e) => a + Number(e.amount || 0), 0);
    // Si ya hay un corte previo, el fondo inicial del siguiente periodo es el contado del corte anterior
    const fondoInicial = todayClosure?.counted_cash != null ? Number(todayClosure.counted_cash) : (todayOpening?.initial_amount || 0);
    const efectivoEsperado = fondoInicial + totalEfectivoIngreso - totalGastosEfectivo - cambioRepartidorPendiente + traspasosEntrada - traspasosSalida - retirosEfectivo;

    const ticketCount = ventas.length;
    const ticketPromedio = ticketCount > 0 ? totalVentas / ticketCount : 0;

    return {
      ventasEfectivo, ventasTarjeta, ventasTransferencia, ventasMercadoPago, ventasRepartidor, cambioRepartidorPendiente, entregasRepartidor,
      cxcEfectivo, cxcTarjeta, cxcTransferencia, cxcMercadoPago,
      totalVentas, totalCxc,
      totalEfectivoIngreso, totalTarjeta, totalTransferencia, totalMercadoPago, totalGeneral,
      totalGastos, totalGastosEfectivo, totalPrestamos, fondoInicial, efectivoEsperado, traspasosEntrada, traspasosSalida, retirosEfectivo, totalRecargasSaldo, recargasEfectivo, ventasConSaldo,
      ticketCount, ticketPromedio,
      totalMovements: active.length,
      cancelledCount: movements.filter((m) => m.is_cancelled).length,
    };
  }, [activeMovements, expenses, todayOpening, todayClosure]);

  // Fase 2 — Lista de cajeras únicas que han movido caja en el rango
  const cashiersInRange = useMemo(() => {
    const set = new Set<string>();
    for (const m of movements) {
      if (String(m.type || "").startsWith("traspaso") || m.type === "reconteo") continue;
      if (m.cashier_name && m.cashier_name.trim()) set.add(m.cashier_name.trim());
    }
    return Array.from(set).sort();
  }, [movements]);

  // Fase 2 — Movimientos filtrados por turno (cajera + horas)
  const turnMovements = useMemo(() => {
    return movements.filter((m) => {
      if (m.is_cancelled) return false;
      if (filterCashier !== "__all__" && (m.cashier_name || "") !== filterCashier) return false;
      if (filterTimeFrom || filterTimeTo) {
        const hhmm = mxTime24(m.created_at);
        if (!hhmm) return false;
        if (filterTimeFrom && hhmm < filterTimeFrom) return false;
        if (filterTimeTo && hhmm > filterTimeTo) return false;
      }
      return true;
    });
  }, [movements, filterCashier, filterTimeFrom, filterTimeTo]);

  // Stats del turno filtrado (para corte parcial)
  const turnStats = useMemo(() => {
    const sum = (arr: Movement[], method?: string) =>
      arr.filter((m) => !method || m.payment_method === method).reduce((a, m) => a + Number(m.amount || 0), 0);
    const ventas = turnMovements.filter((m) => m.type === "venta");
    const cxc = turnMovements.filter((m) => m.type === "cxc_pago");
    const ventasEfectivo = sum(ventas, "efectivo");
    const ventasTarjeta = sum(ventas, "tarjeta");
    const ventasTransferencia = sum(ventas, "transferencia");
    const cxcEfectivo = sum(cxc, "efectivo");
    const cxcTarjeta = sum(cxc, "tarjeta");
    const cxcTransferencia = sum(cxc, "transferencia");
    const totalEfectivo = ventasEfectivo + cxcEfectivo;
    const totalTarjeta = ventasTarjeta + cxcTarjeta;
    const totalTransferencia = ventasTransferencia + cxcTransferencia;
    const totalVentas = ventasEfectivo + ventasTarjeta + ventasTransferencia;
    const totalCxc = cxcEfectivo + cxcTarjeta + cxcTransferencia;
    const total = totalEfectivo + totalTarjeta + totalTransferencia;
    return {
      count: turnMovements.length,
      ventas: ventas.length,
      totalVentas, totalCxc,
      totalEfectivo, totalTarjeta, totalTransferencia, total,
      ventasEfectivo, ventasTarjeta, ventasTransferencia,
      cxcEfectivo, cxcTarjeta, cxcTransferencia,
    };
  }, [turnMovements]);

  const hasTurnFilter = filterCashier !== "__all__" || filterTimeFrom !== "" || filterTimeTo !== "";

  // Week report data
  const weekReport = useMemo(() => {
    const days: Record<string, { ventas: number; cxc: number; efectivo: number; tarjeta: number; transferencia: number; count: number; gastos: number; cancelaciones: number; montoCancelado: number }> = {};
    const endDate = new Date();
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(endDate.getDate() - i);
      const key = `${d.getFullYear()}-${`${d.getMonth()+1}`.padStart(2,"0")}-${`${d.getDate()}`.padStart(2,"0")}`;
      days[key] = { ventas: 0, cxc: 0, efectivo: 0, tarjeta: 0, transferencia: 0, count: 0, gastos: 0, cancelaciones: 0, montoCancelado: 0 };
    }
    for (const m of weekData) {
      if (!m.created_at) continue;
      const key = m.created_at.slice(0, 10);
      if (!days[key]) continue;
      const amt = Number(m.amount || 0);
      if (m.is_cancelled) {
        days[key].cancelaciones++;
        days[key].montoCancelado += amt;
        continue;
      }
      if (m.type === "venta") { days[key].ventas += amt; days[key].count++; }
      if (m.type === "cxc_pago") days[key].cxc += amt;
      if (m.payment_method === "efectivo") days[key].efectivo += amt;
      if (m.payment_method === "tarjeta") days[key].tarjeta += amt;
      if (m.payment_method === "transferencia") days[key].transferencia += amt;
    }
    // Add expenses from weekExpenses
    for (const e of weekExpenses) {
      if (!e.created_at) continue;
      const key = e.created_at.slice(0, 10);
      if (days[key]) days[key].gastos += Number(e.amount || 0);
    }
    return Object.entries(days).map(([date, vals]) => ({ date, ...vals, total: vals.ventas + vals.cxc }));
  }, [weekData, weekExpenses]);

  const weekMax = useMemo(() => Math.max(...weekReport.map((d) => d.total), 1), [weekReport]);
  const weekTotal = useMemo(() => weekReport.reduce((a, d) => a + d.total, 0), [weekReport]);

  const difference = useMemo(() => {
    return Math.ceil(Number(countedCash || 0)) - Math.ceil(stats.efectivoEsperado);
  }, [countedCash, stats.efectivoEsperado]);

  // ─── Opening helpers ───────────────────────────────────────
  const openingTotal = useMemo(() => {
    let total = 0;
    for (const d of DENOMINATIONS) {
      total += Number(denomDrafts[d.key] || 0) * d.value;
    }
    return total;
  }, [denomDrafts]);

  // ─── Closure denominations total ───────────────────────────
  const closureDenomTotal = useMemo(() => {
    let total = 0;
    for (const d of DENOMINATIONS) {
      total += Number(closureDenoms[d.key] || 0) * d.value;
    }
    return total;
  }, [closureDenoms]);

  // Si está activo el modo denominaciones, countedCash se sincroniza automáticamente
  useEffect(() => {
    if (useDenoms) {
      setCountedCash(String(Number(closureDenomTotal.toFixed(2))));
    }
  }, [closureDenomTotal, useDenoms]);

  // Reconteo: total por denominaciones
  const reconteoDenomTotal = useMemo(() => {
    let total = 0;
    for (const d of DENOMINATIONS) {
      total += Number(reconteoDenoms[d.key] || 0) * d.value;
    }
    return total;
  }, [reconteoDenoms]);

  const reconteoDifference = useMemo(() => {
    return Math.ceil(reconteoDenomTotal) - Math.ceil(stats.efectivoEsperado);
  }, [reconteoDenomTotal, stats.efectivoEsperado]);

  /** Traspaso de efectivo de ESTA caja a la otra. Lo avala la clave de administrador. */
  async function guardarTraspaso() {
    const monto = Math.round(Number(traspasoMonto) * 100) / 100;
    if (!monto || monto <= 0) { setTraspasoError("Escribe cuánto dinero se pasa"); return; }
    if (monto > stats.efectivoEsperado + 0.5 && !confirm(`El sistema espera $${money(stats.efectivoEsperado)} en esta caja y vas a pasar $${money(monto)}. ¿Continuar?`)) return;
    setTraspasoGuardando(true);
    setTraspasoError("");
    if (!(await esClaveAdmin(traspasoPin))) {
      setTraspasoError("Clave de administrador incorrecta");
      setTraspasoGuardando(false);
      return;
    }
    const destino = otraCaja(cajaEquipo);
    const nota = `Traspaso Caja ${cajaEquipo} → Caja ${destino}${traspasoNota.trim() ? `: ${traspasoNota.trim()}` : ""}`;
    // Las dos partes se guardan juntas: o entran las dos o ninguna.
    const { error } = await supabase.from("cash_movements").insert([
      { type: "traspaso_salida", source: "caja", amount: monto, payment_method: "efectivo", reference_id: null, cashier_name: nota, caja: cajaEquipo },
      { type: "traspaso_entrada", source: "caja", amount: monto, payment_method: "efectivo", reference_id: null, cashier_name: nota, caja: destino },
    ]);
    setTraspasoGuardando(false);
    if (error) { setTraspasoError("No se pudo guardar: " + error.message); return; }
    logAudit({
      action: "retiro_caja",
      amount: monto,
      entity_type: "cash_movement",
      user_label: quienEsta() || undefined,
      details: { descripcion: `${nota} por $${money(monto)} (avalado con clave de administrador)` },
    });
    setShowTraspaso(false);
    setTraspasoMonto(""); setTraspasoNota(""); setTraspasoPin("");
    alert(`Traspaso registrado: $${money(monto)} de Caja ${cajaEquipo} a Caja ${destino}.`);
    await loadMovements();
  }

  /** Retiro de efectivo de ESTA caja. Lo avala la clave de administrador y baja el efectivo esperado. */
  async function guardarRetiro() {
    const monto = Math.round(Number(retiroMonto) * 100) / 100;
    if (!monto || monto <= 0) { setRetiroError("Escribe cuánto dinero se retira"); return; }
    if (monto > stats.efectivoEsperado + 0.5 && !confirm(`El sistema espera $${money(stats.efectivoEsperado)} en esta caja y vas a retirar $${money(monto)}. ¿Continuar?`)) return;
    setRetiroGuardando(true);
    setRetiroError("");
    if (!(await esClaveAdmin(retiroPin))) {
      setRetiroError("Clave de administrador incorrecta");
      setRetiroGuardando(false);
      return;
    }
    const nota = retiroNota.trim().slice(0, 80);
    const { error } = await supabase.from("cash_movements").insert([
      { type: "traspaso_retiro", source: "caja", amount: monto, payment_method: "efectivo", reference_id: null, cashier_name: `Retiro de efectivo${nota ? `: ${nota}` : ""}`, caja: cajaEquipo },
    ]);
    setRetiroGuardando(false);
    if (error) { setRetiroError("No se pudo guardar: " + error.message); return; }
    logAudit({
      action: "retiro_caja",
      amount: monto,
      entity_type: "cash_movement",
      user_label: quienEsta() || undefined,
      details: { descripcion: `Retiro de efectivo de Caja ${cajaEquipo}${nota ? ` (${nota})` : ""} por $${money(monto)} (avalado con clave de administrador)` },
    });
    const queda = stats.efectivoEsperado - monto;
    setShowRetiro(false);
    setRetiroMonto(""); setRetiroNota(""); setRetiroPin("");
    alert(`Retiro registrado: $${money(monto)}. En la Caja ${cajaEquipo} deben quedar $${money(queda)}.`);
    await loadMovements();
  }

  /** Anula un retiro mal capturado: el efectivo vuelve a contarse en el cajón. Solo antes del corte. */
  async function anularRetiro() {
    const m = retiroPorAnular;
    if (!m || anularGuardando) return;
    if (!activeMovements.some((x) => x.id === m.id)) { setAnularError("Ese retiro ya entró en un corte guardado y no se puede anular."); return; }
    if (anularMotivo.trim().length < 3) { setAnularError("Escribe por qué se anula"); return; }
    setAnularGuardando(true);
    setAnularError("");
    if (!(await esClaveAdmin(anularPin))) {
      setAnularError("Clave de administrador incorrecta");
      setAnularGuardando(false);
      return;
    }
    // No se marca como "cancelado" para que no aparezca entre los tickets cancelados: cambia de tipo y queda el rastro.
    const { data, error } = await supabase.from("cash_movements")
      .update({ type: "traspaso_retiro_anulado", cancel_reason: anularMotivo.trim().slice(0, 200), cancelled_by: quienEsta() || "admin", cancelled_at: new Date().toISOString() })
      .eq("id", m.id).eq("type", "traspaso_retiro").select("id");
    setAnularGuardando(false);
    if (error || !data || data.length === 0) { setAnularError("No se pudo anular" + (error ? ": " + error.message : ". Recarga la página.")); return; }
    logAudit({
      action: "retiro_caja",
      amount: Number(m.amount || 0),
      entity_type: "cash_movement",
      user_label: quienEsta() || undefined,
      details: { descripcion: `ANULADO el retiro de efectivo de $${money(m.amount)} de las ${mxTime(m.created_at)} en Caja ${cajaEquipo}. Motivo: ${anularMotivo.trim()} (avalado con clave de administrador)` },
    });
    setRetiroPorAnular(null);
    setAnularMotivo(""); setAnularPin("");
    alert(`Retiro de $${money(m.amount)} anulado. Ese efectivo vuelve a contarse en la caja.`);
    await loadMovements();
  }

  /** Marca esta computadora como Caja 1 o Caja 2 (con clave de administrador). */
  async function cambiarCajaDeEquipo() {
    setCambiarCajaError("");
    if (!(await esClaveAdmin(cambiarCajaPin))) { setCambiarCajaError("Clave de administrador incorrecta"); return; }
    const nueva = otraCaja(cajaEquipo);
    setCajaEquipo(nueva);
    setCajaEquipoState(nueva);
    setCajaVista(nueva);
    setShowCambiarCaja(false);
    setCambiarCajaPin("");
    alert(`Listo: esta computadora ahora es la Caja ${nueva}. Lo que se cobre aquí entra al corte de la Caja ${nueva}.`);
  }

  async function saveReconteo() {
    if (avisoSoloConsulta()) return;
    setSaving(true);
    const now = new Date();
    const hora = now.toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit", timeZone: "America/Mexico_City" });

    // Guardar como movimiento de tipo "reconteo" para registro
    const { error } = await supabase.from("cash_movements").insert([{
      type: "reconteo",
      source: "caja",
      amount: reconteoDenomTotal,
      payment_method: "efectivo",
      cashier_name: reconteoNotes ? `Reconteo ${hora}: ${reconteoNotes}` : `Reconteo ${hora}`,
      reference_id: null,
      caja: cajaEquipo,
    }]);

    if (error) {
      alert("Error al guardar reconteo");
      console.log(error);
      setSaving(false);
      return;
    }

    setReconteoSaved(true);
    setSaving(false);
    alert(`Reconteo guardado: $${money(reconteoDenomTotal)} (diferencia: ${reconteoDifference >= 0 ? "+" : ""}$${money(reconteoDifference)})`);
  }

  function resetReconteo() {
    setReconteoDenoms({});
    setReconteoNotes("");
    setReconteoSaved(false);
  }

  // ─── Actions ───────────────────────────────────────────────
  async function saveOpening() {
    if (avisoSoloConsulta()) return;
    setSaving(true);
    const payload: any = {
      opening_date: today,
      caja: cajaEquipo,
      opened_by: quienEsta(),
      initial_amount: Number(openingTotal.toFixed(2)),
      notes: openingNotes.trim() || null,
    };
    for (const d of DENOMINATIONS) {
      payload[d.key] = Number(denomDrafts[d.key] || 0);
    }

    if (todayOpening?.id) {
      const { error } = await supabase.from("cash_openings").update(payload).eq("id", todayOpening.id);
      if (error) { alert("Error al actualizar apertura"); console.log(error); setSaving(false); return; }
    } else {
      const { error } = await supabase.from("cash_openings").insert([payload]);
      if (error) { alert("Error al guardar apertura. Verifica que las tablas existan."); console.log(error); setSaving(false); return; }
    }
    logAudit({
      action: "apertura_caja",
      amount: Number(payload.initial_amount || 0),
      entity_type: "cash_opening",
      details: {
        descripcion: todayOpening?.id
          ? `Apertura corregida. Fondo $${payload.initial_amount}`
          : `Fondo inicial $${payload.initial_amount}`,
      },
    });

    alert("Apertura de caja guardada");
    await loadOpening();
    setSaving(false);
  }

  async function saveExpense() {
    if (!expConcept.trim()) { alert("Escribe el concepto del gasto"); return; }
    const amt = Number(expAmount);
    if (!amt || amt <= 0) { alert("Escribe un monto válido"); return; }
    if (avisoSoloConsulta()) return;

    setSaving(true);
    const { error } = await supabase.from("cash_expenses").insert([{
      expense_date: today,
      caja: cajaEquipo,
      registered_by: quienEsta(),
      concept: expConcept.trim(),
      amount: Number(amt.toFixed(2)),
      category: expCategory,
      notes: expNotes.trim() || null,
      payment_method: expPaymentMethod,
    }]);

    if (error) { alert("Error al guardar gasto"); console.log(error); setSaving(false); return; }

    // Queda registrado en la bitácora del día
    logAudit({
      action: "gasto_registrado",
      amount: Number(amt.toFixed(2)),
      entity_type: "cash_expense",
      details: {
        descripcion: `${expConcept.trim()} (${expCategory}, ${expPaymentMethod})`,
      },
    });

    setExpConcept("");
    setExpAmount("");
    setExpCategory("varios");
    setExpNotes("");
    setExpPaymentMethod("efectivo");
    alert("Gasto registrado");
    await loadExpenses();
    setSaving(false);
  }

  async function deleteExpense(id: string) {
    if (avisoSoloConsulta()) return;
    if (!confirm("¿Eliminar este gasto?")) return;
    await supabase.from("cash_expenses").delete().eq("id", id);
    await loadExpenses();
  }

  async function saveClosure() {
    if (closureLockRef.current) return; // segundo clic: ignorar
    closureLockRef.current = true;
    setSaving(true);
    try {
      await saveClosureInner();
    } finally {
      closureLockRef.current = false;
      setSaving(false);
    }
  }

  async function saveClosureInner() {
    if (avisoSoloConsulta()) return;
    const counted = Number(countedCash || 0);
    if (countedCash === "" || isNaN(counted) || counted < 0) {
      alert("Captura un efectivo contado válido");
      return;
    }

    // El corte siempre es de HOY: si el filtro de fechas está en otro día,
    // los totales en pantalla no corresponden y el corte saldría mal.
    if (dateFrom !== today || dateTo !== today) {
      alert("Para guardar el corte, el filtro de fechas debe estar en el día de hoy.");
      return;
    }

    // El corte se calcula con lo que esta pantalla cargó. Si después entró un cobro, abono o
    // gasto de esta caja (por ejemplo desde otra pestaña), primero se actualiza para no
    // cerrar con totales viejos.
    {
      const iniHoy = mxToISO(today, "start");
      const [ultMov, ultGasto] = await Promise.all([
        supabase.from("cash_movements").select("created_at").eq("caja", cajaEquipo).gte("created_at", iniHoy).order("created_at", { ascending: false }).limit(1).maybeSingle(),
        supabase.from("cash_expenses").select("created_at").eq("caja", cajaEquipo).gte("created_at", iniHoy).order("created_at", { ascending: false }).limit(1).maybeSingle(),
      ]);
      const masReciente = (lista: { created_at?: string | null }[]) => lista.reduce((mx, r) => Math.max(mx, r.created_at ? new Date(r.created_at).getTime() : 0), 0);
      const movNuevo = ultMov.data?.created_at ? new Date(ultMov.data.created_at).getTime() > masReciente(movements) : false;
      const gastoNuevo = ultGasto.data?.created_at ? new Date(ultGasto.data.created_at).getTime() > masReciente(expenses) : false;
      if (movNuevo || gastoNuevo) {
        await Promise.all([loadMovements(), loadExpenses()]);
        alert("Entraron movimientos nuevos en esta caja después de abrir esta pantalla.\n\nYa se actualizaron los totales: revísalos y vuelve a guardar el corte.");
        return;
      }
    }

    // Bloquear cierre si hay tickets preparados sin cobrar (anti-robo)
    const todayStart = mxToISO(today, "start");
    const todayEnd = mxToISO(today, "end");
    const { data: uncollected } = await supabase
      .from("orders")
      .select("id, customer_name, created_at, status, source")
      .or("payment_status.eq.pendiente,payment_status.is.null")
      .gte("created_at", todayStart)
      .lte("created_at", todayEnd);

    // Solo bloquear por tickets YA preparados (terminado) o de mostrador
    // Estos candados son de la caja principal: la Caja 2 no responde por los tickets de mostrador.
    const blocking = cajaEquipo !== 1 ? [] : (uncollected || []).filter((o: any) =>
      o.status === "terminado" || o.source === "mostrador"
    );

    if (blocking.length > 0) {
      const list = blocking.slice(0, 10).map((o: any) =>
        `• TK-${o.id.slice(0, 6)} — ${o.customer_name || "Mostrador"}`
      ).join("\n");
      alert(
        `No puedes cerrar caja. Hay ${blocking.length} ticket(s) preparados sin cobrar:\n\n${list}\n\n` +
        `Cobra o cancela estos tickets antes de hacer el cierre.`
      );
      return;
    }

    // Bloquear cierre si hay tickets de MOSTRADOR ya cobrados pero sin entregar
    // (los que siguen apareciendo en el tablero de los carniceros).
    // No aplica al panel de repartidores: esos son pedidos a domicilio.
    const { data: sinEntregar } = await supabase
      .from("orders")
      .select("id, customer_name, created_at, status, payment_status, source")
      .eq("source", "mostrador")
      .in("payment_status", ["pagado", "credito", "credito_autorizado"])
      .gte("created_at", todayStart)
      .lte("created_at", todayEnd);

    const pendientesEntrega = cajaEquipo !== 1 ? [] : (sinEntregar || []).filter(
      (o: any) => o.status !== "entregado" && o.status !== "cancelado"
    );

    if (pendientesEntrega.length > 0) {
      const list2 = pendientesEntrega.slice(0, 10).map((o: any) => {
        const hora = new Date(o.created_at).toLocaleTimeString("es-MX", {
          hour: "2-digit",
          minute: "2-digit",
          timeZone: "America/Mexico_City",
        });
        return `• TK-${o.id.slice(0, 6)} — ${o.customer_name || "Mostrador"} (${hora})`;
      }).join("\n");

      alert(
        `No puedes cerrar caja. Hay ${pendientesEntrega.length} ticket(s) de mostrador ya cobrados que NO se han entregado:\n\n${list2}\n\n` +
        `Los carniceros los siguen viendo pendientes en su pantalla. Entrégalos desde Mostrador antes de hacer el cierre.`
      );
      return;
    }

    const closedBy = (() => {
      try { return sessionStorage.getItem("pin_name") || sessionStorage.getItem("pin_role") || null; }
      catch { return null; }
    })();

    const payload: any = {
      closure_date: today,
      caja: cajaEquipo,
      expected_cash: Math.ceil(stats.efectivoEsperado),
      counted_cash: Math.ceil(counted),
      difference: difference,
      notes: closureNotes.trim() || null,
      total_sales: Math.ceil(stats.totalVentas),
      total_cxc: Math.ceil(stats.totalCxc),
      total_card: Math.ceil(stats.totalTarjeta),
      total_transfer: Math.ceil(stats.totalTransferencia),
      total_general: Math.ceil(stats.totalGeneral),
      total_recargas_saldo: Math.ceil(stats.totalRecargasSaldo),
      total_pagado_saldo: Math.ceil(stats.ventasConSaldo),
      total_expenses: Math.ceil(stats.totalGastos),
      initial_amount: Number(stats.fondoInicial.toFixed(2)),
      closed_by: closedBy,
    };
    // Denominaciones del cierre (si el usuario las capturó)
    for (const d of DENOMINATIONS) {
      payload[d.key] = Number(closureDenoms[d.key] || 0);
    }

    // Siempre insertar un nuevo registro de cierre (cada corte es independiente)
    const { error } = await supabase.from("cash_closures").insert([payload]);
    if (error) { alert("Error al guardar cierre"); console.log(error); return; }

    logAudit({
      action: "cierre_caja",
      amount: Number(payload.total_general || 0),
      entity_type: "cash_closure",
      user_label: String(payload.closed_by || "") || undefined,
      details: {
        descripcion: `Contado $${payload.counted_cash} vs esperado $${payload.expected_cash}. Diferencia $${payload.difference}`,
      },
    });

    alert("Cierre de caja guardado");
    // Recargar para que el siguiente corte solo cuente movimientos nuevos
    await Promise.all([loadTodayClosure(), loadClosureHistory()]);
    // Limpiar formulario para el siguiente corte
    setCountedCash("");
    setClosureNotes("");
    setClosureDenoms({});
  }

  // ─── Exportar cierre a PDF ─────────────────────────────────
  async function exportClosurePDF(closure?: CashClosure | null) {
    try {
    const jsPDF = await loadJsPDF();
    const supabaseRef = supabase;
    const cl = closure || todayClosure;
    const cajaRep = Number(cl?.caja || cajaVista);
    // Si no hay cierre, usar stats en vivo
    const useLive = !cl;
    const closureDate = cl?.closure_date || today;
    const closureTime = cl?.created_at ? fmtDateTime(cl.created_at) : fmtDateTime(new Date().toISOString());
    const closedBy = cl?.closed_by || "";

    const totalVentas = cl ? Number(cl.total_sales || 0) : stats.totalVentas;
    const totalCxc = cl ? Number(cl.total_cxc || 0) : stats.totalCxc;
    const totalTarjeta = cl ? Number(cl.total_card || 0) : stats.totalTarjeta;
    const totalTransfer = cl ? Number(cl.total_transfer || 0) : stats.totalTransferencia;
    const totalGeneral = cl ? Number(cl.total_general || 0) : stats.totalGeneral;
    const totalGastos = cl ? Number(cl.total_expenses || 0) : stats.totalGastos;
    const fondoIni = cl ? Number(cl.initial_amount || 0) : stats.fondoInicial;
    const esperado = cl ? Number(cl.expected_cash || 0) : stats.efectivoEsperado;
    const contado = cl ? Number(cl.counted_cash || 0) : 0;
    const diferencia = cl ? Number(cl.difference || 0) : 0;

    // Obtener datos extra del día
    const dayStart = mxToISO(closureDate, "start");
    const dayEnd = mxToISO(closureDate, "end");

    // ── Fechas para comparativos ──
    const closureDateObj = new Date(closureDate + "T12:00:00");
    const yesterdayDate = new Date(closureDateObj); yesterdayDate.setDate(yesterdayDate.getDate() - 1);
    const lastMonthDate = new Date(closureDateObj); lastMonthDate.setMonth(lastMonthDate.getMonth() - 1);
    const lastYearDate = new Date(closureDateObj); lastYearDate.setFullYear(lastYearDate.getFullYear() - 1);
    const fmtD = (d: Date) => d.toISOString().slice(0, 10);
    const yStart = mxToISO(fmtD(yesterdayDate), "start"); const yEnd = mxToISO(fmtD(yesterdayDate), "end");
    const mStart = mxToISO(fmtD(lastMonthDate), "start"); const mEnd = mxToISO(fmtD(lastMonthDate), "end");
    const aStart = mxToISO(fmtD(lastYearDate), "start"); const aEnd = mxToISO(fmtD(lastYearDate), "end");
    // Mañana para pedidos pendientes
    const tomorrowDate = new Date(closureDateObj); tomorrowDate.setDate(tomorrowDate.getDate() + 1);
    const tmStart = mxToISO(fmtD(tomorrowDate), "start"); const tmEnd = mxToISO(fmtD(tomorrowDate), "end");

    const [movRes, expRes, creditRes, cxcNotesRes, cxcPaysRes, cancelledOrdersRes,
           dayOrdersRes, editedOrdersRes, cxcBalanceRes,
           yMovRes, mMovRes, aMovRes, tomorrowOrdersRes, dailySummariesRes] = await Promise.all([
      supabaseRef.from("cash_movements").select("*").eq("caja", cajaRep).gte("created_at", dayStart).lte("created_at", dayEnd).order("created_at", { ascending: true }).limit(5000),
      supabaseRef.from("cash_expenses").select("*").eq("caja", cajaRep).gte("created_at", dayStart).lte("created_at", dayEnd).order("created_at", { ascending: true }),
      supabaseRef.from("orders").select("id, customer_name, created_at, payment_method").eq("payment_method", "credito").gte("created_at", dayStart).lte("created_at", dayEnd),
      supabaseRef.from("cxc_notes").select("id, customer_name, total_amount, note_number, created_at").gte("created_at", dayStart).lte("created_at", dayEnd).order("created_at", { ascending: true }),
      supabaseRef.from("cxc_payments").select("id, customer_name, amount, payment_method, created_at").gte("created_at", dayStart).lte("created_at", dayEnd).order("created_at", { ascending: true }),
      supabaseRef.from("orders").select("id, customer_name, captured_by, created_at, canceled_at, status, cancel_reason, cancelled_by").or("status.eq.cancelado,payment_status.eq.cancelado").gte("created_at", dayStart).lte("created_at", dayEnd).order("created_at", { ascending: true }),
      // Orders del día con items para top productos, clientes, carniceros, descuentos
      supabaseRef.from("orders").select("id, customer_name, captured_by, discount_amount, edited_at, edited_by, status, order_items(product, kilos, price, quantity, sale_type, prepared_kilos, is_fixed_price_piece)").in("status", ["pendiente", "terminado", "entregado"]).gte("created_at", dayStart).lte("created_at", dayEnd),
      // Tickets editados del día
      supabaseRef.from("orders").select("id, customer_name, edited_by, edited_at").not("edited_at", "is", null).gte("created_at", dayStart).lte("created_at", dayEnd),
      // Saldo CxC global
      supabaseRef.from("cxc_notes").select("balance_due").in("status", ["pendiente", "parcial"]),
      // Comparativos — solo totales de cash_movements activos
      supabaseRef.from("cash_movements").select("amount").eq("is_cancelled", false).eq("type", "venta").gte("created_at", yStart).lte("created_at", yEnd),
      supabaseRef.from("cash_movements").select("amount").eq("is_cancelled", false).eq("type", "venta").gte("created_at", mStart).lte("created_at", mEnd),
      supabaseRef.from("cash_movements").select("amount").eq("is_cancelled", false).eq("type", "venta").gte("created_at", aStart).lte("created_at", aEnd),
      // Pedidos para mañana
      supabaseRef.from("orders").select("id, customer_name, order_items(product, kilos, prepared_kilos, price, quantity, sale_type, is_fixed_price_piece)").in("status", ["nuevo", "pendiente", "proceso"]).gte("delivery_date", fmtD(tomorrowDate)).lte("delivery_date", fmtD(tomorrowDate)),
      // Fallback: daily_summaries para comparativos históricos
      supabaseRef.from("daily_summaries").select("date, venta").in("date", [fmtD(yesterdayDate), fmtD(lastMonthDate), fmtD(lastYearDate)]),
    ]);

    const dayMovements = (movRes.data || []) as Movement[];

    // ─── Mapa reference_id → customer_name para mostrar en cada movimiento ───
    const refIdsForNames = Array.from(new Set(dayMovements.map((m) => m.reference_id).filter(Boolean)));
    if (refIdsForNames.length > 0) {
      const [{ data: ordersForNames }, { data: paymentsForNames }] = await Promise.all([
        supabaseRef.from("orders").select("id, customer_name").in("id", refIdsForNames),
        supabaseRef.from("cxc_payments").select("id, customer_name").in("id", refIdsForNames),
      ]);
      const customerMap: Record<string, string> = {};
      for (const o of (ordersForNames || []) as { id: string; customer_name: string }[]) {
        customerMap[o.id] = o.customer_name || "MOSTRADOR";
      }
      for (const p of (paymentsForNames || []) as { id: string; customer_name: string }[]) {
        customerMap[p.id] = p.customer_name || "Sin nombre";
      }
      setMovementCustomerMap(customerMap);
    } else {
      setMovementCustomerMap({});
    }
    const dayExpenses = (expRes.data || []) as CashExpense[];
    const creditOrders = creditRes.data || [];
    const dayCxcNotes = cxcNotesRes.data || [];
    const dayCxcPayments = cxcPaysRes.data || [];
    const dayCancelledOrders = cancelledOrdersRes.data || [];
    const dayOrders = dayOrdersRes.data || [];
    const editedOrders = editedOrdersRes.data || [];
    const cxcBalanceAll = cxcBalanceRes.data || [];
    const yesterdayMov = yMovRes.data || [];
    const lastMonthMov = mMovRes.data || [];
    const lastYearMov = aMovRes.data || [];
    const tomorrowOrders = tomorrowOrdersRes.data || [];
    // Mapa de daily_summaries para fallback histórico
    const dsMap: Record<string, number> = {};
    for (const ds of (dailySummariesRes.data || []) as any[]) {
      dsMap[ds.date] = Number(ds.venta || 0);
    }

    // Enriquecer movimientos con datos de orders (cliente y carnicero)
    const refIds = dayMovements.filter(m => m.reference_id).map(m => m.reference_id!);
    let orderMap: Record<string, { customer_name?: string; captured_by?: string }> = {};
    if (refIds.length > 0) {
      const { data: ordersData } = await supabaseRef.from("orders").select("id, customer_name, captured_by").in("id", refIds);
      for (const o of (ordersData || [])) {
        orderMap[o.id] = { customer_name: o.customer_name, captured_by: o.captured_by };
      }
    }

    const cancelled = dayMovements.filter((m: any) => m.is_cancelled);
    const active = dayMovements.filter((m: any) => !m.is_cancelled);
    const creditoNuevo = creditOrders.reduce((a: number, o: any) => a + Number(o.total || 0), 0);

    // ── Cálculos para secciones nuevas ──
    // Top productos
    const prodMap: Record<string, { kg: number; pz: number; total: number }> = {};
    for (const o of dayOrders) {
      for (const it of (o.order_items || [])) {
        const key = it.product || "Sin nombre";
        if (!prodMap[key]) prodMap[key] = { kg: 0, pz: 0, total: 0 };
        if (it.is_fixed_price_piece) {
          prodMap[key].pz += Number(it.quantity || 0);
        } else {
          prodMap[key].kg += Number(it.prepared_kilos ?? it.kilos ?? 0);
        }
        prodMap[key].total += itemSubtotal(it as never);
      }
    }
    const topProds = Object.entries(prodMap).sort((a, b) => b[1].total - a[1].total).slice(0, 10);

    // Top clientes
    const clientMap: Record<string, number> = {};
    for (const o of dayOrders) {
      const name = o.customer_name || "Mostrador";
      const items = (o.order_items || []);
      let t = 0;
      for (const it of items) {
        t += itemSubtotal(it);
      }
      clientMap[name] = (clientMap[name] || 0) + t;
    }
    const topClients = Object.entries(clientMap).sort((a, b) => b[1] - a[1]).slice(0, 5);

    // Resumen por carnicero
    const carniceroMap: Record<string, { tickets: number; total: number }> = {};
    for (const o of dayOrders) {
      const name = o.captured_by || "Sin asignar";
      if (!carniceroMap[name]) carniceroMap[name] = { tickets: 0, total: 0 };
      carniceroMap[name].tickets++;
      for (const it of (o.order_items || [])) {
        carniceroMap[name].total += itemSubtotal(it);
      }
    }
    const carniceroList = Object.entries(carniceroMap).sort((a, b) => b[1].total - a[1].total);

    // Descuentos aplicados
    const discountOrders = dayOrders.filter((o: any) => Number(o.discount_amount || 0) > 0);

    // Comparativos
    const sumMov = (arr: any[]) => arr.reduce((a: number, m: any) => a + Number(m.amount || 0), 0);
    const ventasHoy = active.filter((m: any) => m.type === "venta").reduce((a: number, m: any) => a + Number(m.amount || 0), 0);
    const gastosOpHoy = dayExpenses.reduce((a: number, e: any) => a + Number(e.amount || 0), 0);
    const utilidadHoy = ventasHoy - gastosOpHoy;
    const ventasAyer = sumMov(yesterdayMov) || dsMap[fmtD(yesterdayDate)] || 0;
    const ventasMesAnt = sumMov(lastMonthMov) || dsMap[fmtD(lastMonthDate)] || 0;
    const ventasAnioAnt = sumMov(lastYearMov) || dsMap[fmtD(lastYearDate)] || 0;

    // Saldo CxC acumulado
    const saldoCxcTotal = cxcBalanceAll.reduce((a: number, n: any) => a + Number(n.balance_due || 0), 0);

    // ─── Generar PDF ───
    const doc = new jsPDF({ unit: "mm", format: "letter" });
    const W = doc.internal.pageSize.getWidth();
    let y = 18;
    const marginL = 16;
    const marginR = W - 16;
    const colW = marginR - marginL;

    function addPage() { doc.addPage(); y = 18; }
    function checkPage(need: number) { if (y + need > 270) addPage(); }

    // Header
    doc.setFontSize(20);
    doc.setFont("helvetica", "bold");
    doc.text("SERGIO'S CARNICERIA", W / 2, y, { align: "center" });
    y += 8;
    doc.setFontSize(14);
    doc.text(`REPORTE DE CIERRE DE CAJA ${cajaRep}`, W / 2, y, { align: "center" });
    y += 8;
    doc.setDrawColor(123, 34, 24);
    doc.setLineWidth(0.8);
    doc.line(marginL, y, marginR, y);
    y += 7;

    // Info general
    doc.setFontSize(10);
    doc.setFont("helvetica", "normal");
    doc.text(`Fecha: ${fmtDate(closureDate)}`, marginL, y);
    doc.text(`Registrado: ${closureTime}`, marginR, y, { align: "right" });
    y += 5;
    if (closedBy) { doc.text(`Cerrado por: ${closedBy}`, marginL, y); y += 5; }
    y += 3;

    // ── Sección helper ──
    function sectionTitle(title: string) {
      checkPage(12);
      doc.setFillColor(123, 34, 24);
      doc.rect(marginL, y, colW, 7, "F");
      doc.setTextColor(255, 255, 255);
      doc.setFontSize(10);
      doc.setFont("helvetica", "bold");
      doc.text(title, marginL + 3, y + 5);
      doc.setTextColor(0, 0, 0);
      y += 10;
    }

    function row(label: string, value: string, bold = false) {
      checkPage(6);
      doc.setFontSize(9);
      doc.setFont("helvetica", bold ? "bold" : "normal");
      doc.text(label, marginL + 2, y);
      doc.text(value, marginR - 2, y, { align: "right" });
      y += 5;
    }

    function separator() {
      checkPage(4);
      doc.setDrawColor(200, 200, 200);
      doc.setLineWidth(0.3);
      doc.line(marginL, y, marginR, y);
      y += 3;
    }

    // Totales CxC calculados de las tablas reales
    const pdfTotalCxcPagos = dayCxcPayments.reduce((a: number, p: any) => a + Number(p.amount || 0), 0);
    const pdfTotalCxcNotas = dayCxcNotes.reduce((a: number, n: any) => a + Number(n.total_amount || 0), 0);

    // ═══ RESUMEN GENERAL ═══
    sectionTitle("RESUMEN GENERAL");
    row("Fondo inicial", `$${money(fondoIni)}`);
    row("Total ventas (contado)", `$${money(totalVentas)}`, true);
    row("Cobros CxC (abonos)", `$${money(pdfTotalCxcPagos)}`);
    row("Crédito nuevo del día", `$${money(pdfTotalCxcNotas)}`);
    separator();
    row("Total general", `$${money(totalGeneral)}`, true);
    y += 3;

    // ═══ DESGLOSE POR MÉTODO ═══
    sectionTitle("DESGLOSE POR METODO DE PAGO");
    const ventasEf = active.filter((m: any) => m.type === "venta" && m.payment_method === "efectivo").reduce((a: number, m: any) => a + Number(m.amount || 0), 0);
    const ventasTj = active.filter((m: any) => m.type === "venta" && m.payment_method === "tarjeta").reduce((a: number, m: any) => a + Number(m.amount || 0), 0);
    const ventasTr = active.filter((m: any) => m.type === "venta" && m.payment_method === "transferencia").reduce((a: number, m: any) => a + Number(m.amount || 0), 0);
    const ventasRep = active.filter((m: any) => m.type === "venta" && m.payment_method === "repartidor").reduce((a: number, m: any) => a + Number(m.amount || 0), 0);
    const cxcEf = active.filter((m: any) => m.type === "cxc_pago" && m.payment_method === "efectivo").reduce((a: number, m: any) => a + Number(m.amount || 0), 0);
    const cxcTj = active.filter((m: any) => m.type === "cxc_pago" && m.payment_method === "tarjeta").reduce((a: number, m: any) => a + Number(m.amount || 0), 0);
    const cxcTr = active.filter((m: any) => m.type === "cxc_pago" && m.payment_method === "transferencia").reduce((a: number, m: any) => a + Number(m.amount || 0), 0);

    doc.setFontSize(9);
    doc.setFont("helvetica", "bold");
    doc.text("", marginL + 2, y);
    doc.text("Efectivo", marginL + 70, y, { align: "right" });
    doc.text("Tarjeta", marginL + 110, y, { align: "right" });
    doc.text("Transf.", marginR - 2, y, { align: "right" });
    y += 5;
    doc.setFont("helvetica", "normal");
    doc.text("Ventas", marginL + 2, y);
    doc.text(`$${money(ventasEf)}`, marginL + 70, y, { align: "right" });
    doc.text(`$${money(ventasTj)}`, marginL + 110, y, { align: "right" });
    doc.text(`$${money(ventasTr)}`, marginR - 2, y, { align: "right" });
    y += 5;
    doc.text("Cobros CxC", marginL + 2, y);
    doc.text(`$${money(cxcEf)}`, marginL + 70, y, { align: "right" });
    doc.text(`$${money(cxcTj)}`, marginL + 110, y, { align: "right" });
    doc.text(`$${money(cxcTr)}`, marginR - 2, y, { align: "right" });
    if (ventasRep > 0) {
      y += 5;
      doc.text("Con repartidores (efectivo pendiente)", marginL + 2, y);
      doc.text(`$${money(ventasRep)}`, marginR - 2, y, { align: "right" });
    }
    const cambioRepPend = active.filter((m: any) => m.type === "venta" && m.payment_method === "repartidor").reduce((a: number, m: any) => a + Number(m.delivery_change_out || 0), 0);
    if (cambioRepPend > 0) {
      y += 5;
      doc.text("Cambio que se llevaron repartidores (sale del cajón)", marginL + 2, y);
      doc.text(`-$${money(cambioRepPend)}`, marginR - 2, y, { align: "right" });
    }
    const entregasRep = active.filter((m: any) => m.type === "entrega_repartidor").reduce((a: number, m: any) => a + Number(m.amount || 0), 0);
    if (entregasRep > 0) {
      y += 5;
      doc.text("Repartidores entregaron efectivo de otro día", marginL + 2, y);
      doc.text(`$${money(entregasRep)}`, marginR - 2, y, { align: "right" });
    }
    // Saldo a favor: recargas recibidas (entran al corte) y ventas pagadas con saldo (no entra dinero)
    const recargasPdf = active.filter((m: any) => m.type === "recarga_saldo");
    const sumaRec = (metodo: string) => recargasPdf.filter((m: any) => m.payment_method === metodo).reduce((a: number, m: any) => a + Number(m.amount || 0), 0);
    if (recargasPdf.length > 0) {
      y += 5;
      doc.text("Recargas de saldo de clientes", marginL + 2, y);
      doc.text(`$${money(sumaRec("efectivo"))}`, marginL + 70, y, { align: "right" });
      doc.text(`$${money(sumaRec("tarjeta"))}`, marginL + 110, y, { align: "right" });
      doc.text(`$${money(sumaRec("transferencia"))}`, marginR - 2, y, { align: "right" });
    }
    const pagadoSaldoPdf = active.filter((m: any) => m.type === "venta" && m.payment_method === "saldo").reduce((a: number, m: any) => a + Number(m.amount || 0), 0);
    if (pagadoSaldoPdf > 0) {
      y += 5;
      doc.text("Ventas pagadas con saldo (el dinero entró al recargar)", marginL + 2, y);
      doc.text(`$${money(pagadoSaldoPdf)}`, marginR - 2, y, { align: "right" });
    }
    y += 5;
    separator();
    doc.setFont("helvetica", "bold");
    doc.text("Total", marginL + 2, y);
    doc.text(`$${money(ventasEf + cxcEf)}`, marginL + 70, y, { align: "right" });
    doc.text(`$${money(ventasTj + cxcTj)}`, marginL + 110, y, { align: "right" });
    doc.text(`$${money(ventasTr + cxcTr)}`, marginR - 2, y, { align: "right" });
    y += 8;

    // ═══ GASTOS ═══
    sectionTitle("GASTOS / SALIDAS");
    if (dayExpenses.length === 0) {
      doc.setFontSize(9); doc.setFont("helvetica", "italic");
      doc.text("Sin gastos registrados", marginL + 2, y); y += 5;
    } else {
      for (const e of dayExpenses) {
        checkPage(6);
        row(e.concept || e.category, `-$${money(e.amount)}`);
      }
      separator();
      row("Total gastos", `-$${money(totalGastos)}`, true);
    }
    y += 3;

    // ═══ CANJE DE PUNTOS ═══
    if (canjePuntos.pesos > 0) {
      sectionTitle("PROGRAMA DE PUNTOS");
      row("Canjes del día", String(canjePuntos.canjes));
      row("Puntos usados", String(canjePuntos.puntos));
      row("Descuento otorgado", `-$${money(canjePuntos.pesos)}`, true);
      y += 3;
    }

    // ═══ CANCELACIONES ═══
    if (cancelled.length > 0) {
      sectionTitle("CANCELACIONES");
      const montoCancel = cancelled.reduce((a: number, m: any) => a + Number(m.amount || 0), 0);
      row("Tickets cancelados", String(cancelled.length));
      row("Monto total cancelado", `$${money(montoCancel)}`, true);
      y += 2;
      for (const m of cancelled) {
        checkPage(10);
        doc.setFontSize(8); doc.setFont("helvetica", "normal");
        const hora = mxTime(m.created_at);
        doc.text(`${hora} — $${money(m.amount)} — ${m.cashier_name || "—"} — ${(m as any).cancel_reason || "Sin motivo"}`, marginL + 2, y);
        y += 4;
      }
      y += 3;
    }

    // ═══ RETIROS DE EFECTIVO ═══
    const retirosPdf = dayMovements.filter((m) => !m.is_cancelled && m.type === "traspaso_retiro");
    if (retirosPdf.length > 0) {
      sectionTitle("RETIROS DE EFECTIVO");
      for (const m of retirosPdf) {
        checkPage(6);
        row(`${mxTime(m.created_at)}${notaRetiro(m.cashier_name) ? " · " + notaRetiro(m.cashier_name) : ""}`, `-$${money(m.amount)}`);
      }
      separator();
      row("Total retirado", `-$${money(retirosPdf.reduce((a, m) => a + Number(m.amount || 0), 0))}`, true);
      y += 3;
    }

    // ═══ ARQUEO DE CAJA ═══
    if (cl) {
      sectionTitle("ARQUEO DE CAJA");
      row("Efectivo esperado", `$${money(esperado)}`);
      row("Efectivo contado", `$${money(contado)}`);
      const sign = diferencia >= 0 ? "+" : "";
      row("Diferencia", `${sign}$${money(diferencia)}`, true);

      // Denominaciones
      const hasDenoms = DENOMINATIONS.some((d) => Number((cl as any)[d.key] || 0) > 0);
      if (hasDenoms) {
        y += 2;
        doc.setFontSize(8); doc.setFont("helvetica", "bold");
        doc.text("Denominaciones:", marginL + 2, y); y += 4;
        doc.setFont("helvetica", "normal");
        for (const d of DENOMINATIONS) {
          const cant = Number((cl as any)[d.key] || 0);
          if (cant > 0) {
            checkPage(5);
            doc.text(`${d.label} x ${cant} = $${money(cant * d.value)}`, marginL + 4, y);
            y += 4;
          }
        }
      }
      y += 3;
    }

    // ═══ CxC DEL DÍA ═══
    if (dayCxcNotes.length > 0 || dayCxcPayments.length > 0) {
      sectionTitle("CUENTAS POR COBRAR (CxC)");
      if (dayCxcNotes.length > 0) {
        doc.setFontSize(8); doc.setFont("helvetica", "bold");
        doc.text("Notas nuevas de crédito:", marginL + 2, y); y += 4;
        doc.setFont("helvetica", "normal");
        for (const n of dayCxcNotes) {
          checkPage(5);
          const hora = mxTime(n.created_at);
          doc.text(`${hora}  ${(n.customer_name || "Sin cliente").slice(0, 25)} — $${money(n.total_amount)}`, marginL + 4, y);
          y += 4;
        }
        const totalNotasNuevas = dayCxcNotes.reduce((a: number, n: any) => a + Number(n.total_amount || 0), 0);
        separator();
        row("Total notas nuevas", `$${money(totalNotasNuevas)}`, true);
        y += 2;
      }
      if (dayCxcPayments.length > 0) {
        doc.setFontSize(8); doc.setFont("helvetica", "bold");
        doc.text("Pagos/abonos recibidos:", marginL + 2, y); y += 4;
        doc.setFont("helvetica", "normal");
        for (const p of dayCxcPayments) {
          checkPage(5);
          const hora = mxTime(p.created_at);
          doc.text(`${hora}  ${(p.customer_name || "Sin cliente").slice(0, 20)} — ${methodName(p.payment_method)} — $${money(p.amount)}`, marginL + 4, y);
          y += 4;
        }
        const totalPagos = dayCxcPayments.reduce((a: number, p: any) => a + Number(p.amount || 0), 0);
        separator();
        row("Total pagos CxC", `$${money(totalPagos)}`, true);
      }
      y += 3;
    }

    // ═══ TICKETS CANCELADOS (ORDERS) ═══
    if (dayCancelledOrders.length > 0) {
      sectionTitle("TICKETS CANCELADOS (sin cobrar)");
      doc.setFontSize(7); doc.setFont("helvetica", "bold");
      doc.text("Hora", marginL + 2, y);
      doc.text("Cliente", marginL + 20, y);
      doc.text("Canceló", marginL + 60, y);
      doc.text("Motivo", marginL + 90, y);
      y += 4;
      doc.setFont("helvetica", "normal");
      for (const o of dayCancelledOrders) {
        checkPage(5);
        const oo = o as { canceled_at?: string; created_at?: string; customer_name?: string;
                          captured_by?: string; cancelled_by?: string; cancel_reason?: string };
        doc.text(mxTime(oo.canceled_at || oo.created_at), marginL + 2, y);
        doc.text((oo.customer_name || "Mostrador").slice(0, 20), marginL + 20, y);
        doc.text((oo.cancelled_by || oo.captured_by || "—").slice(0, 14), marginL + 60, y);
        doc.text((oo.cancel_reason || "Sin motivo").slice(0, 42), marginL + 90, y);
        y += 4;
      }
      row("Total tickets cancelados", String(dayCancelledOrders.length), true);
      y += 3;
    }

    // ═══ MOVIMIENTOS DEL DÍA ═══
    sectionTitle("DETALLE DE MOVIMIENTOS (" + active.length + ")");
    doc.setFontSize(7); doc.setFont("helvetica", "bold");
    doc.text("Hora", marginL + 2, y);
    doc.text("Tipo", marginL + 18, y);
    doc.text("Cliente", marginL + 40, y);
    doc.text("Carnicero", marginL + 78, y);
    doc.text("Cajera", marginL + 108, y);
    doc.text("Metodo", marginL + 132, y);
    doc.text("Monto", marginR - 2, y, { align: "right" });
    y += 4;
    doc.setFont("helvetica", "normal");

    for (const m of active) {
      checkPage(5);
      const hora = mxTime(m.created_at);
      const ord = m.reference_id ? orderMap[m.reference_id] : undefined;
      doc.text(hora, marginL + 2, y);
      doc.text(typeName(m.type), marginL + 18, y);
      doc.text((ord?.customer_name || "—").slice(0, 16), marginL + 40, y);
      doc.text((ord?.captured_by || "—").slice(0, 12), marginL + 78, y);
      doc.text((m.cashier_name || "—").slice(0, 10), marginL + 108, y);
      doc.text(methodName(m.payment_method), marginL + 132, y);
      doc.text(`$${money(m.amount)}`, marginR - 2, y, { align: "right" });
      y += 4;
    }

    // ═══ TOP 10 PRODUCTOS MÁS VENDIDOS ═══
    if (topProds.length > 0) {
      sectionTitle("TOP 10 PRODUCTOS MAS VENDIDOS");
      doc.setFontSize(7); doc.setFont("helvetica", "bold");
      doc.text("#", marginL + 2, y);
      doc.text("Producto", marginL + 8, y);
      doc.text("Kg / Pz", marginL + 100, y, { align: "right" });
      doc.text("Monto", marginR - 2, y, { align: "right" });
      y += 4;
      doc.setFont("helvetica", "normal");
      topProds.forEach(([name, d], i) => {
        checkPage(5);
        doc.text(String(i + 1), marginL + 2, y);
        doc.text(name.slice(0, 35), marginL + 8, y);
        const qtyLabel = d.kg > 0 && d.pz > 0 ? `${d.kg.toFixed(1)} kg + ${d.pz} pz` : d.pz > 0 ? `${d.pz} pz` : `${d.kg.toFixed(1)} kg`;
        doc.text(qtyLabel, marginL + 100, y, { align: "right" });
        doc.text(`$${money(d.total)}`, marginR - 2, y, { align: "right" });
        y += 4;
      });
      y += 3;
    }

    // ═══ TOP 5 CLIENTES DEL DÍA ═══
    if (topClients.length > 0) {
      sectionTitle("TOP 5 CLIENTES DEL DIA");
      doc.setFontSize(7); doc.setFont("helvetica", "bold");
      doc.text("#", marginL + 2, y);
      doc.text("Cliente", marginL + 8, y);
      doc.text("Total", marginR - 2, y, { align: "right" });
      y += 4;
      doc.setFont("helvetica", "normal");
      topClients.forEach(([name, total], i) => {
        checkPage(5);
        doc.text(String(i + 1), marginL + 2, y);
        doc.text(name.slice(0, 40), marginL + 8, y);
        doc.text(`$${money(total)}`, marginR - 2, y, { align: "right" });
        y += 4;
      });
      y += 3;
    }

    // ═══ RESUMEN POR CARNICERO ═══
    if (carniceroList.length > 0) {
      sectionTitle("RESUMEN POR CARNICERO");
      doc.setFontSize(7); doc.setFont("helvetica", "bold");
      doc.text("Carnicero", marginL + 2, y);
      doc.text("Tickets", marginL + 80, y, { align: "right" });
      doc.text("Total", marginR - 2, y, { align: "right" });
      y += 4;
      doc.setFont("helvetica", "normal");
      for (const [name, d] of carniceroList) {
        checkPage(5);
        doc.text(name.slice(0, 25), marginL + 2, y);
        doc.text(String(d.tickets), marginL + 80, y, { align: "right" });
        doc.text(`$${money(d.total)}`, marginR - 2, y, { align: "right" });
        y += 4;
      }
      y += 3;
    }

    // ═══ DESCUENTOS APLICADOS ═══
    if (discountOrders.length > 0) {
      sectionTitle("DESCUENTOS APLICADOS");
      doc.setFontSize(7); doc.setFont("helvetica", "bold");
      doc.text("Cliente", marginL + 2, y);
      doc.text("Descuento", marginR - 2, y, { align: "right" });
      y += 4;
      doc.setFont("helvetica", "normal");
      let totalDesc = 0;
      for (const o of discountOrders) {
        checkPage(5);
        const disc = Number(o.discount_amount || 0);
        totalDesc += disc;
        doc.text((o.customer_name || "Mostrador").slice(0, 35), marginL + 2, y);
        doc.text(`-$${money(disc)}`, marginR - 2, y, { align: "right" });
        y += 4;
      }
      separator();
      row("Total descuentos", `-$${money(totalDesc)}`, true);
      y += 3;
    }

    // ═══ TICKETS EDITADOS ═══
    if (editedOrders.length > 0) {
      sectionTitle("TICKETS EDITADOS (" + editedOrders.length + ")");
      doc.setFontSize(7); doc.setFont("helvetica", "bold");
      doc.text("Hora edición", marginL + 2, y);
      doc.text("Cliente", marginL + 30, y);
      doc.text("Editado por", marginL + 100, y);
      y += 4;
      doc.setFont("helvetica", "normal");
      for (const o of editedOrders) {
        checkPage(5);
        doc.text(mxTime(o.edited_at), marginL + 2, y);
        doc.text((o.customer_name || "Mostrador").slice(0, 25), marginL + 30, y);
        doc.text((o.edited_by || "—").slice(0, 15), marginL + 100, y);
        y += 4;
      }
      y += 3;
    }

    // ═══ COMPARATIVO DE VENTAS ═══
    sectionTitle("COMPARATIVO DE VENTAS");
    const pctDiff = (hoy: number, otro: number) => otro > 0 ? `${((hoy - otro) / otro * 100).toFixed(0)}%` : "N/A";
    const diffSign = (hoy: number, otro: number) => hoy >= otro ? "+" : "";
    row("Hoy", `$${money(ventasHoy)}`, true);
    row(`Ayer (${fmtD(yesterdayDate)})`, `$${money(ventasAyer)}   ${diffSign(ventasHoy, ventasAyer)}${pctDiff(ventasHoy, ventasAyer)}`);
    row(`Hace 1 mes (${fmtD(lastMonthDate)})`, `$${money(ventasMesAnt)}   ${diffSign(ventasHoy, ventasMesAnt)}${pctDiff(ventasHoy, ventasMesAnt)}`);
    row(`Hace 1 año (${fmtD(lastYearDate)})`, `$${money(ventasAnioAnt)}   ${diffSign(ventasHoy, ventasAnioAnt)}${pctDiff(ventasHoy, ventasAnioAnt)}`);
    y += 3;

    // ═══ UTILIDAD DEL DÍA ═══
    sectionTitle("UTILIDAD DEL DIA");
    row("Ventas del día", `$${money(ventasHoy)}`);
    if (dayExpenses.length > 0) {
      row("Gastos de operación", `-$${money(gastosOpHoy)}`, true);
      // Desglose por concepto
      const gastosByConcepto: Record<string, number> = {};
      dayExpenses.forEach((e: any) => {
        const key = e.concept || "Sin concepto";
        gastosByConcepto[key] = (gastosByConcepto[key] || 0) + Number(e.amount || 0);
      });
      Object.entries(gastosByConcepto).sort((a, b) => b[1] - a[1]).forEach(([concepto, monto]) => {
        checkPage(5);
        doc.setFontSize(7); doc.setFont("helvetica", "normal");
        doc.text(`  • ${concepto}`, marginL + 2, y);
        doc.text(`-$${money(monto)}`, marginR - 2, y, { align: "right" });
        y += 4;
      });
    } else {
      row("Gastos de operación", "$0");
    }
    separator();
    const utilColor = utilidadHoy >= 0 ? [34, 139, 34] : [200, 0, 0];
    doc.setFontSize(9); doc.setFont("helvetica", "bold");
    doc.setTextColor(utilColor[0], utilColor[1], utilColor[2]);
    doc.text("Utilidad del día", marginL + 2, y);
    doc.text(`$${money(utilidadHoy)}`, marginR - 2, y, { align: "right" });
    y += 5;
    doc.setTextColor(0, 0, 0);
    y += 3;

    // ═══ SALDO CxC ACUMULADO ═══
    sectionTitle("SALDO CxC ACUMULADO");
    row("Deuda total de clientes", `$${money(saldoCxcTotal)}`, true);
    row("Notas pendientes/parciales", String(cxcBalanceAll.length));
    y += 3;

    // ═══ PEDIDOS PENDIENTES PARA MAÑANA ═══
    if (tomorrowOrders.length > 0) {
      sectionTitle("PEDIDOS PARA MANANA (" + fmtD(tomorrowDate) + ")");
      doc.setFontSize(7); doc.setFont("helvetica", "bold");
      doc.text("Cliente", marginL + 2, y);
      doc.text("Productos", marginL + 70, y, { align: "right" });
      doc.text("Estimado", marginR - 2, y, { align: "right" });
      y += 4;
      doc.setFont("helvetica", "normal");
      let totalManana = 0;
      for (const o of tomorrowOrders) {
        checkPage(5);
        const items = o.order_items || [];
        let t = 0;
        for (const it of items) {
          t += itemSubtotal(it);
        }
        totalManana += t;
        doc.text((o.customer_name || "Sin cliente").slice(0, 30), marginL + 2, y);
        doc.text(String(items.length), marginL + 70, y, { align: "right" });
        doc.text(`$${money(t)}`, marginR - 2, y, { align: "right" });
        y += 4;
      }
      separator();
      row("Total estimado mañana", `$${money(totalManana)}`, true);
      y += 3;
    }

    // ═══ NOTAS ═══
    const notes = cl?.notes || "";
    if (notes) {
      y += 3;
      checkPage(12);
      doc.setFontSize(9); doc.setFont("helvetica", "italic");
      doc.text(`Notas: ${notes}`, marginL + 2, y, { maxWidth: colW - 4 });
      y += 8;
    }

    // Footer
    checkPage(15);
    y += 5;
    doc.setDrawColor(123, 34, 24);
    doc.setLineWidth(0.5);
    doc.line(marginL, y, marginR, y);
    y += 5;
    doc.setFontSize(8); doc.setFont("helvetica", "normal");
    doc.text("Sergio's Carniceria — Reporte generado automaticamente", W / 2, y, { align: "center" });
    y += 4;
    doc.text(new Date().toLocaleString("es-MX", { timeZone: "America/Mexico_City" }), W / 2, y, { align: "center" });

    // Guardar
    const fname = `Cierre_Caja_${closureDate}.pdf`;
    doc.save(fname);
    } catch (err: any) {
      console.error("Error al exportar PDF:", err);
      alert("Error al generar el PDF: " + (err?.message || "Revisa la consola"));
    }
  }

  function buildExportRows() {
    const rows: (string | number)[][] = [
      ["Fecha", "Tipo", "Método", "Monto", "Cajera", "Origen", "Referencia", "Cancelado"],
    ];
    for (const m of movements) {
      rows.push([
        fmtDateTime(m.created_at),
        typeName(m.type),
        methodName(m.payment_method),
        Number(Number(m.amount || 0).toFixed(2)),
        m.cashier_name || "",
        m.source || "",
        m.reference_id?.slice(0, 8) || "",
        m.is_cancelled ? "Sí" : "",
      ]);
    }
    for (const e of expenses) {
      rows.push([
        fmtDateTime(e.created_at),
        "Gasto",
        "Efectivo",
        Number(-Math.abs(Number(e.amount || 0)).toFixed(2)),
        "",
        e.category,
        e.concept,
        "",
      ]);
    }
    return rows;
  }

  function exportCSV() {
    const rows = buildExportRows();
    const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n");
    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `caja_${dateFrom}_${dateTo}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function exportXLSX() {
    const rows = buildExportRows();
    const ws = XLSX.utils.aoa_to_sheet(rows);
    // Anchos de columna razonables
    (ws as any)["!cols"] = [
      { wch: 20 }, { wch: 12 }, { wch: 14 }, { wch: 12 },
      { wch: 14 }, { wch: 16 }, { wch: 12 }, { wch: 10 },
    ];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Movimientos");

    // Hoja de resumen
    const resumen = [
      ["Caja — Resumen del rango"],
      ["Del", dateFrom, "al", dateTo],
      [],
      ["Métrica", "Monto"],
      ["Fondo inicial", Number(stats.fondoInicial.toFixed(2))],
      ["Ventas efectivo", Number(stats.ventasEfectivo.toFixed(2))],
      ["Ventas tarjeta", Number(stats.ventasTarjeta.toFixed(2))],
      ["Ventas transferencia", Number(stats.ventasTransferencia.toFixed(2))],
      ["Ventas Mercado Pago", Number(stats.ventasMercadoPago.toFixed(2))],
      ["Total ventas", Number(stats.totalVentas.toFixed(2))],
      ["Cobros CxC efectivo", Number(stats.cxcEfectivo.toFixed(2))],
      ["Cobros CxC tarjeta", Number(stats.cxcTarjeta.toFixed(2))],
      ["Cobros CxC transferencia", Number(stats.cxcTransferencia.toFixed(2))],
      ["Total CxC", Number(stats.totalCxc.toFixed(2))],
      ["Gastos del día", Number(stats.totalGastos.toFixed(2))],
      ["Retiros de efectivo", Number(stats.retirosEfectivo.toFixed(2))],
      ["Efectivo esperado", Number(stats.efectivoEsperado.toFixed(2))],
      ["Total general", Number(stats.totalGeneral.toFixed(2))],
      ["Tickets", stats.ticketCount],
      ["Ticket promedio", Number(stats.ticketPromedio.toFixed(2))],
    ];
    const ws2 = XLSX.utils.aoa_to_sheet(resumen);
    (ws2 as any)["!cols"] = [{ wch: 30 }, { wch: 16 }];
    XLSX.utils.book_append_sheet(wb, ws2, "Resumen");

    XLSX.writeFile(wb, `caja_${dateFrom}_${dateTo}.xlsx`);
  }

  // ─── Render ────────────────────────────────────────────────
  if (loading) {
    return (
      <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: `linear-gradient(180deg, ${C.bgSoft} 0%, ${C.bg} 100%)`, fontFamily: "Arial, sans-serif" }}>
        <div style={{ padding: "18px 22px", borderRadius: 18, background: C.cardStrong, border: `1px solid ${C.border}`, boxShadow: C.shadow, color: C.text }}>Cargando caja...</div>
      </div>
    );
  }

  const isAdmin = userRole === "admin";

  const TABS: { id: Tab; label: string; icon: string }[] = [
    { id: "resumen", label: "Resumen", icon: "📊" },
    { id: "apertura", label: "Apertura", icon: "🔓" },
    { id: "gastos", label: "Gastos", icon: "💸" },
    { id: "reconteo", label: "Reconteo", icon: "🔄" },
    { id: "cierre", label: "Cierre", icon: "🔒" },
    { id: "historial", label: "Historial", icon: "📋" },
    ...(isAdmin ? [{ id: "reportes" as Tab, label: "Reportes", icon: "📈" }] : []),
  ];

  return (
    <div style={pageStyle}>
      {/* Estilos de impresión — oculta todo menos el ticket activo */}
      <style jsx global>{`
        @media print {
          body * { visibility: hidden !important; }
          .ticket-print-active, .ticket-print-active * { visibility: visible !important; }
          .ticket-print-active { position: absolute !important; left: 0; top: 0; width: 100%; padding: 20px; }
          @page { size: 80mm auto; margin: 6mm; }
        }
      `}</style>

      <div style={glowTL} />
      <div style={glowTR} />

      <div style={shell}>
        {/* Header */}
        <div style={topBar}>
          <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
            <img src="/logo.png" alt="Sergios" style={{ width: 80, height: "auto" }} />
            <div>
              <h1 style={{ margin: 0, color: C.text }}>Caja</h1>
              <p style={{ margin: "4px 0 0", color: C.muted, fontSize: 14 }}>
                Apertura, gastos, corte y reportes
              </p>
            </div>
          </div>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <Link href="/" style={btnSec}>Inicio</Link>
            <Link href="/cobranza" style={btnSec}>Cobranza</Link>
            <Link href="/admin/dashboard" style={btnSec}>Dashboard</Link>
          </div>
        </div>

        {/* Caja 1 / Caja 2 */}
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 14, padding: 12, borderRadius: 16, background: "rgba(255,255,255,0.8)", border: `1px solid ${C.border}` }}>
          {([1, 2] as NumCaja[]).map((n) => (
            <button
              key={n}
              onClick={() => {
                if (n === cajaVista) return;
                // Al cambiar de caja no se arrastra nada de lo capturado para la otra
                setCountedCash(""); setClosureNotes(""); setClosureDenoms({});
                setDenomDrafts({}); setOpeningNotes("");
                setCajaVista(n);
              }}
              style={{ padding: "12px 20px", borderRadius: 14, border: cajaVista === n ? "none" : `1px solid ${C.border}`, background: cajaVista === n ? (n === 2 ? "#1f5c3b" : C.primary) : "white", color: cajaVista === n ? "white" : C.text, fontWeight: 800, fontSize: 16, cursor: "pointer" }}
            >
              Caja {n}{cajaEquipo === n ? " · esta computadora" : ""}
            </button>
          ))}
          <div style={{ flex: 1 }} />
          {!soloConsulta && (
            <button onClick={() => { setTraspasoError(""); setShowTraspaso(true); }} style={btnSec}>💵 Traspaso a Caja {otraCaja(cajaEquipo)}</button>
          )}
          {!soloConsulta && (
            <button onClick={() => { setRetiroError(""); setRetiroPin(""); setShowRetiro(true); }} style={btnSec}>🏦 Retiro de efectivo</button>
          )}
          <button onClick={() => { setCambiarCajaError(""); setCambiarCajaPin(""); setShowCambiarCaja(true); }} style={{ ...btnSec, fontSize: 12 }}>⚙️ Cambiar caja de este equipo</button>
          <button
            onClick={() => { const nuevo: ModoWhatsApp = modoWa === "app" ? "web" : "app"; setModoWhatsApp(nuevo); setModoWa(nuevo); }}
            style={{ ...btnSec, fontSize: 12 }}
            title="App: abre la app de WhatsApp instalada, sin ventanas nuevas. Web: abre WhatsApp Web en una pestaña."
          >
            📲 WhatsApp: {modoWa === "app" ? "app instalada" : modoWa === "web" ? "WhatsApp Web" : "sin elegir"} (cambiar)
          </button>
        </div>
        {soloConsulta && (
          <div style={{ marginBottom: 14, padding: 12, borderRadius: 14, background: "#fff4d6", border: "1px solid #e0b84a", color: "#6b4b00", fontWeight: 700 }}>
            Estás viendo la Caja {cajaVista} solo para consultar. Esta computadora es la Caja {cajaEquipo}: los gastos, la apertura y el corte se registran en su propia pestaña.
          </div>
        )}

        {!soloConsulta && cajaEquipo === 2 && !loading && !todayOpening && !todayClosure && dateFrom === today && (
          <div style={{ marginBottom: 14, padding: 12, borderRadius: 14, background: "#e8f3ec", border: "1px solid #9cc9ae", color: "#1f5c3b", fontWeight: 700, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
            <span>La Caja 2 no tiene apertura hoy. Registra con cuánto dinero empieza (su fondo para dar cambio).</span>
            <button onClick={() => setTab("apertura")} style={btnPri}>Abrir Caja 2</button>
          </div>
        )}

        {retiroPorAnular && (
          <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }} onClick={() => setRetiroPorAnular(null)}>
            <div onClick={(e) => e.stopPropagation()} style={{ background: "white", borderRadius: 20, padding: 22, width: "100%", maxWidth: 420, display: "grid", gap: 12 }}>
              <h2 style={{ margin: 0, color: C.text, fontSize: 20 }}>Anular retiro de ${money(retiroPorAnular.amount)}</h2>
              <div style={{ color: C.muted, fontSize: 13 }}>Registrado a las {mxTime(retiroPorAnular.created_at)}{notaRetiro(retiroPorAnular.cashier_name) ? ` · ${notaRetiro(retiroPorAnular.cashier_name)}` : ""}. Al anularlo, ese efectivo vuelve a contarse en la caja. Queda registrado quién lo anuló y por qué.</div>
              <div>
                <div style={fieldLabel}>¿Por qué se anula?</div>
                <input value={anularMotivo} onChange={(e) => setAnularMotivo(e.target.value)} placeholder="Ej. se capturó mal el monto" style={inputSt} autoFocus />
              </div>
              <div>
                <div style={fieldLabel}>Clave de administrador</div>
                <input type="password" inputMode="numeric" value={anularPin} onChange={(e) => setAnularPin(e.target.value)} onKeyDown={(e) => e.key === "Enter" && anularRetiro()} placeholder="••••" style={inputSt} />
              </div>
              {anularError && <div style={{ color: C.danger, fontWeight: 700, fontSize: 14 }}>{anularError}</div>}
              <div style={{ display: "flex", gap: 10 }}>
                <button onClick={() => setRetiroPorAnular(null)} style={{ ...btnSec, flex: 1 }}>No anular</button>
                <button onClick={anularRetiro} disabled={anularGuardando} style={{ ...btnPri, flex: 1 }}>{anularGuardando ? "Anulando..." : "Anular retiro"}</button>
              </div>
            </div>
          </div>
        )}

        {showRetiro && (
          <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }} onClick={() => setShowRetiro(false)}>
            <div onClick={(e) => e.stopPropagation()} style={{ background: "white", borderRadius: 20, padding: 22, width: "100%", maxWidth: 420, display: "grid", gap: 12 }}>
              <h2 style={{ margin: 0, color: C.text, fontSize: 20 }}>Retiro de efectivo · Caja {cajaEquipo}</h2>
              <div style={{ color: C.muted, fontSize: 13 }}>Sale efectivo de este cajón. No cuenta como venta ni como gasto; solo baja lo que debe haber en caja.</div>
              <div style={{ background: C.bgSoft, borderRadius: 12, padding: 10, fontSize: 14, display: "grid", gap: 4 }}>
                <div style={{ display: "flex", justifyContent: "space-between" }}><span>En caja según el sistema</span><b>${money(stats.efectivoEsperado)}</b></div>
                {Number(retiroMonto) > 0 && <div style={{ display: "flex", justifyContent: "space-between" }}><span>Después del retiro quedan</span><b>${money(stats.efectivoEsperado - Number(retiroMonto))}</b></div>}
              </div>
              <div>
                <div style={fieldLabel}>Monto que se retira</div>
                <input type="number" inputMode="decimal" value={retiroMonto} onChange={(e) => setRetiroMonto(e.target.value)} placeholder="0" style={inputSt} autoFocus />
              </div>
              <div>
                <div style={fieldLabel}>Nota (opcional)</div>
                <input value={retiroNota} onChange={(e) => setRetiroNota(e.target.value)} placeholder="Ej. depósito al banco" style={inputSt} />
              </div>
              <div>
                <div style={fieldLabel}>Clave de administrador</div>
                <input type="password" inputMode="numeric" value={retiroPin} onChange={(e) => setRetiroPin(e.target.value)} onKeyDown={(e) => e.key === "Enter" && guardarRetiro()} placeholder="••••" style={inputSt} />
              </div>
              {retiroError && <div style={{ color: C.danger, fontWeight: 700, fontSize: 14 }}>{retiroError}</div>}
              <div style={{ display: "flex", gap: 10 }}>
                <button onClick={() => setShowRetiro(false)} style={{ ...btnSec, flex: 1 }}>Cancelar</button>
                <button onClick={guardarRetiro} disabled={retiroGuardando} style={{ ...btnPri, flex: 1 }}>{retiroGuardando ? "Guardando..." : "Registrar retiro"}</button>
              </div>
            </div>
          </div>
        )}

        {showTraspaso && (
          <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }} onClick={() => setShowTraspaso(false)}>
            <div onClick={(e) => e.stopPropagation()} style={{ background: "white", borderRadius: 20, padding: 22, width: "100%", maxWidth: 420, display: "grid", gap: 12 }}>
              <h2 style={{ margin: 0, color: C.text, fontSize: 20 }}>Traspaso de Caja {cajaEquipo} a Caja {otraCaja(cajaEquipo)}</h2>
              <div style={{ color: C.muted, fontSize: 13 }}>Sale efectivo de este cajón y entra al otro. No cuenta como venta ni como gasto.</div>
              <div>
                <div style={fieldLabel}>Monto en efectivo</div>
                <input type="number" inputMode="decimal" value={traspasoMonto} onChange={(e) => setTraspasoMonto(e.target.value)} placeholder="0" style={inputSt} autoFocus />
              </div>
              <div>
                <div style={fieldLabel}>Nota (opcional)</div>
                <input value={traspasoNota} onChange={(e) => setTraspasoNota(e.target.value)} placeholder="Ej. cambio para repartidores" style={inputSt} />
              </div>
              <div>
                <div style={fieldLabel}>Clave de administrador</div>
                <input type="password" inputMode="numeric" value={traspasoPin} onChange={(e) => setTraspasoPin(e.target.value)} onKeyDown={(e) => e.key === "Enter" && guardarTraspaso()} placeholder="••••" style={inputSt} />
              </div>
              {traspasoError && <div style={{ color: C.danger, fontWeight: 700, fontSize: 14 }}>{traspasoError}</div>}
              <div style={{ display: "flex", gap: 10 }}>
                <button onClick={() => setShowTraspaso(false)} style={{ ...btnSec, flex: 1 }}>Cancelar</button>
                <button onClick={guardarTraspaso} disabled={traspasoGuardando} style={{ ...btnPri, flex: 1 }}>{traspasoGuardando ? "Guardando..." : "Registrar traspaso"}</button>
              </div>
            </div>
          </div>
        )}

        {showCambiarCaja && (
          <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }} onClick={() => setShowCambiarCaja(false)}>
            <div onClick={(e) => e.stopPropagation()} style={{ background: "white", borderRadius: 20, padding: 22, width: "100%", maxWidth: 420, display: "grid", gap: 12 }}>
              <h2 style={{ margin: 0, color: C.text, fontSize: 20 }}>Esta computadora es la Caja {cajaEquipo}</h2>
              <div style={{ color: C.muted, fontSize: 14 }}>Si la cambias a Caja {otraCaja(cajaEquipo)}, todo lo que se cobre y registre aquí entrará al corte de la Caja {otraCaja(cajaEquipo)}.</div>
              <div>
                <div style={fieldLabel}>Clave de administrador</div>
                <input type="password" inputMode="numeric" value={cambiarCajaPin} onChange={(e) => setCambiarCajaPin(e.target.value)} onKeyDown={(e) => e.key === "Enter" && cambiarCajaDeEquipo()} placeholder="••••" style={inputSt} autoFocus />
              </div>
              {cambiarCajaError && <div style={{ color: C.danger, fontWeight: 700, fontSize: 14 }}>{cambiarCajaError}</div>}
              <div style={{ display: "flex", gap: 10 }}>
                <button onClick={() => setShowCambiarCaja(false)} style={{ ...btnSec, flex: 1 }}>Cancelar</button>
                <button onClick={cambiarCajaDeEquipo} style={{ ...btnPri, flex: 1 }}>Cambiar a Caja {otraCaja(cajaEquipo)}</button>
              </div>
            </div>
          </div>
        )}

        {/* Tabs */}
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 16 }}>
          {TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              style={{
                padding: "10px 16px",
                borderRadius: 14,
                border: tab === t.id ? "none" : `1px solid ${C.border}`,
                background: tab === t.id ? `linear-gradient(180deg, ${C.primary} 0%, ${C.primaryDark} 100%)` : "rgba(255,255,255,0.75)",
                color: tab === t.id ? "white" : C.text,
                fontWeight: 700,
                cursor: "pointer",
                fontSize: 14,
                boxShadow: tab === t.id ? "0 6px 14px rgba(123, 34, 24, 0.20)" : "none",
              }}
            >
              {t.icon} {t.label}
            </button>
          ))}
        </div>

        {/* Date filter - show on resumen, gastos, historial, reportes */}
        {(tab === "resumen" || tab === "gastos" || tab === "historial" || tab === "reportes") && (
          <div style={filterCard}>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 14 }}>
              <div>
                <div style={fieldLabel}>Desde</div>
                <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} style={inputSt} />
              </div>
              <div>
                <div style={fieldLabel}>Hasta</div>
                <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} style={inputSt} />
              </div>
            </div>
          </div>
        )}

        {/* ═══ TAB: RESUMEN ═══ */}
        {tab === "resumen" && (
          <>
            {/* Arqueo en vivo — solo si el rango es hoy */}
            {dateFrom === today && dateTo === today && (
              <div style={{
                marginBottom: 18,
                padding: 18,
                borderRadius: 22,
                background: `linear-gradient(135deg, ${C.primary} 0%, ${C.primaryDark} 100%)`,
                boxShadow: "0 10px 24px rgba(91, 25, 15, 0.18)",
                color: "white",
              }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12, flexWrap: "wrap", gap: 8 }}>
                  <div>
                    <div style={{ fontSize: 13, opacity: 0.85 }}>⚡ Arqueo en vivo</div>
                    <div style={{ fontSize: 14, fontWeight: 700 }}>Efectivo que debe haber en caja ahora</div>
                  </div>
                  <div style={{ fontSize: 12, opacity: 0.75 }}>
                    {todayClosure ? `Último corte: ${fmtDateTime(todayClosure.created_at)} · dif ${Number(todayClosure.difference || 0) >= 0 ? "+" : ""}$${money(todayClosure.difference)}` : "Sin cierre aún"}
                  </div>
                </div>
                <div style={{ fontSize: 46, fontWeight: 800, lineHeight: 1, marginBottom: 12 }}>
                  ${money(stats.efectivoEsperado)}
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 10, fontSize: 13 }}>
                  <div style={{ background: "rgba(255,255,255,0.15)", padding: "8px 12px", borderRadius: 12 }}>
                    <div style={{ opacity: 0.75, fontSize: 11 }}>Fondo inicial</div>
                    <div style={{ fontWeight: 800 }}>${money(stats.fondoInicial)}</div>
                  </div>
                  <div style={{ background: "rgba(255,255,255,0.15)", padding: "8px 12px", borderRadius: 12 }}>
                    <div style={{ opacity: 0.75, fontSize: 11 }}>+ Ingresos efectivo</div>
                    <div style={{ fontWeight: 800 }}>${money(stats.totalEfectivoIngreso)}</div>
                  </div>
                  <div style={{ background: "rgba(255,255,255,0.15)", padding: "8px 12px", borderRadius: 12 }}>
                    <div style={{ opacity: 0.75, fontSize: 11 }}>− Gastos</div>
                    <div style={{ fontWeight: 800 }}>−${money(stats.totalGastos)}</div>
                  </div>
                  <div style={{ background: "rgba(255,255,255,0.22)", padding: "8px 12px", borderRadius: 12 }}>
                    <div style={{ opacity: 0.75, fontSize: 11 }}>{stats.ticketCount} ticket{stats.ticketCount === 1 ? "" : "s"}</div>
                    <div style={{ fontWeight: 800 }}>prom. ${money(stats.ticketPromedio)}</div>
                  </div>
                </div>
              </div>
            )}

            {/* Filtro por turno/cajera */}
            <div style={{
              marginBottom: 18, padding: 14, borderRadius: 18,
              background: C.cardStrong, border: `1px solid ${C.border}`, boxShadow: C.shadow,
            }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10, flexWrap: "wrap", gap: 8 }}>
                <div style={{ fontWeight: 800, color: C.text, fontSize: 15 }}>🕑 Corte por turno / cajera</div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button onClick={exportXLSX} style={{ ...btnSec, background: "rgba(31,122,77,0.12)", color: C.success }}>📊 Exportar Excel</button>
                  <button onClick={exportCSV} style={btnSec}>📄 CSV</button>
                </div>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 10 }}>
                <div>
                  <div style={fieldLabel}>Cajera</div>
                  <select value={filterCashier} onChange={(e) => setFilterCashier(e.target.value)} style={inputSt}>
                    <option value="__all__">Todas las cajeras</option>
                    {cashiersInRange.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <div style={fieldLabel}>Desde (hora)</div>
                  <input type="time" value={filterTimeFrom} onChange={(e) => setFilterTimeFrom(e.target.value)} style={inputSt} />
                </div>
                <div>
                  <div style={fieldLabel}>Hasta (hora)</div>
                  <input type="time" value={filterTimeTo} onChange={(e) => setFilterTimeTo(e.target.value)} style={inputSt} />
                </div>
                <div style={{ display: "flex", alignItems: "flex-end", gap: 8 }}>
                  <button
                    onClick={() => { setFilterCashier("__all__"); setFilterTimeFrom(""); setFilterTimeTo(""); }}
                    style={{ ...btnSec, flex: 1 }}
                    disabled={!hasTurnFilter}
                  >
                    Limpiar
                  </button>
                </div>
              </div>
              {hasTurnFilter && (
                <div style={{ marginTop: 12, padding: 12, borderRadius: 14, background: C.bgSoft, border: `1px solid ${C.border}` }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 8 }}>
                    <div style={{ fontSize: 13, color: C.muted }}>
                      <b style={{ color: C.text }}>{turnStats.count} movimiento{turnStats.count === 1 ? "" : "s"}</b> · {turnStats.ventas} venta{turnStats.ventas === 1 ? "" : "s"} · Total: <b style={{ color: C.text }}>${money(turnStats.total)}</b>
                    </div>
                    <button onClick={() => { setShowPartialTicket(true); setTimeout(() => window.print(), 50); }} style={btnPri}>
                      🖨️ Corte parcial e imprimir
                    </button>
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))", gap: 8, fontSize: 12 }}>
                    <DetailCell label="Efectivo" value={`$${money(turnStats.totalEfectivo)}`} />
                    <DetailCell label="Tarjeta" value={`$${money(turnStats.totalTarjeta)}`} />
                    <DetailCell label="Transfer." value={`$${money(turnStats.totalTransferencia)}`} />
                    <DetailCell label="Ventas" value={`$${money(turnStats.totalVentas)}`} />
                    <DetailCell label="CxC" value={`$${money(turnStats.totalCxc)}`} />
                  </div>
                </div>
              )}
            </div>

            {/* Hero cards */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 14, marginBottom: 18 }}>
              <HeroCard label="Fondo inicial" value={`$${money(stats.fondoInicial)}`} meta={todayOpening ? "Registrado hoy" : "Sin apertura"} accent />
              <HeroCard label="Efectivo esperado" value={`$${money(stats.efectivoEsperado)}`} meta="Fondo + ingresos - gastos" green />
              <HeroCard label="Tarjeta" value={`$${money(stats.totalTarjeta)}`} meta="Ventas + CxC" />
              <HeroCard label="Transferencia" value={`$${money(stats.totalTransferencia)}`} meta="Ventas + CxC" />
              {stats.ventasRepartidor > 0 && (
                <HeroCard label="🛵 Con repartidores" value={`$${money(stats.ventasRepartidor)}`} meta="Cobrado, efectivo aún no en caja" />
              )}
              <HeroCard label="Gastos del día" value={`$${money(stats.totalGastos)}`} meta={`${expenses.length} gasto${expenses.length === 1 ? "" : "s"}`} />
              <HeroCard label="Total general" value={`$${money(stats.totalGeneral)}`} meta={`${stats.totalMovements} mov.`} />
            </div>

            {/* Desglose ventas / CxC */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: 18, marginBottom: 18 }}>
              <Panel title="Ventas" subtitle="Ingresos por venta">
                <MiniGrid>
                  <MiniCard label="Efectivo" value={`$${money(stats.ventasEfectivo)}`} />
                  <MiniCard label="Tarjeta" value={`$${money(stats.ventasTarjeta)}`} />
                  <MiniCard label="Transferencia" value={`$${money(stats.ventasTransferencia)}`} />
                  {stats.ventasMercadoPago > 0 && (
                    <MiniCard label="Mercado Pago" value={`$${money(stats.ventasMercadoPago)}`} />
                  )}
                  <MiniCard label="Total ventas" value={`$${money(stats.totalVentas)}`} strong />
                </MiniGrid>
                <div style={{ marginTop: 10, color: C.muted, fontSize: 13 }}>
                  {stats.ticketCount} ticket{stats.ticketCount === 1 ? "" : "s"} — promedio: ${money(stats.ticketPromedio)}
                </div>
              </Panel>

              <Panel title="Cobros CxC" subtitle="Pagos de clientes con adeudo">
                <MiniGrid>
                  <MiniCard label="Efectivo" value={`$${money(stats.cxcEfectivo)}`} />
                  <MiniCard label="Tarjeta" value={`$${money(stats.cxcTarjeta)}`} />
                  <MiniCard label="Transferencia" value={`$${money(stats.cxcTransferencia)}`} />
                  {stats.cxcMercadoPago > 0 && (
                    <MiniCard label="Mercado Pago" value={`$${money(stats.cxcMercadoPago)}`} />
                  )}
                  <MiniCard label="Total CxC" value={`$${money(stats.totalCxc)}`} strong />
                </MiniGrid>
              </Panel>
            </div>

            {/* Movimientos */}
            <Panel title={showCancelled ? "Tickets cancelados" : "Movimientos del rango"} subtitle={showCancelled ? `${cancelledMovements.length} cancelado${cancelledMovements.length === 1 ? "" : "s"}` : `${allActiveMovements.length} movimiento${allActiveMovements.length === 1 ? "" : "s"}`}>
              <div style={{ display: "flex", gap: 10, marginBottom: 14 }}>
                <button
                  onClick={() => setShowCancelled(false)}
                  style={{ ...tabBtnSt, background: !showCancelled ? C.primary : "transparent", color: !showCancelled ? "white" : C.text }}
                >
                  Activos ({allActiveMovements.length})
                </button>
                <button
                  onClick={() => setShowCancelled(true)}
                  style={{ ...tabBtnSt, background: showCancelled ? C.danger : "transparent", color: showCancelled ? "white" : C.text, borderColor: showCancelled ? C.danger : C.border }}
                >
                  Cancelados ({cancelledMovements.length})
                </button>
              </div>

              {!showCancelled ? (
                allActiveMovements.length === 0 ? (
                  <EmptyBox>No hay movimientos en este rango</EmptyBox>
                ) : (
                  <div style={{ display: "grid", gap: 10, maxHeight: 500, overflowY: "auto" }}>
                    {allActiveMovements.map((m) => (
                      <div key={m.id} style={movCard}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontWeight: 800, color: C.text }}>
                              {typeName(m.type)}
                              {m.reference_id && editedOrderIds.has(m.reference_id) && (
                                <span style={{ marginLeft: 8, display: "inline-block", padding: "2px 8px", borderRadius: 999, fontSize: 11, fontWeight: 700, background: "rgba(180,35,24,0.12)", color: C.danger }}>Editado</span>
                              )}
                            </div>
                            {m.reference_id && movementCustomerMap[m.reference_id] && (
                              <div style={{ fontSize: 13, fontWeight: 700, color: C.primary, marginTop: 2 }}>
                                👤 {movementCustomerMap[m.reference_id]}
                              </div>
                            )}
                            <div style={{ color: C.muted, fontSize: 13, marginTop: 2 }}>
                              {methodName(m.payment_method)} — {fmtDateTime(m.created_at)}
                              {m.cashier_name && <span> — {m.cashier_name}</span>}
                            </div>
                            {m.payment_method === "efectivo" && m.cash_received != null && Number(m.cash_received) > 0 && (
                              <div style={{ color: C.muted, fontSize: 12.5, marginTop: 2 }}>
                                💵 Pagó con <b>${money(m.cash_received)}</b> · Cambio <b>${money(m.change_given || 0)}</b>
                              </div>
                            )}
                            {m.payment_method === "repartidor" && (
                              <div style={{ color: "#b86a0f", fontSize: 12.5, marginTop: 2, fontWeight: 700 }}>
                                🛵 Se lo llevó {m.delivery_person || "repartidor"} · efectivo aún no entregado en caja
                                {Number(m.delivery_change_out || 0) > 0 && <> · se llevó ${money(m.delivery_change_out)} de cambio (debe traer ${money(Number(m.amount || 0) + Number(m.delivery_change_out || 0))})</>}
                              </div>
                            )}
                            {m.type === "entrega_repartidor" && (
                              <div style={{ color: C.muted, fontSize: 12.5, marginTop: 2 }}>
                                🛵 {m.delivery_person || "Repartidor"} trajo el efectivo de un cobro de otro día (ticket + cambio). Entra al cajón de hoy.
                              </div>
                            )}
                            {m.payment_method_original === "repartidor" && m.delivery_cash_received_at && (
                              <div style={{ color: C.muted, fontSize: 12.5, marginTop: 2 }}>
                                🛵 {m.delivery_person || "Repartidor"} entregó el efectivo {fmtDateTime(m.delivery_cash_received_at)}
                              </div>
                            )}
                          </div>
                          <div style={{ ...amtBadge, background: m.payment_method === "efectivo" ? C.success : m.payment_method === "tarjeta" ? C.info : m.payment_method === "repartidor" ? "#b86a0f" : C.warning }}>
                            ${money(m.amount)}
                          </div>
                        </div>
                        <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
                          {m.reference_id && (
                            <button onClick={() => openDesglose(m)} style={desgloseBtnSt}>
                              Ver desglose
                            </button>
                          )}
                          {m.reference_id && (
                            <button
                              onClick={() => reimprimirTicket(m)}
                              disabled={reprintingId === m.id}
                              style={reprintBtnSt}
                            >
                              {reprintingId === m.id ? "Imprimiendo..." : "Reimprimir"}
                            </button>
                          )}
                          {!soloConsulta && !String(m.type || "").startsWith("traspaso") && (<>
                          <button
                            onClick={() => {
                              setChangeMethodMovement(m);
                              setNewPaymentMethod(m.payment_method === "efectivo" ? "tarjeta" : "efectivo");
                              setChangeMethodReason("");
                              setChangeMethodCode("");
                              setChangeMethodError("");
                              setChangeMethodMixto(false);
                              setMixMethodA(m.payment_method === "efectivo" ? "efectivo" : "efectivo");
                              setMixMethodB(m.payment_method === "efectivo" ? "tarjeta" : "tarjeta");
                              setMixAmountA("");
                            }}
                            style={changeMethodBtnSt}
                          >
                            Cambiar método
                          </button>
                          <button onClick={() => { setCancelMovement(m); setCancelCode(""); setCancelReason(""); setCancelError(""); setDevolucionMode(false); setCambioFolio(""); }} style={cancelBtnSt}>
                            Cancelar
                          </button>
                          </>)}
                        </div>
                        {m.payment_method_changed_at && m.payment_method_original && (
                          <div style={{
                            marginTop: 8, padding: "6px 10px", background: "rgba(166,106,16,0.08)",
                            borderRadius: 8, fontSize: 11, color: C.warning, fontWeight: 700,
                          }}>
                            ⚠ Método cambiado de <b>{methodName(m.payment_method_original)}</b> a <b>{methodName(m.payment_method)}</b>
                            {m.payment_method_changed_by && <> por {m.payment_method_changed_by}</>}
                            {m.payment_method_change_reason && <> — {m.payment_method_change_reason}</>}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )
              ) : (
                cancelledMovements.length === 0 ? (
                  <EmptyBox>No hay tickets cancelados en este rango</EmptyBox>
                ) : (
                  <div style={{ display: "grid", gap: 10, maxHeight: 500, overflowY: "auto" }}>
                    {cancelledMovements.map((m) => (
                      <div key={m.id} style={{ ...movCard, borderLeft: `4px solid ${C.danger}`, opacity: 0.85 }}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontWeight: 800, color: C.danger }}>CANCELADO — {typeName(m.type)}</div>
                            {m.reference_id && movementCustomerMap[m.reference_id] && (
                              <div style={{ fontSize: 13, fontWeight: 700, color: C.primary, marginTop: 2 }}>
                                👤 {movementCustomerMap[m.reference_id]}
                              </div>
                            )}
                            <div style={{ color: C.muted, fontSize: 13, marginTop: 2 }}>
                              {methodName(m.payment_method)} — {fmtDateTime(m.created_at)}
                            </div>
                            <div style={{ color: C.danger, fontSize: 13, marginTop: 4, fontWeight: 700 }}>
                              Motivo: {m.cancel_reason || "Sin motivo"}
                            </div>
                            <div style={{ color: C.muted, fontSize: 12, marginTop: 2 }}>
                              Canceló: <b>{m.cancelled_by || "—"}</b> — {fmtDateTime(m.cancelled_at)}
                            </div>
                          </div>
                          <div style={{ ...amtBadge, background: C.danger, textDecoration: "line-through" }}>
                            ${money(m.amount)}
                          </div>
                        </div>
                        {m.reference_id && (
                          <div style={{ marginTop: 8, display: "flex", gap: 8, flexWrap: "wrap" }}>
                            <button onClick={() => openDesglose(m)} style={desgloseBtnSt}>
                              Ver desglose
                            </button>
                            <button
                              onClick={() => reimprimirTicket(m)}
                              disabled={reprintingId === m.id}
                              style={reprintBtnSt}
                            >
                              {reprintingId === m.id ? "Imprimiendo..." : "Reimprimir"}
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )
              )}
            </Panel>

            {/* Panel cambios de metodo de pago (colapsable) */}
            {methodChangedMovements.length > 0 && (() => {
              return (
                <div style={{ marginTop: 18 }}>
                  <button
                    onClick={() => setShowMethodChangePanel(!showMethodChangePanel)}
                    style={{
                      width: "100%", padding: "14px 18px", borderRadius: 18,
                      border: `1px solid rgba(166,106,16,0.25)`, background: "rgba(166,106,16,0.06)",
                      cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "center",
                    }}
                  >
                    <span style={{ fontWeight: 800, color: C.warning, fontSize: 15 }}>
                      Cambios de método del rango ({methodChangedMovements.length})
                    </span>
                    <span style={{ fontSize: 18, color: C.muted }}>{showMethodChangePanel ? "▲" : "▼"}</span>
                  </button>
                  {showMethodChangePanel && (
                    <div style={{ background: C.card, border: `1px solid ${C.border}`, borderTop: "none", borderRadius: "0 0 18px 18px", padding: 14 }}>
                      <div style={{ display: "grid", gap: 10 }}>
                        {methodChangedMovements.map((m) => (
                          <div key={m.id} style={{
                            padding: 12, background: "rgba(166,106,16,0.04)",
                            borderRadius: 10, border: `1px solid rgba(166,106,16,0.18)`,
                          }}>
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ fontWeight: 800, color: C.text }}>
                                  {typeName(m.type)} {m.reference_id && movementCustomerMap[m.reference_id] && <span style={{ color: C.primary }}>— {movementCustomerMap[m.reference_id]}</span>}
                                </div>
                                <div style={{ fontSize: 13, marginTop: 4 }}>
                                  <span style={{ color: C.muted }}>De </span>
                                  <span style={{ fontWeight: 700, color: C.text, textDecoration: "line-through" }}>{methodName(m.payment_method_original)}</span>
                                  <span style={{ color: C.muted }}> → a </span>
                                  <span style={{ fontWeight: 700, color: C.warning }}>{methodName(m.payment_method)}</span>
                                </div>
                                <div style={{ fontSize: 12, color: C.muted, marginTop: 4 }}>
                                  Cambió: <b style={{ color: C.text }}>{m.payment_method_changed_by || "—"}</b> — {fmtDateTime(m.payment_method_changed_at)}
                                </div>
                                {m.payment_method_change_reason && (
                                  <div style={{ fontSize: 12, color: C.text, marginTop: 4, fontStyle: "italic" }}>
                                    &quot;{m.payment_method_change_reason}&quot;
                                  </div>
                                )}
                              </div>
                              <div style={{ ...amtBadge, background: C.warning }}>
                                ${money(m.amount)}
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Panel de cancelaciones detalladas (colapsable) */}
            {cancelledMovements.length > 0 && (() => {
              const totalMontoCancelado = cancelledMovements.reduce((a, m) => a + Number(m.amount || 0), 0);
              return (
                <div style={{ marginTop: 18 }}>
                  <button
                    onClick={() => setShowCancelPanel(!showCancelPanel)}
                    style={{
                      width: "100%", padding: "14px 18px", borderRadius: 18,
                      border: `1px solid rgba(180,35,24,0.18)`, background: "rgba(180,35,24,0.06)",
                      cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "center",
                    }}
                  >
                    <span style={{ fontWeight: 800, color: C.danger, fontSize: 15 }}>
                      Cancelaciones del rango ({cancelledMovements.length})
                    </span>
                    <span style={{ display: "flex", alignItems: "center", gap: 10 }}>
                      <span style={{ fontWeight: 800, color: C.danger, fontSize: 16 }}>-${money(totalMontoCancelado)}</span>
                      <span style={{ fontSize: 18, color: C.muted }}>{showCancelPanel ? "▲" : "▼"}</span>
                    </span>
                  </button>
                  {showCancelPanel && (
                    <div style={{ background: C.card, border: `1px solid ${C.border}`, borderTop: "none", borderRadius: "0 0 18px 18px", padding: 14 }}>
                      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 10, marginBottom: 14 }}>
                        <div style={{ background: "rgba(180,35,24,0.08)", borderRadius: 14, padding: 12 }}>
                          <div style={{ color: C.muted, fontSize: 12 }}>Total cancelaciones</div>
                          <div style={{ color: C.danger, fontSize: 22, fontWeight: 800 }}>{cancelledMovements.length}</div>
                        </div>
                        <div style={{ background: "rgba(180,35,24,0.08)", borderRadius: 14, padding: 12 }}>
                          <div style={{ color: C.muted, fontSize: 12 }}>Monto total</div>
                          <div style={{ color: C.danger, fontSize: 22, fontWeight: 800 }}>-${money(totalMontoCancelado)}</div>
                        </div>
                      </div>
                      <div style={{ display: "grid", gap: 10, maxHeight: 400, overflowY: "auto" }}>
                        {cancelledMovements.map((m) => (
                          <div key={m.id} style={{ padding: 12, borderRadius: 14, background: C.bgSoft, border: `1px solid ${C.border}`, borderLeft: `4px solid ${C.danger}` }}>
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10 }}>
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ fontWeight: 700, color: C.text, fontSize: 14 }}>
                                  {typeName(m.type)} — {methodName(m.payment_method)}
                                </div>
                                <div style={{ color: C.muted, fontSize: 12, marginTop: 2 }}>
                                  {fmtDateTime(m.created_at)}
                                  {m.cashier_name && <span> — {m.cashier_name}</span>}
                                </div>
                                <div style={{ color: C.danger, fontSize: 13, marginTop: 4, fontWeight: 700 }}>
                                  Motivo: {m.cancel_reason || "Sin motivo"}
                                </div>
                                <div style={{ color: C.muted, fontSize: 12, marginTop: 2 }}>
                                  Cancelo: <b>{m.cancelled_by || "—"}</b> — {fmtDateTime(m.cancelled_at)}
                                </div>
                              </div>
                              <div style={{ ...amtBadge, background: C.danger, fontSize: 14, textDecoration: "line-through" }}>
                                ${money(m.amount)}
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}
          </>
        )}

        {/* ═══ TAB: APERTURA ═══ */}
        {tab === "apertura" && (
          <Panel title="Apertura de caja" subtitle="Registra el fondo inicial contando billetes y monedas">
            {todayOpening && (
              <div style={{ padding: 14, borderRadius: 16, background: "rgba(31,122,77,0.10)", border: `1px solid ${C.border}`, marginBottom: 16 }}>
                <b style={{ color: C.success }}>Apertura registrada hoy:</b> ${money(todayOpening.initial_amount)}
                {todayOpening.notes && <div style={{ color: C.muted, fontSize: 13, marginTop: 4 }}>{todayOpening.notes}</div>}
              </div>
            )}

            <div style={{ marginBottom: 12 }}>
              <div style={{ fontWeight: 800, color: C.text, fontSize: 18, marginBottom: 4 }}>Billetes</div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: 10 }}>
                {DENOMINATIONS.filter((d) => d.key.startsWith("bills")).map((d) => (
                  <div key={d.key} style={{ background: C.bgSoft, border: `1px solid ${C.border}`, borderRadius: 16, padding: 12 }}>
                    <div style={{ color: C.muted, fontSize: 12, marginBottom: 4 }}>{d.label}</div>
                    <input
                      type="number"
                      min="0"
                      value={denomDrafts[d.key] || ""}
                      onChange={(e) => setDenomDrafts((p) => ({ ...p, [d.key]: e.target.value }))}
                      placeholder="0"
                      style={{ ...inputSt, padding: 10, fontSize: 16, fontWeight: 700 }}
                    />
                    <div style={{ color: C.text, fontSize: 12, marginTop: 4, fontWeight: 700 }}>
                      = ${money(Number(denomDrafts[d.key] || 0) * d.value)}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div style={{ marginBottom: 12 }}>
              <div style={{ fontWeight: 800, color: C.text, fontSize: 18, marginBottom: 4 }}>Monedas</div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: 10 }}>
                {DENOMINATIONS.filter((d) => d.key.startsWith("coins")).map((d) => (
                  <div key={d.key} style={{ background: C.bgSoft, border: `1px solid ${C.border}`, borderRadius: 16, padding: 12 }}>
                    <div style={{ color: C.muted, fontSize: 12, marginBottom: 4 }}>{d.label}</div>
                    <input
                      type="number"
                      min="0"
                      value={denomDrafts[d.key] || ""}
                      onChange={(e) => setDenomDrafts((p) => ({ ...p, [d.key]: e.target.value }))}
                      placeholder="0"
                      style={{ ...inputSt, padding: 10, fontSize: 16, fontWeight: 700 }}
                    />
                    <div style={{ color: C.text, fontSize: 12, marginTop: 4, fontWeight: 700 }}>
                      = ${money(Number(denomDrafts[d.key] || 0) * d.value)}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div style={{ padding: 16, borderRadius: 18, background: `linear-gradient(180deg, ${C.primary} 0%, ${C.primaryDark} 100%)`, marginBottom: 14 }}>
              <div style={{ color: "rgba(255,255,255,0.85)", fontSize: 14 }}>Total fondo inicial</div>
              <div style={{ color: "white", fontSize: 34, fontWeight: 800 }}>${money(openingTotal)}</div>
            </div>

            <div style={{ marginBottom: 14 }}>
              <div style={fieldLabel}>Notas (opcional)</div>
              <textarea value={openingNotes} onChange={(e) => setOpeningNotes(e.target.value)} style={textareaSt} placeholder="Observaciones de la apertura..." />
            </div>

            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <button onClick={saveOpening} disabled={saving} style={btnPri}>
                {saving ? "Guardando..." : todayOpening ? "Actualizar apertura" : "Guardar apertura"}
              </button>
            </div>
          </Panel>
        )}

        {/* ═══ TAB: GASTOS ═══ */}
        {tab === "gastos" && (
          <GastosTab
            expenses={expenses}
            totalGastos={stats.totalGastos}
            totalPrestamos={stats.totalPrestamos}
            saving={saving}
            expPaymentMethod={expPaymentMethod}
            setExpPaymentMethod={setExpPaymentMethod}
            expConcept={expConcept}
            setExpConcept={setExpConcept}
            expAmount={expAmount}
            setExpAmount={setExpAmount}
            expCategory={expCategory}
            setExpCategory={setExpCategory}
            expNotes={expNotes}
            setExpNotes={setExpNotes}
            saveExpense={saveExpense}
            deleteExpense={deleteExpense}
          />
        )}

        {/* ═══ TAB: RECONTEO ═══ */}
        {tab === "reconteo" && (
          <Panel title="Reconteo a medio turno" subtitle="Verifica que el efectivo cuadre sin cerrar la caja">
            {retirosDelDia.length > 0 && (
              <div style={{ background: "white", border: `1px solid ${C.border}`, borderRadius: 18, padding: 14, display: "grid", gap: 6, marginBottom: 14 }}>
                <div style={{ fontWeight: 800, color: C.text }}>🏦 Retiros de efectivo ({retirosDelDia.length})</div>
                {retirosDelDia.map((m) => (
                  <div key={m.id} style={{ display: "flex", justifyContent: "space-between", gap: 10, fontSize: 14 }}>
                    <span>{mxTime(m.created_at)}{notaRetiro(m.cashier_name) ? ` · ${notaRetiro(m.cashier_name)}` : ""}</span>
                    <span style={{ display: "flex", alignItems: "center", gap: 10 }}>
                      <b style={{ color: C.danger }}>-${money(m.amount)}</b>
                      {!soloConsulta && activeMovements.some((x) => x.id === m.id) && (
                        <button onClick={() => { setAnularError(""); setAnularMotivo(""); setAnularPin(""); setRetiroPorAnular(m); }} style={{ ...btnSec, fontSize: 12, padding: "4px 10px" }}>Anular</button>
                      )}
                    </span>
                  </div>
                ))}
                <div style={{ borderTop: `1px solid ${C.border}`, paddingTop: 6, display: "flex", justifyContent: "space-between", fontWeight: 800 }}>
                  <span>Total retirado</span><span>${money(retirosDelDia.reduce((a, m) => a + Number(m.amount || 0), 0))}</span>
                </div>
              </div>
            )}
            <div style={{ background: C.bgSoft, border: `1px solid ${C.border}`, borderRadius: 18, padding: 14, display: "grid", gap: 10, marginBottom: 14 }}>
              <SummaryRow label="Fondo inicial" value={`$${money(stats.fondoInicial)}`} />
              <SummaryRow label="(+) Ingresos efectivo" value={`$${money(stats.totalEfectivoIngreso)}`} />
              <SummaryRow label="(-) Gastos del día" value={`-$${money(stats.totalGastos)}`} color={C.danger} />
              {stats.totalRecargasSaldo > 0 && <SummaryRow label={`Recargas de saldo de clientes (en efectivo: $${money(stats.recargasEfectivo)}, ya sumadas arriba)`} value={`$${money(stats.totalRecargasSaldo)}`} />}
              {stats.ventasConSaldo > 0 && <SummaryRow label="Ventas pagadas con saldo (no entra dinero: ya entró al recargar)" value={`$${money(stats.ventasConSaldo)}`} />}
              {stats.traspasosEntrada > 0 && <SummaryRow label="(+) Traspasos recibidos de la otra caja" value={`$${money(stats.traspasosEntrada)}`} />}
              {stats.traspasosSalida > 0 && <SummaryRow label="(-) Traspasos enviados a la otra caja" value={`-$${money(stats.traspasosSalida)}`} color={C.danger} />}
              {stats.retirosEfectivo > 0 && <SummaryRow label="(-) Retiros de efectivo" value={`-$${money(stats.retirosEfectivo)}`} color={C.danger} />}
              <div style={{ borderTop: `2px solid ${C.border}`, paddingTop: 10 }}>
                <SummaryRow label="= Efectivo esperado" value={`$${money(stats.efectivoEsperado)}`} bold />
              </div>
              {stats.ventasRepartidor > 0 && (
                <div style={{ fontSize: 12.5, color: "#b86a0f", fontWeight: 700, paddingTop: 2 }}>
                  🛵 Efectivo con repartidores (pendiente de entregar): ${money(stats.ventasRepartidor)}. No se cuenta en el cajón hasta que marquen "Dinero entregado".
                </div>
              )}
              {stats.cambioRepartidorPendiente > 0 && (
                <SummaryRow label="(-) Cambio que se llevaron repartidores" value={`-$${money(stats.cambioRepartidorPendiente)}`} color={C.danger} />
              )}
              {stats.entregasRepartidor > 0 && (
                <div style={{ fontSize: 12.5, color: C.muted, paddingTop: 2 }}>
                  🛵 Incluye ${money(stats.entregasRepartidor)} que repartidores trajeron hoy de cobros de otro día.
                </div>
              )}
              {canjePuntos.pesos > 0 && (
                <div style={{ fontSize: 12.5, color: C.muted, paddingTop: 2 }}>
                  ⭐ Informativo: hoy se canjearon {canjePuntos.canjes} vez(ces) por
                  {" "}${money(canjePuntos.pesos)} en puntos. Ese descuento ya viene
                  restado en los cobros, no se resta otra vez aquí.
                </div>
              )}
              <SummaryRow label="Efectivo contado" value={`$${money(reconteoDenomTotal)}`} />
              <SummaryRow
                label="Diferencia"
                value={`${reconteoDifference >= 0 ? "+" : ""}$${money(reconteoDifference)}`}
                color={reconteoDifference === 0 ? C.success : reconteoDifference > 0 ? C.info : C.danger}
                bold
              />
            </div>

            <div style={{ marginBottom: 12 }}>
              <div style={{ fontWeight: 800, color: C.text, fontSize: 18, marginBottom: 4 }}>Billetes</div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: 10 }}>
                {DENOMINATIONS.filter((d) => d.key.startsWith("bills")).map((d) => (
                  <div key={d.key} style={{ background: C.bgSoft, border: `1px solid ${C.border}`, borderRadius: 16, padding: 12 }}>
                    <div style={{ color: C.muted, fontSize: 12, marginBottom: 4 }}>{d.label}</div>
                    <input
                      type="number" min="0"
                      value={reconteoDenoms[d.key] || ""}
                      onChange={(e) => setReconteoDenoms((p) => ({ ...p, [d.key]: e.target.value }))}
                      placeholder="0"
                      style={{ ...inputSt, padding: 10, fontSize: 16, fontWeight: 700 }}
                    />
                    <div style={{ color: C.text, fontSize: 12, marginTop: 4, fontWeight: 700 }}>
                      = ${money(Number(reconteoDenoms[d.key] || 0) * d.value)}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div style={{ marginBottom: 12 }}>
              <div style={{ fontWeight: 800, color: C.text, fontSize: 18, marginBottom: 4 }}>Monedas</div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: 10 }}>
                {DENOMINATIONS.filter((d) => d.key.startsWith("coins")).map((d) => (
                  <div key={d.key} style={{ background: C.bgSoft, border: `1px solid ${C.border}`, borderRadius: 16, padding: 12 }}>
                    <div style={{ color: C.muted, fontSize: 12, marginBottom: 4 }}>{d.label}</div>
                    <input
                      type="number" min="0"
                      value={reconteoDenoms[d.key] || ""}
                      onChange={(e) => setReconteoDenoms((p) => ({ ...p, [d.key]: e.target.value }))}
                      placeholder="0"
                      style={{ ...inputSt, padding: 10, fontSize: 16, fontWeight: 700 }}
                    />
                    <div style={{ color: C.text, fontSize: 12, marginTop: 4, fontWeight: 700 }}>
                      = ${money(Number(reconteoDenoms[d.key] || 0) * d.value)}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div style={{ padding: 16, borderRadius: 18, background: `linear-gradient(180deg, ${C.primary} 0%, ${C.primaryDark} 100%)`, marginBottom: 14 }}>
              <div style={{ color: "rgba(255,255,255,0.85)", fontSize: 14 }}>Total contado</div>
              <div style={{ color: "white", fontSize: 34, fontWeight: 800 }}>${money(reconteoDenomTotal)}</div>
            </div>

            <div style={{ marginBottom: 14 }}>
              <div style={{ color: C.muted, fontWeight: 700, fontSize: 14, marginBottom: 6 }}>Notas del reconteo</div>
              <textarea value={reconteoNotes} onChange={(e) => setReconteoNotes(e.target.value)} style={{ width: "100%", minHeight: 80, padding: 14, borderRadius: 16, border: `1px solid ${C.border}`, boxSizing: "border-box" as const, outline: "none", background: "rgba(255,255,255,0.82)", color: C.text, fontSize: 15, resize: "vertical" as const }} placeholder="Observaciones..." />
            </div>

            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <button onClick={saveReconteo} disabled={saving} style={{ padding: "16px 24px", borderRadius: 16, border: "none", background: `linear-gradient(180deg, ${C.primary} 0%, ${C.primaryDark} 100%)`, color: "white", fontWeight: 800, fontSize: 16, cursor: "pointer" }}>
                {saving ? "Guardando..." : "Guardar reconteo"}
              </button>
              <button onClick={resetReconteo} style={{ padding: "16px 24px", borderRadius: 16, border: `1px solid ${C.border}`, background: "white", color: C.text, fontWeight: 700, fontSize: 15, cursor: "pointer" }}>
                Limpiar
              </button>
            </div>

            {reconteoSaved && (
              <div style={{ marginTop: 14, padding: 14, borderRadius: 18, background: "rgba(31,122,77,0.10)", border: `1px solid ${C.border}` }}>
                <div style={{ fontWeight: 800, color: C.text }}>Reconteo registrado</div>
                <div style={{ color: C.muted, fontSize: 14, marginTop: 4 }}>
                  Contado: <b>${money(reconteoDenomTotal)}</b> — Esperado: <b>${money(stats.efectivoEsperado)}</b> — Diferencia: <b>{reconteoDifference >= 0 ? "+" : ""}${money(reconteoDifference)}</b>
                </div>
              </div>
            )}
          </Panel>
        )}

        {/* ═══ TAB: CIERRE ═══ */}
        {tab === "cierre" && (
          <Panel title="Cierre de caja" subtitle="Cuenta billete por billete y compara contra sistema">
            {retirosDelDia.length > 0 && (
              <div style={{ background: "white", border: `1px solid ${C.border}`, borderRadius: 18, padding: 14, display: "grid", gap: 6, marginBottom: 14 }}>
                <div style={{ fontWeight: 800, color: C.text }}>🏦 Retiros de efectivo ({retirosDelDia.length})</div>
                {retirosDelDia.map((m) => (
                  <div key={m.id} style={{ display: "flex", justifyContent: "space-between", gap: 10, fontSize: 14 }}>
                    <span>{mxTime(m.created_at)}{notaRetiro(m.cashier_name) ? ` · ${notaRetiro(m.cashier_name)}` : ""}</span>
                    <span style={{ display: "flex", alignItems: "center", gap: 10 }}>
                      <b style={{ color: C.danger }}>-${money(m.amount)}</b>
                      {!soloConsulta && activeMovements.some((x) => x.id === m.id) && (
                        <button onClick={() => { setAnularError(""); setAnularMotivo(""); setAnularPin(""); setRetiroPorAnular(m); }} style={{ ...btnSec, fontSize: 12, padding: "4px 10px" }}>Anular</button>
                      )}
                    </span>
                  </div>
                ))}
                <div style={{ borderTop: `1px solid ${C.border}`, paddingTop: 6, display: "flex", justifyContent: "space-between", fontWeight: 800 }}>
                  <span>Total retirado</span><span>${money(retirosDelDia.reduce((a, m) => a + Number(m.amount || 0), 0))}</span>
                </div>
              </div>
            )}
            <div style={{ background: C.bgSoft, border: `1px solid ${C.border}`, borderRadius: 18, padding: 14, display: "grid", gap: 10, marginBottom: 14 }}>
              <SummaryRow label="Fondo inicial" value={`$${money(stats.fondoInicial)}`} />
              <SummaryRow label="(+) Ingresos efectivo" value={`$${money(stats.totalEfectivoIngreso)}`} />
              <SummaryRow label="(-) Gastos del día" value={`-$${money(stats.totalGastos)}`} color={C.danger} />
              {stats.totalRecargasSaldo > 0 && <SummaryRow label={`Recargas de saldo de clientes (en efectivo: $${money(stats.recargasEfectivo)}, ya sumadas arriba)`} value={`$${money(stats.totalRecargasSaldo)}`} />}
              {stats.ventasConSaldo > 0 && <SummaryRow label="Ventas pagadas con saldo (no entra dinero: ya entró al recargar)" value={`$${money(stats.ventasConSaldo)}`} />}
              {stats.traspasosEntrada > 0 && <SummaryRow label="(+) Traspasos recibidos de la otra caja" value={`$${money(stats.traspasosEntrada)}`} />}
              {stats.traspasosSalida > 0 && <SummaryRow label="(-) Traspasos enviados a la otra caja" value={`-$${money(stats.traspasosSalida)}`} color={C.danger} />}
              {stats.retirosEfectivo > 0 && <SummaryRow label="(-) Retiros de efectivo" value={`-$${money(stats.retirosEfectivo)}`} color={C.danger} />}
              <div style={{ borderTop: `2px solid ${C.border}`, paddingTop: 10 }}>
                <SummaryRow label="= Efectivo esperado" value={`$${money(stats.efectivoEsperado)}`} bold />
              </div>
              {stats.ventasRepartidor > 0 && (
                <div style={{ fontSize: 12.5, color: "#b86a0f", fontWeight: 700, paddingTop: 2 }}>
                  🛵 Efectivo con repartidores (pendiente de entregar): ${money(stats.ventasRepartidor)}. No se cuenta en el cajón hasta que marquen "Dinero entregado".
                </div>
              )}
              {stats.cambioRepartidorPendiente > 0 && (
                <SummaryRow label="(-) Cambio que se llevaron repartidores" value={`-$${money(stats.cambioRepartidorPendiente)}`} color={C.danger} />
              )}
              {stats.entregasRepartidor > 0 && (
                <div style={{ fontSize: 12.5, color: C.muted, paddingTop: 2 }}>
                  🛵 Incluye ${money(stats.entregasRepartidor)} que repartidores trajeron hoy de cobros de otro día.
                </div>
              )}
              {canjePuntos.pesos > 0 && (
                <div style={{ fontSize: 12.5, color: C.muted, paddingTop: 2 }}>
                  ⭐ Informativo: hoy se canjearon {canjePuntos.canjes} vez(ces) por
                  {" "}${money(canjePuntos.pesos)} en puntos. Ese descuento ya viene
                  restado en los cobros, no se resta otra vez aquí.
                </div>
              )}
              <SummaryRow label="Efectivo contado" value={`$${money(Number(countedCash || 0))}`} />
              <SummaryRow
                label="Diferencia"
                value={`${difference >= 0 ? "+" : ""}$${money(difference)}`}
                color={difference === 0 ? C.success : difference > 0 ? C.info : C.danger}
                bold
              />
            </div>

            {/* Selector de modo */}
            <div style={{ display: "flex", gap: 8, marginBottom: 14 }}>
              <button onClick={() => setUseDenoms(true)} style={{
                flex: 1, padding: "10px 14px", borderRadius: 12,
                border: `1px solid ${useDenoms ? C.primary : C.border}`,
                background: useDenoms ? C.primary : "white",
                color: useDenoms ? "white" : C.text,
                fontWeight: 700, fontSize: 14, cursor: "pointer",
              }}>Contar billetes y monedas</button>
              <button onClick={() => setUseDenoms(false)} style={{
                flex: 1, padding: "10px 14px", borderRadius: 12,
                border: `1px solid ${!useDenoms ? C.primary : C.border}`,
                background: !useDenoms ? C.primary : "white",
                color: !useDenoms ? "white" : C.text,
                fontWeight: 700, fontSize: 14, cursor: "pointer",
              }}>Capturar total manual</button>
            </div>

            {useDenoms ? (
              <>
                <div style={{ marginBottom: 12 }}>
                  <div style={{ fontWeight: 800, color: C.text, fontSize: 18, marginBottom: 4 }}>Billetes</div>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: 10 }}>
                    {DENOMINATIONS.filter((d) => d.key.startsWith("bills")).map((d) => (
                      <div key={d.key} style={{ background: C.bgSoft, border: `1px solid ${C.border}`, borderRadius: 16, padding: 12 }}>
                        <div style={{ color: C.muted, fontSize: 12, marginBottom: 4 }}>{d.label}</div>
                        <input
                          type="number" min="0"
                          value={closureDenoms[d.key] || ""}
                          onChange={(e) => setClosureDenoms((p) => ({ ...p, [d.key]: e.target.value }))}
                          placeholder="0"
                          style={{ ...inputSt, padding: 10, fontSize: 16, fontWeight: 700 }}
                        />
                        <div style={{ color: C.text, fontSize: 12, marginTop: 4, fontWeight: 700 }}>
                          = ${money(Number(closureDenoms[d.key] || 0) * d.value)}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
                <div style={{ marginBottom: 12 }}>
                  <div style={{ fontWeight: 800, color: C.text, fontSize: 18, marginBottom: 4 }}>Monedas</div>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: 10 }}>
                    {DENOMINATIONS.filter((d) => d.key.startsWith("coins")).map((d) => (
                      <div key={d.key} style={{ background: C.bgSoft, border: `1px solid ${C.border}`, borderRadius: 16, padding: 12 }}>
                        <div style={{ color: C.muted, fontSize: 12, marginBottom: 4 }}>{d.label}</div>
                        <input
                          type="number" min="0"
                          value={closureDenoms[d.key] || ""}
                          onChange={(e) => setClosureDenoms((p) => ({ ...p, [d.key]: e.target.value }))}
                          placeholder="0"
                          style={{ ...inputSt, padding: 10, fontSize: 16, fontWeight: 700 }}
                        />
                        <div style={{ color: C.text, fontSize: 12, marginTop: 4, fontWeight: 700 }}>
                          = ${money(Number(closureDenoms[d.key] || 0) * d.value)}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
                <div style={{ padding: 16, borderRadius: 18, background: `linear-gradient(180deg, ${C.primary} 0%, ${C.primaryDark} 100%)`, marginBottom: 14 }}>
                  <div style={{ color: "rgba(255,255,255,0.85)", fontSize: 14 }}>Total contado</div>
                  <div style={{ color: "white", fontSize: 34, fontWeight: 800 }}>${money(closureDenomTotal)}</div>
                </div>
              </>
            ) : (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 14, marginBottom: 14 }}>
                <div>
                  <div style={fieldLabel}>Efectivo contado</div>
                  <input type="number" step="0.01" min="0" value={countedCash} onChange={(e) => setCountedCash(e.target.value)} style={inputSt} placeholder="0.00" />
                </div>
              </div>
            )}

            <div style={{ marginBottom: 14 }}>
              <div style={fieldLabel}>Notas del cierre</div>
              <textarea value={closureNotes} onChange={(e) => setClosureNotes(e.target.value)} style={textareaSt} placeholder="Observaciones, faltantes, sobrantes..." />
            </div>

            <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, flexWrap: "wrap" }}>
              <button
                onClick={async () => {
                  // Consultar crédito nuevo del rango (orders con payment_method=credito)
                  const start = mxToISO(dateFrom, "start");
                  const end = mxToISO(dateTo, "end");
                  const { data: creditOrders } = await supabase
                    .from("orders")
                    .select("id, order_items(kilos, price, quantity, sale_type, prepared_kilos, is_fixed_price_piece)")
                    .eq("payment_method", "credito")
                    .gte("created_at", start)
                    .lte("created_at", end);
                  let creditoNuevo = 0;
                  for (const ord of (creditOrders || [])) {
                    for (const it of (ord.order_items || [])) {
                      creditoNuevo += itemSubtotal(it as never);
                    }
                  }

                  const now = new Date();
                  const contadoVal = todayClosure ? Number(todayClosure.counted_cash || 0) : (useDenoms ? closureDenomTotal : Number(countedCash || 0));
                  const difVal = todayClosure ? Number(todayClosure.difference || 0) : moneyRound(contadoVal - stats.efectivoEsperado);
                  const cutData: CashCutData = {
                    type: "cierre",
                    cashier: todayClosure?.closed_by || undefined,
                    date: now.toLocaleDateString("es-MX", { day: "2-digit", month: "2-digit", year: "numeric" }),
                    time: now.toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit", timeZone: "America/Mexico_City" }),
                    totalSales: stats.totalVentas,
                    totalCash: stats.totalEfectivoIngreso,
                    totalCard: stats.totalTarjeta,
                    totalTransfer: stats.totalTransferencia,
                    totalCxC: stats.totalCxc,
                    totalExpenses: stats.totalGastos,
                    expectedCash: stats.efectivoEsperado,
                    countedCash: contadoVal,
                    difference: difVal,
                    ticketCount: stats.ticketCount,
                    creditoNuevo: moneyRound(creditoNuevo),
                    cobrosCxC: stats.totalCxc,
                    cancelaciones: cancelledMovements.length,
                    montoCancelado: cancelledMovements.reduce((a, m) => a + Number(m.amount || 0), 0),
                    expensesList: expenses.map((e) => ({ concept: e.concept, amount: Number(e.amount || 0) })),
                    retiros: retirosDelDia.map((m) => ({ hora: mxTime(m.created_at), monto: Number(m.amount || 0), nota: notaRetiro(m.cashier_name) })),
                    totalRetiros: retirosDelDia.reduce((a, m) => a + Number(m.amount || 0), 0),
                    fondoInicial: stats.fondoInicial,
                  };
                  const ok = await printCashCut(cutData);
                  if (!ok) browserPrintCashCut(cutData);
                }}
                style={btnSec}
              >
                🖨️ Imprimir ticket de cierre
              </button>
              <PrinterButton />
              <button onClick={() => exportClosurePDF()} style={btnSec}>
                📄 Exportar PDF
              </button>
              <button onClick={saveClosure} disabled={saving} style={btnPri}>
                {saving ? "Guardando..." : todayClosure ? "Nuevo corte de caja" : "Guardar cierre"}
              </button>
            </div>

            {todayClosure && (
              <div style={{ marginTop: 16, padding: 14, borderRadius: 18, background: "rgba(31,122,77,0.10)", border: `1px solid ${C.border}` }}>
                <div style={{ fontWeight: 800, color: C.text, marginBottom: 8 }}>Último cierre guardado hoy</div>
                <div style={{ color: C.muted, fontSize: 14 }}>Esperado: <b>${money(todayClosure.expected_cash)}</b> — Contado: <b>${money(todayClosure.counted_cash)}</b> — Diferencia: <b>${money(todayClosure.difference)}</b></div>
                <div style={{ color: C.muted, fontSize: 13, marginTop: 4 }}>Guardado: {fmtDateTime(todayClosure.created_at)}{todayClosure.closed_by ? ` · Por ${todayClosure.closed_by}` : ""}</div>
              </div>
            )}
          </Panel>
        )}

        {/* ═══ TAB: HISTORIAL ═══ */}
        {tab === "historial" && (
          <Panel title="Historial de cierres" subtitle="Últimos 30 cierres registrados">
            {closureHistory.length === 0 ? (
              <EmptyBox>No hay cierres registrados</EmptyBox>
            ) : (
              <div style={{ display: "grid", gap: 12 }}>
                {closureHistory.map((cl) => {
                  const d = Number(cl.difference || 0);
                  const dc = d === 0 ? C.success : d > 0 ? C.info : C.danger;
                  return (
                    <div key={cl.id} style={movCard}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, marginBottom: 10 }}>
                        <div>
                          <div style={{ fontWeight: 800, color: C.text, fontSize: 18 }}>{fmtDate(cl.closure_date)} · Caja {Number(cl.caja || 1)}</div>
                          <div style={{ color: C.muted, fontSize: 13 }}>Registrado: {fmtDateTime(cl.created_at)}</div>
                        </div>
                        <div style={{ ...amtBadge, background: dc }}>{d >= 0 ? "+" : ""}${money(d)}</div>
                      </div>
                      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))", gap: 8 }}>
                        <DetailCell label="Esperado" value={`$${money(cl.expected_cash)}`} />
                        <DetailCell label="Contado" value={`$${money(cl.counted_cash)}`} />
                        <DetailCell label="Ventas" value={`$${money(cl.total_sales)}`} />
                        <DetailCell label="CxC" value={`$${money(cl.total_cxc)}`} />
                        <DetailCell label="Tarjeta" value={`$${money(cl.total_card)}`} />
                        <DetailCell label="Transfer." value={`$${money(cl.total_transfer)}`} />
                        <DetailCell label="Total" value={`$${money(cl.total_general)}`} bold />
                      </div>
                      {cl.notes && <div style={{ marginTop: 8, padding: 8, borderRadius: 10, background: "rgba(166,106,16,0.08)", color: C.muted, fontSize: 12, fontStyle: "italic" }}>{cl.notes}</div>}
                      <div style={{ marginTop: 10, display: "flex", justifyContent: "flex-end" }}>
                        <button onClick={() => exportClosurePDF(cl)} style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: 10, padding: "5px 14px", cursor: "pointer", fontSize: 12, fontWeight: 600, color: C.primary }}>
                          📄 Exportar PDF
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Panel>
        )}

        {/* ═══ TAB: REPORTES ═══ */}
        {tab === "reportes" && (
          <>
            <Panel title="Ventas últimos 7 días" subtitle="Gráfica de ingresos diarios">
              <div style={{ display: "flex", alignItems: "flex-end", gap: 6, height: 200, padding: "10px 0" }}>
                {weekReport.map((d) => {
                  const pct = (d.total / weekMax) * 100;
                  const dayLabel = fmtDate(d.date);
                  return (
                    <div key={d.date} style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 4 }}>
                      <div style={{ fontSize: 11, color: C.text, fontWeight: 700 }}>${money(d.total)}</div>
                      <div style={{ width: "100%", maxWidth: 50, height: `${Math.max(pct, 4)}%`, borderRadius: 8, background: d.date === today ? `linear-gradient(180deg, ${C.primary} 0%, ${C.primaryDark} 100%)` : `linear-gradient(180deg, rgba(123,34,24,0.25) 0%, rgba(123,34,24,0.12) 100%)`, transition: "height 0.3s" }} />
                      <div style={{ fontSize: 10, color: C.muted, textAlign: "center", lineHeight: 1.2 }}>{dayLabel}</div>
                    </div>
                  );
                })}
              </div>
              <div style={{ textAlign: "center", color: C.text, fontWeight: 800, fontSize: 18, marginTop: 8 }}>
                Total semana: ${money(weekTotal)}
              </div>
            </Panel>

            <div style={{ height: 18 }} />

            <Panel title="Desglose semanal" subtitle="Por método de pago">
              <div style={{ overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                  <thead>
                    <tr>
                      {["Día", "Ventas", "CxC", "Efectivo", "Tarjeta", "Transf.", "Total", "Tickets"].map((h) => (
                        <th key={h} style={{ padding: "10px 8px", textAlign: "left", borderBottom: `2px solid ${C.border}`, color: C.muted, fontSize: 12, fontWeight: 700 }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {weekReport.map((d) => (
                      <tr key={d.date} style={{ background: d.date === today ? "rgba(123,34,24,0.06)" : "transparent" }}>
                        <td style={tdSt}><b>{fmtDate(d.date)}</b></td>
                        <td style={tdSt}>${money(d.ventas)}</td>
                        <td style={tdSt}>${money(d.cxc)}</td>
                        <td style={tdSt}>${money(d.efectivo)}</td>
                        <td style={tdSt}>${money(d.tarjeta)}</td>
                        <td style={tdSt}>${money(d.transferencia)}</td>
                        <td style={{ ...tdSt, fontWeight: 800 }}>${money(d.total)}</td>
                        <td style={tdSt}>{d.count}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Panel>

            <div style={{ height: 18 }} />

            {/* Comparativo entre dias */}
            <Panel title="Comparativo entre dias" subtitle="Ventas, gastos, credito, cancelaciones y diferencia">
              <div style={{ overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                  <thead>
                    <tr>
                      {["Dia", "Ventas", "Gastos", "CxC", "Cancel.", "Monto cancel.", "Diferencia (V-G)"].map((h) => (
                        <th key={h} style={{ padding: "10px 8px", textAlign: "left", borderBottom: `2px solid ${C.border}`, color: C.muted, fontSize: 12, fontWeight: 700 }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {weekReport.map((d) => {
                      const diff = d.ventas - d.gastos;
                      return (
                        <tr key={d.date + "-comp"} style={{ background: d.date === today ? "rgba(123,34,24,0.06)" : "transparent" }}>
                          <td style={tdSt}><b>{fmtDate(d.date)}</b></td>
                          <td style={tdSt}>${money(d.ventas)}</td>
                          <td style={{ ...tdSt, color: C.danger }}>{d.gastos > 0 ? `-$${money(d.gastos)}` : "$0"}</td>
                          <td style={tdSt}>${money(d.cxc)}</td>
                          <td style={tdSt}>{d.cancelaciones}</td>
                          <td style={{ ...tdSt, color: d.montoCancelado > 0 ? C.danger : C.text }}>{d.montoCancelado > 0 ? `-$${money(d.montoCancelado)}` : "$0"}</td>
                          <td style={{ ...tdSt, fontWeight: 800, color: diff >= 0 ? C.success : C.danger }}>{diff >= 0 ? "+" : "-"}${money(Math.abs(diff))}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Panel>

            <div style={{ height: 18 }} />

            {/* Grafica de barras: ventas vs gastos */}
            <Panel title="Ventas vs Gastos por dia" subtitle="Barras comparativas (ultimos 7 dias)">
              {(() => {
                const maxVal = Math.max(...weekReport.map((d) => Math.max(d.ventas, d.gastos)), 1);
                return (
                  <div style={{ display: "flex", alignItems: "flex-end", gap: 8, height: 220, padding: "10px 0" }}>
                    {weekReport.map((d) => {
                      const ventasPct = (d.ventas / maxVal) * 100;
                      const gastosPct = (d.gastos / maxVal) * 100;
                      const dayLabel = fmtDate(d.date);
                      return (
                        <div key={d.date + "-bar"} style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 4 }}>
                          <div style={{ fontSize: 10, color: C.success, fontWeight: 700 }}>${money(d.ventas)}</div>
                          <div style={{ display: "flex", gap: 2, alignItems: "flex-end", width: "100%", justifyContent: "center", height: 160 }}>
                            <div style={{
                              width: "40%", maxWidth: 28,
                              height: `${Math.max(ventasPct, 3)}%`,
                              borderRadius: "6px 6px 0 0",
                              background: d.date === today
                                ? `linear-gradient(180deg, ${C.success} 0%, #16603d 100%)`
                                : `linear-gradient(180deg, rgba(31,122,77,0.5) 0%, rgba(31,122,77,0.25) 100%)`,
                              transition: "height 0.3s",
                            }} />
                            <div style={{
                              width: "40%", maxWidth: 28,
                              height: `${Math.max(gastosPct, 3)}%`,
                              borderRadius: "6px 6px 0 0",
                              background: d.date === today
                                ? `linear-gradient(180deg, ${C.danger} 0%, #8b1a12 100%)`
                                : `linear-gradient(180deg, rgba(180,35,24,0.5) 0%, rgba(180,35,24,0.25) 100%)`,
                              transition: "height 0.3s",
                            }} />
                          </div>
                          <div style={{ fontSize: 10, color: C.danger, fontWeight: 700 }}>{d.gastos > 0 ? `-$${money(d.gastos)}` : ""}</div>
                          <div style={{ fontSize: 10, color: C.muted, textAlign: "center", lineHeight: 1.2 }}>{dayLabel}</div>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}
              <div style={{ display: "flex", justifyContent: "center", gap: 20, marginTop: 8, fontSize: 12 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <div style={{ width: 14, height: 14, borderRadius: 4, background: C.success }} />
                  <span style={{ color: C.text, fontWeight: 600 }}>Ventas</span>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <div style={{ width: 14, height: 14, borderRadius: 4, background: C.danger }} />
                  <span style={{ color: C.text, fontWeight: 600 }}>Gastos</span>
                </div>
              </div>
            </Panel>

            <div style={{ height: 18 }} />

            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <button onClick={exportCSV} style={btnPri}>
                Exportar CSV (Excel)
              </button>
              <button onClick={exportXLSX} style={btnSec}>
                📊 Exportar XLSX
              </button>
            </div>
          </>
        )}
      </div>

      {/* ═══ MODAL: DESGLOSE ═══ */}
      {desgloseMovement && (
        <div style={modalOverlay}>
          <div style={modalCard}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
              <h2 style={{ margin: 0, color: C.text, fontSize: 20 }}>Desglose del ticket</h2>
              <button onClick={() => setDesgloseMovement(null)} style={closeBtn}>✕</button>
            </div>

            <div style={{ padding: 12, borderRadius: 14, background: C.bgSoft, border: `1px solid ${C.border}`, marginBottom: 14 }}>
              <div style={{ color: C.muted, fontSize: 13 }}>
                {typeName(desgloseMovement.type)} — {methodName(desgloseMovement.payment_method)} — {fmtDateTime(desgloseMovement.created_at)}
              </div>
              {desgloseMovement.cashier_name && (
                <div style={{ color: C.muted, fontSize: 13, marginTop: 4 }}>Cajera: <b>{desgloseMovement.cashier_name}</b></div>
              )}
              <div style={{ color: C.text, fontWeight: 800, fontSize: 22, marginTop: 6 }}>${money(desgloseMovement.amount)}</div>
            </div>

            {desgloseLoading ? (
              <div style={{ padding: 16, textAlign: "center", color: C.muted }}>Cargando...</div>
            ) : desgloseCxcInfo ? (
              <div style={{ display: "grid", gap: 10 }}>
                <div style={{ padding: 12, borderRadius: 12, background: "rgba(31,122,77,0.06)", border: "1px solid rgba(31,122,77,0.18)" }}>
                  <div style={{ fontSize: 12, color: C.muted, marginBottom: 4 }}>Pagado por</div>
                  <div style={{ fontSize: 16, fontWeight: 800, color: C.success }}>👤 {desgloseCxcInfo.customer_name}</div>
                </div>
                {desgloseCxcInfo.applied_notes.length === 0 ? (
                  <div style={{ padding: 14, borderRadius: 12, background: C.bgSoft, border: `1px dashed ${C.border}`, color: C.muted, fontSize: 13 }}>
                    No hay desglose de notas aplicadas (este pago se hizo antes de que el sistema empezara a guardar el detalle).
                  </div>
                ) : (
                  <>
                    <div style={{ fontWeight: 700, color: C.text, fontSize: 13, marginTop: 4 }}>Notas a las que se aplicó este pago:</div>
                    <div style={{ display: "grid", gap: 6 }}>
                      {desgloseCxcInfo.applied_notes.map((n, i) => (
                        <div key={i} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "10px 12px", borderRadius: 12, background: "white", border: `1px solid ${C.border}` }}>
                          <div>
                            <div style={{ fontWeight: 700, color: C.text, fontSize: 13 }}>{n.noteNumber}</div>
                            <div style={{ color: C.muted, fontSize: 11, marginTop: 2 }}>
                              Saldo después: ${money(n.newBalance)}
                            </div>
                          </div>
                          <div style={{ fontWeight: 800, color: C.success }}>${money(n.applied)}</div>
                        </div>
                      ))}
                    </div>
                  </>
                )}
                {desgloseCxcInfo.notes_text && (
                  <div style={{ padding: 10, borderRadius: 10, background: C.bgSoft, border: `1px solid ${C.border}`, fontSize: 12, color: C.muted, marginTop: 6 }}>
                    <b>Notas:</b> {desgloseCxcInfo.notes_text}
                  </div>
                )}
              </div>
            ) : desgloseItems.length === 0 ? (
              <div style={{ padding: 16, borderRadius: 14, background: C.bgSoft, border: `1px dashed ${C.border}`, color: C.muted }}>No se encontraron artículos para este ticket</div>
            ) : (
              <div style={{ display: "grid", gap: 6 }}>
                {desgloseItems.map((item) => {
                  const esPieza = Boolean(item.is_fixed_price_piece);
                  const qty = esPieza
                    ? Number(item.quantity || 0)
                    : Number(item.prepared_kilos ?? item.kilos ?? 0);
                  const unit = esPieza ? "pz" : "kg";
                  const subtotal = itemSubtotal(item as never);
                  return (
                    <div key={item.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "10px 12px", borderRadius: 12, background: "white", border: `1px solid ${C.border}` }}>
                      <div>
                        <div style={{ fontWeight: 700, color: C.text }}>{item.product}</div>
                        <div style={{ color: C.muted, fontSize: 13 }}>{qty} {unit} × ${Math.ceil(Number(item.price || 0))}</div>
                      </div>
                      <div style={{ fontWeight: 800, color: C.text }}>${Math.ceil(subtotal)}</div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Sección: Ticket fue editado */}
            {desgloseEditInfo && (
              <div style={{ marginTop: 16, padding: 14, borderRadius: 14, background: "rgba(180,35,24,0.06)", border: "1px solid rgba(180,35,24,0.15)" }}>
                <div style={{ fontWeight: 800, color: C.danger, fontSize: 15, marginBottom: 6 }}>
                  Ticket editado
                </div>
                <div style={{ color: C.muted, fontSize: 13, marginBottom: 10 }}>
                  Por: <b>{desgloseEditInfo.edited_by}</b> — {new Date(desgloseEditInfo.edited_at).toLocaleString("es-MX", { timeZone: "America/Mexico_City" })}
                </div>

                {desgloseEditInfo.original_items.length > 0 && (
                  <>
                    <div style={{ fontWeight: 700, color: C.text, fontSize: 13, marginBottom: 6 }}>Items originales (antes de edición):</div>
                    <div style={{ display: "grid", gap: 4 }}>
                      {desgloseEditInfo.original_items.map((item, i) => {
                        const qty = Number(item.prepared_kilos || item.kilos || 0);
                        const subtotal = qty * Number(item.price || 0);
                        return (
                          <div key={i} style={{ display: "flex", justifyContent: "space-between", padding: "6px 10px", borderRadius: 8, background: "rgba(180,35,24,0.04)", fontSize: 13 }}>
                            <span style={{ color: C.text }}>{item.product} — {qty} kg × ${Math.ceil(Number(item.price || 0))}</span>
                            <span style={{ fontWeight: 700, color: C.danger, textDecoration: "line-through" }}>${Math.ceil(subtotal)}</span>
                          </div>
                        );
                      })}
                    </div>
                    <div style={{ marginTop: 8, fontWeight: 800, color: C.danger, fontSize: 14, textAlign: "right" }}>
                      Total original: ${Math.ceil(desgloseEditInfo.original_items.reduce((s, i) => {
                        if (i.sale_type === "pieza" && i.is_fixed_price_piece) return s + Number(i.quantity || 0) * Number(i.price || 0);
                        return s + itemSubtotal(i);
                      }, 0))}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ═══ MODAL: CANCELAR ═══ */}
      {/* Modal cambiar metodo de pago */}
      {changeMethodMovement && (
        <div style={modalOverlay}>
          <div style={modalCard}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
              <h2 style={{ margin: 0, color: C.warning, fontSize: 20 }}>Cambiar método de pago</h2>
              <button onClick={() => setChangeMethodMovement(null)} style={closeBtn}>✕</button>
            </div>

            <div style={{ marginBottom: 12, padding: 10, background: "rgba(0,0,0,0.03)", borderRadius: 10, fontSize: 13 }}>
              <div><b>Movimiento:</b> {typeName(changeMethodMovement.type)} — ${money(changeMethodMovement.amount)}</div>
              <div style={{ color: C.muted, marginTop: 2 }}>
                Actual: <b style={{ color: C.text }}>{methodName(changeMethodMovement.payment_method)}</b>
              </div>
              {changeMethodMovement.reference_id && movementCustomerMap[changeMethodMovement.reference_id] && (
                <div style={{ color: C.primary, marginTop: 2, fontWeight: 700 }}>
                  👤 {movementCustomerMap[changeMethodMovement.reference_id]}
                </div>
              )}
            </div>

            {/* Toggle: un solo metodo o mixto */}
            <div style={{ display: "flex", gap: 6, marginBottom: 12 }}>
              <button
                onClick={() => setChangeMethodMixto(false)}
                style={{
                  flex: 1, padding: "9px 12px", borderRadius: 10,
                  border: !changeMethodMixto ? "none" : `1px solid ${C.border}`,
                  background: !changeMethodMixto ? C.warning : "white",
                  color: !changeMethodMixto ? "white" : C.text,
                  fontWeight: 700, fontSize: 13, cursor: "pointer",
                }}
              >
                Un solo método
              </button>
              <button
                onClick={() => setChangeMethodMixto(true)}
                style={{
                  flex: 1, padding: "9px 12px", borderRadius: 10,
                  border: changeMethodMixto ? "none" : `1px solid ${C.border}`,
                  background: changeMethodMixto ? C.warning : "white",
                  color: changeMethodMixto ? "white" : C.text,
                  fontWeight: 700, fontSize: 13, cursor: "pointer",
                }}
              >
                Pago mixto
              </button>
            </div>

            {!changeMethodMixto ? (
              <div style={{ marginBottom: 12 }}>
                <label style={{ fontSize: 13, fontWeight: 700, color: C.text, display: "block", marginBottom: 6 }}>Nuevo método *</label>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {["efectivo", "tarjeta", "transferencia", "credito"].map((mtd) => (
                    <button
                      key={mtd}
                      onClick={() => setNewPaymentMethod(mtd)}
                      style={{
                        flex: 1, minWidth: 100, padding: "10px 12px", borderRadius: 10,
                        border: newPaymentMethod === mtd ? `2px solid ${C.warning}` : `1px solid ${C.border}`,
                        background: newPaymentMethod === mtd ? "rgba(166,106,16,0.1)" : "white",
                        color: C.text, fontWeight: 700, fontSize: 13, cursor: "pointer",
                      }}
                    >
                      {methodName(mtd)}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div style={{ marginBottom: 12, padding: 12, background: "rgba(166,106,16,0.05)", borderRadius: 10, border: `1px solid rgba(166,106,16,0.20)` }}>
                <div style={{ fontSize: 12, color: C.muted, fontWeight: 700, marginBottom: 10 }}>
                  Dividir ${money(Number(changeMethodMovement?.amount || 0))} en dos métodos:
                </div>

                {/* Parte 1 */}
                <div style={{ marginBottom: 10 }}>
                  <label style={{ fontSize: 12, fontWeight: 700, color: C.text, display: "block", marginBottom: 4 }}>Parte 1</label>
                  <div style={{ display: "flex", gap: 6, marginBottom: 6, flexWrap: "wrap" }}>
                    {["efectivo", "tarjeta", "transferencia"].map((mtd) => (
                      <button key={mtd} onClick={() => setMixMethodA(mtd)} style={{
                        flex: 1, minWidth: 90, padding: "8px 10px", borderRadius: 8,
                        border: mixMethodA === mtd ? `2px solid ${C.success}` : `1px solid ${C.border}`,
                        background: mixMethodA === mtd ? "rgba(31,122,77,0.1)" : "white",
                        color: C.text, fontWeight: 700, fontSize: 12, cursor: "pointer",
                      }}>{methodName(mtd)}</button>
                    ))}
                  </div>
                  <input
                    type="number"
                    value={mixAmountA}
                    onChange={(e) => setMixAmountA(e.target.value)}
                    placeholder="Monto de esta parte"
                    style={{ width: "100%", padding: "10px 12px", borderRadius: 8, border: `1px solid ${C.border}`, fontSize: 15, fontWeight: 700, color: C.text, background: "white", boxSizing: "border-box" }}
                  />
                </div>

                {/* Parte 2 (calculada) */}
                <div>
                  <label style={{ fontSize: 12, fontWeight: 700, color: C.text, display: "block", marginBottom: 4 }}>
                    Parte 2 — resto: <b style={{ color: C.success }}>
                      ${money(Math.max(0, Number(changeMethodMovement?.amount || 0) - Number(mixAmountA || 0)))}
                    </b>
                  </label>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {["efectivo", "tarjeta", "transferencia"].map((mtd) => (
                      <button key={mtd} onClick={() => setMixMethodB(mtd)} style={{
                        flex: 1, minWidth: 90, padding: "8px 10px", borderRadius: 8,
                        border: mixMethodB === mtd ? `2px solid ${C.info}` : `1px solid ${C.border}`,
                        background: mixMethodB === mtd ? "rgba(53,92,125,0.1)" : "white",
                        color: C.text, fontWeight: 700, fontSize: 12, cursor: "pointer",
                      }}>{methodName(mtd)}</button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            <div style={{ marginBottom: 12 }}>
              <label style={{ fontSize: 13, fontWeight: 700, color: C.text, display: "block", marginBottom: 4 }}>Código de cajera *</label>
              <input
                type="password"
                value={changeMethodCode}
                onChange={(e) => setChangeMethodCode(e.target.value)}
                placeholder="Tu código personal"
                inputMode="numeric"
                autoComplete="off"
                style={{ width: "100%", padding: "10px 12px", borderRadius: 10, border: `1px solid ${C.border}`, fontSize: 14, fontWeight: 600, color: C.text, background: "white", boxSizing: "border-box", letterSpacing: 4, textAlign: "center" }}
              />
              <div style={{ fontSize: 11, color: C.muted, marginTop: 4 }}>
                Solo cajeras autorizadas pueden cambiar el método de pago. El cambio queda registrado a tu nombre.
              </div>
            </div>

            <div style={{ marginBottom: 14 }}>
              <label style={{ fontSize: 13, fontWeight: 700, color: C.text, display: "block", marginBottom: 4 }}>Razón del cambio *</label>
              <textarea
                value={changeMethodReason}
                onChange={(e) => setChangeMethodReason(e.target.value)}
                placeholder="Ej. Cliente dijo que pagaría efectivo pero al final pagó con tarjeta"
                rows={2}
                style={{ width: "100%", padding: "10px 12px", borderRadius: 10, border: `1px solid ${C.border}`, fontSize: 14, color: C.text, background: "white", boxSizing: "border-box", resize: "vertical" }}
              />
            </div>

            {changeMethodError && (
              <div style={{ marginBottom: 12, padding: 10, background: "rgba(180,35,24,0.08)", color: C.danger, borderRadius: 8, fontSize: 13, fontWeight: 600 }}>
                {changeMethodError}
              </div>
            )}

            <div style={{ display: "flex", gap: 8 }}>
              <button onClick={() => setChangeMethodMovement(null)} style={{ ...btnSec, flex: 1 }} disabled={changingMethod}>
                Cancelar
              </button>
              <button
                onClick={changeMethodMixto ? changeMethodSaveMixto : changeMethodSave}
                disabled={changingMethod}
                style={{
                  flex: 1, padding: "12px 16px", borderRadius: 10, border: "none",
                  background: C.warning, color: "white", fontWeight: 800, fontSize: 14,
                  cursor: changingMethod ? "default" : "pointer",
                }}
              >
                {changingMethod ? "Guardando..." : "Guardar cambio"}
              </button>
            </div>
          </div>
        </div>
      )}

      {cancelMovement && (
        <div style={modalOverlay}>
          <div style={modalCard}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
              <h2 style={{ margin: 0, color: C.danger, fontSize: 20 }}>{devolucionMode ? "Devolución / cambio" : "Cancelar movimiento"}</h2>
              <button onClick={() => setCancelMovement(null)} style={closeBtn}>✕</button>
            </div>

            <div style={{ padding: 12, borderRadius: 14, background: "rgba(180,35,24,0.06)", border: "1px solid rgba(180,35,24,0.12)", marginBottom: 14 }}>
              <div style={{ color: C.text, fontWeight: 700 }}>{typeName(cancelMovement.type)} — ${money(cancelMovement.amount)}</div>
              <div style={{ color: C.muted, fontSize: 13, marginTop: 4 }}>{methodName(cancelMovement.payment_method)} — {fmtDateTime(cancelMovement.created_at)}</div>
            </div>

            {cancelError && (
              <div style={{ padding: 12, borderRadius: 12, background: "rgba(180,35,24,0.08)", border: "1px solid rgba(180,35,24,0.15)", color: C.danger, fontSize: 14, fontWeight: 600, marginBottom: 14 }}>
                {cancelError}
              </div>
            )}

            {/* Devolución / cambio: para tickets YA ENTREGADOS. Solo admin. */}
            <label style={{
              display: "flex", alignItems: "flex-start", gap: 10, padding: 12, borderRadius: 12, marginBottom: 14, cursor: "pointer",
              background: devolucionMode ? "rgba(166,106,16,0.10)" : "rgba(0,0,0,0.03)",
              border: `1px solid ${devolucionMode ? C.warning : C.border}`,
            }}>
              <input
                type="checkbox"
                checked={devolucionMode}
                onChange={(e) => { setDevolucionMode(e.target.checked); setCancelCode(""); setCancelError(""); }}
                style={{ marginTop: 3 }}
              />
              <div>
                <div style={{ fontWeight: 800, color: C.text, fontSize: 14 }}>Devolución / cambio de mercancía</div>
                <div style={{ fontSize: 12, color: C.muted, marginTop: 2 }}>
                  El cliente ya se había llevado la carne y la regresó o la cambió. <b>Solo con PIN de administrador.</b>
                </div>
              </div>
            </label>

            <div style={{ marginBottom: 14 }}>
              <div style={fieldLabel}>{devolucionMode ? "PIN de administrador *" : "Código de cajera *"}</div>
              <input
                type="password"
                value={cancelCode}
                onChange={(e) => setCancelCode(e.target.value)}
                placeholder={devolucionMode ? "PIN del administrador" : "Ingresa tu código"}
                style={inputSt}
              />
            </div>

            <div style={{ marginBottom: 14 }}>
              <div style={fieldLabel}>{devolucionMode ? "Motivo de la devolución *" : "Motivo de cancelación *"}</div>
              <textarea
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder={devolucionMode ? "Ej: regresó todo el pedido y se llevó otra cosa" : "Escribe por qué se cancela este cobro..."}
                style={{ ...textareaSt, minHeight: 80 }}
              />
            </div>

            {devolucionMode && (
              <div style={{ marginBottom: 14 }}>
                <div style={fieldLabel}>Folio del ticket nuevo (si fue cambio)</div>
                <input
                  value={cambioFolio}
                  onChange={(e) => setCambioFolio(e.target.value)}
                  placeholder="Ej: TK-46ef2d (opcional)"
                  style={inputSt}
                />
              </div>
            )}

            <div style={{ display: "flex", gap: 10 }}>
              <button
                onClick={cancelMovement_fn}
                disabled={cancelSaving}
                style={{ ...btnDanger, flex: 1, opacity: cancelSaving ? 0.65 : 1 }}
              >
                {cancelSaving ? "Guardando..." : devolucionMode ? "Confirmar devolución" : "Confirmar cancelación"}
              </button>
              <button onClick={() => setCancelMovement(null)} style={{ ...btnSec, flex: 1 }}>
                Volver
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ═══ TICKET DE CIERRE IMPRIMIBLE ═══ */}
      {todayClosure && (
        <div id="ticket-cierre-print" className={showPartialTicket ? "" : "ticket-print-active"} style={{ display: "none" }}>
          <div style={{ fontFamily: "monospace", color: "#000", fontSize: 12, lineHeight: 1.4 }}>
            <div style={{ textAlign: "center", marginBottom: 10 }}>
              <div style={{ fontSize: 18, fontWeight: 800 }}>SERGIO&apos;S CARNICERÍA</div>
              <div style={{ fontSize: 13, fontWeight: 700, marginTop: 4 }}>CIERRE DE CAJA</div>
              <div style={{ fontSize: 11 }}>{fmtDate(todayClosure.closure_date)}</div>
              <div style={{ fontSize: 10 }}>Impreso: {new Date().toLocaleString("es-MX")}</div>
              {todayClosure.closed_by && <div style={{ fontSize: 10 }}>Cerró: {todayClosure.closed_by}</div>}
            </div>

            <div style={{ borderTop: "1px dashed #000", borderBottom: "1px dashed #000", padding: "6px 0", marginBottom: 8 }}>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>Fondo inicial:</span><span>${money(todayClosure.initial_amount ?? stats.fondoInicial)}</span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>Ventas:</span><span>${money(todayClosure.total_sales)}</span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>Cobros CxC:</span><span>${money(todayClosure.total_cxc)}</span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>Gastos:</span><span>-${money(todayClosure.total_expenses ?? stats.totalGastos)}</span>
              </div>
            </div>

            <div style={{ fontWeight: 700, marginBottom: 6 }}>POR MÉTODO DE PAGO:</div>
            <div style={{ marginBottom: 8 }}>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>Efectivo (ventas+CxC):</span><span>${money(stats.totalEfectivoIngreso)}</span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>Tarjeta:</span><span>${money(todayClosure.total_card)}</span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>Transferencia:</span><span>${money(todayClosure.total_transfer)}</span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700, borderTop: "1px dashed #000", paddingTop: 3, marginTop: 3 }}>
                <span>TOTAL GENERAL:</span><span>${money(todayClosure.total_general)}</span>
              </div>
            </div>

            {/* Denominaciones */}
            {DENOMINATIONS.some((d) => Number((todayClosure as any)[d.key] || 0) > 0) && (
              <>
                <div style={{ fontWeight: 700, marginBottom: 4 }}>DESGLOSE EFECTIVO CONTADO:</div>
                <div style={{ marginBottom: 8 }}>
                  {DENOMINATIONS.map((d) => {
                    const cant = Number((todayClosure as any)[d.key] || 0);
                    if (cant === 0) return null;
                    return (
                      <div key={d.key} style={{ display: "flex", justifyContent: "space-between" }}>
                        <span>{d.label} × {cant}</span><span>${money(cant * d.value)}</span>
                      </div>
                    );
                  })}
                </div>
              </>
            )}

            <div style={{ borderTop: "2px solid #000", paddingTop: 6, marginBottom: 6 }}>
              <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700 }}>
                <span>Efectivo esperado:</span><span>${money(todayClosure.expected_cash)}</span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700 }}>
                <span>Efectivo contado:</span><span>${money(todayClosure.counted_cash)}</span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 800, fontSize: 14, marginTop: 4 }}>
                <span>DIFERENCIA:</span><span>{Number(todayClosure.difference || 0) >= 0 ? "+" : ""}${money(todayClosure.difference)}</span>
              </div>
            </div>

            {todayClosure.notes && (
              <div style={{ borderTop: "1px dashed #000", paddingTop: 6, marginBottom: 6, fontStyle: "italic", fontSize: 11 }}>
                Notas: {todayClosure.notes}
              </div>
            )}

            <div style={{ textAlign: "center", marginTop: 14, fontSize: 10 }}>
              _______________________<br />
              Firma cajera<br /><br />
              _______________________<br />
              Firma supervisor
            </div>
          </div>
        </div>
      )}

      {/* ═══ TICKET DE CORTE PARCIAL (POR TURNO/CAJERA) ═══ */}
      {showPartialTicket && hasTurnFilter && (
        <div id="ticket-turno-print" className="ticket-print-active" style={{ display: "none" }}>
          <div style={{ fontFamily: "monospace", color: "#000", fontSize: 12, lineHeight: 1.4 }}>
            <div style={{ textAlign: "center", marginBottom: 10 }}>
              <div style={{ fontSize: 18, fontWeight: 800 }}>SERGIO&apos;S CARNICERÍA</div>
              <div style={{ fontSize: 13, fontWeight: 700, marginTop: 4 }}>CORTE PARCIAL</div>
              <div style={{ fontSize: 11 }}>{fmtDate(dateFrom)}{dateFrom !== dateTo ? ` — ${fmtDate(dateTo)}` : ""}</div>
              <div style={{ fontSize: 10 }}>Impreso: {new Date().toLocaleString("es-MX")}</div>
            </div>

            <div style={{ borderTop: "1px dashed #000", borderBottom: "1px dashed #000", padding: "6px 0", marginBottom: 8 }}>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>Cajera:</span><span><b>{filterCashier === "__all__" ? "Todas" : filterCashier}</b></span>
              </div>
              {(filterTimeFrom || filterTimeTo) && (
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span>Horario:</span><span>{filterTimeFrom || "—"} a {filterTimeTo || "—"}</span>
                </div>
              )}
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>Movimientos:</span><span>{turnStats.count}</span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>Tickets de venta:</span><span>{turnStats.ventas}</span>
              </div>
            </div>

            <div style={{ fontWeight: 700, marginBottom: 4 }}>VENTAS:</div>
            <div style={{ marginBottom: 6 }}>
              <div style={{ display: "flex", justifyContent: "space-between" }}><span>Efectivo:</span><span>${money(turnStats.ventasEfectivo)}</span></div>
              <div style={{ display: "flex", justifyContent: "space-between" }}><span>Tarjeta:</span><span>${money(turnStats.ventasTarjeta)}</span></div>
              <div style={{ display: "flex", justifyContent: "space-between" }}><span>Transferencia:</span><span>${money(turnStats.ventasTransferencia)}</span></div>
              <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700, borderTop: "1px dashed #000", paddingTop: 3, marginTop: 3 }}>
                <span>Total ventas:</span><span>${money(turnStats.totalVentas)}</span>
              </div>
            </div>

            <div style={{ fontWeight: 700, marginBottom: 4 }}>COBROS CxC:</div>
            <div style={{ marginBottom: 6 }}>
              <div style={{ display: "flex", justifyContent: "space-between" }}><span>Efectivo:</span><span>${money(turnStats.cxcEfectivo)}</span></div>
              <div style={{ display: "flex", justifyContent: "space-between" }}><span>Tarjeta:</span><span>${money(turnStats.cxcTarjeta)}</span></div>
              <div style={{ display: "flex", justifyContent: "space-between" }}><span>Transferencia:</span><span>${money(turnStats.cxcTransferencia)}</span></div>
              <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700, borderTop: "1px dashed #000", paddingTop: 3, marginTop: 3 }}>
                <span>Total CxC:</span><span>${money(turnStats.totalCxc)}</span>
              </div>
            </div>

            <div style={{ borderTop: "2px solid #000", paddingTop: 6, marginBottom: 6 }}>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>Total efectivo:</span><span>${money(turnStats.totalEfectivo)}</span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>Total tarjeta:</span><span>${money(turnStats.totalTarjeta)}</span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>Total transferencia:</span><span>${money(turnStats.totalTransferencia)}</span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 800, fontSize: 14, marginTop: 4 }}>
                <span>TOTAL TURNO:</span><span>${money(turnStats.total)}</span>
              </div>
            </div>

            <div style={{ textAlign: "center", marginTop: 14, fontSize: 10 }}>
              _______________________<br />
              Firma cajera<br /><br />
              _______________________<br />
              Firma supervisor
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Gastos Tab (extracted for clarity) ──────────────────────
function GastosTab({
  expenses, totalGastos, totalPrestamos, saving,
  expPaymentMethod, setExpPaymentMethod,
  expConcept, setExpConcept, expAmount, setExpAmount,
  expCategory, setExpCategory, expNotes, setExpNotes,
  saveExpense, deleteExpense,
}: {
  expenses: CashExpense[];
  totalGastos: number;
  totalPrestamos: number;
  saving: boolean;
  expPaymentMethod: "efectivo" | "tarjeta" | "transferencia";
  setExpPaymentMethod: (v: "efectivo" | "tarjeta" | "transferencia") => void;
  expConcept: string;
  setExpConcept: (v: string) => void;
  expAmount: string;
  setExpAmount: (v: string) => void;
  expCategory: string;
  setExpCategory: (v: string) => void;
  expNotes: string;
  setExpNotes: (v: string) => void;
  saveExpense: () => void;
  deleteExpense: (id: string) => void;
}) {
  // Group expenses by category
  const grouped = useMemo(() => {
    const map: Record<string, { items: CashExpense[]; total: number }> = {};
    for (const e of expenses) {
      const cat = e.category || "varios";
      if (!map[cat]) map[cat] = { items: [], total: 0 };
      map[cat].items.push(e);
      map[cat].total += Number(e.amount || 0);
    }
    return Object.entries(map)
      .map(([cat, data]) => ({
        cat,
        label: EXPENSE_CATS.find((c) => c.value === cat)?.label || cat,
        ...data,
      }))
      .sort((a, b) => b.total - a.total);
  }, [expenses]);

  return (
    <>
      {/* Form */}
      <Panel title="Registrar gasto / salida de caja" subtitle="Todo lo que sale de la caja: materia prima, sueldos, insumos, etc.">
        {/* Category quick-select */}
        <div style={{ marginBottom: 14 }}>
          <div style={fieldLabel}>Tipo de gasto</div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {EXPENSE_CATS.map((c) => (
              <button
                key={c.value}
                onClick={() => setExpCategory(c.value)}
                style={{
                  padding: "8px 14px",
                  borderRadius: 12,
                  border: expCategory === c.value ? "none" : `1px solid ${C.border}`,
                  background: expCategory === c.value
                    ? `linear-gradient(180deg, ${C.primary} 0%, ${C.primaryDark} 100%)`
                    : "rgba(255,255,255,0.75)",
                  color: expCategory === c.value ? "white" : C.text,
                  fontWeight: 700,
                  cursor: "pointer",
                  fontSize: 13,
                  boxShadow: expCategory === c.value ? "0 4px 10px rgba(123, 34, 24, 0.18)" : "none",
                }}
                title={c.desc}
              >
                {c.label}
              </button>
            ))}
          </div>
          <div style={{ color: C.muted, fontSize: 12, marginTop: 6 }}>
            {EXPENSE_CATS.find((c) => c.value === expCategory)?.desc || ""}
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 14, marginBottom: 14 }}>
          <div>
            <div style={fieldLabel}>Concepto / Descripción</div>
            <input value={expConcept} onChange={(e) => setExpConcept(e.target.value)} style={inputSt} placeholder="Ej: 5 kg de pollo, pago Juan semana 15..." />
          </div>
          <div>
            <div style={fieldLabel}>Monto ($)</div>
            <input type="number" step="0.01" min="0" value={expAmount} onChange={(e) => setExpAmount(e.target.value)} style={inputSt} placeholder="0.00" />
          </div>
        </div>
        <div style={{ marginBottom: 14 }}>
          <div style={fieldLabel}>Notas (opcional)</div>
          <input value={expNotes} onChange={(e) => setExpNotes(e.target.value)} style={inputSt} placeholder="Referencia, recibo, factura..." />
        </div>
        <div style={{ marginBottom: 14 }}>
          <div style={fieldLabel}>Forma de pago</div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {(["efectivo","tarjeta","transferencia"] as const).map((m) => (
              <button
                key={m}
                onClick={() => setExpPaymentMethod(m)}
                style={{
                  flex: 1,
                  minWidth: 100,
                  padding: "10px 14px",
                  borderRadius: 12,
                  border: expPaymentMethod === m ? "none" : `1px solid ${C.border}`,
                  background: expPaymentMethod === m ? C.primary : "rgba(255,255,255,0.75)",
                  color: expPaymentMethod === m ? "white" : C.text,
                  fontWeight: 700,
                  cursor: "pointer",
                  fontSize: 13,
                }}
              >
                {m === "efectivo" ? "Efectivo" : m === "tarjeta" ? "Tarjeta" : "Transferencia"}
              </button>
            ))}
          </div>
          <div style={{ color: C.muted, fontSize: 12, marginTop: 6 }}>
            Solo los gastos en efectivo se restan del efectivo esperado de caja.
          </div>
        </div>
        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <button onClick={saveExpense} disabled={saving} style={btnPri}>
            {saving ? "Guardando..." : "Registrar gasto"}
          </button>
        </div>
      </Panel>

      <div style={{ height: 18 }} />

      {/* Panel Préstamos otorgados - aparece solo si hay préstamos */}
      {totalPrestamos > 0 && (
        <>
          <Panel title="🤝 Préstamos otorgados" subtitle={`Salió del cajón pero NO es gasto del negocio — total a recuperar: $${money(totalPrestamos)}`} >
            <div style={{ background: "rgba(53, 92, 125, 0.08)", border: `1px solid rgba(53, 92, 125, 0.25)`, borderRadius: 14, padding: 16 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
                <div>
                  <div style={{ color: C.muted, fontSize: 13, marginBottom: 4 }}>Total prestado en este periodo</div>
                  <div style={{ fontSize: 28, fontWeight: 900, color: "#355c7d" }}>${money(totalPrestamos)}</div>
                </div>
                <div style={{ fontSize: 11, color: C.muted, textAlign: "right", maxWidth: 280 }}>
                  Sale del cajón pero NO cuenta como gasto del negocio.<br/>No afecta utilidad, solo el efectivo del día.
                </div>
              </div>
              <div style={{ marginTop: 12, paddingTop: 12, borderTop: `1px solid rgba(53, 92, 125, 0.20)`, display: "grid", gap: 6 }}>
                {expenses.filter((e) => e.category === "prestamos").map((e) => (
                  <div key={e.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "6px 10px", background: "rgba(255,255,255,0.6)", borderRadius: 8 }}>
                    <span style={{ fontSize: 13, color: C.text, fontWeight: 700 }}>{e.concept}</span>
                    <span style={{ fontSize: 14, fontWeight: 900, color: "#355c7d" }}>{`$${money(e.amount)}`}</span>
                  </div>
                ))}
              </div>
            </div>
          </Panel>
          <div style={{ height: 18 }} />
        </>
      )}

      {/* Summary by category */}
      {grouped.length > 0 && (
        <>
          <Panel title="Resumen por tipo" subtitle={`Total salidas: $${money(totalGastos)}`}>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 10 }}>
              {grouped.map((g) => (
                <div key={g.cat} style={{ background: C.bgSoft, border: `1px solid ${C.border}`, borderRadius: 16, padding: 14 }}>
                  <div style={{ color: C.muted, fontSize: 12, marginBottom: 4 }}>{g.label}</div>
                  <div style={{ color: C.danger, fontSize: 22, fontWeight: 800 }}>-${money(g.total)}</div>
                  <div style={{ color: C.muted, fontSize: 11, marginTop: 2 }}>{g.items.length} registro{g.items.length === 1 ? "" : "s"}</div>
                </div>
              ))}
            </div>
          </Panel>
          <div style={{ height: 18 }} />
        </>
      )}

      {/* Full list */}
      <Panel title="Detalle de gastos" subtitle={`${expenses.length} gasto${expenses.length === 1 ? "" : "s"}`}>
        {expenses.length === 0 ? (
          <EmptyBox>No hay gastos en este rango</EmptyBox>
        ) : (
          <div style={{ display: "grid", gap: 10 }}>
            {expenses.map((e) => (
              <div key={e.id} style={movCard}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 800, color: C.text }}>{e.concept}</div>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 4 }}>
                      <span style={{ display: "inline-block", padding: "4px 10px", borderRadius: 999, background: "rgba(180,35,24,0.10)", color: C.danger, fontSize: 12, fontWeight: 700 }}>
                        {EXPENSE_CATS.find((c) => c.value === e.category)?.label || e.category}
                      </span>
                      <span style={{ display: "inline-block", padding: "4px 10px", borderRadius: 999, background: (e.payment_method || "efectivo") === "efectivo" ? "rgba(31,122,77,0.12)" : "rgba(53,92,125,0.12)", color: (e.payment_method || "efectivo") === "efectivo" ? "#1f7a4d" : "#355c7d", fontSize: 12, fontWeight: 700 }}>
                        {(e.payment_method || "efectivo") === "efectivo" ? "Efectivo" : (e.payment_method === "tarjeta" ? "Tarjeta" : "Transferencia")}
                      </span>
                      <span style={{ color: C.muted, fontSize: 13 }}>{fmtDateTime(e.created_at)}</span>
                    </div>
                    {e.notes && <div style={{ color: C.muted, fontSize: 12, marginTop: 4, fontStyle: "italic" }}>{e.notes}</div>}
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                    <div style={{ ...amtBadge, background: C.danger }}>-${money(e.amount)}</div>
                    <button onClick={() => deleteExpense(e.id)} style={{ background: "none", border: "none", cursor: "pointer", fontSize: 18, color: C.danger, padding: 4 }}>✕</button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </Panel>
    </>
  );
}

// ─── Sub-components ──────────────────────────────────────────
function HeroCard({ label, value, meta, green, accent }: { label: string; value: string; meta: string; green?: boolean; accent?: boolean }) {
  const bg = green
    ? `linear-gradient(180deg, ${C.success} 0%, #16603d 100%)`
    : accent
    ? `linear-gradient(180deg, ${C.primary} 0%, ${C.primaryDark} 100%)`
    : C.cardStrong;
  const textColor = green || accent ? "white" : C.text;
  const mutedColor = green || accent ? "rgba(255,255,255,0.85)" : C.muted;
  return (
    <div style={{ background: bg, border: green || accent ? "none" : `1px solid ${C.border}`, borderRadius: 22, padding: 18, boxShadow: green || accent ? `0 12px 26px rgba(31, 122, 77, 0.2)` : C.shadow }}>
      <div style={{ color: mutedColor, fontSize: 13, marginBottom: 6 }}>{label}</div>
      <div style={{ color: textColor, fontSize: 28, fontWeight: 800, lineHeight: 1.1 }}>{value}</div>
      <div style={{ color: mutedColor, fontSize: 12, marginTop: 6 }}>{meta}</div>
    </div>
  );
}

function Panel({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) {
  return (
    <div style={{ background: C.card, backdropFilter: "blur(10px)", border: `1px solid ${C.border}`, borderRadius: 24, padding: 18, boxShadow: C.shadow }}>
      <div style={{ marginBottom: 14 }}>
        <h2 style={{ margin: 0, color: C.text }}>{title}</h2>
        <p style={{ margin: "6px 0 0", color: C.muted, fontSize: 14 }}>{subtitle}</p>
      </div>
      {children}
    </div>
  );
}

function MiniGrid({ children }: { children: React.ReactNode }) {
  return <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 10 }}>{children}</div>;
}

function MiniCard({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div style={{
      background: strong ? `linear-gradient(180deg, ${C.primary} 0%, ${C.primaryDark} 100%)` : C.bgSoft,
      border: strong ? "none" : `1px solid ${C.border}`,
      borderRadius: 16, padding: 12,
      boxShadow: strong ? "0 8px 16px rgba(123, 34, 24, 0.16)" : "none",
    }}>
      <div style={{ color: strong ? "rgba(255,255,255,0.85)" : C.muted, fontSize: 12, marginBottom: 4 }}>{label}</div>
      <div style={{ color: strong ? "white" : C.text, fontSize: 22, fontWeight: 800 }}>{value}</div>
    </div>
  );
}

function EmptyBox({ children }: { children: React.ReactNode }) {
  return <div style={{ padding: 16, borderRadius: 18, background: C.bgSoft, border: `1px dashed ${C.border}`, color: C.muted }}>{children}</div>;
}

function SummaryRow({ label, value, color, bold }: { label: string; value: string; color?: string; bold?: boolean }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", gap: 12, color: C.text }}>
      <span style={{ fontWeight: bold ? 800 : 400 }}>{label}</span>
      <b style={{ color: color || C.text, fontWeight: bold ? 800 : 700 }}>{value}</b>
    </div>
  );
}

function DetailCell({ label, value, bold }: { label: string; value: string; bold?: boolean }) {
  return (
    <div style={{ background: "white", border: `1px solid ${C.border}`, borderRadius: 12, padding: 8 }}>
      <div style={{ color: C.muted, fontSize: 11, marginBottom: 2 }}>{label}</div>
      <div style={{ color: C.text, fontSize: 14, fontWeight: bold ? 800 : 700 }}>{value}</div>
    </div>
  );
}

// ─── Styles ──────────────────────────────────────────────────
const pageStyle: React.CSSProperties = { minHeight: "100vh", background: `linear-gradient(180deg, ${C.bgSoft} 0%, ${C.bg} 100%)`, padding: 16, position: "relative", overflow: "hidden", fontFamily: "Arial, sans-serif" };
const glowTL: React.CSSProperties = { position: "absolute", top: -120, left: -100, width: 300, height: 300, borderRadius: "50%", background: "rgba(123, 34, 24, 0.08)", filter: "blur(45px)" };
const glowTR: React.CSSProperties = { position: "absolute", top: -80, right: -60, width: 280, height: 280, borderRadius: "50%", background: "rgba(217, 201, 163, 0.35)", filter: "blur(45px)" };
const shell: React.CSSProperties = { maxWidth: 1450, margin: "0 auto", position: "relative", zIndex: 2 };
const topBar: React.CSSProperties = { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 16, flexWrap: "wrap", marginBottom: 16 };
const filterCard: React.CSSProperties = { background: C.cardStrong, border: `1px solid ${C.border}`, borderRadius: 24, padding: 18, boxShadow: C.shadow, marginBottom: 18 };
const fieldLabel: React.CSSProperties = { color: C.muted, fontSize: 13, marginBottom: 6, fontWeight: 700 };
const inputSt: React.CSSProperties = { width: "100%", padding: 12, borderRadius: 14, border: `1px solid ${C.border}`, boxSizing: "border-box", outline: "none", background: "rgba(255,255,255,0.82)", color: C.text, fontSize: 15 };
const textareaSt: React.CSSProperties = { width: "100%", minHeight: 80, padding: 12, borderRadius: 14, border: `1px solid ${C.border}`, boxSizing: "border-box", outline: "none", background: "rgba(255,255,255,0.82)", color: C.text, fontSize: 15, resize: "vertical" };
const movCard: React.CSSProperties = { padding: 14, borderRadius: 16, background: C.bgSoft, border: `1px solid ${C.border}` };
const amtBadge: React.CSSProperties = { padding: "8px 12px", borderRadius: 14, color: "white", fontWeight: 800, fontSize: 16, whiteSpace: "nowrap", flexShrink: 0 };
const btnSec: React.CSSProperties = { display: "inline-block", padding: "10px 16px", borderRadius: 14, border: `1px solid ${C.border}`, background: "rgba(255,255,255,0.75)", color: C.text, textDecoration: "none", fontWeight: 700, cursor: "pointer", fontSize: 14 };
const btnPri: React.CSSProperties = { display: "inline-block", padding: "12px 20px", borderRadius: 14, border: "none", background: `linear-gradient(180deg, ${C.primary} 0%, ${C.primaryDark} 100%)`, color: "white", fontWeight: 700, boxShadow: "0 8px 18px rgba(123, 34, 24, 0.20)", cursor: "pointer", fontSize: 15 };
const tdSt: React.CSSProperties = { padding: "8px", borderBottom: `1px solid ${C.border}`, color: C.text };
const tabBtnSt: React.CSSProperties = { padding: "10px 16px", borderRadius: 14, border: `1px solid ${C.border}`, fontWeight: 700, cursor: "pointer", fontSize: 14 };
const reprintBtnSt: React.CSSProperties = { padding: "6px 12px", borderRadius: 8, border: "none", background: "rgba(53,92,125,0.12)", color: C.info, fontWeight: 700, fontSize: 12, cursor: "pointer" };
const changeMethodBtnSt: React.CSSProperties = { padding: "6px 12px", borderRadius: 8, border: "none", background: "rgba(166,106,16,0.12)", color: C.warning, fontWeight: 700, fontSize: 12, cursor: "pointer" };
const desgloseBtnSt: React.CSSProperties = { padding: "8px 14px", borderRadius: 12, border: `1px solid ${C.border}`, background: "white", color: C.info, fontWeight: 700, fontSize: 13, cursor: "pointer" };
const cancelBtnSt: React.CSSProperties = { padding: "8px 14px", borderRadius: 12, border: "none", background: "rgba(180,35,24,0.10)", color: C.danger, fontWeight: 700, fontSize: 13, cursor: "pointer" };
const btnDanger: React.CSSProperties = { display: "inline-block", padding: "12px 20px", borderRadius: 14, border: "none", background: `linear-gradient(180deg, ${C.danger} 0%, #8b1a12 100%)`, color: "white", fontWeight: 700, cursor: "pointer", fontSize: 15, boxShadow: "0 8px 18px rgba(180,35,24,0.20)" };
const modalOverlay: React.CSSProperties = { position: "fixed", inset: 0, background: "rgba(0,0,0,0.4)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 9999, padding: 16 };
const modalCard: React.CSSProperties = { width: "100%", maxWidth: 520, background: "white", borderRadius: 22, padding: 24, boxShadow: C.shadow, border: `1px solid ${C.border}`, maxHeight: "90vh", overflowY: "auto" };
const closeBtn: React.CSSProperties = { width: 40, height: 40, borderRadius: 999, border: "none", background: "#efe8df", color: C.text, fontWeight: 800, fontSize: 18, cursor: "pointer" };
