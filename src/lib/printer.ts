
import { itemSubtotal } from "@/lib/itemSubtotal";
import QRCode from "qrcode";
/**
 * Servicio de impresión ESC/POS para Epson T20iv-l
 * Usa WebUSB API para comunicación directa desde Chrome en Windows
 * Sin necesidad de instalar software adicional
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
declare global {
  interface Navigator {
    usb?: any;
  }
}
type USBDevice = any;

// ============ ESC/POS Commands ============
const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;

const CMD = {
  INIT: [ESC, 0x40], // Initialize printer
  BOLD_ON: [ESC, 0x45, 0x01],
  BOLD_OFF: [ESC, 0x45, 0x00],
  ALIGN_LEFT: [ESC, 0x61, 0x00],
  ALIGN_CENTER: [ESC, 0x61, 0x01],
  ALIGN_RIGHT: [ESC, 0x61, 0x02],
  DOUBLE_SIZE: [GS, 0x21, 0x11], // Double width + double height
  NORMAL_SIZE: [GS, 0x21, 0x00],
  WIDE_SIZE: [GS, 0x21, 0x10], // Double width only
  TALL_SIZE: [GS, 0x21, 0x01], // Double height only
  CUT_PAPER: [GS, 0x56, 0x42, 0x03], // Partial cut with 3-line feed
  OPEN_DRAWER: [ESC, 0x70, 0x00, 0x19, 0x78], // Pin 2, 25ms on, 120ms off
  FEED_LINES: (n: number) => Array(n).fill(LF),
  UNDERLINE_ON: [ESC, 0x2d, 0x01],
  UNDERLINE_OFF: [ESC, 0x2d, 0x00],
};

// Epson USB Vendor ID
const EPSON_VENDOR_ID = 0x04b8;

// ============ Encoder helpers ============
const encoder = new TextEncoder();

function textToBytes(text: string): number[] {
  return Array.from(encoder.encode(text));
}

/**
 * Ancho del papel en caracteres.
 *
 * Una Epson de 80mm da 48 columnas con Font A, pero si la impresora quedó
 * configurada en 58mm o con otra fuente, son 42 o hasta 32, y todo lo que
 * pase de ahí se IMPRIME CORTADO DE LOS LADOS.
 *
 * Se puede ajustar sin tocar código desde la consola del navegador:
 *   localStorage.setItem("ancho_ticket", "42")
 */
const ANCHO_POR_DEFECTO = 42;

export function anchoTicket(): number {
  try {
    const guardado = Number(localStorage.getItem("ancho_ticket"));
    if (guardado >= 24 && guardado <= 64) return Math.floor(guardado);
  } catch {
    // sin localStorage (servidor): usar el default
  }
  return ANCHO_POR_DEFECTO;
}

/** Corta un texto para que nunca se salga del ancho del papel */
function recortar(text: string, width = anchoTicket()): string {
  const t = String(text ?? "");
  return t.length <= width ? t : t.slice(0, width);
}

function line(text: string): number[] {
  return [...textToBytes(recortar(text)), LF];
}

/**
 * Texto largo repartido en varios renglones sin cortar palabras a la mitad.
 * Se usa para nombres de producto y párrafos del pagaré.
 */
function wrappedLines(text: string, width = anchoTicket(), sangria = ""): number[] {
  const b: number[] = [];
  const palabras = String(text ?? "").split(/\s+/).filter(Boolean);
  if (palabras.length === 0) return line("");

  let actual = "";
  for (const palabra of palabras) {
    const cabe = actual ? `${actual} ${palabra}` : palabra;
    if (cabe.length <= width) {
      actual = cabe;
      continue;
    }
    if (actual) b.push(...line(actual));
    // Una sola palabra más larga que el papel: partirla
    let resto = palabra;
    while (resto.length > width) {
      b.push(...line(resto.slice(0, width)));
      resto = resto.slice(width);
    }
    actual = sangria + resto;
  }
  if (actual) b.push(...line(actual));
  return b;
}

function separatorLine(char = "-", width = anchoTicket()): number[] {
  return line(char.repeat(width));
}

function twoColumns(left: string, right: string, width = anchoTicket()): number[] {
  const der = String(right ?? "");
  const space = width - left.length - der.length;
  if (space < 1) {
    const maxIzq = Math.max(0, width - der.length - 1);
    return line(left.slice(0, maxIzq) + " " + der);
  }
  return line(left + " ".repeat(space) + der);
}

function padCenter(text: string, width = anchoTicket()): string {
  const t = recortar(text, width);
  const pad = Math.max(0, Math.floor((width - t.length) / 2));
  return " ".repeat(pad) + t;
}

// ============ QR Code ESC/POS ============
function qrCode(data: string, size = 6): number[] {
  const bytes: number[] = [];
  const dataBytes = textToBytes(data);
  const len = dataBytes.length + 3;
  const pL = len % 256;
  const pH = Math.floor(len / 256);

  // Model: QR Model 2
  bytes.push(GS, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00);
  // Size (1-16)
  bytes.push(GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, size);
  // Error correction: M (15%)
  bytes.push(GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, 0x31);
  // Store data
  bytes.push(GS, 0x28, 0x6b, pL, pH, 0x31, 0x50, 0x30, ...dataBytes);
  // Print stored QR
  bytes.push(GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30);

  return bytes;
}

// ============ WebUSB Printer Class ============

type PrinterStatus = "disconnected" | "connecting" | "ready" | "printing" | "error";

class ThermalPrinter {
  private device: USBDevice | null = null;
  private endpointOut: number = 0;
  status: PrinterStatus = "disconnected";
  error: string = "";

  get isConnected(): boolean {
    return this.status === "ready" || this.status === "printing";
  }

  get isSupported(): boolean {
    return typeof navigator !== "undefined" && "usb" in navigator;
  }

  async connect(): Promise<boolean> {
    if (!this.isSupported) {
      this.error = "WebUSB no soportado en este navegador";
      this.status = "error";
      return false;
    }

    try {
      this.status = "connecting";

      // Try to reconnect to previously paired device
      const devices = await navigator.usb.getDevices();
      let device = devices.find((d: any) => d.vendorId === EPSON_VENDOR_ID);

      if (!device) {
        // Request new device
        device = await navigator.usb.requestDevice({
          filters: [{ vendorId: EPSON_VENDOR_ID }],
        });
      }

      await device.open();

      // Seleccionar configuración si no hay una activa
      if (!device.configuration) {
        await device.selectConfiguration(1);
      }

      // Find the right interface and endpoint
      let iface = null;
      let endpoint = null;

      for (const intf of device.configuration?.interfaces || []) {
        const alt = intf.alternate || intf.alternates?.[0];
        if (!alt) continue;
        const ep = (alt.endpoints || []).find((e: any) => e.direction === "out");
        if (ep) {
          iface = intf;
          endpoint = ep;
          break;
        }
      }

      if (!iface || !endpoint) {
        throw new Error("No se encontró interfaz de impresión. Verifica que la Epson esté conectada por USB.");
      }

      try {
        await device.claimInterface(iface.interfaceNumber);
      } catch (claimErr: any) {
        // En Windows, a veces necesita liberar la interfaz primero
        console.warn("claimInterface falló, reintentando...", claimErr.message);
        try {
          await device.releaseInterface(iface.interfaceNumber);
          await device.claimInterface(iface.interfaceNumber);
        } catch {
          throw new Error(
            "No se pudo tomar la impresora. En Windows, ve a Administrador de dispositivos > " +
            "busca la Epson > click derecho > Desinstalar dispositivo. Luego reconecta el USB."
          );
        }
      }

      this.device = device;
      this.endpointOut = endpoint.endpointNumber;
      this.status = "ready";
      this.error = "";

      console.log("Impresora conectada:", device.productName);
      return true;
    } catch (err: any) {
      if (err.name === "NotFoundError") {
        // User cancelled device picker
        this.status = "disconnected";
        return false;
      }
      this.error = err.message || "Error al conectar";
      this.status = "error";
      console.error("Error conectando impresora:", err);
      return false;
    }
  }

  async disconnect(): Promise<void> {
    if (this.device) {
      try {
        await this.device.close();
      } catch {
        // ignore
      }
      this.device = null;
    }
    this.status = "disconnected";
  }

  async sendBytes(data: number[]): Promise<boolean> {
    if (!this.device || this.status === "disconnected") {
      this.error = "Impresora no conectada";
      return false;
    }

    try {
      this.status = "printing";
      const chunk = 4096;
      for (let i = 0; i < data.length; i += chunk) {
        const slice = new Uint8Array(data.slice(i, i + chunk));
        await this.device.transferOut(this.endpointOut, slice);
      }
      this.status = "ready";
      return true;
    } catch (err: any) {
      this.error = err.message || "Error al imprimir";
      this.status = "error";
      console.error("Error imprimiendo:", err);
      return false;
    }
  }

  async openDrawer(): Promise<boolean> {
    return this.sendBytes(CMD.OPEN_DRAWER);
  }
}

// ============ Singleton instance ============
let printerInstance: ThermalPrinter | null = null;

export function getPrinter(): ThermalPrinter {
  if (!printerInstance) {
    printerInstance = new ThermalPrinter();
  }
  return printerInstance;
}

// ============ Ticket builders ============

export type TicketItem = {
  product: string;
  kilos?: number | null;
  price?: number | null;
  quantity?: number | null;
  sale_type?: string | null;
  is_fixed_price_piece?: boolean | null;
  prepared_kilos?: number | null;
  total?: number;
  /** Precio unitario YA con descuento (solo si a este renglón le tocó descuento) */
  discountedPrice?: number | null;
};

export type TicketData = {
  folio: string;
  customerName?: string | null;
  attendant?: string | null;
  cashier?: string | null;
  items: TicketItem[];
  subtotal: number;
  discount?: number;
  total: number;
  paymentMethod?: string | null;
  change?: number;
  cashReceived?: number;
  qrData?: string;
  notes?: string | null;
  // Pedidos con entrega: dirección y notas para el repartidor, impresas al pie
  deliveryAddress?: string | null;
  driverNotes?: string | null;
  type?: "venta" | "pedido" | "cobro";
  // Crédito / Pagaré
  dueDate?: string | null;
  creditDays?: number | null;
  // Puntos del cliente (solo si el ticket va a su nombre): los que tiene y los de esta compra
  puntos?: number | null;
  puntosCompra?: number | null;
};

/** Renglones de puntos para el pie del ticket; vacío si el ticket no va a nombre de un cliente. */
function renglonesPuntos(ticket: TicketData): string[] {
  if (ticket.puntos === null || ticket.puntos === undefined) return [];
  const r = [`TUS PUNTOS: ${Math.floor(Number(ticket.puntos) || 0).toLocaleString("es-MX")}`];
  if (ticket.puntosCompra && ticket.puntosCompra > 0) r.push(`Con esta compra juntas ${ticket.puntosCompra} mas`);
  r.push("Cada punto vale $1 en tu compra");
  return r;
}

function money(n: number): string {
  return String(Math.ceil(n));
}

function escTxt(t: string): string {
  return t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function itemTotal(item: TicketItem): number {
  if (item.total !== undefined) return item.total;
  // Una sola fuente de verdad para el importe: el ticket impreso y la caja
  // tienen que decir exactamente lo mismo.
  return itemSubtotal(item);
}

export function buildTicketBytes(ticket: TicketData): number[] {
  const b: number[] = [];
  const now = new Date();
  const dateStr = now.toLocaleDateString("es-MX", { day: "2-digit", month: "2-digit", year: "numeric" });
  const timeStr = now.toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" });

  // Initialize
  b.push(...CMD.INIT);

  // Header
  b.push(...CMD.ALIGN_CENTER);
  b.push(...CMD.DOUBLE_SIZE);
  b.push(...line("SERGIO'S"));
  b.push(...CMD.NORMAL_SIZE);
  b.push(...CMD.BOLD_ON);
  b.push(...line("CARNICERIA"));
  b.push(...CMD.BOLD_OFF);
  b.push(...line("H. Colegio Militar 122"));
  b.push(...line("Ezequiel Montes, Qro."));
  b.push(...line("Tel: 441 115 3314 / 441 118 5767"));
  b.push(...line(""));

  // Folio + fecha
  b.push(...CMD.ALIGN_LEFT);
  b.push(...separatorLine("="));
  b.push(...CMD.BOLD_ON);
  b.push(...twoColumns("TICKET:", ticket.folio));
  b.push(...CMD.BOLD_OFF);
  b.push(...twoColumns("Fecha:", `${dateStr} ${timeStr}`));

  if (ticket.customerName && ticket.customerName !== "PUBLICO GENERAL") {
    b.push(...twoColumns("Cliente:", ticket.customerName));
  }
  if (ticket.attendant) {
    b.push(...twoColumns("Atendio:", ticket.attendant));
  }
  if (ticket.cashier) {
    b.push(...twoColumns("Cajera:", ticket.cashier));
  }

  b.push(...separatorLine("="));
  b.push(...line(""));

  // Items header
  b.push(...CMD.BOLD_ON);
  b.push(...twoColumns("PRODUCTO", "IMPORTE"));
  b.push(...CMD.BOLD_OFF);
  b.push(...separatorLine("-"));

  // Items
  for (const item of ticket.items) {
    const total = itemTotal(item);
    b.push(...wrappedLines(item.product));

    if (item.sale_type === "pieza" && item.is_fixed_price_piece) {
      const qty = Number(item.quantity) || 0;
      const price = Number(item.price) || 0;
      b.push(...twoColumns(`  ${qty} pza x $${money(price)}`, `$${money(total)}`));
    } else {
      const kg = Number(item.prepared_kilos ?? item.kilos ?? 0);
      const price = Number(item.price) || 0;
      b.push(...twoColumns(`  ${kg.toFixed(3)}kg x $${money(price)}`, `$${money(total)}`));
    }
  }

  b.push(...separatorLine("-"));

  // Totals
  if (ticket.discount && ticket.discount > 0) {
    b.push(...twoColumns("SUBTOTAL:", `$${money(ticket.subtotal)}`));
    b.push(...twoColumns("DESCUENTO:", `-$${money(ticket.discount)}`));
  }

  b.push(...CMD.BOLD_ON);
  b.push(...CMD.TALL_SIZE);
  b.push(...twoColumns("TOTAL:", `$${money(ticket.total)}`));
  b.push(...CMD.NORMAL_SIZE);
  b.push(...CMD.BOLD_OFF);

  if (ticket.paymentMethod) {
    const methods: Record<string, string> = {
      efectivo: "Efectivo",
      tarjeta: "Tarjeta",
      transferencia: "Transferencia",
      credito: "Credito",
      saldo: "Saldo a favor",
    };
    b.push(...twoColumns("Pago:", methods[ticket.paymentMethod] || ticket.paymentMethod));
  }

  if (ticket.cashReceived && ticket.cashReceived > 0) {
    b.push(...twoColumns("Pagado con:", `$${money(ticket.cashReceived)}`));
    if (!(ticket.change && ticket.change > 0)) b.push(...twoColumns("Cambio:", "$0"));
  }
  if (ticket.change && ticket.change > 0) {
    b.push(...twoColumns("Cambio:", `$${money(ticket.change)}`));
  }

  b.push(...line(""));

  // QR Code
  if (ticket.qrData) {
    b.push(...CMD.ALIGN_CENTER);
    b.push(...qrCode(ticket.qrData, 5));
    b.push(...line(""));
    b.push(...CMD.ALIGN_LEFT);
  }

  // Puntos del cliente
  const pts = renglonesPuntos(ticket);
  if (pts.length > 0) {
    b.push(...separatorLine("-"));
    b.push(...CMD.ALIGN_CENTER);
    b.push(...CMD.BOLD_ON);
    b.push(...line(pts[0]));
    b.push(...CMD.BOLD_OFF);
    for (const t of pts.slice(1)) b.push(...line(t));
    b.push(...CMD.ALIGN_LEFT);
  }

  // Footer
  b.push(...separatorLine("-"));
  b.push(...CMD.ALIGN_CENTER);
  b.push(...line("sergioscarniceria.com"));
  b.push(...line("Gracias por su compra!"));
  b.push(...CMD.ALIGN_LEFT);

  if (ticket.notes) {
    b.push(...line(""));
    b.push(...line(`Nota: ${ticket.notes}`));
  }

  // Datos para el repartidor: van en el papel para que no dependa de ver el iPad
  const soloTexto = (t?: string | null) => String(t || "").replace(/[^\x20-\x7E\u00A1-\u00FF]/g, " ").replace(/\s+/g, " ").trim();
  const entregaTxt = soloTexto(ticket.deliveryAddress);
  const repartidorTxt = soloTexto(ticket.driverNotes);
  if (entregaTxt || repartidorTxt) {
    b.push(...line(""));
    b.push(...separatorLine("="));
    b.push(...CMD.BOLD_ON);
    b.push(...line("PARA EL REPARTIDOR"));
    if (entregaTxt) b.push(...wrappedLines(`ENTREGAR EN: ${entregaTxt}`));
    if (repartidorTxt) b.push(...wrappedLines(`NOTAS: ${repartidorTxt}`));
    b.push(...CMD.BOLD_OFF);
    b.push(...separatorLine("="));
  }

  // Feed + Cut
  b.push(...CMD.FEED_LINES(4));
  b.push(...CMD.CUT_PAPER);

  return b;
}

// ============ Corte de caja ticket ============

export type CashCutData = {
  type: "parcial" | "cierre";
  cashier?: string;
  date: string;
  time: string;
  totalSales: number;
  totalCash: number;
  totalCard: number;
  totalTransfer: number;
  totalCxC: number;
  totalExpenses: number;
  expectedCash: number;
  countedCash?: number;
  difference?: number;
  ticketCount: number;
  // Nuevos campos para desglose
  creditoNuevo?: number;      // Monto enviado a CxC (crédito nuevo del día)
  cobrosCxC?: number;          // Monto cobrado de CxC existente (abonos)
  cancelaciones?: number;      // Número de tickets cancelados
  montoCancelado?: number;     // Monto total cancelado
  expensesList?: { concept: string; amount: number }[];  // Desglose de gastos
  fondoInicial?: number;       // Fondo inicial de caja
  // Retiros de efectivo del día (con clave de administrador): hora, monto y nota
  retiros?: { hora: string; monto: number; nota?: string }[];
  totalRetiros?: number;
};

export function buildCashCutBytes(data: CashCutData): number[] {
  const b: number[] = [];

  b.push(...CMD.INIT);

  // Header
  b.push(...CMD.ALIGN_CENTER);
  b.push(...CMD.DOUBLE_SIZE);
  b.push(...line("SERGIO'S"));
  b.push(...CMD.NORMAL_SIZE);
  b.push(...CMD.BOLD_ON);
  b.push(...line(data.type === "cierre" ? "CORTE DE CAJA" : "CORTE PARCIAL"));
  b.push(...CMD.BOLD_OFF);
  b.push(...line(""));

  b.push(...CMD.ALIGN_LEFT);
  b.push(...separatorLine("="));
  b.push(...twoColumns("Fecha:", data.date));
  b.push(...twoColumns("Hora:", data.time));
  if (data.cashier) {
    b.push(...twoColumns("Cajera:", data.cashier));
  }
  b.push(...separatorLine("="));

  // Fondo inicial
  if (data.fondoInicial != null) {
    b.push(...twoColumns("Fondo inicial:", `$${money(data.fondoInicial)}`));
    b.push(...separatorLine("-"));
  }

  // Ventas
  b.push(...CMD.BOLD_ON);
  b.push(...line("RESUMEN DE VENTAS"));
  b.push(...CMD.BOLD_OFF);
  b.push(...separatorLine("-"));
  b.push(...twoColumns("Tickets:", String(data.ticketCount)));
  b.push(...twoColumns("Total ventas:", `$${money(data.totalSales)}`));
  b.push(...line(""));

  // Desglose por método
  b.push(...CMD.BOLD_ON);
  b.push(...line("DESGLOSE POR METODO"));
  b.push(...CMD.BOLD_OFF);
  b.push(...separatorLine("-"));
  b.push(...twoColumns("Efectivo:", `$${money(data.totalCash)}`));
  b.push(...twoColumns("Tarjeta:", `$${money(data.totalCard)}`));
  b.push(...twoColumns("Transferencia:", `$${money(data.totalTransfer)}`));
  b.push(...line(""));

  // Crédito
  b.push(...CMD.BOLD_ON);
  b.push(...line("CREDITO (CxC)"));
  b.push(...CMD.BOLD_OFF);
  b.push(...separatorLine("-"));
  if (data.creditoNuevo != null) {
    b.push(...twoColumns("Credito nuevo:", `$${money(data.creditoNuevo)}`));
  }
  if (data.cobrosCxC != null) {
    b.push(...twoColumns("Cobros CxC:", `$${money(data.cobrosCxC)}`));
  }
  if (data.creditoNuevo == null && data.cobrosCxC == null) {
    b.push(...twoColumns("Total CxC:", `$${money(data.totalCxC)}`));
  }
  b.push(...line(""));

  // Cancelaciones
  if (data.cancelaciones && data.cancelaciones > 0) {
    b.push(...CMD.BOLD_ON);
    b.push(...line("CANCELACIONES"));
    b.push(...CMD.BOLD_OFF);
    b.push(...separatorLine("-"));
    b.push(...twoColumns("Tickets cancelados:", String(data.cancelaciones)));
    b.push(...twoColumns("Monto cancelado:", `$${money(data.montoCancelado ?? 0)}`));
    b.push(...line(""));
  }

  // Gastos
  b.push(...CMD.BOLD_ON);
  b.push(...line("GASTOS / SALIDAS"));
  b.push(...CMD.BOLD_OFF);
  b.push(...separatorLine("-"));
  if (data.expensesList && data.expensesList.length > 0) {
    for (const exp of data.expensesList) {
      b.push(...twoColumns(exp.concept, `-$${money(exp.amount)}`));
    }
    b.push(...separatorLine("-"));
  }
  b.push(...CMD.BOLD_ON);
  b.push(...twoColumns("Total gastos:", `-$${money(data.totalExpenses)}`));
  b.push(...CMD.BOLD_OFF);
  b.push(...line(""));

  // Retiros de efectivo
  if (data.retiros && data.retiros.length > 0) {
    b.push(...CMD.BOLD_ON);
    b.push(...line("RETIROS DE EFECTIVO"));
    b.push(...CMD.BOLD_OFF);
    b.push(...separatorLine("-"));
    for (const r of data.retiros) {
      b.push(...twoColumns(`${r.hora}${r.nota ? " " + r.nota.slice(0, 14) : ""}`, `-$${money(r.monto)}`));
    }
    b.push(...separatorLine("-"));
    b.push(...CMD.BOLD_ON);
    b.push(...twoColumns("Total retirado:", `-$${money(data.totalRetiros ?? data.retiros.reduce((a, r) => a + r.monto, 0))}`));
    b.push(...CMD.BOLD_OFF);
    b.push(...line(""));
  }

  // Caja
  b.push(...CMD.BOLD_ON);
  b.push(...line("CAJA"));
  b.push(...CMD.BOLD_OFF);
  b.push(...separatorLine("-"));
  b.push(...twoColumns("Efectivo esperado:", `$${money(data.expectedCash)}`));

  if (data.countedCash !== undefined) {
    b.push(...twoColumns("Efectivo contado:", `$${money(data.countedCash)}`));
    const diff = data.difference ?? (data.countedCash - data.expectedCash);
    const sign = diff >= 0 ? "+" : "";
    b.push(...CMD.BOLD_ON);
    b.push(...twoColumns("Diferencia:", `${sign}$${money(diff)}`));
    b.push(...CMD.BOLD_OFF);
  }

  b.push(...line(""));
  b.push(...separatorLine("="));
  b.push(...CMD.ALIGN_CENTER);
  b.push(...line(data.type === "cierre" ? "CAJA CERRADA" : "CORTE PARCIAL"));
  b.push(...CMD.ALIGN_LEFT);

  b.push(...CMD.FEED_LINES(4));
  b.push(...CMD.CUT_PAPER);

  return b;
}

// ============ Print helpers (high-level) ============

export async function printTicket(ticket: TicketData): Promise<boolean> {
  const printer = getPrinter();

  if (!printer.isConnected) {
    const connected = await printer.connect();
    if (!connected) return false;
  }

  const bytes = buildTicketBytes(ticket);
  return printer.sendBytes(bytes);
}

export async function printCashCut(data: CashCutData): Promise<boolean> {
  const printer = getPrinter();

  if (!printer.isConnected) {
    const connected = await printer.connect();
    if (!connected) return false;
  }

  const bytes = buildCashCutBytes(data);
  return printer.sendBytes(bytes);
}

export async function openCashDrawer(): Promise<boolean> {
  const printer = getPrinter();

  if (!printer.isConnected) {
    const connected = await printer.connect();
    if (!connected) return false;
  }

  return printer.openDrawer();
}

// ============ Fallback: browser print ============

/**
 * Genera el QR EN LA MÁQUINA, sin pedirle nada a internet.
 *
 * Antes se usaba api.qrserver.com. Si ese servicio tardaba o el internet
 * de la carnicería fallaba, el ticket salía SIN QR y la cajera no podía
 * escanearlo. Por eso el problema aparecía "a veces": dependía de la red.
 * Devuelve un data URL que ya viene incrustado en el HTML.
 */
async function qrDataUrl(data: string): Promise<string> {
  try {
    return await QRCode.toDataURL(data, {
      width: 240,
      margin: 1,
      errorCorrectionLevel: "M",
      color: { dark: "#000000", light: "#FFFFFF" },
    });
  } catch {
    return "";
  }
}

export async function browserPrintTicket(ticket: TicketData): Promise<void> {
  const now = new Date();
  const dateStr = now.toLocaleDateString("es-MX");
  const timeStr = now.toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" });

  let itemsHtml = "";
  for (const item of ticket.items) {
    const total = itemTotal(item);
    let detail = "";
    if (item.sale_type === "pieza" && item.is_fixed_price_piece) {
      detail = `${item.quantity} pza x $${money(Number(item.price) || 0)}`;
    } else {
      const kg = Number(item.prepared_kilos ?? item.kilos ?? 0);
      detail = `${kg.toFixed(3)}kg x $${money(Number(item.price) || 0)}`;
    }
    itemsHtml += `<tr><td>${item.product}<br><small>${detail}</small></td><td style="text-align:right">$${money(total)}</td></tr>`;
  }

  const qrSrc = ticket.qrData ? await qrDataUrl(ticket.qrData) : "";
  const qrHtml = qrSrc
    ? `<div style="text-align:center;margin:8px 0"><img src="${qrSrc}" style="width:120px;height:120px"/></div>`
    : "";

  const discountHtml = ticket.discount && ticket.discount > 0
    ? `<tr><td>Subtotal</td><td style="text-align:right">$${money(ticket.subtotal)}</td></tr>
       <tr><td>Descuento</td><td style="text-align:right">-$${money(ticket.discount)}</td></tr>`
    : "";

  const html = `<!DOCTYPE html><html><head><title>${ticket.folio}</title>
<style>
  @page{size:80mm auto;margin:0}
  *{margin:0;padding:0;box-sizing:border-box}
  body{font-family:'Courier New',Consolas,monospace;font-size:13px;font-weight:700;width:80mm;padding:4mm;color:#000;-webkit-print-color-adjust:exact}
  h1{font-size:22px;text-align:center;margin-bottom:2px;font-weight:900;letter-spacing:1px}
  h2{font-size:14px;text-align:center;margin-bottom:8px;font-weight:700}
  .logo{text-align:center;margin-bottom:6px}
  .logo img{width:50mm;height:auto}
  .sep{border-top:2px dashed #000;margin:6px 0}
  table{width:100%;border-collapse:collapse}
  td{padding:3px 0;vertical-align:top;font-weight:700}
  .total{font-size:20px;font-weight:900}
  .footer{text-align:center;font-size:11px;margin-top:8px;font-weight:600}
  small{color:#333;font-weight:600}
</style></head><body>
  <div class="logo"><img src="/logo.png" alt="Sergio's Carniceria" onerror="this.style.display='none'"/></div>
  <h1>SERGIO'S</h1>
  <h2>CARNICERIA</h2>
  <div style="text-align:center;font-size:10px;font-weight:600;line-height:1.4;margin-bottom:4px">
    H. Colegio Militar No. 122, Ezequiel Montes, Qro.<br>
    Tel: 441 115 3314 / 441 118 5767
  </div>
  <div class="sep"></div>
  <table>
    <tr><td><strong>${ticket.folio}</strong></td><td style="text-align:right">${dateStr} ${timeStr}</td></tr>
    ${ticket.customerName && ticket.customerName !== "PUBLICO GENERAL" ? `<tr><td colspan="2">Cliente: ${ticket.customerName}</td></tr>` : ""}
    ${ticket.attendant ? `<tr><td colspan="2">Atendio: ${ticket.attendant}</td></tr>` : ""}
    ${ticket.cashier ? `<tr><td colspan="2">Cajera: ${ticket.cashier}</td></tr>` : ""}
  </table>
  <div class="sep"></div>
  <table>${itemsHtml}</table>
  <div class="sep"></div>
  <table>
    ${discountHtml}
    <tr class="total"><td>TOTAL</td><td style="text-align:right">$${money(ticket.total)}</td></tr>
    ${ticket.paymentMethod ? `<tr><td>Pago</td><td style="text-align:right">${ticket.paymentMethod}</td></tr>` : ""}
    ${ticket.cashReceived && ticket.cashReceived > 0 ? `<tr><td>Pagado con</td><td style="text-align:right">$${money(ticket.cashReceived)}</td></tr>` : ""}
    ${ticket.change && ticket.change > 0 ? `<tr><td>Cambio</td><td style="text-align:right">$${money(ticket.change)}</td></tr>` : ""}
  </table>
  ${qrHtml}
  ${renglonesPuntos(ticket).length > 0 ? `<div class="sep"></div><div style="text-align:center">${renglonesPuntos(ticket).map((t, i) => `<div style="${i === 0 ? "font-weight:bold;font-size:14px" : "font-size:11px"}">${escTxt(t)}</div>`).join("")}</div>` : ""}
  <div class="sep"></div>
  <div class="footer">
    <div>sergioscarniceria.com</div>
    <div>Gracias por su compra!</div>
  </div>
  ${ticket.notes ? `<p style="margin-top:6px;font-size:10px">Nota: ${ticket.notes}</p>` : ""}
  ${ticket.deliveryAddress || ticket.driverNotes ? `<div style="margin-top:8px;border:2px solid #000;padding:6px;font-size:13px;font-weight:bold;text-align:left"><div style="text-align:center">PARA EL REPARTIDOR</div>${ticket.deliveryAddress ? `<div>ENTREGAR EN: ${escTxt(ticket.deliveryAddress)}</div>` : ""}${ticket.driverNotes ? `<div>NOTAS: ${escTxt(ticket.driverNotes)}</div>` : ""}</div>` : ""}
</body></html>`;

  const win = window.open("", "_blank", "width=350,height=600");

  if (!win) {
    // El navegador bloqueó la ventana. Antes esto fallaba en silencio y el
    // ticket simplemente no salía, sin que nadie se enterara.
    alert(
      "El navegador bloqueó la ventana de impresión.\n\n" +
      "Permite las ventanas emergentes para sergioscarniceria.com " +
      "(el icono de la barra de direcciones) y vuelve a intentar."
    );
    return;
  }

  win.document.write(html);
  win.document.close();
  win.addEventListener("afterprint", () => win.close());

  // Imprimir UNA sola vez, ya que cargaron las imágenes.
  // Antes había un setTimeout de 3s que disparaba win.print() SIEMPRE,
  // aunque las imágenes aún no estuvieran listas: de ahí salían los
  // tickets sin QR.
  let yaImprimio = false;
  const imprimirUnaVez = () => {
    if (yaImprimio) return;
    yaImprimio = true;
    win.print();
  };

  const images = Array.from(win.document.querySelectorAll("img"));
  if (images.length === 0) {
    setTimeout(imprimirUnaVez, 300);
    return;
  }

  let pendientes = images.length;
  const unaMenos = () => {
    pendientes--;
    if (pendientes <= 0) setTimeout(imprimirUnaVez, 150);
  };

  images.forEach((img: HTMLImageElement) => {
    if (img.complete) unaMenos();
    else {
      img.onload = unaMenos;
      img.onerror = unaMenos;
    }
  });

  // Red de seguridad por si una imagen nunca resuelve. Como el QR ahora
  // es un data URL local, esto casi nunca debería dispararse.
  setTimeout(imprimirUnaVez, 5000);
}

// ============ Smart print: ESC/POS si hay impresora, si no browser ============

export async function smartPrintTicket(ticket: TicketData): Promise<void> {
  const printer = getPrinter();

  // Si ya está conectada la impresora térmica, usar ESC/POS
  if (printer.isConnected) {
    const success = await printTicket(ticket);
    if (success) return;
    // Si falla, caer al browser print
  }

  // Si no hay impresora conectada o falló, usar browser print
  browserPrintTicket(ticket);
}

// ============ Ticket de Crédito con Pagaré integrado ============

/**
 * Construye bytes ESC/POS para un ticket de crédito.
 * Incluye el ticket normal + sección de pagaré con líneas de firma.
 * Se imprime 2 veces: una para el negocio, una para el cliente.
 */
function buildCreditTicketWithPagare(ticket: TicketData, copy: "NEGOCIO" | "CLIENTE"): number[] {
  const b: number[] = [];
  const now = new Date();
  const dateStr = now.toLocaleDateString("es-MX", { day: "2-digit", month: "2-digit", year: "numeric" });
  const timeStr = now.toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" });

  // Initialize
  b.push(...CMD.INIT);

  // ── Encabezado ──
  b.push(...CMD.ALIGN_CENTER);
  b.push(...CMD.DOUBLE_SIZE);
  b.push(...line("SERGIO'S"));
  b.push(...CMD.NORMAL_SIZE);
  b.push(...CMD.BOLD_ON);
  b.push(...line("CARNICERIA"));
  b.push(...CMD.BOLD_OFF);
  b.push(...line("H. Colegio Militar 122"));
  b.push(...line("Ezequiel Montes, Qro."));
  b.push(...line("Tel: 441 115 3314 / 441 118 5767"));
  b.push(...line(""));

  // Copia
  b.push(...CMD.BOLD_ON);
  b.push(...line(`--- CREDITO (${copy}) ---`));
  b.push(...CMD.BOLD_OFF);

  // Folio + fecha
  b.push(...CMD.ALIGN_LEFT);
  b.push(...separatorLine("="));
  b.push(...CMD.BOLD_ON);
  b.push(...twoColumns("TICKET:", ticket.folio));
  b.push(...CMD.BOLD_OFF);
  b.push(...twoColumns("Fecha:", `${dateStr} ${timeStr}`));

  if (ticket.customerName) {
    b.push(...twoColumns("Cliente:", ticket.customerName));
  }
  if (ticket.attendant) {
    b.push(...twoColumns("Atendio:", ticket.attendant));
  }
  if (ticket.cashier) {
    b.push(...twoColumns("Cajera:", ticket.cashier));
  }

  b.push(...separatorLine("="));
  b.push(...line(""));

  // ── Productos ──
  b.push(...CMD.BOLD_ON);
  b.push(...twoColumns("PRODUCTO", "IMPORTE"));
  b.push(...CMD.BOLD_OFF);
  b.push(...separatorLine("-"));

  for (const item of ticket.items) {
    const total = itemTotal(item);
    b.push(...wrappedLines(item.product));
    if (item.sale_type === "pieza" && item.is_fixed_price_piece) {
      const qty = Number(item.quantity) || 0;
      const price = Number(item.price) || 0;
      b.push(...twoColumns(`  ${qty} pza x $${money(price)}`, `$${money(total)}`));
      if (item.discountedPrice != null) {
        b.push(...line(`  Con descuento: $${item.discountedPrice.toFixed(2)}/pza`));
      }
    } else {
      const kg = Number(item.prepared_kilos ?? item.kilos ?? 0);
      const price = Number(item.price) || 0;
      b.push(...twoColumns(`  ${kg.toFixed(3)}kg x $${money(price)}`, `$${money(total)}`));
      if (item.discountedPrice != null) {
        b.push(...line(`  Con descuento: $${item.discountedPrice.toFixed(2)}/kg`));
      }
    }
  }

  b.push(...separatorLine("-"));

  // ── Subtotal / descuento (para que el cliente vea que sí se le aplicó) ──
  if (ticket.discount && ticket.discount > 0) {
    b.push(...twoColumns("Subtotal:", `$${money(ticket.subtotal)}`));
    b.push(...twoColumns("Descuento:", `-$${money(ticket.discount)}`));
  }

  // ── Total ──
  b.push(...CMD.BOLD_ON);
  b.push(...CMD.TALL_SIZE);
  b.push(...twoColumns("TOTAL:", `$${money(ticket.total)}`));
  b.push(...CMD.NORMAL_SIZE);
  b.push(...CMD.BOLD_OFF);
  b.push(...twoColumns("Metodo:", "CREDITO"));

  if (ticket.dueDate) {
    b.push(...twoColumns("Vence:", ticket.dueDate));
  }

  b.push(...line(""));

  // ── PAGARÉ ──
  b.push(...separatorLine("="));
  b.push(...CMD.ALIGN_CENTER);
  b.push(...CMD.BOLD_ON);
  b.push(...CMD.WIDE_SIZE);
  b.push(...line("PAGARE"));
  b.push(...CMD.NORMAL_SIZE);
  b.push(...CMD.BOLD_OFF);
  b.push(...separatorLine("="));
  b.push(...CMD.ALIGN_LEFT);
  b.push(...line(""));
  b.push(...wrappedLines("Debo y pagare incondicionalmente a la orden de:"));
  b.push(...line(""));
  b.push(...CMD.BOLD_ON);
  b.push(...line("SERGIO VEGA MARIN"));
  b.push(...CMD.BOLD_OFF);
  b.push(...line(""));
  b.push(...line(`La cantidad de:`));
  b.push(...CMD.BOLD_ON);
  b.push(...CMD.TALL_SIZE);
  b.push(...line(`$${money(ticket.total)} MXN`));
  b.push(...CMD.NORMAL_SIZE);
  b.push(...CMD.BOLD_OFF);
  b.push(...line(""));
  b.push(...wrappedLines("Por concepto de: Compra de productos carnicos a credito."));
  b.push(...line(""));
  b.push(...twoColumns("Fecha:", `${dateStr}`));
  if (ticket.dueDate) {
    b.push(...twoColumns("Fecha de pago:", ticket.dueDate));
  }
  b.push(...line(""));
  b.push(...separatorLine("-"));
  b.push(...line(""));
  b.push(...CMD.ALIGN_CENTER);
  b.push(...line(""));
  b.push(...line("_".repeat(Math.min(32, anchoTicket()))));
  b.push(...CMD.BOLD_ON);
  b.push(...line("Firma del deudor"));
  b.push(...CMD.BOLD_OFF);
  b.push(...line(""));
  b.push(...line(`Nombre: ${ticket.customerName || "___________________"}`));
  b.push(...line(""));
  b.push(...CMD.ALIGN_LEFT);
  b.push(...separatorLine("="));

  // QR
  if (ticket.qrData) {
    b.push(...CMD.ALIGN_CENTER);
    b.push(...qrCode(ticket.qrData, 4));
    b.push(...line(""));
    b.push(...CMD.ALIGN_LEFT);
  }

  // Footer
  b.push(...CMD.ALIGN_CENTER);
  b.push(...line("sergioscarniceria.com"));
  b.push(...line(`Copia: ${copy}`));
  b.push(...CMD.ALIGN_LEFT);

  // Feed + Cut
  b.push(...CMD.FEED_LINES(4));
  b.push(...CMD.CUT_PAPER);

  return b;
}

/**
 * Imprime 2 tickets de crédito con pagaré: uno para el negocio y otro para el cliente.
 * ESC/POS version.
 */
async function printCreditTicketESCPOS(ticket: TicketData): Promise<boolean> {
  const printer = getPrinter();
  if (!printer.isConnected) {
    const connected = await printer.connect();
    if (!connected) return false;
  }

  // Copia 1: NEGOCIO
  const bytes1 = buildCreditTicketWithPagare(ticket, "NEGOCIO");
  const ok1 = await printer.sendBytes(bytes1);
  if (!ok1) return false;

  // Pequeña pausa entre copias
  await new Promise((r) => setTimeout(r, 500));

  // Copia 2: CLIENTE
  const bytes2 = buildCreditTicketWithPagare(ticket, "CLIENTE");
  return printer.sendBytes(bytes2);
}

/**
 * Fallback browser: imprime ticket de crédito con pagaré integrado (2 copias en una página).
 */
async function browserPrintCreditTicket(ticket: TicketData): Promise<void> {
  const now = new Date();
  const dateStr = now.toLocaleDateString("es-MX");
  const timeStr = now.toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" });

  let itemsHtml = "";
  for (const item of ticket.items) {
    const total = itemTotal(item);
    let detail = "";
    if (item.sale_type === "pieza" && item.is_fixed_price_piece) {
      detail = `${item.quantity} pza x $${money(Number(item.price) || 0)}`;
    } else {
      const kg = Number(item.prepared_kilos ?? item.kilos ?? 0);
      detail = `${kg.toFixed(3)}kg x $${money(Number(item.price) || 0)}`;
    }
    const descLinea = item.discountedPrice != null
      ? `<br><small><b>Con descuento: $${item.discountedPrice.toFixed(2)}/${item.sale_type === "pieza" && item.is_fixed_price_piece ? "pza" : "kg"}</b></small>`
      : "";
    itemsHtml += `<tr><td>${item.product}<br><small>${detail}</small>${descLinea}</td><td style="text-align:right;white-space:nowrap;padding-left:4px">$${money(total)}</td></tr>`;
  }

  const qrSrcCredito = ticket.qrData ? await qrDataUrl(ticket.qrData) : "";
  const qrHtml = qrSrcCredito
    ? `<div style="text-align:center;margin:6px 0"><img src="${qrSrcCredito}" style="width:100px;height:100px"/></div>`
    : "";

  function copyBlock(label: string) {
    return `
      <div class="copy">
        <div class="logo"><img src="/logo.png" alt="Sergio's" onerror="this.style.display='none'"/></div>
        <h1>SERGIO'S CARNICERIA</h1>
        <div style="text-align:center;font-size:9px;font-weight:600;line-height:1.4;margin-bottom:3px">
          H. Colegio Militar No. 122, Ezequiel Montes, Qro.<br>
          Tel: 441 115 3314 / 441 118 5767
        </div>
        <div class="credit-label">CREDITO (${label})</div>
        <div class="sep"></div>
        <table>
          <tr><td><strong>${ticket.folio}</strong></td><td style="text-align:right">${dateStr} ${timeStr}</td></tr>
          ${ticket.customerName ? `<tr><td colspan="2">Cliente: ${ticket.customerName}</td></tr>` : ""}
          ${ticket.attendant ? `<tr><td colspan="2">Atendio: ${ticket.attendant}</td></tr>` : ""}
        </table>
        <div class="sep"></div>
        <table>${itemsHtml}</table>
        <div class="sep"></div>
        <table>
          ${ticket.discount && ticket.discount > 0 ? `<tr><td>Subtotal</td><td style="text-align:right">$${money(ticket.subtotal)}</td></tr>
          <tr><td>Descuento</td><td style="text-align:right">-$${money(ticket.discount)}</td></tr>` : ""}
          <tr class="total"><td>TOTAL</td><td style="text-align:right">$${money(ticket.total)}</td></tr>
          <tr><td>Metodo</td><td style="text-align:right">CREDITO</td></tr>
          ${ticket.dueDate ? `<tr><td>Vence</td><td style="text-align:right">${ticket.dueDate}</td></tr>` : ""}
        </table>

        <div class="sep-double"></div>
        <div class="pagare-title">PAGARE</div>
        <div class="sep-double"></div>
        <p>Debo y pagaré incondicionalmente a la orden de:</p>
        <p class="acreedor">SERGIO VEGA MARIN</p>
        <p>La cantidad de:</p>
        <p class="monto">$${money(ticket.total)} MXN</p>
        <p>Por concepto de: Compra de productos cárnicos a crédito.</p>
        <p>Fecha: ${dateStr}</p>${ticket.dueDate ? `<p>Fecha de pago: ${ticket.dueDate}</p>` : ""}
        <div class="firma">
          <div class="firma-linea"></div>
          <strong>Firma del deudor</strong><br>
          Nombre: ${ticket.customerName || "___________________"}
        </div>
        ${qrHtml}
        <div class="sep"></div>
        <div class="footer">sergioscarniceria.com &bull; Copia: ${label}</div>
      </div>
    `;
  }

  const html = `<!DOCTYPE html><html><head><title>Credito ${ticket.folio}</title>
<style>
  @page{size:80mm auto;margin:0}
  *{margin:0;padding:0;box-sizing:border-box}
  /* La impresora térmica de 80mm solo imprime ~72mm: se dejan 6mm por lado
     para que los importes de la derecha no salgan cortados. */
  body{font-family:'Courier New',Consolas,monospace;font-size:12px;font-weight:700;width:80mm;padding:3mm 6mm;color:#000;-webkit-print-color-adjust:exact;overflow-wrap:anywhere}
  .copy{page-break-after:always;padding-bottom:4mm}
  .copy:last-child{page-break-after:auto}
  h1{font-size:16px;text-align:center;margin-bottom:4px;font-weight:900}
  .logo{text-align:center;margin-bottom:4px}
  .logo img{width:40mm;max-width:100%;height:auto}
  .credit-label{text-align:center;font-weight:900;font-size:14px;margin:4px 0;padding:4px;background:#f0f0f0;border-radius:4px}
  .sep{border-top:2px dashed #000;margin:5px 0}
  .sep-double{border-top:3px solid #000;margin:6px 0}
  table{width:100%;border-collapse:collapse}
  td{padding:3px 0;vertical-align:top;font-weight:700}
  .total{font-size:18px;font-weight:900}
  .pagare-title{text-align:center;font-size:18px;font-weight:900;letter-spacing:3px}
  .acreedor{font-weight:900;font-size:14px;margin:4px 0}
  .monto{font-size:18px;font-weight:900;margin:4px 0}
  .firma{text-align:center;margin:16px 0 8px}
  .firma-linea{width:70%;margin:0 auto 4px;border-bottom:2px solid #000;height:30px}
  .footer{text-align:center;font-size:10px;margin-top:6px;font-weight:600}
  p{margin:3px 0;font-weight:700}
  small{color:#333;font-weight:600}
</style></head><body>
  ${copyBlock("NEGOCIO")}
  ${copyBlock("CLIENTE")}
</body></html>`;

  const win = window.open("", "_blank", "width=350,height=800");

  if (!win) {
    alert(
      "El navegador bloqueó la ventana de impresión.\n\n" +
      "Permite las ventanas emergentes para sergioscarniceria.com " +
      "(el icono de la barra de direcciones) y vuelve a intentar."
    );
    return;
  }

  win.document.write(html);
  win.document.close();
  win.addEventListener("afterprint", () => win.close());

  let yaImprimio = false;
  const imprimirUnaVez = () => {
    if (yaImprimio) return;
    yaImprimio = true;
    win.print();
  };

  const images = Array.from(win.document.querySelectorAll("img"));
  if (images.length === 0) {
    setTimeout(imprimirUnaVez, 300);
    return;
  }

  let pendientes = images.length;
  const unaMenos = () => {
    pendientes--;
    if (pendientes <= 0) setTimeout(imprimirUnaVez, 150);
  };

  images.forEach((img: HTMLImageElement) => {
    if (img.complete) unaMenos();
    else {
      img.onload = unaMenos;
      img.onerror = unaMenos;
    }
  });

  setTimeout(imprimirUnaVez, 5000);
}

/**
 * Smart print para tickets de crédito con pagaré.
 * Imprime 2 copias (negocio + cliente), cada una con pagaré integrado.
 */
export async function smartPrintCreditTicket(ticket: TicketData): Promise<void> {
  const printer = getPrinter();

  if (printer.isConnected) {
    const success = await printCreditTicketESCPOS(ticket);
    if (success) return;
  }

  browserPrintCreditTicket(ticket);
}
