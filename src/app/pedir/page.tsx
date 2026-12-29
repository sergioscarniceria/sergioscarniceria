"use client";

/**
 * Tienda en línea nueva (/pedir).
 * - Se puede ver el catálogo y armar el pedido SIN iniciar sesión.
 * - Al confirmar se pide nombre + celular y un código por WhatsApp.
 * - Crea el pedido igual que /cliente (orders + order_items, source "cliente"),
 *   así Pedidos, Producción y Cobranza lo ven como siempre.
 * - "Mi cuenta": puntos, crédito, adeudo, notas, pagos e historial de TODOS los pedidos.
 * - Recetas con "agregar ingredientes a mi bolsa".
 * Es la única página para clientes: /tienda y /cliente redirigen aquí.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import QRCode from "qrcode";
import MapaUbicacion, { type Punto } from "@/components/MapaUbicacion";
import { getSupabaseClient } from "@/lib/supabase";
import { promoTriplePuntosActiva, PROMO_TRIPLE_PUNTOS, PROMO_TRIPLE_HASTA } from "@/lib/puntos";
import { RECIPES, type Recipe } from "@/lib/recetas";
import { Alfa_Slab_One, Archivo, Courier_Prime } from "next/font/google";
import RastreoPedido, { AvisoRastreo, esRastreable, pasoActual, esRecoger, type PedidoRastreo } from "@/components/RastreoPedido";

// Misma letra que la portada: rótulo para títulos, Archivo para texto y ticket para los números
const fSlab = Alfa_Slab_One({ weight: "400", subsets: ["latin"], variable: "--font-slab", display: "swap" });
const fArchivo = Archivo({ subsets: ["latin"], variable: "--font-archivo", display: "swap" });
const fTicket = Courier_Prime({ weight: ["400", "700"], subsets: ["latin"], variable: "--font-ticket", display: "swap" });
const SLAB = "var(--font-slab), Georgia, serif";
const TICKET = "var(--font-ticket), 'Courier New', monospace";
const TINTA = "#2A0E0A";
const MAIZ = "#F6C445";
const PAPEL = "#FFF8E7";
// Borde grueso y sombra dura, como los botones de la portada
const rotulo = (fondo: string, color: string): React.CSSProperties => ({ background: fondo, color, border: `3px solid ${TINTA}`, borderRadius: 4, boxShadow: `4px 4px 0 ${TINTA}` });
const SEL_RASTREO = "id, created_at, status, delivery_status, delivery_started_at, delivery_arrived_at, delivered_at, delivery_driver, delivery_address, butcher_name, payment_status";

type Product = {
  id: string;
  name: string;
  price: number;
  category?: string | null;
  fixed_piece_price?: number | null;
  image_url?: string | null;
  is_excluded_from_discount?: boolean | null;
  availability?: "siempre" | "sobre_pedido" | null;
  agotado_fecha?: string | null;
};

type CartLine = {
  name: string;
  qty: number; // kilos, o piezas si fixed
  fixed: boolean;
  prep?: string;
};

type OrderItemRow = {
  product: string;
  kilos: number | null;
  quantity: number | null;
  price: number | null;
  sale_type: string | null;
  is_fixed_price_piece: boolean | null;
};

type OrderRow = {
  id: string;
  created_at: string;
  status: string;
  delivery_status: string | null;
  delivery_date: string | null;
  notes?: string | null;
  order_items: OrderItemRow[];
};

// Lo comprado en un pedido (sin contar el envío) y el avance de lealtad
function montoPedido(o: { order_items?: OrderItemRow[] | null }) {
  return (o.order_items || []).reduce((a, it) => {
    if (it.product === "Envío a domicilio") return a;
    const q = it.is_fixed_price_piece || it.sale_type === "pieza" ? Number(it.quantity || 0) : Number(it.kilos || 0);
    return a + Number(it.price || 0) * q;
  }, 0);
}
function lealtadDe(pedidos: { status?: string | null; notes?: string | null; order_items?: OrderItemRow[] | null }[]) {
  const validos = pedidos.filter((o) => o.status !== "cancelado");
  const acumulado = validos.reduce((a, o) => a + montoPedido(o), 0);
  const ganados = Math.floor(acumulado / MONTO_PARA_REGALO);
  const dados = validos.filter((o) => String(o.notes || "").includes(MARCA_LEALTAD)).length;
  const toca = ganados > dados;
  const enCiclo = acumulado % MONTO_PARA_REGALO;
  return { n: validos.length, toca, falta: Math.max(1, Math.ceil(MONTO_PARA_REGALO - enCiclo)), avance: toca ? 1 : enCiclo / MONTO_PARA_REGALO };
}

type Zona = "recoger" | "ezequiel" | "tequisquiapan" | "sanjuan" | "cadereyta" | "queretaro";
type Pago = "tienda" | "transferencia" | "mercadopago";

const C = {
  bg: "#FFF8E7",
  soft: "#FFFCF3",
  card: "#ffffff",
  line: "rgba(42,14,10,0.30)",
  text: "#2A0E0A",
  muted: "#6b4a42",
  primary: "#7b2218",
  primarySoft: "#FCEBB6",
  green: "#2E7A4B",
  greenSoft: "#e8f3ec",
  amberSoft: "#fff4e0",
  amberLine: "#e8c48a",
  amberText: "#6b4206",
  photo: "#F3B3A6",
};

const TEL_CARNICERIA = "4411185767";
const CARRITO_KEY = "sergios_carrito_v1";
const REGALO = { producto: "Pastor", kilos: 0.5 };
// Lealtad: ½ kg de pastor por cada $6,000 acumulados en pedidos de la tienda en línea
const MONTO_PARA_REGALO = 6000;
const MARCA_WEB = "tienda en línea";
// Puntos: 1 punto por cada $100 de compra; cada punto vale $1. Solo se canjean por estos regalos.
const CANJES: { nombre: string; puntos: number; producto: string }[] = [
  { nombre: "Bolsa de hielo", puntos: 28, producto: "Hielo" },
  { nombre: "Sal ahumada de la casa", puntos: 70, producto: "Sal Ahumada de la casa" },
  { nombre: "Sal de vino tinto de la casa", puntos: 70, producto: "Sal de Vino Tinto de la casa" },
  { nombre: "½ kg de pastor", puntos: 80, producto: "Pastor" },
  { nombre: "¼ kg de tocino premium", puntos: 160, producto: "Tocino Premium" },
  { nombre: "½ kg de carrillera", puntos: 170, producto: "Carrillera" },
  { nombre: "Botella de vino tinto", puntos: 220, producto: "Vino Tinto" },
];
const MARCA_LEALTAD = "REGALO LEALTAD";
const MINIMO_REGALO = 500; // compra mínima (aprox.) para llevarse el regalo
// Promoción navideña (Sergio, 24 dic 2026): los pedidos en línea hasta el 31 de diciembre llevan bolsa de regalo.
// Ojo: el texto NO debe decir "🎁 REGALO" pegado, porque esa marca es la que pinta en $0 el pastor de regalo.
const BOLSA_NAVIDAD_HASTA = new Date("2027-01-01T06:00:00Z"); // fin del 31 de diciembre, hora de México
const bolsaNavidadActiva = () => Date.now() < BOLSA_NAVIDAD_HASTA.getTime();

const ZONAS: { id: Zona; label: string }[] = [
  { id: "recoger", label: "Paso por él a la carnicería" },
  { id: "ezequiel", label: "A domicilio · Ezequiel Montes" },
  { id: "tequisquiapan", label: "A domicilio · Tequisquiapan" },
  { id: "sanjuan", label: "A domicilio · San Juan del Río" },
  { id: "cadereyta", label: "A domicilio · Cadereyta" },
  { id: "queretaro", label: "A domicilio · Querétaro (solo jueves)" },
];

// La ciudad se saca de la dirección que escribe el cliente; solo se pregunta si no viene.
const CIUDADES: { id: Zona; label: string }[] = [
  { id: "ezequiel", label: "Ezequiel Montes" },
  { id: "tequisquiapan", label: "Tequisquiapan" },
  { id: "sanjuan", label: "San Juan del Río" },
  { id: "cadereyta", label: "Cadereyta" },
  { id: "queretaro", label: "Querétaro / El Marqués" },
];
function detectarZona(texto: string): Zona | null {
  const t = (texto || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  if (/tequis/.test(t)) return "tequisquiapan";
  if (/san juan del rio|\bsjr\b/.test(t)) return "sanjuan";
  if (/cadereyta/.test(t)) return "cadereyta";
  if (/ezequiel/.test(t)) return "ezequiel";
  if (/\bqueretaro\b|\bel marques\b/.test(t)) return "queretaro";
  return null;
}

// Rutas foráneas: solo salen con el pedido pagado antes.
// Envío fuera de Ezequiel Montes: gratis desde $300 de compra; si no, se cobra por distancia.
const MINIMO_ENVIO_GRATIS = 300;
// Querétaro y El Marqués quedan lejos: ahí el envío gratis es desde $1,500.
const MINIMO_ENVIO_GRATIS_ZONA: Partial<Record<Zona, number>> = { queretaro: 1500 };
const minimoEnvioGratis = (z: Zona) => MINIMO_ENVIO_GRATIS_ZONA[z] ?? MINIMO_ENVIO_GRATIS;
const ENVIO: Record<Zona, number> = { recoger: 0, ezequiel: 0, tequisquiapan: 200, sanjuan: 200, cadereyta: 200, queretaro: 400 };
const ENVIO_PRODUCTO = "Envío a domicilio"; // existe en el catálogo (inactivo, sin descuento ni puntos)

// Promoción: en compras desde $1,000 se ofrece una botella de vino a precio especial.
// El producto no aparece en el catálogo; solo se ofrece en la bolsa.
const PROMO_VINO_ID = "4a4d516a-fdb3-46a9-a7c5-53a042969921";
const MINIMO_VINO = 1000;

const PREPAGO = new Set<Zona>(["tequisquiapan", "sanjuan", "cadereyta", "queretaro"]);

const PAGOS: { id: Pago; label: string; sub: string }[] = [
  { id: "tienda", label: "Al recoger o recibir", sub: "Efectivo o tarjeta" },
  { id: "transferencia", label: "Transferencia", sub: "Te mandamos los datos por WhatsApp" },
  { id: "mercadopago", label: "Pagar ahora con tarjeta", sub: "Mercado Pago · se cobra el aproximado y la diferencia del peso se ajusta al entregar" },
];

/** De jueves a domingo (hora de México) los paquetes se anuncian "para este fin de semana". */
function finDeSemanaCerca(): boolean {
  const dia = new Intl.DateTimeFormat("en-US", { timeZone: "America/Mexico_City", weekday: "short" }).format(new Date());
  return ["Thu", "Fri", "Sat", "Sun"].includes(dia);
}

const PAQUETES: { id: string; nombre: string; para: string; cocinado?: boolean; foto?: string; items: { p: string; q: number }[] }[] = [
  {
    id: "asada4",
    nombre: "Carne asada para 4",
    para: "Arrachera, costilla, chorizo, tortillas y salsa",
    items: [
      { p: "Arrachera", q: 0.5 },
      { p: "Costilla para asar", q: 0.5 },
      { p: "Chorizo argentino", q: 0.25 },
      { p: "Tortillas", q: 1 },
      { p: "Salsa Chapoli", q: 1 },
    ],
  },
  {
    id: "asada8",
    nombre: "Carne asada para 8",
    para: "El doble, para la reunión",
    foto: "Costilla para asar", // otra foto que el paquete para 4, para que no parezcan el mismo
    items: [
      { p: "Arrachera", q: 1 },
      { p: "Costilla para asar", q: 1 },
      { p: "Chorizo argentino", q: 0.5 },
      { p: "Tortillas", q: 2 },
      { p: "Salsa Chapoli", q: 2 },
    ],
  },
  {
    id: "barbacoa6",
    nombre: "Barbacoa para 6",
    para: "2 kg de barbacoa ya hecha, lista para servir",
    cocinado: true,
    items: [{ p: "Barbacoa", q: 2 }],
  },
  {
    id: "quincena",
    nombre: "Despensa de la quincena",
    para: "Bistec, molida y costilla de cerdo",
    items: [
      { p: "Bistec de res", q: 1 },
      { p: "Molida de Res", q: 1 },
      { p: "Costilla de cerdo", q: 1 },
    ],
  },
];

const ORDEN_CATEGORIAS = [
  "Carne para asar",
  "Res",
  "Cerdo",
  "Pollos y Mariscos",
  "Preparados",
  "Embutidos",
  "Para caldo",
  "Complementos",
  "Comida",
];

const CATS_CON_CORTE = new Set(["Res", "Carne para asar", "Cerdo"]);
const PREPARACIONES = ["Delgadito", "Grueso", "Para milanesa", "En trocitos", "Molido"];

// ───────────────────────── utilidades ─────────────────────────

function ahoraMX() {
  const s = new Date().toLocaleString("en-US", { timeZone: "America/Mexico_City" });
  return new Date(s);
}
function fechaISO(d: Date) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${dd}`;
}
function hoyMX() {
  return fechaISO(ahoraMX());
}
function minutos(d: Date) {
  return d.getHours() * 60 + d.getMinutes();
}
const APERTURA = 7 * 60 + 30;
function cierre(d: Date) {
  const dia = d.getDay(); // 0 domingo, 3 miércoles
  return dia === 0 || dia === 3 ? 15 * 60 : 15 * 60 + 30;
}
function horaTexto(min: number) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  const h12 = h > 12 ? h - 12 : h;
  return `${h12}:${String(m).padStart(2, "0")} ${h >= 12 ? "pm" : "am"}`;
}
const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];

type Plan = { fecha: string; hoy: boolean; titulo: string; detalle: string; tarde: boolean };

function planEntrega(zona: Zona): Plan {
  const ahora = ahoraMX();
  const min = minutos(ahora);
  const corte = cierre(ahora) - 30;
  const manana = new Date(ahora);
  manana.setDate(manana.getDate() + 1);
  const diaManana = DIAS[manana.getDay()];
  const antesDeAbrir = min < APERTURA;

  if (zona === "queretaro") {
    // Ruta a Querétaro y El Marqués: solo los jueves (desde el 17 dic 2026), para juntar los pedidos en un solo viaje
    const esRuta = (d: Date) => d.getDay() === 4;
    let dia = new Date(ahora);
    if (!(esRuta(dia) && min < 12 * 60)) {
      dia = new Date(ahora);
      do {
        dia.setDate(dia.getDate() + 1);
      } while (!esRuta(dia));
    }
    const hoyRuta = fechaISO(dia) === fechaISO(ahora);
    const cuando = hoyRuta ? "hoy" : `el ${DIAS[dia.getDay()]} ${dia.getDate()}`;
    return { fecha: fechaISO(dia), hoy: hoyRuta, titulo: `Llega ${cuando} entre 12:00 pm y 9:00 pm`, detalle: "Ruta a Querétaro y El Marqués: solo los jueves", tarde: false };
  }

  if (zona === "tequisquiapan" || zona === "sanjuan" || zona === "cadereyta") {
    if (min < 12 * 60) {
      return { fecha: fechaISO(ahora), hoy: true, titulo: "Sale hoy en la ruta de mediodía", detalle: "Gratis · llega por la tarde", tarde: false };
    }
    return { fecha: fechaISO(manana), hoy: false, titulo: `Sale el ${diaManana} en la ruta de mediodía`, detalle: "La ruta de hoy ya salió a las 12:00", tarde: true };
  }

  const mismoDia = min <= corte;
  if (zona === "ezequiel") {
    if (mismoDia) {
      return {
        fecha: fechaISO(ahora),
        hoy: true,
        titulo: antesDeAbrir ? "Te lo llevamos en cuanto abramos" : "Llega en unos 40 minutos",
        detalle: antesDeAbrir ? "Abrimos a las 7:30 am · envío gratis" : "Envío gratis",
        tarde: false,
      };
    }
    return { fecha: fechaISO(manana), hoy: false, titulo: `Te lo llevamos el ${diaManana} por la mañana`, detalle: "Hoy ya no alcanza a salir", tarde: true };
  }

  if (mismoDia) {
    return {
      fecha: fechaISO(ahora),
      hoy: true,
      titulo: antesDeAbrir ? "Listo desde las 8:30 am" : "Listo en 1 hora aprox.",
      detalle: `Pasa antes de las ${horaTexto(cierre(ahora))}`,
      tarde: false,
    };
  }
  return { fecha: fechaISO(manana), hoy: false, titulo: `Listo el ${diaManana} desde las 8:30 am`, detalle: "Hoy ya no alcanzamos a prepararlo", tarde: true };
}

function estadoTienda() {
  const ahora = ahoraMX();
  const min = minutos(ahora);
  const c = cierre(ahora);
  if (min < APERTURA) return { abierto: false, texto: "Abrimos hoy a las 7:30 am · Envío gratis" };
  if (min >= c) return { abierto: false, texto: "Ya cerramos · tu pedido sale mañana · Envío gratis" };
  return { abierto: true, texto: `Abierto hasta las ${horaTexto(c)} · Envío gratis` };
}

function dinero(n: number) {
  return "$" + n.toLocaleString("es-MX", { minimumFractionDigits: n % 1 === 0 ? 0 : 2, maximumFractionDigits: 2 });
}
function kgTexto(q: number) {
  if (q === 0.25) return "¼ kg";
  if (q === 0.5) return "½ kg";
  if (q === 0.75) return "¾ kg";
  if (q === 1.5) return "1½ kg";
  return `${Number(q.toFixed(3))} kg`;
}
function esFijo(p: Product) {
  return Number(p.fixed_piece_price || 0) > 0;
}
function precioBase(p: Product) {
  const fijo = Number(p.fixed_piece_price || 0);
  if (fijo > 0) return fijo;
  return Number(p.price || 0);
}
function agotadoHoy(p: Product) {
  return !!p.agotado_fecha && p.agotado_fecha === hoyMX();
}

// ───────────────────────── página ─────────────────────────

export default function PedirPage() {
  const supabase = getSupabaseClient();

  const [products, setProducts] = useState<Product[]>([]);
  const [top, setTop] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [cartLoaded, setCartLoaded] = useState(false);

  const [userId, setUserId] = useState<string | null>(null);
  const [customerId, setCustomerId] = useState<string | null>(null);
  const [nombre, setNombre] = useState("");
  const [esMayoreo, setEsMayoreo] = useState(false);
  const [direccionGuardada, setDireccionGuardada] = useState("");
  const [pedidosApp, setPedidosApp] = useState<OrderRow[]>([]);
  const [rastreo, setRastreo] = useState<PedidoRastreo | null>(null);

  const [vista, setVista] = useState<"inicio" | "carrito" | "pedidos" | "cuenta" | "recetas" | "promos" | "regalos" | "listo">("inicio");
  const [categoria, setCategoria] = useState<string | null>(null);
  const [busqueda, setBusqueda] = useState("");
  const [detalle, setDetalle] = useState<Product | null>(null);
  const [showLogin, setShowLogin] = useState<null | "menu" | "checkout">(null);

  const [zona, setZona] = useState<Zona>("recoger");
  const [ciudadManual, setCiudadManual] = useState<Zona | null>(null);
  const [direccion, setDireccion] = useState("");
  // Señas para el repartidor: cómo es la casa y cómo llegar
  const [fachada, setFachada] = useState("");
  const [referencias, setReferencias] = useState("");
  const [senasGuardadas, setSenasGuardadas] = useState("");
  // Punto de la casa marcado en el mapa (opcional)
  const [ubicacion, setUbicacion] = useState<Punto | null>(null);
  const [ubicacionGuardada, setUbicacionGuardada] = useState("");
  const [verMapa, setVerMapa] = useState(false);
  const [pago, setPago] = useState<Pago>("tienda");
  const [notas, setNotas] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState("");
  const [ultimo, setUltimo] = useState<{ plan: Plan; regalo: boolean; nombre: string; whatsapp?: string } | null>(null);
  const [avisoPago, setAvisoPago] = useState("");

  const buscarRef = useRef<HTMLInputElement>(null);

  // ── carga inicial
  useEffect(() => {
    try {
      const raw = localStorage.getItem(CARRITO_KEY);
      if (raw) setCart(JSON.parse(raw) as CartLine[]);
    } catch {
      /* sin carrito guardado */
    }
    setCartLoaded(true);
    arrancar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!cartLoaded) return;
    try {
      localStorage.setItem(CARRITO_KEY, JSON.stringify(cart));
    } catch {
      /* almacenamiento lleno o bloqueado */
    }
  }, [cart, cartLoaded]);

  // Ligas que llegan de fuera: regreso de Mercado Pago (?payment=) y
  // entrada directa con PIN que manda el negocio (?tel=&pin=).
  async function arrancar() {
    try {
      const params = new URLSearchParams(window.location.search);
      const pay = params.get("payment");
      const tel = params.get("tel");
      const pin = params.get("pin");
      const rec = params.get("recarga");
      const cta = params.get("cuenta");
      if (pay || tel || pin || rec || cta) window.history.replaceState(null, "", "/pedir");
      if (cta) setVista("cuenta");
      if (rec === "ok") setAvisoPago("✅ ¡Recarga recibida! Tu saldo se actualiza en un momento.");
      else if (rec === "pendiente") setAvisoPago("⏳ Tu pago está en proceso. En cuanto se confirme, se abona tu saldo.");
      else if (rec === "fallo") setAvisoPago("El pago de tu recarga no se completó. No se te cobró nada; puedes intentarlo de nuevo.");
      if (rec) setVista("cuenta");
      if (pay === "success") setAvisoPago("✅ ¡Pago recibido! Ya estamos preparando tu pedido.");
      else if (pay === "pending") setAvisoPago("⏳ Tu pago está en proceso. En cuanto se confirme, preparamos tu pedido.");
      else if (pay === "failure") setAvisoPago(`Tu pedido quedó registrado, pero el pago no se completó. Llámanos al 441 118 5767 para terminarlo.`);
      if (pay === "success" || pay === "pending" || pay === "failure") setVista("cuenta");
      if (tel && pin) {
        const res = await fetch("/api/portal/login-pin", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ phone: tel, pin }),
        });
        const r = await res.json().catch(() => ({}));
        if (res.ok && r?.success) {
          await supabase.auth.signInWithPassword({ email: r.auth_email, password: r.auth_password });
          setVista("cuenta");
        }
      }
    } catch {
      /* si falla, la tienda abre normal */
    }
    await cargarTodo();
    contarVisita();
  }

  // De dónde llega la visita (anuncio de Instagram/Facebook, WhatsApp, Google o directo). Sin datos personales.
  function origenVisita(): string {
    try {
      const q = new URLSearchParams(window.location.search);
      const utm = (q.get("utm_source") || "").toLowerCase();
      const ref = (document.referrer || "").toLowerCase();
      const ua = (navigator.userAgent || "").toLowerCase();
      if (q.get("tel") && q.get("pin")) return "liga_personal";
      if (utm) return `utm_${utm}`.slice(0, 40);
      if (q.get("fbclid") || /instagram/.test(ref) || /instagram/.test(ua)) return /facebook|fb\./.test(ref) && !/instagram/.test(ua) ? "facebook" : "instagram";
      if (/facebook|fb\.|fban|fbav/.test(ref + ua)) return "facebook";
      if (/whatsapp|wa\.me/.test(ref + ua)) return "whatsapp";
      if (/google\./.test(ref)) return "google";
      if (ref && !ref.includes(window.location.host)) return "otro_sitio";
      return "directo";
    } catch {
      return "";
    }
  }

  // Contador de visitas: un identificador al azar por navegador, sin datos personales.
  async function contarVisita() {
    try {
      let v = localStorage.getItem("sergios_visitante");
      if (!v) {
        v = (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`);
        localStorage.setItem("sergios_visitante", v);
      }
      const { data } = await supabase.auth.getUser();
      fetch("/api/tienda/visita", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ v, s: Boolean(data?.user), o: origenVisita() }), keepalive: true }).catch(() => {});
    } catch {
      /* si el navegador bloquea el almacenamiento, no se cuenta */
    }
  }

  // Recorrido del visitante (sin datos personales): hasta dónde llega antes de irse.
  const etapasMarcadas = useRef<Set<string>>(new Set());
  function marcarEtapa(e: string) {
    try {
      if (etapasMarcadas.current.has(e)) return;
      etapasMarcadas.current.add(e);
      let v = localStorage.getItem("sergios_visitante");
      if (!v) {
        v = (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`);
        localStorage.setItem("sergios_visitante", v);
      }
      fetch("/api/tienda/visita", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ v, e, s: Boolean(userId) }), keepalive: true }).catch(() => {});
    } catch {
      /* no se cuenta */
    }
  }
  useEffect(() => { if (cart.length > 0) marcarEtapa("bolsa"); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [cart.length]);
  useEffect(() => { if (vista === "carrito") marcarEtapa("carrito"); if (vista === "listo") marcarEtapa("pedido"); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [vista]);
  useEffect(() => { if (showLogin) marcarEtapa("registro"); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [showLogin]);
  useEffect(() => { if (userId) marcarEtapa("sesion"); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [userId]);

  async function cargarTodo() {
    setLoading(true);
    const [{ data: prods }] = await Promise.all([
      supabase
        .from("products")
        .select("id, name, price, category, fixed_piece_price, image_url, is_excluded_from_discount, availability, agotado_fecha")
        .eq("is_active", true)
        .or(`visible_online.eq.true,id.eq.${PROMO_VINO_ID}`)
        .order("name", { ascending: true }),
    ]);
    setProducts((prods as Product[]) || []);
    cargarTop();
    await cargarSesion();
    setLoading(false);
  }

  async function cargarTop() {
    const desde = new Date();
    desde.setDate(desde.getDate() - 60);
    const { data } = await supabase
      .from("order_items")
      .select("product")
      .gte("created_at", desde.toISOString())
      .limit(3000);
    const cuenta: Record<string, number> = {};
    for (const r of (data as { product: string }[]) || []) {
      if (r.product) cuenta[r.product] = (cuenta[r.product] || 0) + 1;
    }
    setTop(Object.entries(cuenta).sort((a, b) => b[1] - a[1]).map(([n]) => n));
  }

  async function cargarSesion() {
    const { data } = await supabase.auth.getUser();
    const u = data?.user;
    if (!u) {
      setUserId(null);
      setCustomerId(null);
      return;
    }
    const { data: perfil } = await supabase
      .from("customer_profiles")
      .select("customer_id, full_name, customer_type")
      .eq("id", u.id)
      .maybeSingle();
    if (!perfil?.customer_id) {
      // Sesión de empleado u otra: la tienda funciona como invitado.
      setUserId(null);
      setCustomerId(null);
      return;
    }
    setUserId(u.id);
    setCustomerId(perfil.customer_id);
    setEsMayoreo(perfil.customer_type === "mayoreo");
    const { data: cli } = await supabase
      .from("customers")
      .select("name, address, customer_type, delivery_fachada, delivery_referencias, delivery_lat, delivery_lng")
      .eq("id", perfil.customer_id)
      .maybeSingle();
    setFachada((f) => f || cli?.delivery_fachada || "");
    setReferencias((r) => r || cli?.delivery_referencias || "");
    setSenasGuardadas(`${cli?.delivery_fachada || ""}|${cli?.delivery_referencias || ""}`);
    if (cli?.delivery_lat != null && cli?.delivery_lng != null) {
      const guardado = { lat: Number(cli.delivery_lat), lng: Number(cli.delivery_lng) };
      setUbicacion((u) => u || guardado);
      setUbicacionGuardada(`${guardado.lat},${guardado.lng}`);
    }
    setNombre((cli?.name || perfil.full_name || "").split(" ")[0] || "");
    setEsMayoreo((cli?.customer_type || perfil.customer_type) === "mayoreo");
    setDireccionGuardada(cli?.address || "");
    setDireccion((d) => d || cli?.address || "");
    const { data: ords } = await supabase
      .from("orders")
      .select("id, created_at, status, delivery_status, delivery_date, notes, order_items(product, kilos, quantity, price, sale_type, is_fixed_price_piece)")
      .eq("customer_id", perfil.customer_id)
      .ilike("notes", `%${MARCA_WEB}%`)
      .order("created_at", { ascending: false })
      .limit(300);
    setPedidosApp((ords as OrderRow[]) || []);
  }

  // ── rastreo del pedido en curso (solo lectura; se refresca cada 45 s)
  useEffect(() => {
    if (!customerId) { setRastreo(null); return; }
    let vivo = true;
    const leer = async () => {
      try {
        const { data } = await supabase.from("orders").select(SEL_RASTREO).eq("customer_id", customerId).neq("status", "cancelado").not("source", "in", "(mostrador,caja_manual)")
          .gte("created_at", new Date(Date.now() - 48 * 3600 * 1000).toISOString()).order("created_at", { ascending: false }).limit(5);
        if (!vivo) return;
        const lista = ((data as unknown as PedidoRastreo[]) || []).filter(esRastreable);
        // Primero el que sigue en curso; si no hay, el que se acaba de entregar
        const ultimoPaso = (x: PedidoRastreo) => (esRecoger(x) ? 3 : 5);
        setRastreo(lista.find((x) => pasoActual(x) < ultimoPaso(x)) || lista[0] || null);
      } catch {
        // El rastreo nunca debe estorbar la compra
      }
    };
    leer();
    const t = setInterval(leer, 45000);
    return () => { vivo = false; clearInterval(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerId, vista]);

  // ── precios y catálogo
  const porNombre = useMemo(() => {
    const m = new Map<string, Product>();
    for (const p of products) m.set(p.name.trim().toLowerCase(), p);
    return m;
  }, [products]);

  function prod(nombreP: string) {
    return porNombre.get(nombreP.trim().toLowerCase());
  }

  function precio(p: Product) {
    const base = precioBase(p);
    if (esMayoreo && !p.is_excluded_from_discount) return Number((base * 0.9).toFixed(2));
    return base;
  }

  function lineaTotal(l: CartLine) {
    const p = prod(l.name);
    if (!p) return 0;
    return precio(p) * l.qty;
  }

  const totalCarrito = cart.reduce((a, l) => a + lineaTotal(l), 0);
  const promoVino = products.find((p) => p.id === PROMO_VINO_ID) || null;
  const vinoEnBolsa = Boolean(promoVino && cart.some((l) => l.name === promoVino.name));
  const totalSinVino = cart.reduce((a, l) => (promoVino && l.name === promoVino.name ? a : a + lineaTotal(l)), 0);
  const costoEnvio = ENVIO[zona] > 0 && totalCarrito < minimoEnvioGratis(zona) ? ENVIO[zona] : 0;
  const totalConEnvio = totalCarrito + costoEnvio;
  const piezasCarrito = cart.length;

  const categorias = useMemo(() => {
    const set = new Set(products.filter((p) => p.id !== PROMO_VINO_ID).map((p) => p.category || "Otros"));
    return Array.from(set).sort((a, b) => {
      const ia = ORDEN_CATEGORIAS.indexOf(a);
      const ib = ORDEN_CATEGORIAS.indexOf(b);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });
  }, [products]);

  const masPedidos = useMemo(() => {
    const out: Product[] = [];
    // Primero los cortes estrella; "Carne para barbacoa" se vende mucho pero es de mayoreo, no va en el inicio.
    for (const n of ["Arrachera", "Rib eye"]) {
      const p = prod(n);
      if (p && precio(p) > 0 && !agotadoHoy(p)) out.push(p);
    }
    for (const n of top) {
      const p = prod(n);
      if (p && p.name.trim().toLowerCase() === "carne para barbacoa") continue;
      if (p && p.id === PROMO_VINO_ID) continue;
      if (p && !esFijo(p) && precio(p) > 0 && !out.includes(p)) out.push(p);
      if (out.length >= 6) break;
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [top, porNombre, esMayoreo]);

  const paquetes = useMemo(
    () =>
      PAQUETES.filter((pq) => pq.items.every((i) => prod(i.p))).map((pq) => ({
        ...pq,
        total: pq.items.reduce((a, i) => a + precio(prod(i.p)!) * i.q, 0),
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [porNombre, esMayoreo]
  );

  const listaFiltrada = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    return products.filter((p) => {
      if (p.id === PROMO_VINO_ID) return false;
      if (precio(p) <= 0) return false;
      if (q) return p.name.toLowerCase().includes(q);
      if (categoria) return (p.category || "Otros") === categoria;
      return false;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [products, busqueda, categoria, esMayoreo]);

  const ultimoPedido = pedidosApp[0];
  const kilosBolsa = cart.reduce((a, l) => a + (l.fixed ? 0 : l.qty), 0);
  const lealtad = lealtadDe(pedidosApp);
  const pedidosParaLealtad = lealtad.n;
  // El regalo de pastor es solo en el primer pedido; la lealtad se lleva con puntos.
  const tocaRegalo = !esMayoreo && (!userId || pedidosParaLealtad === 0);

  // ── carrito
  function agregar(nombreP: string, qty: number, prep?: string) {
    const p = prod(nombreP);
    if (!p || qty <= 0) return;
    const fixed = esFijo(p);
    setCart((c) => {
      const i = c.findIndex((l) => l.name === p.name && (l.prep || "") === (prep || ""));
      if (i >= 0) {
        const copia = [...c];
        copia[i] = { ...copia[i], qty: Number((copia[i].qty + qty).toFixed(3)) };
        return copia;
      }
      return [...c, { name: p.name, qty, fixed, prep }];
    });
  }
  // Si la compra baja de $1,000, la botella de promoción sale de la bolsa.
  useEffect(() => {
    if (promoVino && vinoEnBolsa && totalSinVino < MINIMO_VINO) {
      setCart((c) => c.filter((l) => l.name !== promoVino.name));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vinoEnBolsa, totalSinVino]);

  function cambiar(i: number, delta: number) {
    setCart((c) => {
      const copia = [...c];
      const l = copia[i];
      if (promoVino && l.name === promoVino.name && delta > 0) return c; // una botella por pedido
      const paso = l.fixed ? 1 : 0.25;
      const nuevo = Number((l.qty + delta * paso).toFixed(3));
      if (nuevo <= 0) copia.splice(i, 1);
      else copia[i] = { ...l, qty: nuevo };
      return copia;
    });
  }
  function repetir(o: OrderRow) {
    for (const it of o.order_items || []) {
      if (Number(it.price || 0) === 0) continue; // regalos no se repiten
      if (it.product === ENVIO_PRODUCTO) continue; // el envío se calcula de nuevo
      if (promoVino && it.product === promoVino.name) continue; // la promoción se ofrece de nuevo si aplica
      const p = prod(it.product);
      if (!p) continue;
      const q = it.is_fixed_price_piece || it.sale_type === "pieza" ? Number(it.quantity || it.kilos || 1) : Number(it.kilos || 0);
      if (q > 0) agregar(p.name, q);
    }
    setVista("carrito");
  }

  // ── confirmar pedido
  async function confirmar() {
    setError("");
    if (cart.length === 0) return;
    const agotados = cart.filter((l) => {
      const p = prod(l.name);
      return !p || agotadoHoy(p);
    });
    if (agotados.length > 0) {
      setError(`Se agotó por hoy: ${agotados.map((l) => l.name).join(", ")}. Quítalo para continuar.`);
      return;
    }
    if (zona !== "recoger" && !direccion.trim()) {
      setError("Escribe la dirección de entrega.");
      return;
    }
    // Fachada y referencias son opcionales: ayudan al repartidor, pero no detienen el pedido.
    if (zonaPendiente) {
      setError("Dinos en qué ciudad te lo entregamos.");
      return;
    }
    if (!userId || !customerId) {
      setShowLogin("checkout");
      return;
    }
    await crearPedido(userId, customerId);
  }

  async function crearPedido(uid: string, cid: string, nombreCliente?: string) {
    setEnviando(true);
    setError("");
    const plan = planEntrega(zona);
    const zonaLabel = ZONAS.find((z) => z.id === zona)!.label;
    const ciudadLabel = CIUDADES.find((c) => c.id === zona)?.label || zonaLabel.replace("A domicilio · ", "");
    // Si la dirección no traía la ciudad, se le agrega para que la próxima vez ya no se pregunte.
    const direccionCompleta = detectarZona(direccion) ? direccion.trim() : `${direccion.trim()}, ${ciudadLabel}`;
    const direccionFinal = zona === "recoger" ? "recoge su pedido en carniceria" : `${direccion.trim()} · ${ciudadLabel}`;

    if (zona !== "recoger" && direccionCompleta !== direccionGuardada) {
      await supabase.from("customers").update({ address: direccionCompleta }).eq("id", cid);
    }
    // Las señas se guardan para que el siguiente pedido ya las traiga escritas
    if (zona !== "recoger" && `${fachada.trim()}|${referencias.trim()}` !== senasGuardadas) {
      await supabase.from("customers").update({ delivery_fachada: fachada.trim(), delivery_referencias: referencias.trim() }).eq("id", cid);
    }
    if (zona !== "recoger" && ubicacion && `${ubicacion.lat},${ubicacion.lng}` !== ubicacionGuardada) {
      await supabase.from("customers").update({ delivery_lat: ubicacion.lat, delivery_lng: ubicacion.lng }).eq("id", cid);
    }
    // Van en las notas del repartidor: salen en su pantalla y en el ticket del carnicero
    const senasRepartidor = zona === "recoger"
      ? null
      : [fachada.trim() ? `Fachada: ${fachada.trim()}` : "", referencias.trim() ? `Referencias: ${referencias.trim()}` : ""].filter(Boolean).join(" · ") || null;

    // ¿Le toca el regalo? (primer pedido por la app, o cada 6 pedidos)
    const { data: previos } = await supabase
      .from("orders")
      .select("id, status, notes, order_items(product, kilos, quantity, price, sale_type, is_fixed_price_piece)")
      .eq("customer_id", cid)
      .ilike("notes", `%${MARCA_WEB}%`)
      .neq("status", "cancelado")
      .limit(300);
    const lealtadAhora = lealtadDe((previos as unknown as OrderRow[]) || []);
    const n = lealtadAhora.n;
    // Mayoreo ya tiene su descuento: no lleva regalo de pastor.
    const { data: tipoRow } = await supabase.from("customers").select("customer_type").eq("id", cid).maybeSingle();
    const esMay = tipoRow?.customer_type === "mayoreo";
    const regalo = !esMay && n === 0 && totalCarrito >= MINIMO_REGALO;
    const regaloProd = prod(REGALO.producto);

    const pagoLabel = PAGOS.find((x) => x.id === pago)!.label;
    const preparaciones = cart.filter((l) => l.prep).map((l) => `${l.name}: ${l.prep}`);
    const partesNota = [
      "🛒 Pedido de la tienda en línea",
      `Pago: ${pagoLabel}`,
      costoEnvio > 0 ? `🚚 ENVÍO: ${dinero(costoEnvio)} (compra menor a ${dinero(minimoEnvioGratis(zona))})` : "",
      PREPAGO.has(zona) ? "⚠ PAGO ANTICIPADO OBLIGATORIO: no sale a ruta sin pago confirmado" : "",
      haySobrePedido ? `⏳ SOBRE PEDIDO (1 a 2 días, PAGO ANTICIPADO): ${sobrePedidoEnBolsa.map((x) => x.name).join(", ")}` : "",
      `Entrega: ${plan.titulo}`,
      preparaciones.length ? `Preparación: ${preparaciones.join(" · ")}` : "",
      regalo && regaloProd ? `🎁 REGALO ${n === 0 ? "PRIMER PEDIDO" : "LEALTAD"}: ½ kg de ${REGALO.producto} SIN COSTO` : "",
      bolsaNavidadActiva() ? "🎄 BOLSA NAVIDEÑA: incluir su bolsa (promoción en línea hasta el 31 dic, una por cliente). Regístrala en caja con el botón Bolsa de regalo" : "",
      notas.trim() ? `Nota del cliente: ${notas.trim()}` : "",
    ].filter(Boolean);

    const { data: nombreRow } = await supabase.from("customers").select("name").eq("id", cid).maybeSingle();

    const { data: order, error: errOrder } = await supabase
      .from("orders")
      .insert([
        {
          customer_id: cid,
          customer_profile_id: uid,
          customer_name: nombreRow?.name || nombreCliente || nombre || "Cliente tienda en línea",
          status: "nuevo",
          source: "cliente",
          notes: partesNota.join(" | "),
          delivery_address: direccionFinal,
          driver_notes: senasRepartidor,
          delivery_lat: zona !== "recoger" && ubicacion ? ubicacion.lat : null,
          delivery_lng: zona !== "recoger" && ubicacion ? ubicacion.lng : null,
          delivery_date: plan.fecha,
          delivery_status: "pendiente",
          captured_by: "Cliente",
        },
      ])
      .select("id")
      .single();

    if (errOrder || !order) {
      console.error(errOrder);
      setError("No se pudo enviar tu pedido. Intenta de nuevo o llámanos al 441 118 5767.");
      setEnviando(false);
      return;
    }

    const items = cart.map((l) => {
      const p = prod(l.name)!;
      return {
        order_id: order.id,
        product: p.name,
        kilos: l.fixed ? 0 : l.qty,
        price: precio(p),
        sale_type: l.fixed ? "pieza" : "kg",
        is_fixed_price_piece: l.fixed,
        quantity: l.fixed ? l.qty : null,
      };
    });
    if (regalo && regaloProd) {
      items.push({
        order_id: order.id,
        product: regaloProd.name,
        kilos: REGALO.kilos,
        price: 0,
        sale_type: "kg",
        is_fixed_price_piece: false,
        quantity: null,
      });
    }

    if (costoEnvio > 0) {
      items.push({
        order_id: order.id,
        product: ENVIO_PRODUCTO,
        kilos: 0,
        price: costoEnvio,
        sale_type: "pieza",
        is_fixed_price_piece: true,
        quantity: 1,
      });
    }

    const { error: errItems } = await supabase.from("order_items").insert(items);
    if (errItems) {
      console.error(errItems);
      await supabase.from("orders").update({ status: "cancelado", cancel_reason: "Falló el guardado de artículos (tienda en línea)" }).eq("id", order.id);
      setError("No se pudo enviar tu pedido. Intenta de nuevo o llámanos al 441 118 5767.");
      setEnviando(false);
      return;
    }

    if (pago === "mercadopago") {
      try {
        const res = await fetch("/api/mp/create-preference", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ order_id: order.id }),
        });
        const r = await res.json();
        if (res.ok && r.init_point) {
          setCart([]);
          window.location.href = r.init_point;
          return;
        }
      } catch {
        /* abajo avisamos */
      }
      setError("Tu pedido quedó registrado, pero no pudimos abrir el pago. Te mandamos el link por WhatsApp.");
    }

    const quien = nombreCliente || nombre;
    const lineasWa = cart.map((l) => `• ${l.name} · ${l.fixed ? `${l.qty} pza` : kgTexto(l.qty)}${l.prep ? ` (${l.prep})` : ""}`);
    const textoWa = [
      "✅ PEDIDO HECHO EN EL SITIO WEB",
      "Ya está registrado en el sistema, no hay que volver a capturarlo.",
      `Folio: TK-${String(order.id).slice(0, 6)}`,
      "",
      quien ? `Nombre: ${quien}` : "",
      "",
      ...lineasWa,
      regalo && regaloProd ? `🎁 ½ kg de ${REGALO.producto} de regalo` : "",
      bolsaNavidadActiva() ? "🎄 Lleva bolsa navideña de regalo" : "",
      "",
      costoEnvio > 0 ? `Envío: ${dinero(costoEnvio)}` : zona !== "recoger" ? "Envío: gratis" : "",
      `Total aprox.: ${dinero(totalConEnvio)}`,
      `Entrega: ${plan.titulo}${zona !== "recoger" && direccion.trim() ? ` · ${direccion.trim()}` : ""}`,
      `Pago: ${PAGOS.find((x) => x.id === pago)?.label || pago}`,
      notas.trim() ? `Nota: ${notas.trim()}` : "",
    ].filter((x, i, arr) => x !== "" || (arr[i - 1] !== "" && i > 0)).join("\n");
    setUltimo({ plan, regalo: Boolean(regalo && regaloProd), nombre: quien, whatsapp: textoWa });
    setCart([]);
    setNotas("");
    setEnviando(false);
    setVista("listo");
    cargarSesion();
    window.scrollTo(0, 0);
  }

  async function salir() {
    await supabase.auth.signOut();
    setUserId(null);
    setCustomerId(null);
    setNombre("");
    setPedidosApp([]);
    setEsMayoreo(false);
  }

  const tienda = estadoTienda();
  const planActual = planEntrega(zona);
  // Entrega a domicilio: la ciudad sale de la dirección; si no viene, se pregunta una vez.
  const zonaDetectada = detectarZona(direccion);
  const zonaPendiente = zona !== "recoger" && !zonaDetectada && !ciudadManual;
  useEffect(() => {
    if (zona === "recoger") return;
    const destino = zonaDetectada || ciudadManual;
    if (destino && destino !== zona) setZona(destino);
  }, [zona, zonaDetectada, ciudadManual]);

  // Productos sobre pedido: tardan 1 a 2 días y se pagan por adelantado.
  const sobrePedidoEnBolsa = cart.map((l) => prod(l.name)).filter((x): x is Product => Boolean(x) && esSobre(x as Product));
  const haySobrePedido = sobrePedidoEnBolsa.length > 0;
  const prepago = PREPAGO.has(zona) || haySobrePedido;
  const pagosZona = prepago ? PAGOS.filter((x) => x.id !== "tienda") : PAGOS;

  useEffect(() => {
    if (prepago && pago === "tienda") setPago("mercadopago");
  }, [prepago, pago]);

  // ───────────────────────── UI ─────────────────────────

  const wrap: React.CSSProperties = { maxWidth: 560, margin: "0 auto", minHeight: "100vh", background: C.bg, color: C.text, fontFamily: "var(--font-archivo), system-ui, -apple-system, 'Segoe UI', sans-serif", paddingBottom: 150 };
  const h2: React.CSSProperties = { margin: 0, fontSize: 24, fontWeight: 400, color: C.primary };
  const chip = (on: boolean): React.CSSProperties => ({
    minHeight: 40,
    padding: "0 14px",
    borderRadius: 4,
    border: `3px solid ${TINTA}`,
    background: on ? C.primary : PAPEL,
    color: on ? PAPEL : C.text,
    fontWeight: 800,
    fontSize: 14,
    cursor: "pointer",
    whiteSpace: "nowrap",
  });
  const btnPrimario: React.CSSProperties = { width: "100%", minHeight: 56, ...rotulo(MAIZ, TINTA), boxShadow: "none", fontSize: 16, fontWeight: 800, cursor: "pointer" };

  return (
    <div className={`tp ${fSlab.variable} ${fArchivo.variable} ${fTicket.variable}`} style={{ background: "#3a0e09", minHeight: "100vh" }}>
      {/* Mismo concepto que la portada. Solo apariencia: esquinas rectas y letra de rótulo en títulos. */}
      <style>{`
        .tp h1, .tp h2 { font-family: ${SLAB}; font-weight: 400 !important; letter-spacing: -0.01em; line-height: 1.05; }
        .tp button, .tp input, .tp select, .tp textarea { font-family: inherit; }
        .tp [style*="border-radius"] { border-radius: 4px !important; }
        .tp .redondo { border-radius: 50% !important; }
        .tp button:focus-visible, .tp a:focus-visible, .tp input:focus-visible { outline: 3px solid ${TINTA}; outline-offset: 2px; }
        .tp .riel-tp { scrollbar-width: none; } .tp .riel-tp::-webkit-scrollbar { display: none; }
      `}</style>
      <div style={wrap}>
        {/* Encabezado */}
        <header style={{ position: "sticky", top: 0, zIndex: 20, background: MAIZ, borderBottom: `3px solid ${TINTA}` }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "10px 16px" }}>
            <button onClick={() => { setVista("inicio"); setCategoria(null); setBusqueda(""); }} style={{ border: 0, background: "none", padding: 0, cursor: "pointer", display: "flex", alignItems: "center", gap: 8 }} aria-label="Inicio">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/logo-sm.png" alt="Sergio's Carnicería" style={{ height: 44, width: "auto" }} />
            </button>
            {userId ? (
              <button onClick={() => { setVista("cuenta"); window.scrollTo(0, 0); }} style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 44, padding: "0 12px 0 6px", borderRadius: 4, border: `3px solid ${TINTA}`, background: PAPEL, cursor: "pointer", color: C.text }}>
                <span style={{ width: 32, height: 32, borderRadius: 16, background: C.primary, color: "#fff", display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 800 }}>{(nombre || "?").charAt(0).toUpperCase()}</span>
                <span style={{ fontSize: 14, fontWeight: 700 }}>{nombre || "Mi cuenta"}</span>
              </button>
            ) : (
              <button onClick={() => setShowLogin("menu")} style={{ display: "flex", alignItems: "center", gap: 6, minHeight: 44, padding: "0 14px", borderRadius: 4, border: `3px solid ${TINTA}`, background: PAPEL, cursor: "pointer", color: C.text, fontSize: 14, fontWeight: 700 }}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="8" r="4" /><path d="M4 21c0-4 4-6 8-6s8 2 8 6" /></svg>
                Iniciar sesión
              </button>
            )}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 16px", background: tienda.abierto ? C.green : C.amberSoft, color: tienda.abierto ? PAPEL : C.amberText, fontSize: 13, fontWeight: 700 }}>
            <span className="redondo" style={{ width: 9, height: 9, borderRadius: 5, background: tienda.abierto ? MAIZ : "#c98500", flexShrink: 0 }} />
            {tienda.texto}
          </div>
        </header>

        {loading ? (
          <div style={{ padding: 40, textAlign: "center", color: C.muted }}>Cargando la carnicería…</div>
        ) : vista === "listo" && ultimo ? (
          <Listo ultimo={ultimo} zona={zona} onSeguir={() => setVista("inicio")} onPedidos={() => setVista("cuenta")} />
        ) : vista === "promos" ? (
          <Promos onIr={(a) => { setVista(a === "cuenta" ? "cuenta" : a === "regalos" ? "regalos" : "inicio"); window.scrollTo(0, 0); }} />
        ) : vista === "regalos" ? (
          <Regalos customerId={customerId} buscar={prod} onVolver={() => { setVista("promos"); window.scrollTo(0, 0); }} onEntrar={() => setShowLogin("menu")} />
        ) : vista === "recetas" ? (
          <Recetas
            buscar={(m) => products.find((p) => p.name.toLowerCase().includes(m.toLowerCase()))}
            precio={precio}
            onAgregar={(lineas) => { lineas.forEach((l) => agregar(l.name, l.q)); setVista("carrito"); window.scrollTo(0, 0); }}
          />
        ) : vista === "pedidos" || vista === "cuenta" ? (
          <MiCuenta
            customerId={customerId}
            aviso={avisoPago}
            onEntrar={() => setShowLogin("menu")}
            onRepetir={repetir}
            onMisDatos={() => setShowLogin("menu")}
            onSalir={async () => { await salir(); setVista("inicio"); }}
            rastreo={rastreo}
          />
        ) : vista === "carrito" ? (
          <div style={{ padding: 16, display: "flex", flexDirection: "column", gap: 16 }}>
            <h1 style={{ margin: 0, fontSize: 24, fontWeight: 800 }}>Tu pedido</h1>
            {cart.length === 0 ? (
              <div style={{ padding: 24, background: C.card, borderRadius: 16, textAlign: "center", color: C.muted }}>
                Tu bolsa está vacía.
                <div style={{ marginTop: 12 }}>
                  <button onClick={() => setVista("inicio")} style={{ ...chip(true) }}>Ver la carne</button>
                </div>
              </div>
            ) : (
              <>
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {cart.map((l, i) => {
                    const p = prod(l.name);
                    return (
                      <div key={l.name + (l.prep || "") + i} style={{ background: C.card, borderRadius: 14, border: `1px solid ${C.line}`, padding: 10, display: "flex", gap: 10, alignItems: "center" }}>
                        <Foto p={p} size={52} />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontWeight: 700, fontSize: 15 }}>{l.name}</div>
                          <div style={{ fontSize: 13, color: C.muted }}>{l.fixed ? `${l.qty} pza` : kgTexto(l.qty)}{l.prep ? ` · ${l.prep}` : ""}</div>
                          <div style={{ fontSize: 14, fontWeight: 700, marginTop: 2 }}>{l.fixed ? "" : "aprox. "}{dinero(lineaTotal(l))}</div>
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                          <button aria-label="Menos" onClick={() => cambiar(i, -1)} style={{ width: 40, height: 40, borderRadius: 20, border: `1px solid ${C.line}`, background: C.soft, fontSize: 20, cursor: "pointer" }}>−</button>
                          <button aria-label="Más" onClick={() => cambiar(i, 1)} style={{ width: 40, height: 40, borderRadius: 20, border: 0, background: C.primary, color: "#fff", fontSize: 20, cursor: "pointer" }}>+</button>
                        </div>
                      </div>
                    );
                  })}
                  {promoVino && !agotadoHoy(promoVino) && !vinoEnBolsa && totalSinVino >= MINIMO_VINO && (
                    <div style={{ background: C.primarySoft, borderRadius: 14, padding: "12px 14px", display: "flex", gap: 10, alignItems: "center", justifyContent: "space-between" }}>
                      <div style={{ fontSize: 14, fontWeight: 600 }}>
                        🍷 Tu compra pasa de {dinero(MINIMO_VINO)}: llévate una botella de vino por solo <b>{dinero(precio(promoVino))}</b>.
                      </div>
                      <button onClick={() => agregar(promoVino.name, 1)} style={{ minHeight: 44, padding: "0 16px", borderRadius: 22, border: 0, background: C.primary, color: "#fff", fontWeight: 800, cursor: "pointer", whiteSpace: "nowrap" }}>Agregar</button>
                    </div>
                  )}
                  {bolsaNavidadActiva() && (
                    <div style={{ background: C.greenSoft, color: "#1f5c3b", borderRadius: 14, padding: "12px 14px", fontSize: 14, fontWeight: 600 }}>
                      🎄 Tu pedido llega con regalo: tu bolsa navideña va dentro, sin costo. Una por cliente, hasta el 31 de diciembre.
                    </div>
                  )}
                  {tocaRegalo && prod(REGALO.producto) && totalCarrito < MINIMO_REGALO && (
                    <div style={{ background: C.amberSoft, border: `1px solid ${C.amberLine}`, color: C.amberText, borderRadius: 14, padding: "12px 14px", fontSize: 14, fontWeight: 600 }}>
                      🎁 Te faltan {dinero(Math.ceil(MINIMO_REGALO - totalCarrito))} para llevarte ½ kg de {REGALO.producto} gratis (en compras desde {dinero(MINIMO_REGALO)}).
                      <button onClick={() => setVista("inicio")} style={{ display: "block", marginTop: 6, border: 0, background: "none", padding: 0, color: C.primary, fontWeight: 800, fontSize: 14, cursor: "pointer", textDecoration: "underline" }}>Agregar algo más</button>
                    </div>
                  )}
                  {tocaRegalo && prod(REGALO.producto) && totalCarrito >= MINIMO_REGALO && (
                    <div style={{ background: C.greenSoft, color: "#1f5c3b", borderRadius: 14, padding: "12px 14px", fontSize: 14, fontWeight: 600 }}>
                      🎁 {userId && pedidosParaLealtad > 0 ? "Te toca regalo de lealtad" : "Regalo de primer pedido"}: ½ kg de {REGALO.producto} va gratis en tu bolsa.
                    </div>
                  )}
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <div style={{ fontWeight: 800, fontSize: 17 }}>¿Cómo lo quieres?</div>
                  <button onClick={() => setZona("recoger")} style={{ ...chip(zona === "recoger"), minHeight: 52, borderRadius: 14, textAlign: "left", padding: "0 14px" }}>Paso por él a la carnicería</button>
                  <button onClick={() => { if (zona === "recoger") setZona(zonaDetectada || ciudadManual || "ezequiel"); }} style={{ ...chip(zona !== "recoger"), minHeight: 52, borderRadius: 14, textAlign: "left", padding: "0 14px" }}>Que me lo lleven a domicilio</button>
                  {zona !== "recoger" && (
                    <>
                      <label htmlFor="dir" style={{ fontSize: 14, fontWeight: 600, marginTop: 4 }}>Dirección de entrega</label>
                      <input id="dir" value={direccion} onChange={(e) => setDireccion(e.target.value)} placeholder="Calle, número, colonia y ciudad" autoComplete="street-address" style={inputStyle} />
                      {zonaDetectada ? (
                        <div style={{ fontSize: 13, color: C.muted }}>Entrega en <b>{CIUDADES.find((c) => c.id === zonaDetectada)?.label}</b>.</div>
                      ) : (
                        <>
                          <div style={{ fontSize: 14, fontWeight: 600 }}>¿En qué ciudad?</div>
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                            {CIUDADES.map((c) => (
                              <button key={c.id} onClick={() => { setCiudadManual(c.id); setZona(c.id); }} style={chip(ciudadManual === c.id)}>{c.label}</button>
                            ))}
                          </div>
                        </>
                      )}
                      <div style={{ fontSize: 13, color: C.muted, marginTop: 4 }}>Ayúdanos a encontrarte más rápido (opcional):</div>
                      <label htmlFor="fachada" style={{ fontSize: 14, fontWeight: 600 }}>Fachada <span style={{ fontWeight: 400, color: C.muted }}>(de qué color es la casa y la puerta)</span></label>
                      <input id="fachada" value={fachada} onChange={(e) => setFachada(e.target.value)} placeholder="Ej. casa blanca, portón negro" maxLength={120} style={inputStyle} />
                      <label htmlFor="referencias" style={{ fontSize: 14, fontWeight: 600, marginTop: 4 }}>Referencias <span style={{ fontWeight: 400, color: C.muted }}>(al lado de qué está o entre qué calles)</span></label>
                      <input id="referencias" value={referencias} onChange={(e) => setReferencias(e.target.value)} placeholder="Ej. junto a la tortillería, entre Juárez e Hidalgo" maxLength={160} style={inputStyle} />
                      {!verMapa ? (
                        <button type="button" onClick={() => setVerMapa(true)} style={{ minHeight: 48, borderRadius: 12, border: `1px solid ${C.line}`, background: ubicacion ? C.greenSoft : "#fff", color: C.text, fontWeight: 700, fontSize: 15, cursor: "pointer", textAlign: "left", padding: "0 14px" }}>
                          {ubicacion ? "✅ Tu casa ya está marcada en el mapa · Ver o cambiar" : "📍 Marcar mi casa en el mapa (opcional)"}
                        </button>
                      ) : (
                        <>
                          <MapaUbicacion valor={ubicacion} onCambio={setUbicacion} />
                          <div style={{ display: "flex", gap: 8 }}>
                            <button type="button" onClick={() => setVerMapa(false)} style={{ flex: 1, minHeight: 44, borderRadius: 12, border: "none", background: C.primary, color: "#fff", fontWeight: 800, cursor: "pointer" }}>{ubicacion ? "Listo, ahí es" : "Cerrar mapa"}</button>
                            {ubicacion && <button type="button" onClick={() => { setUbicacion(null); setVerMapa(false); }} style={{ minHeight: 44, padding: "0 14px", borderRadius: 12, border: `1px solid ${C.line}`, background: "#fff", fontWeight: 700, cursor: "pointer" }}>Quitar</button>}
                          </div>
                        </>
                      )}
                    </>
                  )}
                  {!zonaPendiente && <div style={{ background: planActual.tarde ? C.amberSoft : C.greenSoft, border: `1px solid ${planActual.tarde ? C.amberLine : "transparent"}`, borderRadius: 14, padding: "12px 14px" }}>
                    <div style={{ fontWeight: 800, color: planActual.tarde ? C.amberText : "#1f5c3b" }}>{planActual.titulo}</div>
                    <div style={{ fontSize: 13, color: C.muted }}>{planActual.detalle}</div>
                    {planActual.tarde && (
                      <a href={`tel:+52${TEL_CARNICERIA}`} style={{ display: "inline-block", marginTop: 8, color: C.primary, fontWeight: 800, fontSize: 14 }}>¿Lo necesitas hoy? Llámanos · 441 118 5767</a>
                    )}
                  </div>}
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <div style={{ fontWeight: 800, fontSize: 17 }}>¿Cómo pagas?</div>
                  {haySobrePedido && (
                    <div style={{ background: C.amberSoft, border: `1px solid ${C.amberLine}`, borderRadius: 14, padding: "10px 14px", fontSize: 13, color: C.amberText, fontWeight: 600 }}>
                      Tu pedido lleva productos sobre pedido ({sobrePedidoEnBolsa.map((x) => x.name).join(", ")}): puede tardar de 1 a 2 días y se paga por adelantado. Te confirmamos la entrega por WhatsApp.
                    </div>
                  )}
                  {PREPAGO.has(zona) && (
                    <div style={{ background: C.amberSoft, border: `1px solid ${C.amberLine}`, borderRadius: 14, padding: "10px 14px", fontSize: 13, color: C.amberText, fontWeight: 600 }}>
                      Los envíos fuera de Ezequiel Montes salen solo con el pedido pagado antes.
                    </div>
                  )}
                  {pagosZona.map((x) => (
                    <button key={x.id} onClick={() => setPago(x.id)} style={{ ...chip(pago === x.id), minHeight: 58, borderRadius: 14, textAlign: "left", padding: "8px 14px", display: "flex", flexDirection: "column", justifyContent: "center", whiteSpace: "normal" }}>
                      <span style={{ fontWeight: 700 }}>{x.label}</span>
                      <span style={{ fontSize: 12, color: pago === x.id ? "rgba(255,248,231,0.9)" : C.muted, fontWeight: 500 }}>{x.sub}</span>
                    </button>
                  ))}
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <label htmlFor="notas" style={{ fontSize: 14, fontWeight: 600 }}>Algo más para el carnicero (opcional)</label>
                  <input id="notas" value={notas} onChange={(e) => setNotas(e.target.value)} placeholder="Ej. sin grasa, en bolsas de ½ kg" style={inputStyle} />
                </div>

                <div style={{ background: C.card, borderRadius: 14, border: `1px solid ${C.line}`, padding: 14, display: "flex", flexDirection: "column", gap: 6, fontSize: 15 }}>
                  <div style={{ display: "flex", justifyContent: "space-between" }}><span>Productos (aprox.)</span><span>{dinero(totalCarrito)}</span></div>
                  <div style={{ display: "flex", justifyContent: "space-between" }}><span>Envío</span>{costoEnvio > 0 ? <span style={{ fontWeight: 700 }}>{dinero(costoEnvio)}</span> : <span style={{ color: C.green, fontWeight: 700 }}>Gratis</span>}</div>
                  {costoEnvio > 0 && (
                    <div style={{ background: C.amberSoft, border: `1px solid ${C.amberLine}`, color: C.amberText, borderRadius: 10, padding: "8px 10px", fontSize: 13, fontWeight: 600 }}>
                      🚚 Agrega {dinero(Math.ceil(minimoEnvioGratis(zona) - totalCarrito))} más y tu envío sale gratis.
                      <button onClick={() => setVista("inicio")} style={{ marginLeft: 6, border: 0, background: "none", padding: 0, color: C.primary, fontWeight: 800, fontSize: 13, cursor: "pointer", textDecoration: "underline" }}>Agregar algo más</button>
                    </div>
                  )}
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 19, fontWeight: 800, borderTop: `1px solid ${C.line}`, paddingTop: 8 }}><span>Total aprox.</span><span>{dinero(totalConEnvio)}</span></div>
                  <div style={{ fontSize: 12, color: C.muted }}>La carne se pesa al prepararla. Te mandamos por WhatsApp el peso y el total exacto; si cambia más de 10%, te preguntamos antes.</div>
                </div>

                {error && <div style={errorStyle}>{error}</div>}
              </>
            )}
          </div>
        ) : (
          <Inicio
            nombre={nombre}
            logged={Boolean(userId)}
            ultimoPedido={ultimoPedido}
            pedidosParaLealtad={esMayoreo ? 0 : pedidosParaLealtad}
            tocaRegalo={tocaRegalo}
            faltaLealtad={lealtad.falta}
            avanceLealtad={lealtad.avance}
            paquetes={paquetes}
            categorias={categorias}
            categoria={categoria}
            setCategoria={(c) => { setCategoria(c); setBusqueda(""); }}
            busqueda={busqueda}
            setBusqueda={(b) => { setBusqueda(b); if (b) setCategoria(null); }}
            buscarRef={buscarRef}
            lista={listaFiltrada}
            masPedidos={masPedidos}
            precio={precio}
            prod={prod}
            onAgregarPaquete={(pq) => { pq.items.forEach((i) => agregar(i.p, i.q)); }}
            onAgregar={agregar}
            onDetalle={setDetalle}
            onRepetir={repetir}
            chip={chip}
            h2={h2}
            kilosBolsa={kilosBolsa}
            rastreo={rastreo}
            onVerRastreo={() => { setVista("cuenta"); window.scrollTo(0, 0); }}
          />
        )}

        {/* Barra inferior */}
        {vista !== "listo" && !loading && (
          <div style={{ position: "fixed", left: 0, right: 0, bottom: 0, zIndex: 30 }}>
            <div style={{ maxWidth: 560, margin: "0 auto", background: TINTA, borderTop: `3px solid ${MAIZ}`, padding: "10px 16px calc(10px + env(safe-area-inset-bottom))", display: "flex", flexDirection: "column", gap: 8 }}>
              {vista === "carrito" ? (
                cart.length > 0 && (
                  <button onClick={confirmar} disabled={enviando} style={{ ...btnPrimario, opacity: enviando ? 0.6 : 1 }}>
                    {enviando ? "Enviando tu pedido…" : pago === "mercadopago" ? `Pagar y confirmar · ${dinero(totalConEnvio)}` : `Confirmar pedido · ${dinero(totalConEnvio)}`}
                  </button>
                )
              ) : (
                piezasCarrito > 0 && (
                  <button onClick={() => { setVista("carrito"); window.scrollTo(0, 0); }} style={{ ...btnPrimario, display: "flex", justifyContent: "space-between", alignItems: "center", padding: "0 20px" }}>
                    <span>Ver mi pedido · {piezasCarrito}</span>
                    <span style={{ fontFamily: TICKET, fontWeight: 700, fontSize: 17, color: "#bff0c9", background: "#0f2a18", border: "2px solid #000", padding: "3px 8px" }}>{dinero(totalCarrito)}</span>
                  </button>
                )
              )}
              <nav style={{ display: "grid", gridTemplateColumns: "repeat(5, minmax(0, 1fr))", textAlign: "center" }}>
                {([
                  ["inicio", "Inicio"],
                  ["buscar", "Buscar"],
                  ["promos", "Promos"],
                  ["recetas", "Recetas"],
                  ["cuenta", "Mi cuenta"],
                ] as const).map(([id, label]) => {
                  const activo = (id === "inicio" && vista === "inicio") || (id === "recetas" && vista === "recetas") || (id === "promos" && (vista === "promos" || vista === "regalos")) || (id === "cuenta" && (vista === "cuenta" || vista === "pedidos"));
                  return (
                    <button
                      key={id}
                      onClick={() => {
                        if (id === "buscar") {
                          setVista("inicio");
                          setTimeout(() => buscarRef.current?.focus(), 50);
                        } else setVista(id);
                        window.scrollTo(0, 0);
                      }}
                      style={{ minHeight: 44, border: 0, background: "none", color: activo ? MAIZ : "rgba(255,248,231,0.78)", fontWeight: activo ? 800 : 600, fontSize: 13, cursor: "pointer", textDecoration: activo ? "underline" : "none", textUnderlineOffset: 5 }}
                    >
                      {label}
                    </button>
                  );
                })}
              </nav>
            </div>
          </div>
        )}
      </div>

      {detalle && (
        <Ficha
          p={detalle}
          precio={precio(detalle)}
          prod={prod}
          precioDe={precio}
          onCerrar={() => setDetalle(null)}
          onAgregar={(q, prep) => { agregar(detalle.name, q, prep); setDetalle(null); }}
          onAgregarExtra={(n) => { const p = prod(n); if (p) agregar(n, esFijo(p) ? 1 : 0.5); }}
        />
      )}

      {showLogin && (
        <Acceso
          modo={showLogin}
          logged={Boolean(userId)}
          nombre={nombre}
          onCerrar={() => setShowLogin(null)}
          onSalir={async () => { await salir(); setShowLogin(null); setVista("inicio"); }}
          onCuenta={() => { setShowLogin(null); setVista("cuenta"); window.scrollTo(0, 0); }}
          onListo={async (nombreCliente) => {
            setShowLogin(null);
            await cargarSesion();
            if (showLogin === "checkout") {
              const { data } = await supabase.auth.getUser();
              if (data?.user) {
                const { data: perfil } = await supabase.from("customer_profiles").select("customer_id").eq("id", data.user.id).maybeSingle();
                if (perfil?.customer_id) await crearPedido(data.user.id, perfil.customer_id, nombreCliente);
              }
            }
          }}
        />
      )}
    </div>
  );
}

// ───────────────────────── piezas ─────────────────────────

const inputStyle: React.CSSProperties = { minHeight: 50, borderRadius: 4, border: `2px solid ${TINTA}`, padding: "0 14px", fontSize: 16, background: "#fff", color: C.text, fontFamily: "inherit", width: "100%", boxSizing: "border-box" };
const errorStyle: React.CSSProperties = { background: "#fdecea", color: "#8a1c12", borderRadius: 12, padding: "12px 14px", fontSize: 14, fontWeight: 600 };

function Foto({ p, size, alto }: { p?: Product | null; size?: number; alto?: number }) {
  const w = size || "100%";
  const h = alto || size || 120;
  if (p?.image_url) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={p.image_url} alt={p.name} loading="lazy" style={{ width: w, height: h, objectFit: "cover", borderRadius: 10, display: "block", flexShrink: 0, background: C.photo }} />;
  }
  return (
    <div style={{ width: w, height: h, borderRadius: 10, background: C.photo, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center", color: C.primary, fontWeight: 800, fontSize: typeof w === "number" && w < 70 ? 16 : 26 }}>
      {(p?.name || "S").charAt(0)}
    </div>
  );
}

type InicioProps = {
  nombre: string;
  logged: boolean;
  ultimoPedido?: OrderRow;
  pedidosParaLealtad: number;
  tocaRegalo: boolean;
  faltaLealtad: number;
  avanceLealtad: number;
  paquetes: (typeof PAQUETES[number] & { total: number })[];
  categorias: string[];
  categoria: string | null;
  setCategoria: (c: string | null) => void;
  busqueda: string;
  setBusqueda: (b: string) => void;
  buscarRef: React.RefObject<HTMLInputElement | null>;
  lista: Product[];
  masPedidos: Product[];
  precio: (p: Product) => number;
  prod: (n: string) => Product | undefined;
  onAgregarPaquete: (pq: typeof PAQUETES[number]) => void;
  onAgregar: (n: string, q: number) => void;
  onDetalle: (p: Product) => void;
  onRepetir: (o: OrderRow) => void;
  chip: (on: boolean) => React.CSSProperties;
  h2: React.CSSProperties;
  kilosBolsa: number;
  rastreo: PedidoRastreo | null;
  onVerRastreo: () => void;
};

function Inicio(props: InicioProps) {
  const { nombre, logged, ultimoPedido, pedidosParaLealtad, tocaRegalo, faltaLealtad, avanceLealtad, paquetes, categorias, categoria, setCategoria, busqueda, setBusqueda, buscarRef, lista, masPedidos, precio, prod, onAgregarPaquete, onAgregar, onDetalle, onRepetir, chip, h2, kilosBolsa, rastreo, onVerRastreo } = props;
  const [agregado, setAgregado] = useState<string | null>(null);
  const avisar = (k: string) => { setAgregado(k); setTimeout(() => setAgregado((a) => (a === k ? null : a)), 1200); };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20, padding: "0 16px 0" }}>
      {/* Portada: el rótulo y la basculita que va sumando los kilos de la bolsa */}
      <div style={{ margin: "0 -16px", background: MAIZ, borderBottom: `3px solid ${TINTA}`, padding: "18px 16px 20px", display: "grid", gridTemplateColumns: "1fr 112px", gap: 8, alignItems: "end" }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 32, color: C.primary, textShadow: `2px 2px 0 ${PAPEL}` }}>{logged && nombre ? `Hola, ${nombre}.` : "¿Qué se va a asar hoy?"}</h1>
          <div style={{ marginTop: 8, fontSize: 14, fontWeight: 600, maxWidth: 260 }}>{logged && nombre ? "¿Qué se va a asar hoy? Arma tu pedido y te lo llevamos." : "Arma tu pedido y pasa por él ya listo, o te lo llevamos."}</div>
        </div>
        <div aria-hidden="true" style={{ position: "relative", height: 104 }}>
          <svg viewBox="0 0 140 70" style={{ position: "absolute", left: "50%", top: 0, width: 70, marginLeft: -35 }}>
            <path d="M22 34c0-16 22-26 50-26s46 8 46 24-20 26-50 26S22 50 22 34z" fill="#B3372B" stroke={TINTA} strokeWidth="4" />
            <path d="M36 34c2-10 16-16 34-16 20 0 34 5 34 14" fill="none" stroke={PAPEL} strokeWidth="5" strokeLinecap="round" />
            <ellipse cx="62" cy="38" rx="12" ry="7" fill="#F3B3A6" stroke={TINTA} strokeWidth="3" />
          </svg>
          <div className="redondo" style={{ position: "absolute", left: 4, right: 4, top: 26, height: 20, background: "linear-gradient(#f4f4f4,#b9b9b9)", border: `3px solid ${TINTA}` }} />
          <div style={{ position: "absolute", left: "50%", top: 44, width: 10, height: 14, marginLeft: -5, background: "#8d8d8d", border: `3px solid ${TINTA}` }} />
          <div style={{ position: "absolute", left: 10, right: 10, bottom: 0, height: 50, background: C.primary, border: `3px solid ${TINTA}`, display: "grid", placeItems: "center" }}>
            <b style={{ fontFamily: TICKET, fontSize: 17, color: "#bff0c9", background: "#0f2a18", padding: "2px 8px", border: `2px solid ${TINTA}` }}>{kilosBolsa.toFixed(1)} kg</b>
          </div>
        </div>
      </div>

      {rastreo && <AvisoRastreo pedido={rastreo} onVer={onVerRastreo} />}

      {logged && ultimoPedido && (ultimoPedido.order_items || []).some((it) => Number(it.price || 0) > 0) && (
        <div style={{ ...rotulo(C.card, C.text), padding: 16, display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ fontFamily: SLAB, fontSize: 20, lineHeight: 1.05, color: C.primary }}>Tu pedido de siempre</div>
          <div style={{ fontSize: 15, lineHeight: 1.6 }}>
            {(ultimoPedido.order_items || []).filter((it) => Number(it.price || 0) > 0 && it.product !== ENVIO_PRODUCTO).slice(0, 5).map((it, i) => (
              <div key={i}>{it.is_fixed_price_piece ? `${it.quantity || 1} pza` : kgTexto(Number(it.kilos || 0))} {it.product}</div>
            ))}
          </div>
          <button onClick={() => onRepetir(ultimoPedido)} style={{ minHeight: 52, ...rotulo(C.primary, PAPEL), boxShadow: `3px 3px 0 ${TINTA}`, fontWeight: 800, fontSize: 15, cursor: "pointer" }}>Pedir igual</button>
        </div>
      )}

      {!logged && (
        <div style={{ background: C.primary, color: PAPEL, border: `3px solid ${TINTA}`, borderRadius: 4, padding: 16, display: "flex", flexDirection: "column", gap: 4 }}>
          <div style={{ fontSize: 12, fontWeight: 700, opacity: 0.9 }}>Solo en tu primer pedido por la app</div>
          <div style={{ fontFamily: SLAB, fontSize: 25, lineHeight: 1.05, color: MAIZ }}>½ kilo de pastor de regalo</div>
          <div style={{ fontSize: 14, opacity: 0.92 }}>En compras desde ${MINIMO_REGALO} lo agregamos gratis a tu bolsa. Envío gratis.</div>
        </div>
      )}

      <input
        ref={buscarRef}
        value={busqueda}
        onChange={(e) => setBusqueda(e.target.value)}
        placeholder="Buscar: arrachera, bistec, chorizo…"
        aria-label="Buscar producto"
        style={{ ...inputStyle, border: `3px solid ${TINTA}`, fontWeight: 600 }}
      />

      <div style={{ display: "flex", gap: 8, overflowX: "auto", paddingBottom: 4, margin: "0 -16px", padding: "0 16px 4px" }}>
        <button onClick={() => setCategoria(null)} style={chip(!categoria && !busqueda)}>Inicio</button>
        {categorias.map((c) => (
          <button key={c} onClick={() => setCategoria(c)} style={chip(categoria === c)}>{c}</button>
        ))}
      </div>

      {categoria || busqueda ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <h2 style={h2}>{busqueda ? `Resultados para "${busqueda}"` : categoria}</h2>
          {lista.length === 0 && <div style={{ color: C.muted }}>No encontramos ese producto. Prueba con otra palabra.</div>}
          {lista.map((p) => (
            <Renglon key={p.id} p={p} precio={precio(p)} onDetalle={onDetalle} onAgregar={(q) => { onAgregar(p.name, q); avisar(p.id); }} agregado={agregado === p.id} />
          ))}
        </div>
      ) : (
        <>
          {/* Primero lo que la gente ya conoce y pide; los paquetes van después */}
          {masPedidos.filter((p) => p.image_url && !agotadoHoy(p)).length >= 3 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <h2 style={h2}>Lo que más se llevan</h2>
              <div className="riel-tp" style={{ display: "flex", gap: 12, overflowX: "auto", margin: "0 -16px", padding: "2px 16px 8px", scrollSnapType: "x mandatory" }}>
                {masPedidos.filter((p) => p.image_url && !agotadoHoy(p)).slice(0, 8).map((p) => {
                  const fijo = esFijo(p);
                  const ya = agregado === `riel-${p.id}`;
                  return (
                    <div key={p.id} style={{ flex: "none", width: 168, scrollSnapAlign: "start", ...rotulo(C.card, C.text), display: "flex", flexDirection: "column", overflow: "hidden" }}>
                      <button onClick={() => onDetalle(p)} aria-label={`Ver ${p.name}`} style={{ border: 0, padding: 0, background: "none", cursor: "pointer", borderBottom: `3px solid ${TINTA}`, display: "block" }}>
                        <Foto p={p} alto={112} />
                      </button>
                      <div style={{ padding: "9px 10px 10px", display: "flex", flexDirection: "column", gap: 6, flex: 1 }}>
                        <div style={{ fontFamily: SLAB, fontSize: 17, lineHeight: 1.05, color: C.primary }}>{p.name}</div>
                        <div style={{ fontFamily: TICKET, fontWeight: 700, fontSize: 16 }}>{dinero(precio(p))} <span style={{ fontFamily: "inherit", fontSize: 11, opacity: 0.7 }}>{fijo ? "la pieza" : "el kilo"}</span></div>
                        <button onClick={() => { onAgregar(p.name, fijo ? 1 : 0.5); avisar(`riel-${p.id}`); }} style={{ marginTop: "auto", minHeight: 40, background: ya ? C.green : MAIZ, color: ya ? PAPEL : TINTA, border: `3px solid ${TINTA}`, borderRadius: 4, boxShadow: `3px 3px 0 ${TINTA}`, fontWeight: 800, fontSize: 14, cursor: "pointer" }}>
                          {ya ? "✓ Agregado" : fijo ? "+ 1 pieza" : "+ medio kilo"}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {masPedidos.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <h2 style={h2}>Lo más pedido en Ezequiel Montes</h2>
              {masPedidos.map((p) => (
                <Renglon key={p.id} p={p} precio={precio(p)} onDetalle={onDetalle} onAgregar={(q) => { onAgregar(p.name, q); avisar(p.id); }} agregado={agregado === p.id} />
              ))}
            </div>
          )}

          {paquetes.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
                <h2 style={h2}>{finDeSemanaCerca() ? "Para este fin de semana" : "Paquetes listos para tu reunión"}</h2>
                <span style={{ fontSize: 13, color: C.muted }}>A precio de hoy</span>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 10 }}>
                {paquetes.map((pq) => (
                  <div key={pq.id} style={{ background: C.card, borderRadius: 14, border: `1px solid ${C.line}`, overflow: "hidden", display: "flex", flexDirection: "column" }}>
                    <Foto p={prod(pq.foto || pq.items[0].p) || prod(pq.items[0].p)} alto={90} />
                    <div style={{ padding: 10, display: "flex", flexDirection: "column", gap: 2, flex: 1 }}>
                      <div style={{ fontWeight: 800, fontSize: 14 }}>{pq.nombre}</div>
                      <div style={{ fontSize: 11, fontWeight: 700, color: pq.cocinado ? C.green : C.amberText }}>{pq.cocinado ? "Ya cocinada · lista para servir" : "Carne fresca · tú la cocinas en casa"}</div>
                      <div style={{ fontSize: 12, color: C.muted, flex: 1, lineHeight: 1.45 }}>
                        {pq.items.map((i) => {
                          const pr = prod(i.p);
                          const fijoPq = pr ? esFijo(pr) : false;
                          return (
                            <div key={i.p}>{fijoPq ? `${i.q} pza` : kgTexto(i.q)} {i.p.toLowerCase()} · {pr ? dinero(Number((precio(pr) * i.q).toFixed(2))) : ""}</div>
                          );
                        })}
                      </div>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 6 }}>
                        <span style={{ fontWeight: 800, fontSize: 15 }}>{dinero(Number(pq.total.toFixed(2)))}</span>
                        <button aria-label={`Agregar ${pq.nombre}`} onClick={() => { onAgregarPaquete(pq); avisar(pq.id); }} style={{ minWidth: 44, height: 44, borderRadius: 22, border: 0, background: agregado === pq.id ? C.green : C.primary, color: "#fff", fontSize: agregado === pq.id ? 14 : 22, fontWeight: 800, cursor: "pointer", padding: "0 10px" }}>
                          {agregado === pq.id ? "✓" : "+"}
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div style={{ background: C.soft, border: `1px solid ${C.line}`, borderRadius: 14, padding: 16, display: "flex", gap: 12, alignItems: "center" }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/icon-192.png" alt="" style={{ width: 56, height: 56, borderRadius: 28, background: "#fff", flexShrink: 0 }} />
            <div style={{ fontSize: 14, lineHeight: 1.45 }}>
              <b>Carne fresca del día, cortada por Sergio y su equipo desde 1976.</b> Si algo no te gusta, te lo cambiamos.
            </div>
          </div>
          <div style={{ fontSize: 13, color: C.muted, lineHeight: 1.6, textAlign: "center" }}>
            Lunes a sábado 7:30 am a 3:30 pm · Miércoles y domingo hasta 3:00 pm<br />
            Heroico Colegio Militar 122, Ezequiel Montes · <a href={`tel:+52${TEL_CARNICERIA}`} style={{ color: C.primary }}>441 118 5767</a>
          </div>
        </>
      )}
    </div>
  );
}

function Renglon({ p, precio, onDetalle, onAgregar, agregado }: { p: Product; precio: number; onDetalle: (p: Product) => void; onAgregar: (q: number) => void; agregado: boolean }) {
  const fijo = esFijo(p);
  const agotado = agotadoHoy(p);
  const [conMonto, setConMonto] = useState(false);
  const [otro, setOtro] = useState("");
  const porMonto = (m: number) => {
    if (!m || m <= 0 || precio <= 0) return;
    onAgregar(Number((m / precio).toFixed(3)));
    setConMonto(false);
    setOtro("");
  };
  const boton = (label: string, q: number) => (
    <button key={label} disabled={agotado} onClick={() => onAgregar(q)} style={{ flex: 1, minHeight: 40, borderRadius: 4, border: `2px solid ${TINTA}`, background: MAIZ, fontSize: 13, fontWeight: 800, color: TINTA, cursor: agotado ? "not-allowed" : "pointer" }}>{label}</button>
  );
  return (
    <div style={{ background: C.card, borderRadius: 4, border: `3px solid ${agregado ? C.green : TINTA}`, padding: 8, display: "flex", gap: 12, alignItems: "center", opacity: agotado ? 0.55 : 1 }}>
      <button onClick={() => { if (!agotado) onDetalle(p); }} style={{ border: 0, padding: 0, background: "none", cursor: "pointer" }} aria-label={`Ver ${p.name}`}>
        <Foto p={p} size={76} />
      </button>
      <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 6 }}>
        <button onClick={() => { if (!agotado) onDetalle(p); }} style={{ border: 0, padding: 0, background: "none", textAlign: "left", cursor: "pointer", color: C.text, display: "flex", justifyContent: "space-between", gap: 8 }}>
          <span style={{ fontWeight: 800, fontSize: 15 }}>{p.name}</span>
          <span style={{ fontFamily: TICKET, fontWeight: 700, fontSize: 14, whiteSpace: "nowrap" }}>{dinero(precio)}{fijo ? "" : "/kg"}</span>
        </button>
        {!agotado && esSobre(p) && (
          <div style={{ alignSelf: "flex-start", fontSize: 12, fontWeight: 800, color: C.amberText, background: C.amberSoft, border: `1px solid ${C.amberLine}`, borderRadius: 10, padding: "2px 8px" }}>
            Sobre pedido · tarda de 1 a 2 días · se paga por adelantado
          </div>
        )}
        {agotado ? (
          <div style={{ fontSize: 13, color: "#8a1c12", fontWeight: 700 }}>
            Se agotó por hoy ·{" "}
            <a href={`https://wa.me/52${TEL_CARNICERIA}?text=${encodeURIComponent(`Hola, vi en la tienda en línea que se agotó ${p.name}. ¿Cuándo vuelven a tener?`)}`} target="_blank" rel="noreferrer" style={{ color: C.primary, textDecoration: "underline" }}>Pregunta cuándo llega</a>
          </div>
        ) : agregado ? (
          <div style={{ fontSize: 13, color: C.green, fontWeight: 800, minHeight: 40, display: "flex", alignItems: "center" }}>✓ Agregado a tu pedido</div>
        ) : (
          conMonto ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ display: "flex", gap: 6 }}>
                {[100, 200, 300].map((m) => (
                  <button key={m} onClick={() => porMonto(m)} style={{ flex: 1, minHeight: 40, borderRadius: 20, border: `1px solid ${C.primary}`, background: C.primarySoft, color: C.primary, fontSize: 13, fontWeight: 800, cursor: "pointer" }}>${m}</button>
                ))}
              </div>
              <div style={{ display: "flex", gap: 6 }}>
                <input value={otro} onChange={(e) => setOtro(e.target.value.replace(/[^\d]/g, "").slice(0, 5))} inputMode="numeric" placeholder="Otro monto $" aria-label="Otro monto en pesos" style={{ flex: 1, minHeight: 40, borderRadius: 20, border: `1px solid ${C.line}`, padding: "0 12px", fontSize: 15, minWidth: 0 }} />
                <button onClick={() => porMonto(Number(otro))} style={{ minHeight: 40, padding: "0 14px", borderRadius: 20, border: 0, background: C.primary, color: "#fff", fontWeight: 800, cursor: "pointer" }}>Agregar</button>
                <button onClick={() => setConMonto(false)} aria-label="Cerrar monto" style={{ minHeight: 40, width: 40, borderRadius: 20, border: `1px solid ${C.line}`, background: "#fff", cursor: "pointer" }}>×</button>
              </div>
            </div>
          ) : (
            <div style={{ display: "flex", gap: 6 }}>
              {fijo ? [boton("+1 pieza", 1)] : [boton("½ kg", 0.5), boton("1 kg", 1), boton("2 kg", 2)]}
              {!fijo && (
                <button onClick={() => setConMonto(true)} aria-label="Pedir por monto en pesos" style={{ flex: 1, minHeight: 40, borderRadius: 4, border: `2px solid ${TINTA}`, background: PAPEL, fontSize: 13, fontWeight: 800, color: C.text, cursor: "pointer" }}>$ Monto</button>
              )}
            </div>
          )
        )}
      </div>
    </div>
  );
}

function Ficha({ p, precio, prod, precioDe, onCerrar, onAgregar, onAgregarExtra }: { p: Product; precio: number; prod: (n: string) => Product | undefined; precioDe: (p: Product) => number; onCerrar: () => void; onAgregar: (q: number, prep?: string) => void; onAgregarExtra: (n: string) => void }) {
  const fijo = esFijo(p);
  const [modo, setModo] = useState<"kilo" | "dinero" | "personas">("kilo");
  const [kg, setKg] = useState(1);
  const [monto, setMonto] = useState(150);
  const [personas, setPersonas] = useState(4);
  const [piezas, setPiezas] = useState(1);
  const [prep, setPrep] = useState<string>("");
  const conCorte = CATS_CON_CORTE.has(p.category || "");

  const qty = fijo ? piezas : modo === "kilo" ? kg : modo === "dinero" ? Number((monto / precio).toFixed(3)) : Number((personas * 0.25).toFixed(2));
  const total = precio * qty;
  const extras = ["Tortillas", "Salsa Chapoli", "carbon"].map((n) => prod(n)).filter((x): x is Product => Boolean(x) && x!.name !== p.name);

  const opt = (on: boolean): React.CSSProperties => ({ minHeight: 48, borderRadius: 12, border: on ? `2px solid ${C.primary}` : `1px solid ${C.line}`, background: on ? C.primarySoft : "#fff", color: on ? C.primary : C.text, fontWeight: on ? 800 : 500, fontSize: 15, cursor: "pointer" });

  return (
    <div role="dialog" aria-modal="true" aria-label={p.name} style={{ position: "fixed", inset: 0, zIndex: 50, background: "rgba(0,0,0,0.45)", display: "flex", alignItems: "flex-end", justifyContent: "center" }} onClick={onCerrar}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: "100%", maxWidth: 560, maxHeight: "92vh", overflowY: "auto", background: C.bg, borderRadius: "20px 20px 0 0", color: C.text }}>
        <div style={{ position: "relative" }}>
          <Foto p={p} alto={230} />
          <button onClick={onCerrar} aria-label="Cerrar" style={{ position: "absolute", top: 12, right: 12, width: 44, height: 44, borderRadius: 22, border: 0, background: C.soft, fontSize: 22, cursor: "pointer" }}>×</button>
        </div>
        <div style={{ padding: 16, display: "flex", flexDirection: "column", gap: 14 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 26, fontWeight: 900 }}>{p.name}</h2>
            <div style={{ fontSize: 22, fontWeight: 800, color: C.primary }}>{dinero(precio)} <span style={{ fontSize: 14, fontWeight: 500, color: C.muted }}>{fijo ? "por pieza" : "por kilo"}</span></div>
            {esSobre(p) && <div style={{ fontSize: 13, color: C.amberText, marginTop: 4 }}>Sobre pedido: tu pedido puede tardar de 1 a 2 días y se paga por adelantado (tarjeta o transferencia). Te confirmamos la entrega por WhatsApp.</div>}
          </div>

          {fijo ? (
            <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
              <button aria-label="Menos" onClick={() => setPiezas((n) => Math.max(1, n - 1))} style={{ width: 48, height: 48, borderRadius: 24, border: `1px solid ${C.line}`, background: "#fff", fontSize: 24, cursor: "pointer" }}>−</button>
              <span style={{ fontSize: 22, fontWeight: 800, minWidth: 60, textAlign: "center" }}>{piezas} pza</span>
              <button aria-label="Más" onClick={() => setPiezas((n) => n + 1)} style={{ width: 48, height: 48, borderRadius: 24, border: 0, background: C.primary, color: "#fff", fontSize: 24, cursor: "pointer" }}>+</button>
            </div>
          ) : (
            <>
              <div style={{ fontWeight: 800 }}>¿Cuánto quieres?</div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 6, background: "#efe8df", borderRadius: 12, padding: 4 }}>
                {([["kilo", "Por kilo"], ["dinero", "Por dinero"], ["personas", "Por personas"]] as const).map(([id, label]) => (
                  <button key={id} onClick={() => setModo(id)} style={{ minHeight: 44, borderRadius: 9, border: 0, background: modo === id ? "#fff" : "transparent", color: modo === id ? C.primary : C.muted, fontWeight: 800, fontSize: 14, cursor: "pointer" }}>{label}</button>
                ))}
              </div>
              {modo === "kilo" && (
                <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 8 }}>
                  {[0.5, 1, 1.5, 2].map((v) => <button key={v} onClick={() => setKg(v)} style={opt(kg === v)}>{kgTexto(v)}</button>)}
                </div>
              )}
              {modo === "kilo" && (
                <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 14, color: C.muted }}>
                  Otra cantidad:
                  <button aria-label="Menos ¼ kg" onClick={() => setKg((v) => Math.max(0.25, Number((v - 0.25).toFixed(2))))} style={{ width: 40, height: 40, borderRadius: 20, border: `1px solid ${C.line}`, background: "#fff", fontSize: 18, cursor: "pointer" }}>−</button>
                  <b style={{ color: C.text }}>{kgTexto(kg)}</b>
                  <button aria-label="Más ¼ kg" onClick={() => setKg((v) => Number((v + 0.25).toFixed(2)))} style={{ width: 40, height: 40, borderRadius: 20, border: `1px solid ${C.line}`, background: "#fff", fontSize: 18, cursor: "pointer" }}>+</button>
                </div>
              )}
              {modo === "dinero" && (
                <>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 8 }}>
                    {[100, 150, 200, 300].map((v) => <button key={v} onClick={() => setMonto(v)} style={opt(monto === v)}>${v}</button>)}
                  </div>
                  <div style={{ fontSize: 14, color: C.muted }}>Con ${monto} te tocan ≈ {Math.round((monto / precio) * 1000)} g</div>
                </>
              )}
              {modo === "personas" && (
                <>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 8 }}>
                    {[2, 4, 6, 8].map((v) => <button key={v} onClick={() => setPersonas(v)} style={opt(personas === v)}>{v === 8 ? "8+" : v}</button>)}
                  </div>
                  <div style={{ fontSize: 14, color: C.muted }}>Para {personas} personas te sugerimos {kgTexto(qty)} (≈ 250 g por persona)</div>
                </>
              )}
            </>
          )}

          {conCorte && (
            <>
              <div style={{ fontWeight: 800 }}>¿Cómo te lo preparamos?</div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                {PREPARACIONES.map((x) => (
                  <button key={x} onClick={() => setPrep((v) => (v === x ? "" : x))} style={{ ...opt(prep === x), minHeight: 40, borderRadius: 20, padding: "0 14px" }}>{x}</button>
                ))}
              </div>
            </>
          )}

          {!fijo && (
            <div style={{ background: C.soft, border: `1px solid ${C.line}`, borderRadius: 12, padding: 12, fontSize: 13, color: C.muted, lineHeight: 1.5 }}>
              <b style={{ color: C.text }}>Aprox. {dinero(Math.round(total * 0.95))} – {dinero(Math.round(total * 1.05))}.</b> Lo pesamos al preparar tu pedido y te mandamos por WhatsApp el peso y el total exacto.
            </div>
          )}

          {extras.length > 0 && (
            <>
              <div style={{ fontWeight: 800 }}>Va bien con</div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 8 }}>
                {extras.map((e) => (
                  <button key={e.id} onClick={() => onAgregarExtra(e.name)} style={{ background: "#fff", borderRadius: 12, border: `1px solid ${C.line}`, padding: 8, display: "flex", flexDirection: "column", gap: 4, cursor: "pointer", textAlign: "left", color: C.text }}>
                    <Foto p={e} alto={56} />
                    <span style={{ fontSize: 13, fontWeight: 600 }}>{e.name.charAt(0).toUpperCase() + e.name.slice(1)}</span>
                    <span style={{ fontSize: 13 }}>{dinero(precioDe(e))} · +</span>
                  </button>
                ))}
              </div>
            </>
          )}

          <button
            disabled={agotadoHoy(p)}
            onClick={() => onAgregar(qty, prep || undefined)}
            style={{ width: "100%", minHeight: 56, borderRadius: 28, border: 0, background: agotadoHoy(p) ? "#b9a79f" : C.primary, color: "#fff", fontSize: 16, fontWeight: 800, cursor: "pointer", marginBottom: 12 }}
          >
            {agotadoHoy(p) ? "Se agotó por hoy" : `Agregar · ${fijo ? "" : "aprox. "}${dinero(total)}`}
          </button>
        </div>
      </div>
    </div>
  );
}

function esSobre(p: Product) {
  return (p.availability || "siempre") === "sobre_pedido";
}

function Listo({ ultimo, zona, onSeguir, onPedidos }: { ultimo: { plan: Plan; regalo: boolean; nombre: string; whatsapp?: string }; zona: Zona; onSeguir: () => void; onPedidos: () => void }) {
  return (
    <div style={{ padding: "36px 20px", display: "flex", flexDirection: "column", gap: 14, alignItems: "center", textAlign: "center" }}>
      <div style={{ width: 84, height: 84, borderRadius: 42, background: C.greenSoft, display: "flex", alignItems: "center", justifyContent: "center" }}>
        <svg width="42" height="42" viewBox="0 0 24 24" fill="none" stroke={C.green} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12l5 5L20 7" /></svg>
      </div>
      <h1 style={{ margin: 0, fontSize: 28, fontWeight: 900 }}>¡Listo{ultimo.nombre ? `, ${ultimo.nombre.split(" ")[0]}` : ""}!</h1>
      <div style={{ fontSize: 16, lineHeight: 1.5 }}>Sergio ya recibió tu pedido. Te escribimos por WhatsApp cuando lo pesemos, con el total exacto.</div>
      <div style={{ width: "100%", boxSizing: "border-box", background: ultimo.plan.tarde ? C.amberSoft : C.greenSoft, borderRadius: 14, padding: 14, textAlign: "left" }}>
        <div style={{ fontWeight: 800 }}>{ultimo.plan.titulo}</div>
        <div style={{ fontSize: 14, color: C.muted }}>{zona === "recoger" ? "Heroico Colegio Militar 122, Ezequiel Montes" : ultimo.plan.detalle}</div>
      </div>
      {ultimo.regalo && (
        <div style={{ width: "100%", boxSizing: "border-box", background: C.primarySoft, borderRadius: 14, padding: 14, fontSize: 15, textAlign: "left" }}>🎁 Agregamos tu ½ kg de pastor de regalo.</div>
      )}
      <a
        href={`https://wa.me/52${TEL_CARNICERIA}?text=${encodeURIComponent(ultimo.whatsapp || "✅ PEDIDO HECHO EN EL SITIO WEB (ya está registrado en el sistema, no hay que volver a capturarlo).")}`}
        target="_blank"
        rel="noreferrer"
        style={{ width: "100%", boxSizing: "border-box", minHeight: 54, borderRadius: 27, background: "#25D366", color: "#fff", fontWeight: 800, fontSize: 16, display: "flex", alignItems: "center", justifyContent: "center", gap: 8, textDecoration: "none" }}
      >
        <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8s-.4-.1-.6.1-.7.8-.8 1-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.2-.4.3-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.3.8 3.2.6a2.7 2.7 0 0 0 1.8-1.2 2.2 2.2 0 0 0 .2-1.2c-.1-.1-.3-.2-.5-.3z" /></svg>
        Mandar mi pedido por WhatsApp
      </a>
      <a href={`tel:+52${TEL_CARNICERIA}`} style={{ color: C.primary, fontWeight: 700 }}>¿Dudas? Llámanos · 441 118 5767</a>
      <div style={{ display: "flex", gap: 10, width: "100%" }}>
        <button onClick={onPedidos} style={{ flex: 1, minHeight: 52, borderRadius: 26, border: `1px solid ${C.primary}`, background: "#fff", color: C.primary, fontWeight: 800, cursor: "pointer" }}>Mi cuenta</button>
        <button onClick={onSeguir} style={{ flex: 1, minHeight: 52, borderRadius: 26, border: 0, background: C.primary, color: "#fff", fontWeight: 800, cursor: "pointer" }}>Seguir comprando</button>
      </div>
    </div>
  );
}

function Acceso({ modo, logged, nombre, onCerrar, onSalir, onListo, onCuenta }: { modo: "menu" | "checkout"; logged: boolean; nombre: string; onCerrar: () => void; onSalir: () => void; onListo: (nombre: string) => void; onCuenta: () => void }) {
  const supabase = getSupabaseClient();
  const [paso, setPaso] = useState<"datos" | "codigo" | "clave">("datos");
  const [tipo, setTipo] = useState<"existente" | "nuevo">("existente");
  const [misDatos, setMisDatos] = useState<{ cid: string; nombre: string; direccion: string; tel: string } | null>(null);
  const [guardado, setGuardado] = useState("");

  useEffect(() => {
    if (!logged) return;
    (async () => {
      const { data } = await supabase.auth.getUser();
      if (!data?.user) return;
      const { data: perfil } = await supabase.from("customer_profiles").select("customer_id, phone").eq("id", data.user.id).maybeSingle();
      if (!perfil?.customer_id) return;
      const { data: cli } = await supabase.from("customers").select("name, address, phone").eq("id", perfil.customer_id).maybeSingle();
      setMisDatos({ cid: perfil.customer_id, nombre: cli?.name || "", direccion: cli?.address || "", tel: cli?.phone || perfil.phone || "" });
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [logged]);

  async function guardarDatos() {
    if (!misDatos) return;
    setErr("");
    setGuardado("");
    if (!misDatos.nombre.trim()) {
      setErr("Escribe tu nombre.");
      return;
    }
    setCargando(true);
    const { data } = await supabase.auth.getUser();
    const { error: e1 } = await supabase.from("customers").update({ name: misDatos.nombre.trim(), address: misDatos.direccion.trim() }).eq("id", misDatos.cid);
    if (data?.user) await supabase.from("customer_profiles").update({ full_name: misDatos.nombre.trim() }).eq("id", data.user.id);
    setCargando(false);
    if (e1) setErr("No se pudieron guardar tus datos. Intenta de nuevo.");
    else setGuardado("Listo, guardamos tus datos.");
  }
  const [nom, setNom] = useState("");
  const [tel, setTel] = useState("");
  const [codigo, setCodigo] = useState("");
  const [cargando, setCargando] = useState(false);
  const [err, setErr] = useState("");
  const [aviso, setAviso] = useState("");
  const [clave, setClave] = useState("");

  // Cuentas de antes: PIN de 4 dígitos (el que da la carnicería) o contraseña.
  async function entrarConClave() {
    setErr("");
    const limpio = tel.replace(/\D/g, "").slice(-10);
    if (limpio.length !== 10) {
      setErr("Escribe tu celular a 10 dígitos.");
      return;
    }
    if (!clave.trim()) {
      setErr("Escribe tu PIN o contraseña.");
      return;
    }
    setCargando(true);
    try {
      let ok = false;
      if (/^\d{4}$/.test(clave.trim())) {
        const res = await fetch("/api/portal/login-pin", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ phone: limpio, pin: clave.trim() }),
        });
        const r = await res.json().catch(() => ({}));
        if (res.ok && r?.success) {
          const { error } = await supabase.auth.signInWithPassword({ email: r.auth_email, password: r.auth_password });
          ok = !error;
        }
      }
      if (!ok) {
        const res = await fetch("/api/portal/buscar-email", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ phone: limpio }),
        });
        const r = await res.json().catch(() => ({}));
        const correos: string[] = [r?.email, ...((r?.alternatives as string[]) || [])].filter(Boolean);
        for (const correo of correos) {
          const { error } = await supabase.auth.signInWithPassword({ email: correo, password: clave });
          if (!error) {
            ok = true;
            break;
          }
        }
      }
      if (!ok) {
        setErr("Celular, PIN o contraseña incorrectos. Si no te acuerdas, mejor pide un código por WhatsApp.");
        setCargando(false);
        return;
      }
      setCargando(false);
      onListo("");
    } catch {
      setErr("Error de conexión. Intenta de nuevo.");
      setCargando(false);
    }
  }

  async function mandar() {
    setErr("");
    setAviso("");
    const limpio = tel.replace(/\D/g, "").slice(-10);
    if (limpio.length !== 10) {
      setErr("Escribe tu celular a 10 dígitos.");
      return;
    }
    if (tipo === "nuevo" && !nom.trim()) {
      setErr("Escribe tu nombre.");
      return;
    }
    setCargando(true);
    try {
      const res = await fetch("/api/portal/enviar-codigo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: limpio, purpose: "acceso", existente: tipo === "existente" }),
      });
      const r = await res.json();
      if (!res.ok || !r.success) {
        setErr(r.error || "No pudimos mandar el código.");
      } else if (r.disabled) {
        setPaso("clave");
        setErr("Por ahora entra con tu PIN o contraseña.");
      } else {
        setPaso("codigo");
        setCodigo("");
      }
    } catch {
      setErr("Error de conexión. Intenta de nuevo.");
    }
    setCargando(false);
  }

  async function entrar() {
    setErr("");
    if (codigo.length !== 6) {
      setErr("Escribe el código de 6 dígitos.");
      return;
    }
    setCargando(true);
    try {
      const res = await fetch("/api/portal/entrar-codigo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: tel, code: codigo, name: nom }),
      });
      const r = await res.json();
      if (!res.ok || !r.success) {
        setErr(r.error || "No pudimos entrar. Intenta de nuevo.");
        setCargando(false);
        return;
      }
      const { error } = await supabase.auth.signInWithPassword({ email: r.auth_email, password: r.auth_password });
      if (error) {
        setErr("No pudimos entrar. Intenta de nuevo.");
        setCargando(false);
        return;
      }
      setCargando(false);
      onListo(r.nombre || nom);
    } catch {
      setErr("Error de conexión. Intenta de nuevo.");
      setCargando(false);
    }
  }

  return (
    <div role="dialog" aria-modal="true" aria-label="Iniciar sesión" style={{ position: "fixed", inset: 0, zIndex: 60, background: "rgba(0,0,0,0.45)", display: "flex", alignItems: "flex-end", justifyContent: "center" }} onClick={onCerrar}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: "100%", maxWidth: 560, background: C.bg, borderRadius: "20px 20px 0 0", padding: "20px 16px calc(20px + env(safe-area-inset-bottom))", display: "flex", flexDirection: "column", gap: 12, color: C.text }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <h2 style={{ margin: 0, fontSize: 22, fontWeight: 900 }}>{logged ? `Hola, ${nombre}` : modo === "checkout" ? "Último paso" : "Iniciar sesión"}</h2>
          <button onClick={onCerrar} aria-label="Cerrar" style={{ width: 44, height: 44, borderRadius: 22, border: 0, background: C.soft, fontSize: 22, cursor: "pointer" }}>×</button>
        </div>

        {logged ? (
          <>
            {misDatos && (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ fontWeight: 800, fontSize: 16 }}>Mis datos</div>
                <label htmlFor="md-nom" style={{ fontSize: 14, fontWeight: 600 }}>Nombre</label>
                <input id="md-nom" value={misDatos.nombre} onChange={(e) => setMisDatos({ ...misDatos, nombre: e.target.value })} style={inputStyle} />
                <label htmlFor="md-dir" style={{ fontSize: 14, fontWeight: 600 }}>Dirección de entrega</label>
                <input id="md-dir" value={misDatos.direccion} onChange={(e) => setMisDatos({ ...misDatos, direccion: e.target.value })} placeholder="Calle, número, colonia y una referencia" style={inputStyle} />
                <div style={{ fontSize: 13, color: C.muted }}>Celular: <b>{misDatos.tel}</b> · para cambiarlo, pídelo en la carnicería al 441 118 5767.</div>
                {err && <div style={errorStyle}>{err}</div>}
                {guardado && <div style={{ ...errorStyle, background: C.greenSoft, color: "#1f5c3b" }}>{guardado}</div>}
                <button onClick={guardarDatos} disabled={cargando} style={{ minHeight: 52, borderRadius: 26, border: 0, background: C.primary, color: "#fff", fontWeight: 800, cursor: "pointer", opacity: cargando ? 0.6 : 1 }}>{cargando ? "Guardando…" : "Guardar mis datos"}</button>
              </div>
            )}
            <button onClick={onCuenta} style={{ minHeight: 52, borderRadius: 26, border: `1px solid ${C.primary}`, background: "#fff", color: C.primary, fontWeight: 800, cursor: "pointer" }}>Mi cuenta (puntos, crédito y pedidos)</button>
            <button onClick={onSalir} style={{ minHeight: 48, borderRadius: 24, border: 0, background: "none", color: C.muted, fontWeight: 700, cursor: "pointer" }}>Cerrar sesión</button>
          </>
        ) : paso === "datos" ? (
          <>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 6, background: "#efe8df", borderRadius: 12, padding: 4 }}>
              {([["existente", "Ya soy cliente"], ["nuevo", "Soy cliente nuevo"]] as const).map(([id, label]) => (
                <button key={id} onClick={() => { setTipo(id); setErr(""); }} style={{ minHeight: 46, borderRadius: 9, border: 0, background: tipo === id ? "#fff" : "transparent", color: tipo === id ? C.primary : C.muted, fontWeight: 800, fontSize: 14, cursor: "pointer" }}>{label}</button>
              ))}
            </div>
            <div style={{ fontSize: 15, color: C.muted, lineHeight: 1.5 }}>
              {tipo === "existente" ? "Solo tu celular: te reconocemos con tu registro y te mandamos un código por WhatsApp." : "Te mandamos un código por WhatsApp para confirmar tu número."}
            </div>
            {tipo === "nuevo" && (
              <>
                <label htmlFor="acc-nom" style={{ fontSize: 14, fontWeight: 600 }}>Tu nombre</label>
                <input id="acc-nom" value={nom} onChange={(e) => setNom(e.target.value)} autoComplete="name" style={inputStyle} />
              </>
            )}
            <label htmlFor="acc-tel" style={{ fontSize: 14, fontWeight: 600 }}>Tu celular (10 dígitos)</label>
            <input id="acc-tel" value={tel} onChange={(e) => setTel(e.target.value)} type="tel" inputMode="numeric" autoComplete="tel" style={inputStyle} />
            {err && <div style={errorStyle}>{err}</div>}
            <button onClick={mandar} disabled={cargando} style={{ minHeight: 56, borderRadius: 28, border: 0, background: C.primary, color: "#fff", fontSize: 16, fontWeight: 800, cursor: "pointer", opacity: cargando ? 0.6 : 1 }}>
              {cargando ? "Mandando…" : "Mandarme el código"}
            </button>
            {tipo === "existente" && (
              <button onClick={() => { setPaso("clave"); setErr(""); }} style={{ minHeight: 48, borderRadius: 24, border: `1px solid ${C.line}`, background: "#fff", color: C.primary, fontSize: 15, fontWeight: 700, cursor: "pointer" }}>Ya tengo contraseña: entrar con contraseña</button>
            )}
          </>
        ) : paso === "clave" ? (
          <>
            <div style={{ fontSize: 15, color: C.muted, lineHeight: 1.5 }}>Entra con tu celular y tu contraseña (o tu PIN de la carnicería).</div>
            <label htmlFor="cl-tel" style={{ fontSize: 14, fontWeight: 600 }}>Tu celular (10 dígitos)</label>
            <input id="cl-tel" value={tel} onChange={(e) => setTel(e.target.value)} type="tel" inputMode="numeric" autoComplete="tel" style={inputStyle} />
            <label htmlFor="cl-pw" style={{ fontSize: 14, fontWeight: 600 }}>PIN o contraseña</label>
            <input id="cl-pw" value={clave} onChange={(e) => setClave(e.target.value)} onKeyDown={(e) => e.key === "Enter" && entrarConClave()} type="password" autoComplete="current-password" style={inputStyle} />
            {err && <div style={errorStyle}>{err}</div>}
            <button onClick={entrarConClave} disabled={cargando} style={{ minHeight: 56, borderRadius: 28, border: 0, background: C.primary, color: "#fff", fontSize: 16, fontWeight: 800, cursor: "pointer", opacity: cargando ? 0.6 : 1 }}>
              {cargando ? "Entrando…" : modo === "checkout" ? "Entrar y confirmar pedido" : "Entrar"}
            </button>
            <button onClick={() => { setPaso("datos"); setErr(""); }} style={{ minHeight: 44, border: 0, background: "none", color: C.primary, fontWeight: 700, cursor: "pointer" }}>‹ No la recuerdo: mándame un código por WhatsApp</button>
          </>
        ) : (
          <>
            <div style={{ fontSize: 15, lineHeight: 1.5 }}>Escribe el código de 6 dígitos que te llegó por WhatsApp al <b>{tel}</b>. Lo manda &quot;Sergios carniceria&quot;.</div>
            <input
              value={codigo}
              onChange={(e) => setCodigo(e.target.value.replace(/\D/g, "").slice(0, 6))}
              onKeyDown={(e) => e.key === "Enter" && entrar()}
              inputMode="numeric"
              autoComplete="one-time-code"
              aria-label="Código"
              autoFocus
              style={{ ...inputStyle, minHeight: 64, textAlign: "center", letterSpacing: 10, fontSize: 28, fontWeight: 800, border: `2px solid ${C.primary}` }}
            />
            {err && <div style={errorStyle}>{err}</div>}
            {aviso && <div style={{ ...errorStyle, background: C.greenSoft, color: "#1f5c3b" }}>{aviso}</div>}
            <button onClick={entrar} disabled={cargando} style={{ minHeight: 56, borderRadius: 28, border: 0, background: C.primary, color: "#fff", fontSize: 16, fontWeight: 800, cursor: "pointer", opacity: cargando ? 0.6 : 1 }}>
              {cargando ? "Entrando…" : modo === "checkout" ? "Confirmar pedido" : "Entrar"}
            </button>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <button onClick={() => { setPaso("datos"); setErr(""); }} style={{ minHeight: 44, border: 0, background: "none", color: C.primary, fontWeight: 700, cursor: "pointer" }}>‹ Cambiar número</button>
              <button onClick={async () => { await mandar(); setAviso("Te mandamos un código nuevo."); }} disabled={cargando} style={{ minHeight: 44, border: 0, background: "none", color: C.primary, fontWeight: 700, textDecoration: "underline", cursor: "pointer" }}>Reenviar código</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ───────────────────────── Mi cuenta ─────────────────────────
// Todo lo del cliente en un solo lugar: puntos, crédito, adeudo, notas,
// pagos e historial de TODOS sus pedidos (mostrador, teléfono y app).
// Solo lee: no modifica notas, pagos ni pedidos.

type HistRow = OrderRow & {
  butcher_name?: string | null;
  delivery_arrived_at?: string | null;
  source: string | null;
  payment_status: string | null;
  discount_amount: number | null;
};
type NotaRow = {
  id: string;
  cxc_note_items?: { product: string | null; quantity: number | null; unit: string | null; price: number | null; line_total: number | null }[];
  note_number: string | null;
  note_date: string | null;
  due_date: string | null;
  total_amount: number | null;
  balance_due: number | null;
  status: string | null;
};
type PagoRow = {
  id: string;
  payment_date: string | null;
  amount: number | null;
  payment_method: string | null;
};

const POR_PAGINA = 30;

function fechaCorta(f: string | null, conDia = false) {
  if (!f) return "";
  const d = f.length <= 10 ? new Date(f + "T12:00:00") : new Date(f);
  return d.toLocaleDateString("es-MX", { ...(conDia ? { weekday: "short" } : {}), day: "numeric", month: "short", year: "numeric", timeZone: "America/Mexico_City" });
}

function totalPedido(o: HistRow) {
  const bruto = (o.order_items || []).reduce((a, it) => {
    const q = it.is_fixed_price_piece || it.sale_type === "pieza" ? Number(it.quantity || 0) : Number(it.kilos || 0);
    return a + Number(it.price || 0) * q;
  }, 0);
  return Math.max(0, bruto - Number(o.discount_amount || 0));
}

function etiquetaPedido(o: HistRow): { texto: string; fondo: string; color: string } {
  const azul = { fondo: C.primarySoft, color: C.primary };
  if (o.status === "cancelado" || o.payment_status === "cancelado") return { texto: "Cancelado", fondo: "#eee", color: "#666" };
  if (o.delivery_status === "en_camino" && o.delivery_arrived_at) return { texto: "¡Ya está afuera!", fondo: C.green, color: "#fff" };
  if (o.delivery_status === "en_camino") return { texto: "En camino", ...azul };
  if (o.status === "nuevo" || o.status === "pendiente") return { texto: "Pendiente de preparación", fondo: C.amberSoft, color: C.amberText };
  if (o.status === "proceso") return { texto: "En preparación", ...azul };
  if (o.delivery_status === "entregado" || o.status === "entregado") {
    if (o.payment_status === "credito_autorizado") return { texto: "A crédito", fondo: C.amberSoft, color: C.amberText };
    return { texto: o.payment_status === "pagado" ? "Pagado" : "Entregado", fondo: C.greenSoft, color: "#1f5c3b" };
  }
  if (o.source === "cliente" || o.source === "app_cliente") return { texto: "Listo", fondo: C.greenSoft, color: "#1f5c3b" };
  if (o.payment_status === "credito_autorizado") return { texto: "A crédito", fondo: C.amberSoft, color: C.amberText };
  if (o.payment_status === "pagado") return { texto: "Pagado", fondo: C.greenSoft, color: "#1f5c3b" };
  return { texto: "Listo", ...azul };
}

// El cliente puede cancelar solo si nadie ha empezado a prepararlo y no está pagado.
function sePuedeCancelar(o: HistRow) {
  return (o.source === "cliente" || o.source === "app_cliente") && (o.status === "nuevo" || o.status === "pendiente") && !o.butcher_name && !o.payment_status;
}

function origenPedido(s: string | null) {
  if (s === "cliente" || s === "app_cliente") return "En línea";
  if (s === "telefono") return "Por teléfono";
  return "En tienda";
}

function MiCuenta({ customerId, aviso, onEntrar, onRepetir, onMisDatos, onSalir, rastreo }: { rastreo?: PedidoRastreo | null; customerId: string | null; aviso: string; onEntrar: () => void; onRepetir: (o: OrderRow) => void; onMisDatos: () => void; onSalir: () => void }) {
  const supabase = getSupabaseClient();
  const [cargando, setCargando] = useState(true);
  const [info, setInfo] = useState<{ nombre: string; credito: boolean; limite: number; dias: number; puntos: number; tipo: string }>({ nombre: "", credito: false, limite: 0, dias: 0, puntos: 0, tipo: "menudeo" });
  const [notas, setNotas] = useState<NotaRow[]>([]);
  const [pagos, setPagos] = useState<PagoRow[]>([]);
  const [hist, setHist] = useState<HistRow[]>([]);
  const [hayMas, setHayMas] = useState(false);
  const [cargandoMas, setCargandoMas] = useState(false);
  const [verPagadas, setVerPagadas] = useState(false);
  const [abierto, setAbierto] = useState<string | null>(null);
  const [porCancelar, setPorCancelar] = useState<string | null>(null);
  const [cancelando, setCancelando] = useState(false);
  const [avisoCancel, setAvisoCancel] = useState<{ ok: boolean; t: string } | null>(null);
  // Tarjeta de cliente: QR "CLI-<id>", el mismo formato que ya lee el escáner de Caja
  const [qrCliente, setQrCliente] = useState("");
  const [qrGrande, setQrGrande] = useState(false);
  useEffect(() => {
    if (!customerId) { setQrCliente(""); return; }
    QRCode.toDataURL(`CLI-${customerId}`, { width: 480, margin: 1, errorCorrectionLevel: "M" }).then(setQrCliente).catch(() => setQrCliente(""));
  }, [customerId]);

  async function cancelarPedido(o: HistRow) {
    if (!customerId) return;
    setCancelando(true);
    setAvisoCancel(null);
    // Solo se cancela si sigue sin tomarse y sin pagar en este momento (por si el carnicero lo tomó hace un segundo).
    const { data, error } = await supabase
      .from("orders")
      .update({ status: "cancelado", payment_status: "cancelado", canceled_at: new Date().toISOString(), cancel_reason: "Cancelado por el cliente desde la tienda en línea", cancelled_by: "Cliente (tienda en línea)" })
      .eq("id", o.id)
      .eq("customer_id", customerId)
      .in("status", ["nuevo", "pendiente"])
      .is("butcher_name", null)
      .is("payment_status", null)
      .select("id");
    if (error || !data || data.length === 0) {
      setAvisoCancel({ ok: false, t: "Ya no se pudo cancelar: tu pedido ya está en preparación. Llámanos al 441 118 5767." });
    } else {
      setAvisoCancel({ ok: true, t: "Tu pedido quedó cancelado." });
    }
    setPorCancelar(null);
    setCancelando(false);
    await cargar(customerId);
  }

  // Mientras haya un pedido en curso, el estado se actualiza solo cada 45 segundos.
  useEffect(() => {
    if (!customerId) return;
    const enCurso = hist.some((o) => o.status === "nuevo" || o.status === "pendiente" || o.status === "proceso" || o.delivery_status === "en_camino");
    if (!enCurso) return;
    const t = setInterval(async () => {
      const { data } = await supabase.from("orders").select(SEL_PEDIDO).eq("customer_id", customerId).order("created_at", { ascending: false }).range(0, POR_PAGINA - 1);
      const frescos = (data as unknown as HistRow[]) || [];
      if (frescos.length > 0) setHist((h) => [...frescos, ...h.slice(frescos.length)]);
    }, 45000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerId, hist]);
  const [notaAbierta, setNotaAbierta] = useState<string | null>(null);
  const [cobros, setCobros] = useState<Record<string, { amount: number; payment_method: string | null; created_at: string }[]>>({});
  const [verClave, setVerClave] = useState(false);
  const [verAbonos, setVerAbonos] = useState(false);
  const [verPedidos, setVerPedidos] = useState(false);
  const [abrioPedidosSolo, setAbrioPedidosSolo] = useState(false);
  // Saldo a favor (monedero). Solo se muestra si el servidor dice que este cliente ya lo tiene activo.
  const [saldo, setSaldo] = useState<{ saldo: number; movimientos: { id: string; tipo: string; monto: number; nota: string | null; created_at: string }[]; tiene_pin: boolean; bono_pct: number; bono_minimo: number; puntos_por_100: number ; datos_transferencia: string; tarjeta_en_linea: boolean; bono_pct_tarjeta: number; recarga_linea: { monto: number; estado: string; motivo: string | null } | null } | null>(null);
  const [verSaldoMovs, setVerSaldoMovs] = useState(false);
  const [verPin, setVerPin] = useState(false);
  const [pin1, setPin1] = useState("");
  const [pin2, setPin2] = useState("");
  const [msgPin, setMsgPin] = useState<{ ok: boolean; t: string } | null>(null);
  const [guardandoPin, setGuardandoPin] = useState(false);
  async function llamarSaldo(extra: Record<string, unknown>) {
    const { data } = await supabase.auth.getSession();
    const token = data?.session?.access_token;
    if (!token) return null;
    const res = await fetch("/api/tienda/saldo", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ access_token: token, ...extra }) });
    const r = await res.json().catch(() => ({}));
    return { ok: res.ok, r };
  }
  useEffect(() => {
    if (!customerId) { setSaldo(null); return; }
    (async () => {
      try {
        const x = await llamarSaldo({});
        if (x?.ok && x.r?.visible) setSaldo({ saldo: Number(x.r.saldo || 0), movimientos: x.r.movimientos || [], tiene_pin: Boolean(x.r.tiene_pin), bono_pct: Number(x.r.bono_pct || 0), bono_minimo: Number(x.r.bono_minimo || 0), puntos_por_100: Number(x.r.puntos_por_100 || 0) , datos_transferencia: String(x.r.datos_transferencia || ""), tarjeta_en_linea: Boolean(x.r.tarjeta_en_linea), bono_pct_tarjeta: Number(x.r.bono_pct_tarjeta || 0), recarga_linea: x.r.recarga_linea || null });
      } catch {
        /* sin saldo visible */
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerId]);
  // Cobro con saldo que Caja está pidiendo autorizar en este momento
  const [cobro, setCobro] = useState<{ id: string; monto: number; caja: number; canje?: { puntos: number; regalo: string } } | null>(null);
  const [pinCobro, setPinCobro] = useState("");
  const [pinCobro2, setPinCobro2] = useState("");
  const [msgCobro, setMsgCobro] = useState<{ ok: boolean; t: string } | null>(null);
  const [autorizando, setAutorizando] = useState(false);
  const saldoVisible = Boolean(saldo);
  useEffect(() => {
    if (!saldoVisible) return;
    let vivo = true;
    const revisar = async () => {
      try {
        if (typeof document !== "undefined" && document.hidden) return;
        const x = await llamarSaldo({ solo_pendiente: true });
        if (!vivo || !x?.ok) return;
        const cj = x.r?.canje || null;
        const p = x.r?.pendiente || (cj ? { id: cj.id, monto: 0, caja: cj.caja, canje: { puntos: Number(cj.puntos), regalo: String(cj.regalo || "") } } : null);
        setCobro((actual) => (p ? (actual?.id === p.id ? actual : { id: p.id, monto: Number(p.monto), caja: Number(p.caja), canje: p.canje }) : (actual && !autorizandoRef.current ? null : actual)));
      } catch { /* se reintenta */ }
    };
    revisar();
    const t = setInterval(revisar, 3000);
    return () => { vivo = false; clearInterval(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saldoVisible]);
  const autorizandoRef = useRef(false);
  async function refrescarSaldo() {
    const x = await llamarSaldo({});
    if (x?.ok && x.r?.visible) setSaldo((s0) => (s0 ? { ...s0, saldo: Number(x.r.saldo || 0), movimientos: x.r.movimientos || [], tiene_pin: Boolean(x.r.tiene_pin), datos_transferencia: String(x.r.datos_transferencia || ""), tarjeta_en_linea: Boolean(x.r.tarjeta_en_linea), bono_pct_tarjeta: Number(x.r.bono_pct_tarjeta || 0), recarga_linea: x.r.recarga_linea || null } : s0));
  }
  async function autorizarCobro() {
    if (!cobro || autorizando) return;
    setMsgCobro(null);
    if (!/^\d{4}$/.test(pinCobro)) return setMsgCobro({ ok: false, t: "Escribe tu PIN de 4 números." });
    setAutorizando(true);
    autorizandoRef.current = true;
    try {
      if (saldo && !saldo.tiene_pin) {
        if (pinCobro !== pinCobro2) { setMsgCobro({ ok: false, t: "Los dos PIN no son iguales." }); return; }
        const c = await llamarSaldo({ accion: "pin", pin: pinCobro });
        if (!c?.ok) { setMsgCobro({ ok: false, t: c?.r?.error || "No se pudo guardar tu PIN." }); return; }
        setSaldo((s0) => (s0 ? { ...s0, tiene_pin: true } : s0));
      }
      const x = await llamarSaldo({ accion: "autorizar", solicitud_id: cobro.id, pin: pinCobro, tipo: cobro.canje ? "canje" : "saldo" });
      if (!x) { setMsgCobro({ ok: false, t: "Tu sesión expiró. Vuelve a entrar." }); return; }
      if (!x.ok) { setMsgCobro({ ok: false, t: x.r?.error || "No se pudo autorizar." }); setPinCobro(""); return; }
      setMsgCobro({ ok: true, t: cobro.canje ? "✅ Listo, tus puntos ya se descontaron de tu compra." : "✅ Pago autorizado. ¡Gracias por tu compra!" });
      setPinCobro(""); setPinCobro2("");
      await refrescarSaldo();
      setTimeout(() => { setCobro(null); setMsgCobro(null); }, 3500);
    } catch {
      setMsgCobro({ ok: false, t: "Error de conexión. Intenta de nuevo." });
    } finally {
      setAutorizando(false);
      autorizandoRef.current = false;
    }
  }
  async function rechazarCobro() {
    if (!cobro) return;
    try { await llamarSaldo({ accion: "rechazar", solicitud_id: cobro.id, tipo: cobro.canje ? "canje" : "saldo" }); } catch { /* caduca solo */ }
    setCobro(null); setMsgCobro(null); setPinCobro(""); setPinCobro2("");
  }

  // Recarga por transferencia: el cliente avisa y Sergio la confirma
  const [verRecarga, setVerRecarga] = useState(false);
  const [montoRecarga, setMontoRecarga] = useState("");
  const [msgRecarga, setMsgRecarga] = useState("");
  const [enviandoRecarga, setEnviandoRecarga] = useState(false);
  async function avisarRecarga() {
    const m = Number(montoRecarga);
    if (!m || m < 100) { setMsgRecarga("Escribe cuánto transferiste (mínimo $100)."); return; }
    setEnviandoRecarga(true); setMsgRecarga("");
    try {
      const x = await llamarSaldo({ accion: "avisar_recarga", monto: m });
      if (!x?.ok) setMsgRecarga(x?.r?.error || "No se pudo registrar. Intenta de nuevo.");
      else { setMontoRecarga(""); setVerRecarga(false); await refrescarSaldo(); }
    } catch { setMsgRecarga("Error de conexión. Intenta de nuevo."); }
    setEnviandoRecarga(false);
  }

  // Varias cuentas con un mismo usuario (su cuenta y las de sus negocios)
  const [cuentas, setCuentas] = useState<{ id: string; nombre: string }[]>([]);
  const [cambiandoCuenta, setCambiandoCuenta] = useState("");
  async function llamarCuentas(extra: Record<string, unknown>) {
    const { data } = await supabase.auth.getSession();
    const token = data?.session?.access_token;
    if (!token) return null;
    const res = await fetch("/api/tienda/cuentas", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ access_token: token, ...extra }) });
    return { ok: res.ok, r: await res.json().catch(() => ({})) };
  }
  useEffect(() => {
    if (!customerId) { setCuentas([]); return; }
    (async () => { try { const x = await llamarCuentas({}); setCuentas(x?.ok ? x.r?.cuentas || [] : []); } catch { setCuentas([]); } })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerId]);
  async function cambiarCuenta(id: string) {
    if (cambiandoCuenta || id === customerId) return;
    setCambiandoCuenta(id);
    const x = await llamarCuentas({ accion: "cambiar", customer_id: id });
    if (x?.ok) { window.location.href = "/pedir?cuenta=1"; return; }
    setCambiandoCuenta("");
    alert(x?.r?.error || "No se pudo cambiar de cuenta.");
  }

  // Recarga con tarjeta: liga de Mercado Pago
  const [verTarjeta, setVerTarjeta] = useState(false);
  const [montoTarjeta, setMontoTarjeta] = useState("");
  const [msgTarjeta, setMsgTarjeta] = useState("");
  const [abriendoPago, setAbriendoPago] = useState(false);
  async function pagarRecargaConTarjeta() {
    const m = Number(montoTarjeta);
    if (!m || m < 100) { setMsgTarjeta("El mínimo para recargar es $100."); return; }
    setAbriendoPago(true); setMsgTarjeta("");
    try {
      const x = await llamarSaldo({ accion: "recarga_tarjeta", monto: m });
      if (x?.ok && x.r?.init_point) { window.location.href = x.r.init_point; return; }
      setMsgTarjeta(x?.r?.error || "No se pudo abrir el pago. Intenta de nuevo.");
    } catch { setMsgTarjeta("Error de conexión. Intenta de nuevo."); }
    setAbriendoPago(false);
  }

  async function guardarPin() {
    setMsgPin(null);
    if (!/^\d{4}$/.test(pin1)) return setMsgPin({ ok: false, t: "El PIN debe tener 4 números." });
    if (pin1 !== pin2) return setMsgPin({ ok: false, t: "Los dos PIN no son iguales." });
    setGuardandoPin(true);
    try {
      const x = await llamarSaldo({ accion: "pin", pin: pin1 });
      if (!x) setMsgPin({ ok: false, t: "Tu sesión expiró. Vuelve a entrar." });
      else if (!x.ok) setMsgPin({ ok: false, t: x.r?.error || "No se pudo guardar." });
      else {
        setMsgPin({ ok: true, t: "Listo, tu PIN para pagos quedó guardado ✅" });
        setPin1("");
        setPin2("");
        setSaldo((s0) => (s0 ? { ...s0, tiene_pin: true } : s0));
      }
    } catch {
      setMsgPin({ ok: false, t: "Error de conexión. Intenta de nuevo." });
    }
    setGuardandoPin(false);
  }
  // null = todavía no se sabe; false = aún no crea su contraseña
  const [tieneClave, setTieneClave] = useState<boolean | null>(null);
  const [claveDespues, setClaveDespues] = useState(false);
  useEffect(() => {
    if (!customerId) return;
    (async () => {
      try {
        const { data } = await supabase.auth.getSession();
        const token = data?.session?.access_token;
        if (!token) return;
        const res = await fetch("/api/portal/actualizar-mi-password", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ access_token: token, check: true }) });
        const r = await res.json().catch(() => ({}));
        if (res.ok && typeof r?.tiene === "boolean") setTieneClave(r.tiene);
      } catch {
        /* si falla, simplemente no se muestra el aviso */
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerId]);
  // Si hay un pedido en curso, la lista de pedidos se abre sola para que vea su estado
  useEffect(() => {
    if (abrioPedidosSolo) return;
    if (hist.some((o) => o.status === "nuevo" || o.status === "pendiente" || o.status === "proceso" || o.delivery_status === "en_camino")) {
      setVerPedidos(true);
      setAbrioPedidosSolo(true);
    }
  }, [hist, abrioPedidosSolo]);
  const [clave1, setClave1] = useState("");
  const [clave2, setClave2] = useState("");
  const [msgClave, setMsgClave] = useState<{ ok: boolean; t: string } | null>(null);
  const [guardandoClave, setGuardandoClave] = useState(false);

  async function abrirPedido(id: string) {
    const nuevo = abierto === id ? null : id;
    setAbierto(nuevo);
    if (nuevo && !cobros[nuevo]) {
      const { data } = await supabase
        .from("cash_movements")
        .select("amount, payment_method, created_at, is_cancelled")
        .eq("reference_id", nuevo)
        .eq("type", "venta");
      const vivos = ((data as { amount: number; payment_method: string | null; created_at: string; is_cancelled: boolean | null }[]) || []).filter((m) => !m.is_cancelled);
      setCobros((c) => ({ ...c, [nuevo]: vivos }));
    }
  }

  async function cambiarClave() {
    setMsgClave(null);
    if (clave1.length < 6) return setMsgClave({ ok: false, t: "Mínimo 6 caracteres." });
    if (clave1 !== clave2) return setMsgClave({ ok: false, t: "Las dos contraseñas no son iguales." });
    setGuardandoClave(true);
    try {
      const { data } = await supabase.auth.getSession();
      const token = data?.session?.access_token;
      if (!token) {
        setMsgClave({ ok: false, t: "Tu sesión expiró. Vuelve a entrar." });
      } else {
        const res = await fetch("/api/portal/actualizar-mi-password", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ access_token: token, new_password: clave1 }),
        });
        const r = await res.json().catch(() => ({}));
        if (!res.ok) setMsgClave({ ok: false, t: r?.error || "No se pudo cambiar." });
        else {
          setMsgClave({ ok: true, t: "Listo, ya puedes entrar con tu contraseña ✅" });
          setTieneClave(true);
          setClave1("");
          setClave2("");
        }
      }
    } catch {
      setMsgClave({ ok: false, t: "Error de conexión. Intenta de nuevo." });
    }
    setGuardandoClave(false);
  }

  const SEL_PEDIDO = "id, created_at, status, delivery_status, delivery_arrived_at, delivery_date, source, payment_status, discount_amount, butcher_name, order_items(product, kilos, quantity, price, sale_type, is_fixed_price_piece)";

  useEffect(() => {
    if (customerId) cargar(customerId);
    else setCargando(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerId]);

  async function cargar(cid: string) {
    setCargando(true);
    // Notas de crédito: se traen todas por bloques (sin tope que corte datos).
    const todasNotas: NotaRow[] = [];
    for (let desde = 0; desde < 20000; desde += 1000) {
      const { data } = await supabase
        .from("cxc_notes")
        .select("id, note_number, note_date, due_date, total_amount, balance_due, status, cxc_note_items(product, quantity, unit, price, line_total)")
        .eq("customer_id", cid)
        .order("note_date", { ascending: false })
        .order("created_at", { ascending: false })
        .range(desde, desde + 999);
      const bloque = (data as NotaRow[]) || [];
      todasNotas.push(...bloque);
      if (bloque.length < 1000) break;
    }
    const [{ data: cli }, { data: lealtad }, { data: pgs }, { data: ords }] = await Promise.all([
      supabase.from("customers").select("name, credit_enabled, credit_limit, credit_days, customer_type").eq("id", cid).maybeSingle(),
      supabase.from("loyalty_accounts").select("points_balance").eq("customer_id", cid).maybeSingle(),
      supabase.from("cxc_payments").select("id, payment_date, amount, payment_method").eq("customer_id", cid).order("payment_date", { ascending: false }).order("created_at", { ascending: false }).limit(10),
      supabase.from("orders").select(SEL_PEDIDO).eq("customer_id", cid).order("created_at", { ascending: false }).range(0, POR_PAGINA - 1),
    ]);
    setInfo({
      nombre: cli?.name || "",
      credito: Boolean(cli?.credit_enabled),
      limite: Number(cli?.credit_limit || 0),
      dias: Number(cli?.credit_days || 0),
      puntos: Number(lealtad?.points_balance || 0),
      tipo: cli?.customer_type || "menudeo",
    });
    setNotas(todasNotas.filter((n) => n.status !== "cancelada"));
    setPagos((pgs as PagoRow[]) || []);
    const lista = (ords as unknown as HistRow[]) || [];
    setHist(lista);
    setHayMas(lista.length === POR_PAGINA);
    setCargando(false);
  }

  async function verMas() {
    if (!customerId) return;
    setCargandoMas(true);
    const { data } = await supabase
      .from("orders")
      .select(SEL_PEDIDO)
      .eq("customer_id", customerId)
      .order("created_at", { ascending: false })
      .range(hist.length, hist.length + POR_PAGINA - 1);
    const lista = (data as unknown as HistRow[]) || [];
    setHist((h) => [...h, ...lista]);
    setHayMas(lista.length === POR_PAGINA);
    setCargandoMas(false);
  }

  if (!customerId) {
    return (
      <div style={{ padding: 24, display: "flex", flexDirection: "column", gap: 14, alignItems: "center", textAlign: "center" }}>
        {aviso && <div style={{ ...errorStyle, background: C.greenSoft, color: "#1f5c3b", width: "100%", boxSizing: "border-box" }}>{aviso}</div>}
        <div style={{ fontSize: 20, fontWeight: 800 }}>Entra a tu cuenta</div>
        <div style={{ color: C.muted, lineHeight: 1.5 }}>Ve tus puntos, tu crédito, lo que debes y todos tus pedidos. Solo con tu celular y un código por WhatsApp.</div>
        <button onClick={onEntrar} style={{ minHeight: 52, padding: "0 28px", borderRadius: 26, border: 0, background: C.primary, color: "#fff", fontWeight: 800, cursor: "pointer" }}>Iniciar sesión</button>
      </div>
    );
  }

  if (cargando) return <div style={{ padding: 40, textAlign: "center", color: C.muted }}>Cargando tu cuenta…</div>;

  const hoy = hoyMX();
  const abiertas = notas.filter((n) => Number(n.balance_due || 0) > 0);
  const pagadas = notas.filter((n) => Number(n.balance_due || 0) <= 0);
  const adeudo = abiertas.reduce((a, n) => a + Number(n.balance_due || 0), 0);
  const vencidas = abiertas.filter((n) => n.due_date && n.due_date < hoy);
  const disponible = Math.max(0, info.limite - adeudo);
  const tarjeta: React.CSSProperties = { background: C.card, borderRadius: 16, border: `1px solid ${C.line}`, padding: 14, display: "flex", flexDirection: "column", gap: 10 };
  const titulo: React.CSSProperties = { fontWeight: 800, fontSize: 17 };

  return (
    <div style={{ padding: 16, display: "flex", flexDirection: "column", gap: 14 }}>
      {aviso && <div style={{ ...errorStyle, background: C.greenSoft, color: "#1f5c3b" }}>{aviso}</div>}
      <div>
        <h1 style={{ margin: 0, fontSize: 24, fontWeight: 800 }}>Hola{info.nombre ? `, ${info.nombre.split(" ")[0]}` : ""}</h1>
        <div style={{ color: C.muted, fontSize: 14 }}>{info.nombre}{info.tipo === "mayoreo" ? " · Cliente de mayoreo" : ""}</div>
      </div>

      {rastreo && <RastreoPedido pedido={rastreo} />}

      {/* Primero: crear contraseña (no bloquea; puede seguir entrando con código) */}
      {tieneClave === false && !claveDespues && (
        <div style={{ ...tarjeta, border: `2px solid ${C.primary}` }}>
          <div style={titulo}>🔒 Crea tu contraseña</div>
          <div style={{ fontSize: 14, color: C.muted, lineHeight: 1.5 }}>Así entras más rápido la próxima vez, sin esperar el código de WhatsApp.</div>
            <input type="password" value={clave1} onChange={(e) => setClave1(e.target.value)} placeholder="Nueva contraseña (mínimo 6)" autoComplete="new-password" style={inputStyle} />
            <input type="password" value={clave2} onChange={(e) => setClave2(e.target.value)} placeholder="Repítela" autoComplete="new-password" style={inputStyle} />
            {msgClave && <div style={{ ...errorStyle, ...(msgClave.ok ? { background: C.greenSoft, color: "#1f5c3b" } : {}) }}>{msgClave.t}</div>}
          <button onClick={cambiarClave} disabled={guardandoClave} style={{ minHeight: 48, borderRadius: 24, border: 0, background: C.primary, color: "#fff", fontWeight: 800, cursor: "pointer", opacity: guardandoClave ? 0.6 : 1 }}>{guardandoClave ? "Guardando…" : "Guardar mi contraseña"}</button>
          <button onClick={() => setClaveDespues(true)} style={{ minHeight: 40, border: 0, background: "none", color: C.muted, fontWeight: 700, cursor: "pointer" }}>Ahora no</button>
        </div>
      )}

      {/* Tarjeta de cliente con QR */}
      {qrCliente && (
        <button onClick={() => setQrGrande((v) => !v)} style={{ border: 0, textAlign: "left", cursor: "pointer", background: C.primary, color: "#fff", borderRadius: 18, padding: 16, display: "flex", flexDirection: qrGrande ? "column" : "row", alignItems: "center", gap: 14 }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={qrCliente} alt="Código QR de cliente" style={{ width: qrGrande ? "min(280px, 80vw)" : 96, height: "auto", borderRadius: 10, background: "#fff", padding: 6, flexShrink: 0 }} />
          <div style={{ display: "flex", flexDirection: "column", gap: 4, alignItems: qrGrande ? "center" : "flex-start", textAlign: qrGrande ? "center" : "left" }}>
            <div style={{ fontSize: 12, letterSpacing: "0.08em", textTransform: "uppercase", opacity: 0.85, fontWeight: 700 }}>Tarjeta de cliente</div>
            <div style={{ fontSize: 19, fontWeight: 800, lineHeight: 1.2 }}>{info.nombre || "Sergio's Carnicería"}</div>
            <div style={{ fontSize: 13, opacity: 0.9 }}>{qrGrande ? "Muestra este código en el mostrador o en caja" : "Toca para agrandar y mostrarla en la carnicería"}</div>
          </div>
        </button>
      )}

      {/* Cambiar entre sus cuentas (solo clientes con varias cuentas ligadas) */}
      {cuentas.length > 1 && (
        <div style={{ ...tarjeta, display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ fontSize: 14, fontWeight: 800 }}>Tus cuentas</div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {cuentas.map((c) => {
              const activa = c.id === customerId;
              return (
                <button key={c.id} onClick={() => cambiarCuenta(c.id)} disabled={Boolean(cambiandoCuenta)} style={{ minHeight: 42, padding: "0 14px", borderRadius: 999, border: activa ? "none" : `1px solid ${C.line}`, background: activa ? C.primary : "#fff", color: activa ? "#fff" : C.text, fontWeight: 800, cursor: "pointer" }}>
                  {cambiandoCuenta === c.id ? "Cambiando…" : `${activa ? "✓ " : ""}${c.nombre}`}
                </button>
              );
            })}
          </div>
          <div style={{ fontSize: 12, color: C.muted }}>Lo que pidas, tus puntos, tu saldo y tu crédito son de la cuenta marcada.</div>
        </div>
      )}

      {/* Caja pide autorizar un cobro con saldo */}
      {cobro && saldo && (
        <div style={{ position: "fixed", inset: 0, zIndex: 300, background: "rgba(0,0,0,0.6)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
          <div style={{ background: "#fff", borderRadius: 20, padding: 22, width: "100%", maxWidth: 400, display: "flex", flexDirection: "column", gap: 12, textAlign: "center" }}>
            <div style={{ fontSize: 15, fontWeight: 700, color: C.muted }}>Sergio&apos;s Carnicería · Caja {cobro.caja}</div>
            {cobro.canje ? (
              <>
                <div style={{ fontSize: 18, fontWeight: 800 }}>¿Autorizas usar tus puntos en esta compra?</div>
                <div style={{ fontSize: 22, fontWeight: 900, color: C.primary, lineHeight: 1.2 }}>⭐ {cobro.canje.regalo || "Descuento con puntos"}</div>
                <div style={{ fontSize: 30, fontWeight: 900, color: C.primary, lineHeight: 1 }}>{cobro.canje.puntos.toLocaleString("es-MX")} puntos</div>
              </>
            ) : (
              <>
                <div style={{ fontSize: 18, fontWeight: 800 }}>¿Autorizas este pago con tu saldo?</div>
                <div style={{ fontSize: 44, fontWeight: 900, color: C.primary, lineHeight: 1 }}>{dinero(Math.round(cobro.monto * 100) / 100)}</div>
                <div style={{ fontSize: 14, color: C.muted }}>Tu saldo: {dinero(Math.round(saldo.saldo * 100) / 100)}</div>
              </>
            )}
            {msgCobro?.ok ? (
              <div style={{ fontSize: 17, fontWeight: 800, color: "#1f5c3b" }}>{msgCobro.t}</div>
            ) : (
              <>
                <input type="password" inputMode="numeric" maxLength={4} value={pinCobro} onChange={(e) => setPinCobro(e.target.value.replace(/\D/g, "").slice(0, 4))} placeholder={saldo.tiene_pin ? "Tu PIN de 4 números" : "Crea tu PIN de 4 números"} autoFocus style={{ ...inputStyle, textAlign: "center", fontSize: 26, letterSpacing: 8 }} />
                {!saldo.tiene_pin && (
                  <input type="password" inputMode="numeric" maxLength={4} value={pinCobro2} onChange={(e) => setPinCobro2(e.target.value.replace(/\D/g, "").slice(0, 4))} placeholder="Repite tu PIN" style={{ ...inputStyle, textAlign: "center", fontSize: 26, letterSpacing: 8 }} />
                )}
                {msgCobro && <div style={{ fontSize: 14, fontWeight: 700, color: "#b3261e" }}>{msgCobro.t}</div>}
                <button onClick={autorizarCobro} disabled={autorizando} style={{ minHeight: 54, borderRadius: 14, border: "none", background: "#1f7a4d", color: "#fff", fontWeight: 900, fontSize: 18, cursor: "pointer" }}>{autorizando ? "Autorizando…" : cobro.canje ? "Usar mis puntos" : "Autorizar pago"}</button>
                <button onClick={rechazarCobro} disabled={autorizando} style={{ minHeight: 46, borderRadius: 14, border: `1px solid ${C.line}`, background: "#fff", fontWeight: 700, cursor: "pointer" }}>No autorizo</button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Saldo a favor */}
      {saldo && (
        <div style={{ ...tarjeta, background: C.greenSoft, borderColor: "transparent" }}>
          <div style={{ fontSize: 13, color: "#1f5c3b", fontWeight: 700 }}>Mi saldo a favor</div>
          <div style={{ fontSize: 34, fontWeight: 900, color: "#1f5c3b", lineHeight: 1 }}>{dinero(Math.round(saldo.saldo * 100) / 100)}</div>
          <div style={{ fontSize: 13, color: "#1f5c3b", lineHeight: 1.5 }}>
            Recarga en caja y paga con tu tarjeta de cliente.{saldo.bono_pct > 0 ? ` Recargando ${dinero(saldo.bono_minimo)} o más te regalamos ${saldo.bono_pct}% extra.` : ""}{saldo.puntos_por_100 > 0 ? ` Pagando con saldo ganas ${saldo.puntos_por_100} puntos por cada $100.` : ""}
          </div>
          {!saldo.tiene_pin && <div style={{ fontSize: 13, fontWeight: 700, color: C.amberText }}>Para pagar con saldo crea tu PIN de 4 números, más abajo.</div>}
          {saldo.recarga_linea?.estado === "pendiente" && (
            <div style={{ background: "#fff", borderRadius: 12, padding: 12, fontSize: 14, fontWeight: 700 }}>⏳ Tu recarga de {dinero(saldo.recarga_linea.monto)} está en revisión. En cuanto veamos tu transferencia te la abonamos.</div>
          )}
          {saldo.recarga_linea?.estado === "rechazada" && (
            <div style={{ background: "#fff", borderRadius: 12, padding: 12, fontSize: 14, fontWeight: 700, color: "#b3261e" }}>No pudimos confirmar tu recarga de {dinero(saldo.recarga_linea.monto)}{saldo.recarga_linea.motivo ? `: ${saldo.recarga_linea.motivo}` : ""}. Escríbenos por WhatsApp y lo revisamos.</div>
          )}
          {saldo.tarjeta_en_linea && (
            <>
              <button onClick={() => { setVerTarjeta(!verTarjeta); setMsgTarjeta(""); }} style={{ minHeight: 46, borderRadius: 12, border: "none", background: C.primary, color: "#fff", fontWeight: 800, fontSize: 15, cursor: "pointer" }}>{verTarjeta ? "Cerrar" : "💳 Recargar con tarjeta"}</button>
              {verTarjeta && (
                <div style={{ background: "#fff", borderRadius: 12, padding: 12, display: "flex", flexDirection: "column", gap: 10 }}>
                  <input type="number" inputMode="decimal" value={montoTarjeta} onChange={(e) => setMontoTarjeta(e.target.value)} placeholder="¿Cuánto quieres recargar?" style={inputStyle} />
                  <div style={{ display: "flex", gap: 8 }}>
                    {[500, 1000, 2000].map((v) => <button key={v} onClick={() => setMontoTarjeta(String(v))} style={{ flex: 1, minHeight: 42, borderRadius: 10, border: `1px solid ${C.line}`, background: "#fff", fontWeight: 800, cursor: "pointer" }}>{dinero(v)}</button>)}
                  </div>
                  {msgTarjeta && <div style={{ fontSize: 13, fontWeight: 700, color: "#b3261e" }}>{msgTarjeta}</div>}
                  <button onClick={pagarRecargaConTarjeta} disabled={abriendoPago} style={{ minHeight: 48, borderRadius: 12, border: "none", background: "#1f7a4d", color: "#fff", fontWeight: 800, fontSize: 15, cursor: "pointer" }}>{abriendoPago ? "Abriendo pago…" : "Pagar con tarjeta"}</button>
                  <div style={{ fontSize: 12, color: C.muted }}>Pago seguro con Mercado Pago. Tu saldo se abona en automático al aprobarse.{saldo.bono_pct_tarjeta > 0 ? ` Con tarjeta, recargando ${dinero(saldo.bono_minimo)} o más te regalamos ${saldo.bono_pct_tarjeta}% extra.` : ""}</div>
                </div>
              )}
            </>
          )}
          {saldo.datos_transferencia && saldo.recarga_linea?.estado !== "pendiente" && (
            <>
              <button onClick={() => { setVerRecarga(!verRecarga); setMsgRecarga(""); }} style={{ minHeight: 46, borderRadius: 12, border: "none", background: "#1f7a4d", color: "#fff", fontWeight: 800, fontSize: 15, cursor: "pointer" }}>{verRecarga ? "Cerrar" : "Recargar por transferencia"}</button>
              {verRecarga && (
                <div style={{ background: "#fff", borderRadius: 12, padding: 12, display: "flex", flexDirection: "column", gap: 10 }}>
                  <div style={{ fontSize: 14, fontWeight: 800 }}>1. Transfiere a esta cuenta</div>
                  <div style={{ fontSize: 15, whiteSpace: "pre-wrap", lineHeight: 1.5, userSelect: "text" }}>{saldo.datos_transferencia}</div>
                  <div style={{ fontSize: 14, fontWeight: 800 }}>2. Dinos cuánto transferiste</div>
                  <input type="number" inputMode="decimal" value={montoRecarga} onChange={(e) => setMontoRecarga(e.target.value)} placeholder="Monto transferido" style={inputStyle} />
                  {msgRecarga && <div style={{ fontSize: 13, fontWeight: 700, color: "#b3261e" }}>{msgRecarga}</div>}
                  <button onClick={avisarRecarga} disabled={enviandoRecarga} style={{ minHeight: 48, borderRadius: 12, border: "none", background: C.primary, color: "#fff", fontWeight: 800, fontSize: 15, cursor: "pointer" }}>{enviandoRecarga ? "Enviando…" : "Ya transferí"}</button>
                  <div style={{ fontSize: 12, color: C.muted }}>Tu saldo se abona cuando confirmamos la transferencia en el banco.</div>
                </div>
              )}
            </>
          )}
          {saldo.movimientos.length > 0 && (
            <>
              <button onClick={() => setVerSaldoMovs(!verSaldoMovs)} style={{ border: 0, background: "none", padding: 0, textAlign: "left", cursor: "pointer", color: "#1f5c3b", fontWeight: 800, fontSize: 14 }}>{verSaldoMovs ? "Ocultar movimientos ▲" : `Ver movimientos (${saldo.movimientos.length}) ▼`}</button>
              {verSaldoMovs && saldo.movimientos.map((m) => (
                <div key={m.id} style={{ display: "flex", justifyContent: "space-between", gap: 10, borderTop: "1px solid rgba(31,92,59,0.18)", paddingTop: 8, fontSize: 14 }}>
                  <span>{fechaCorta(m.created_at)} · {m.tipo === "recarga" ? "Recarga" : m.tipo === "bono" ? "Regalo por recarga" : m.tipo === "pago" ? "Pago con saldo" : m.tipo === "devolucion_pago" ? "Devolución a tu saldo" : "Ajuste"}</span>
                  <b style={{ color: Number(m.monto) >= 0 ? "#1f5c3b" : C.text, whiteSpace: "nowrap" }}>{Number(m.monto) >= 0 ? "+" : "−"}{dinero(Math.abs(Math.round(Number(m.monto) * 100) / 100))}</b>
                </div>
              ))}
            </>
          )}
        </div>
      )}

      {/* Resumen */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 10 }}>
        <div style={{ ...tarjeta, gap: 2 }}>
          <div style={{ fontSize: 13, color: C.muted, fontWeight: 600 }}>Mis puntos</div>
          <div style={{ fontSize: 28, fontWeight: 900, color: C.primary }}>{info.puntos.toLocaleString("es-MX")}</div>
          <div style={{ fontSize: 12, color: C.muted, fontWeight: 600 }}>
            {info.puntos > 0 ? `Valen ${dinero(info.puntos)} de descuento` : "Cada punto vale $1"}
          </div>
        </div>
        <div style={{ ...tarjeta, gap: 2, background: adeudo > 0 ? C.amberSoft : C.card, borderColor: vencidas.length > 0 ? "#d9534f" : adeudo > 0 ? C.amberLine : C.line }}>
          <div style={{ fontSize: 13, color: C.muted, fontWeight: 600 }}>Lo que debo</div>
          <div style={{ fontSize: 28, fontWeight: 900, color: adeudo > 0 ? C.amberText : C.green }}>{dinero(Math.ceil(adeudo))}</div>
          {vencidas.length > 0 && <div style={{ fontSize: 12, color: "#b3261e", fontWeight: 700 }}>{vencidas.length} {vencidas.length === 1 ? "nota vencida" : "notas vencidas"}</div>}
        </div>
      </div>
      <div style={tarjeta}>
        <div style={titulo}>Mis puntos son dinero</div>
        <div style={{ fontSize: 13, color: C.muted, lineHeight: 1.5 }}>{promoTriplePuntosActiva() ? `Hasta el ${PROMO_TRIPLE_HASTA}: ${PROMO_TRIPLE_PUNTOS} puntos por cada $100 comprando en la carnicería o recogiendo tu pedido. A domicilio, 1 punto por cada $100.` : "Ganas 1 punto por cada $100 que compras, en la carnicería o en línea."}</div>
        <div style={{ fontSize: 14, lineHeight: 1.5 }}>Cada punto vale $1 de descuento en tu compra (menos barbacoa, bistec y molida). Pídelo al pagar en la carnicería y autoriza con tu NIP.</div>
        
      </div>
      <div style={tarjeta}>
        <div style={titulo}>Mi crédito</div>
        {info.credito ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 15 }}>
            <div style={{ display: "flex", justifyContent: "space-between" }}><span>Límite</span><b>{dinero(Math.ceil(info.limite))}</b></div>
            <div style={{ display: "flex", justifyContent: "space-between" }}><span>Disponible</span><b style={{ color: C.green }}>{dinero(Math.floor(disponible))}</b></div>
            <div style={{ display: "flex", justifyContent: "space-between" }}><span>Plazo para pagar</span><b>{info.dias} días</b></div>
          </div>
        ) : (
          <div style={{ color: C.muted, fontSize: 14 }}>No tienes crédito activo. Si te interesa, pregúntanos en la carnicería.</div>
        )}
      </div>

      {/* Notas */}
      {(abiertas.length > 0 || pagadas.length > 0) && (
        <div style={tarjeta}>
          <div style={titulo}>Notas de crédito</div>
          {abiertas.length === 0 && <div style={{ color: C.green, fontWeight: 700, fontSize: 14 }}>Estás al corriente 👏</div>}
          {[...abiertas, ...(verPagadas ? pagadas : [])].map((n) => {
            const debe = Number(n.balance_due || 0) > 0;
            const vencida = debe && !!n.due_date && n.due_date < hoy;
            return (
              <div key={n.id} style={{ borderTop: `1px solid ${C.line}`, paddingTop: 8, fontSize: 14 }}>
              <button onClick={() => setNotaAbierta(notaAbierta === n.id ? null : n.id)} style={{ width: "100%", border: 0, background: "none", padding: 0, textAlign: "left", cursor: "pointer", color: C.text, display: "flex", justifyContent: "space-between", gap: 8, fontSize: 14 }}>
                <div>
                  <div style={{ fontWeight: 700 }}>Nota {n.note_number || ""} · {fechaCorta(n.note_date)}</div>
                  <div style={{ color: vencida ? "#b3261e" : C.muted, fontWeight: vencida ? 700 : 400 }}>
                    {debe ? (n.due_date ? `${vencida ? "Venció" : "Vence"} ${fechaCorta(n.due_date)}` : "Pendiente") : "Pagada"} · Total {dinero(Math.ceil(Number(n.total_amount || 0)))}
                  </div>
                </div>
                <div style={{ textAlign: "right", fontWeight: 800, color: debe ? C.amberText : C.green, whiteSpace: "nowrap" }}>{debe ? dinero(Math.ceil(Number(n.balance_due || 0))) : "✓"} <span style={{ color: C.muted, fontWeight: 400 }}>{notaAbierta === n.id ? "▲" : "▼"}</span></div>
              </button>
              {notaAbierta === n.id && (
                <div style={{ background: C.soft, borderRadius: 12, padding: 10, marginTop: 6, display: "flex", flexDirection: "column", gap: 4 }}>
                  {(n.cxc_note_items || []).length === 0 && <div style={{ color: C.muted }}>Sin desglose.</div>}
                  {(n.cxc_note_items || []).map((it, k) => (
                    <div key={k} style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                      <span>{it.product} · {Number(Number(it.quantity || 0).toFixed(3))} {it.unit || ""}</span>
                      <span>{dinero(Math.round(Number(it.line_total ?? Number(it.price || 0) * Number(it.quantity || 0)) * 100) / 100)}</span>
                    </div>
                  ))}
                  {debe && <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 800, borderTop: `1px solid ${C.line}`, paddingTop: 4 }}><span>Te falta pagar</span><span>{dinero(Math.ceil(Number(n.balance_due || 0)))}</span></div>}
                </div>
              )}
              </div>
            );
          })}
          {pagadas.length > 0 && (
            <button onClick={() => setVerPagadas(!verPagadas)} style={{ minHeight: 40, border: 0, background: "none", color: C.primary, fontWeight: 700, cursor: "pointer" }}>
              {verPagadas ? "Ocultar notas pagadas" : `Ver notas pagadas (${pagadas.length})`}
            </button>
          )}
        </div>
      )}

      {pagos.length > 0 && (
        <div style={tarjeta}>
          <button onClick={() => setVerAbonos(!verAbonos)} style={{ border: 0, background: "none", padding: 0, textAlign: "left", cursor: "pointer", color: C.text, display: "flex", justifyContent: "space-between", alignItems: "center", minHeight: 32 }}>
            <span style={titulo}>Mis últimos abonos ({pagos.length})</span><span style={{ color: C.muted }}>{verAbonos ? "▲" : "▼"}</span>
          </button>
          {verAbonos && pagos.map((p) => (
            <div key={p.id} style={{ display: "flex", justifyContent: "space-between", borderTop: `1px solid ${C.line}`, paddingTop: 8, fontSize: 14 }}>
              <span>{fechaCorta(p.payment_date)} · {p.payment_method || ""}</span>
              <b style={{ color: C.green }}>{dinero(Math.round(Number(p.amount || 0) * 100) / 100)}</b>
            </div>
          ))}
        </div>
      )}

      {/* Historial */}
      <div style={tarjeta}>
        <button onClick={() => setVerPedidos(!verPedidos)} style={{ border: 0, background: "none", padding: 0, textAlign: "left", cursor: "pointer", color: C.text, display: "flex", justifyContent: "space-between", alignItems: "center", minHeight: 32 }}>
          <span style={titulo}>Todos mis pedidos</span><span style={{ color: C.muted }}>{verPedidos ? "▲" : "▼"}</span>
        </button>
        {avisoCancel && <div style={{ ...errorStyle, ...(avisoCancel.ok ? { background: C.greenSoft, color: "#1f5c3b" } : {}) }}>{avisoCancel.t}</div>}
        {verPedidos && hist.length === 0 && <div style={{ color: C.muted, fontSize: 14 }}>Todavía no tienes pedidos.</div>}
        {verPedidos && hist.map((o) => {
          const et = etiquetaPedido(o);
          const items = (o.order_items || []).filter((it) => Number(it.price || 0) > 0 || it.product);
          const ver = abierto === o.id;
          return (
            <div key={o.id} style={{ borderTop: `1px solid ${C.line}`, paddingTop: 10, display: "flex", flexDirection: "column", gap: 6 }}>
              <button onClick={() => abrirPedido(o.id)} style={{ border: 0, background: "none", padding: 0, textAlign: "left", cursor: "pointer", color: C.text, display: "flex", justifyContent: "space-between", gap: 8 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 800, fontSize: 15 }}>{fechaCorta(o.created_at, true)} · <span style={{ fontWeight: 500, color: C.muted, fontSize: 13 }}>{origenPedido(o.source)}</span></div>
                  <div style={{ fontSize: 13, color: C.muted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: ver ? "normal" : "nowrap" }}>{items.map((i) => i.product).join(", ")}</div>
                </div>
                <div style={{ textAlign: "right", flexShrink: 0 }}>
                  <div style={{ fontWeight: 800 }}>{dinero(Math.round(totalPedido(o)))}</div>
                  <span style={{ fontSize: 12, fontWeight: 800, padding: "2px 8px", borderRadius: 10, background: et.fondo, color: et.color }}>{et.texto}</span>
                </div>
              </button>
              {ver && (
                <div style={{ background: C.soft, borderRadius: 12, padding: 10, display: "flex", flexDirection: "column", gap: 4, fontSize: 14 }}>
                  {items.map((it, i) => {
                    const pieza = it.is_fixed_price_piece || it.sale_type === "pieza";
                    const q = pieza ? Number(it.quantity || 0) : Number(it.kilos || 0);
                    return (
                      <div key={i} style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                        <span>{it.product} · {pieza ? `${q} pza` : `${Number(q.toFixed(3))} kg`}</span>
                        <span>{Number(it.price || 0) === 0 ? "Regalo" : dinero(Math.round(Number(it.price || 0) * q * 100) / 100)}</span>
                      </div>
                    );
                  })}
                  {Number(o.discount_amount || 0) > 0 && (
                    <div style={{ display: "flex", justifyContent: "space-between", color: C.green }}><span>Descuento</span><span>−{dinero(Number(o.discount_amount))}</span></div>
                  )}
                  {(cobros[o.id] || []).map((m, k) => (
                    <div key={k} style={{ display: "flex", justifyContent: "space-between", fontWeight: 700, borderTop: `1px solid ${C.line}`, paddingTop: 4 }}>
                      <span>Cobrado · {m.payment_method || ""}</span>
                      <span>{dinero(Math.round(Number(m.amount || 0) * 100) / 100)}</span>
                    </div>
                  ))}
                  {sePuedeCancelar(o) && (
                    porCancelar === o.id ? (
                      <div style={{ marginTop: 6, background: "#fdecea", borderRadius: 12, padding: 10, display: "flex", flexDirection: "column", gap: 8 }}>
                        <div style={{ fontWeight: 700, color: "#8a1c12" }}>¿Seguro que quieres cancelar este pedido?</div>
                        <div style={{ display: "flex", gap: 8 }}>
                          <button onClick={() => cancelarPedido(o)} disabled={cancelando} style={{ flex: 1, minHeight: 44, borderRadius: 22, border: 0, background: "#b3261e", color: "#fff", fontWeight: 800, cursor: "pointer", opacity: cancelando ? 0.6 : 1 }}>{cancelando ? "Cancelando…" : "Sí, cancelar"}</button>
                          <button onClick={() => setPorCancelar(null)} disabled={cancelando} style={{ flex: 1, minHeight: 44, borderRadius: 22, border: `1px solid ${C.line}`, background: "#fff", color: C.text, fontWeight: 700, cursor: "pointer" }}>No, conservarlo</button>
                        </div>
                      </div>
                    ) : (
                      <button onClick={() => setPorCancelar(o.id)} style={{ marginTop: 6, minHeight: 44, borderRadius: 22, border: "1px solid #b3261e", background: "#fff", color: "#b3261e", fontWeight: 800, cursor: "pointer" }}>Cancelar pedido</button>
                    )
                  )}
                  {!sePuedeCancelar(o) && (o.source === "cliente" || o.source === "app_cliente") && (o.status === "proceso" || ((o.status === "nuevo" || o.status === "pendiente") && (o.butcher_name || o.payment_status))) && (
                    <div style={{ marginTop: 6, fontSize: 13, color: C.muted }}>{o.status === "proceso" || o.butcher_name ? "Tu pedido ya está en preparación y no se puede cancelar desde aquí." : "Tu pedido ya está pagado; para cancelarlo llámanos al 441 118 5767."}</div>
                  )}
                  {o.status !== "cancelado" && (
                    <button onClick={() => onRepetir(o)} style={{ marginTop: 6, minHeight: 44, borderRadius: 22, border: `1px solid ${C.primary}`, background: "#fff", color: C.primary, fontWeight: 800, cursor: "pointer" }}>Volver a pedir esto</button>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {verPedidos && hayMas && (
          <button onClick={verMas} disabled={cargandoMas} style={{ minHeight: 46, borderRadius: 23, border: `1px solid ${C.line}`, background: C.soft, color: C.text, fontWeight: 700, cursor: "pointer" }}>
            {cargandoMas ? "Cargando…" : "Ver pedidos anteriores"}
          </button>
        )}
      </div>

      <button onClick={onMisDatos} style={{ minHeight: 52, borderRadius: 26, border: `1px solid ${C.primary}`, background: "#fff", color: C.primary, fontWeight: 800, cursor: "pointer" }}>Editar mis datos (nombre y dirección)</button>
      <div style={tarjeta}>
        <button onClick={() => setVerClave(!verClave)} style={{ border: 0, background: "none", padding: 0, textAlign: "left", cursor: "pointer", color: C.text, fontWeight: 800, fontSize: 15, display: "flex", justifyContent: "space-between" }}>
          <span>🔒 {tieneClave ? "Cambiar mi contraseña" : "Crear mi contraseña"}</span><span style={{ color: C.muted }}>{verClave ? "▲" : "▼"}</span>
        </button>
        {verClave && (
          <>
            <div style={{ fontSize: 13, color: C.muted }}>Con tu contraseña entras más rápido. Si se te olvida, te mandamos un código por WhatsApp.</div>
            <input type="password" value={clave1} onChange={(e) => setClave1(e.target.value)} placeholder="Nueva contraseña (mínimo 6)" autoComplete="new-password" style={inputStyle} />
            <input type="password" value={clave2} onChange={(e) => setClave2(e.target.value)} placeholder="Repítela" autoComplete="new-password" style={inputStyle} />
            {msgClave && <div style={{ ...errorStyle, ...(msgClave.ok ? { background: C.greenSoft, color: "#1f5c3b" } : {}) }}>{msgClave.t}</div>}
            <button onClick={cambiarClave} disabled={guardandoClave} style={{ minHeight: 48, borderRadius: 24, border: 0, background: C.primary, color: "#fff", fontWeight: 800, cursor: "pointer", opacity: guardandoClave ? 0.6 : 1 }}>{guardandoClave ? "Guardando…" : "Guardar contraseña"}</button>
          </>
        )}
      </div>
      {saldo && (
        <div style={tarjeta}>
          <button onClick={() => setVerPin(!verPin)} style={{ border: 0, background: "none", padding: 0, textAlign: "left", cursor: "pointer", color: C.text, fontWeight: 800, fontSize: 15, display: "flex", justifyContent: "space-between" }}>
            <span>🔢 {saldo.tiene_pin ? "Cambiar mi PIN de pagos" : "Crear mi PIN de pagos"}</span><span style={{ color: C.muted }}>{verPin ? "▲" : "▼"}</span>
          </button>
          {verPin && (
            <>
              <div style={{ fontSize: 13, color: C.muted }}>Son 4 números que solo tú sabes. Te los pediremos en tu celular cada vez que pagues con tu saldo.</div>
              <input type="password" inputMode="numeric" maxLength={4} value={pin1} onChange={(e) => setPin1(e.target.value.replace(/\D/g, "").slice(0, 4))} placeholder="PIN de 4 números" autoComplete="off" style={inputStyle} />
              <input type="password" inputMode="numeric" maxLength={4} value={pin2} onChange={(e) => setPin2(e.target.value.replace(/\D/g, "").slice(0, 4))} placeholder="Repítelo" autoComplete="off" style={inputStyle} />
              {msgPin && <div style={{ ...errorStyle, ...(msgPin.ok ? { background: C.greenSoft, color: "#1f5c3b" } : {}) }}>{msgPin.t}</div>}
              <button onClick={guardarPin} disabled={guardandoPin} style={{ minHeight: 48, borderRadius: 24, border: 0, background: C.primary, color: "#fff", fontWeight: 800, cursor: "pointer", opacity: guardandoPin ? 0.6 : 1 }}>{guardandoPin ? "Guardando…" : "Guardar mi PIN"}</button>
            </>
          )}
        </div>
      )}
      <a href={`tel:+52${TEL_CARNICERIA}`} style={{ textAlign: "center", color: C.primary, fontWeight: 700, padding: 6 }}>¿Dudas con tu cuenta? Llámanos · 441 118 5767</a>
      <button onClick={onSalir} style={{ minHeight: 44, border: 0, background: "none", color: C.muted, fontWeight: 700, cursor: "pointer" }}>Cerrar sesión</button>
    </div>
  );
}

// ───────────────────────── Recetas ─────────────────────────

// Promociones: tarjetas que se cargan de la base (tabla tienda_promos), con "Más información".
type PromoRow = { id: number; etiqueta: string | null; titulo: string; resumen: string | null; detalle: string | null; imagen_url: string | null; boton_texto: string | null; boton_ir: string | null };
function Promos({ onIr }: { onIr: (a: string) => void }) {
  const supabase = getSupabaseClient();
  const [promos, setPromos] = useState<PromoRow[] | null>(null);
  const [abierta, setAbierta] = useState<number | null>(null);
  useEffect(() => {
    (async () => {
      const { data } = await supabase.from("tienda_promos").select("id, etiqueta, titulo, resumen, detalle, imagen_url, boton_texto, boton_ir").eq("activo", true).or(`vigente_hasta.is.null,vigente_hasta.gt.${new Date().toISOString()}`).order("orden", { ascending: true }).limit(30);
      setPromos((data as PromoRow[]) || []);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div style={{ padding: 16, display: "flex", flexDirection: "column", gap: 14 }}>
      <h1 style={{ margin: 0, fontSize: 24, fontWeight: 800 }}>Promociones</h1>
      {promos === null && <div style={{ padding: 30, textAlign: "center", color: C.muted }}>Cargando promociones…</div>}
      {promos !== null && promos.length === 0 && <div style={{ padding: 30, textAlign: "center", color: C.muted }}>Por ahora no hay promociones. Vuelve pronto.</div>}
      {(promos || []).map((pr) => {
        const ver = abierta === pr.id;
        return (
          <div key={pr.id} style={{ background: C.card, borderRadius: 18, border: `1px solid ${C.line}`, overflow: "hidden", display: "flex", flexDirection: "column" }}>
            {pr.imagen_url ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={pr.imagen_url} alt={pr.titulo} loading="lazy" style={{ width: "100%", height: "auto", display: "block" }} />
            ) : (
              <div style={{ background: C.primary, color: "#fff", padding: "18px 16px" }}>
                {pr.etiqueta && <div style={{ fontSize: 12, letterSpacing: "0.08em", textTransform: "uppercase", opacity: 0.85, fontWeight: 700 }}>{pr.etiqueta}</div>}
                <div style={{ fontSize: 22, fontWeight: 800, lineHeight: 1.2 }}>{pr.titulo}</div>
              </div>
            )}
            <div style={{ padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
              {pr.imagen_url && <div style={{ fontSize: 18, fontWeight: 800 }}>{pr.titulo}</div>}
              {pr.resumen && <div style={{ fontSize: 15, lineHeight: 1.5 }}>{pr.resumen}</div>}
              {ver && pr.detalle && <div style={{ fontSize: 14, lineHeight: 1.6, color: C.text, whiteSpace: "pre-line", background: C.soft, borderRadius: 12, padding: 12 }}>{pr.detalle}</div>}
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {pr.detalle && (
                  <button onClick={() => setAbierta(ver ? null : pr.id)} style={{ minHeight: 46, padding: "0 18px", borderRadius: 23, border: `1px solid ${C.primary}`, background: "#fff", color: C.primary, fontWeight: 800, cursor: "pointer" }}>{ver ? "Ocultar" : "Más información"}</button>
                )}
                {pr.boton_texto && (
                  <button onClick={() => onIr(pr.boton_ir || "inicio")} style={{ minHeight: 46, padding: "0 18px", borderRadius: 23, border: 0, background: C.primary, color: "#fff", fontWeight: 800, cursor: "pointer" }}>{pr.boton_texto}</button>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// Regalos por puntos: solo los productos que se pueden canjear y cuántos puntos pide cada uno.
function Regalos({ customerId, buscar, onVolver, onEntrar }: { customerId: string | null; buscar: (nombre: string) => Product | undefined; onVolver: () => void; onEntrar: () => void }) {
  const supabase = getSupabaseClient();
  const [puntos, setPuntos] = useState<number | null>(null);
  useEffect(() => {
    if (!customerId) { setPuntos(null); return; }
    (async () => {
      const { data } = await supabase.from("loyalty_accounts").select("points_balance").eq("customer_id", customerId).maybeSingle();
      setPuntos(Number(data?.points_balance || 0));
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerId]);

  return (
    <div style={{ padding: 16, display: "flex", flexDirection: "column", gap: 14 }}>
      <button onClick={onVolver} style={{ alignSelf: "flex-start", border: 0, background: "none", padding: 0, color: C.primary, fontWeight: 700, cursor: "pointer", minHeight: 32 }}>‹ Promociones</button>
      <h1 style={{ margin: 0, fontSize: 24, fontWeight: 800 }}>Mis puntos</h1>
      <div style={{ background: C.primary, color: "#fff", borderRadius: 16, padding: 16 }}>
        {customerId ? (
          <>
            <div style={{ fontSize: 13, opacity: 0.9, fontWeight: 600 }}>Tus puntos</div>
            <div style={{ fontSize: 34, fontWeight: 900, lineHeight: 1.1 }}>{puntos === null ? "…" : puntos.toLocaleString("es-MX")}</div>
          </>
        ) : (
          <>
            <div style={{ fontSize: 16, fontWeight: 800 }}>Entra para ver tus puntos</div>
            <button onClick={onEntrar} style={{ marginTop: 10, minHeight: 44, padding: "0 18px", borderRadius: 22, border: 0, background: "#fff", color: C.primary, fontWeight: 800, cursor: "pointer" }}>Iniciar sesión</button>
          </>
        )}
        <div style={{ fontSize: 13, opacity: 0.9, marginTop: 8 }}>{promoTriplePuntosActiva() ? `Hasta el ${PROMO_TRIPLE_HASTA}: ${PROMO_TRIPLE_PUNTOS} puntos por cada $100 en la carnicería o si recoges tu pedido.` : "Ganas 1 punto por cada $100 que compras."}</div>
      </div>
      <div style={{ background: C.card, borderRadius: 16, border: `1px solid ${C.line}`, padding: 14, display: "flex", flexDirection: "column", gap: 8, fontSize: 15, lineHeight: 1.45 }}>
        <div style={{ fontWeight: 800, fontSize: 17 }}>Cada punto vale $1</div>
        <div>Úsalos como descuento en tu compra, cuando tú quieras.</div>
        <div><b>1.</b> Al pagar en la carnicería, dile a la cajera que quieres usar tus puntos.</div>
        <div><b>2.</b> Abre “Mi cuenta” aquí en tu celular.</div>
        <div><b>3.</b> Autoriza con tu NIP y listo: se descuentan de tu compra.</div>
        {puntos !== null && puntos > 0 && <div style={{ fontWeight: 800, color: C.green }}>Hoy tienes {dinero(puntos)} para descontar.</div>}
      </div>
      <div style={{ fontSize: 13, color: C.muted, lineHeight: 1.5 }}>La carne para barbacoa no da puntos. Barbacoa, bistec y molida no se pagan con puntos. Clientes de mayoreo y compras con descuento juntan 1 punto por cada $200.</div>
    </div>
  );
}

function Recetas({ buscar, precio, onAgregar }: { buscar: (match: string) => Product | undefined; precio: (p: Product) => number; onAgregar: (lineas: { name: string; q: number }[]) => void }) {
  const [abierta, setAbierta] = useState<string | null>(null);
  const [personas, setPersonas] = useState<Record<string, number>>({});

  function lineas(r: Recipe, n: number) {
    const out: { name: string; q: number; costo: number; etiqueta: string }[] = [];
    for (const ing of r.ingredients) {
      if (!ing.isFromStore) continue;
      const p = buscar(ing.productMatch);
      if (!p) continue;
      const fijo = esFijo(p);
      const q = fijo ? Math.max(1, Math.round(ing.kgPerPerson * n)) : Math.max(0.25, Math.round(ing.kgPerPerson * n * 4) / 4);
      out.push({ name: p.name, q, costo: precio(p) * q, etiqueta: fijo ? `${q} pza` : kgTexto(q) });
    }
    return out;
  }

  return (
    <div style={{ padding: 16, display: "flex", flexDirection: "column", gap: 14 }}>
      <div>
        <h1 style={{ margin: 0, fontSize: 24, fontWeight: 800 }}>Recetas para inspirarte</h1>
        <div style={{ color: C.muted, fontSize: 14 }}>Elige cuántos son y te ponemos la carne justa en tu bolsa.</div>
      </div>
      {RECIPES.map((r) => {
        const n = personas[r.id] || r.basePeople;
        const ls = lineas(r, n);
        const total = ls.reduce((a, l) => a + l.costo, 0);
        const ver = abierta === r.id;
        return (
          <div key={r.id} style={{ background: C.card, borderRadius: 16, border: `1px solid ${C.line}`, overflow: "hidden" }}>
            <button onClick={() => setAbierta(ver ? null : r.id)} style={{ width: "100%", border: 0, padding: 0, background: "none", cursor: "pointer", textAlign: "left", color: C.text }}>
              <div style={{ height: 150, backgroundImage: `url(${r.image})`, backgroundSize: "cover", backgroundPosition: "center", backgroundColor: C.soft }} />
              <div style={{ padding: "12px 14px", display: "flex", flexDirection: "column", gap: 4 }}>
                <div style={{ fontWeight: 800, fontSize: 17 }}>{r.emoji} {r.title}</div>
                <div style={{ fontSize: 14, color: C.muted }}>{r.description}</div>
                <div style={{ fontSize: 13, color: C.muted }}>⏱ {r.time} · desde {dinero(Math.round(total))} para {n}</div>
              </div>
            </button>
            {ver && (
              <div style={{ padding: "0 14px 14px", display: "flex", flexDirection: "column", gap: 10 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <span style={{ fontWeight: 700 }}>¿Para cuántos?</span>
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <button aria-label="Menos personas" onClick={() => setPersonas({ ...personas, [r.id]: Math.max(1, n - 1) })} style={{ width: 40, height: 40, borderRadius: 20, border: `1px solid ${C.line}`, background: C.soft, fontSize: 20, cursor: "pointer" }}>−</button>
                    <b style={{ minWidth: 24, textAlign: "center", fontSize: 17 }}>{n}</b>
                    <button aria-label="Más personas" onClick={() => setPersonas({ ...personas, [r.id]: Math.min(60, n + 1) })} style={{ width: 40, height: 40, borderRadius: 20, border: 0, background: C.primary, color: "#fff", fontSize: 20, cursor: "pointer" }}>+</button>
                  </div>
                </div>
                <div style={{ background: C.soft, borderRadius: 12, padding: 10, display: "flex", flexDirection: "column", gap: 4, fontSize: 14 }}>
                  <div style={{ fontWeight: 800 }}>De la carnicería</div>
                  {ls.map((l) => (
                    <div key={l.name} style={{ display: "flex", justifyContent: "space-between" }}><span>{l.name} · {l.etiqueta}</span><span>aprox. {dinero(Math.round(l.costo))}</span></div>
                  ))}
                  {r.otherIngredients.length > 0 && <div style={{ color: C.muted, marginTop: 4 }}>Además: {r.otherIngredients.join(", ")}</div>}
                </div>
                <ol style={{ margin: 0, paddingLeft: 20, display: "flex", flexDirection: "column", gap: 4, fontSize: 14, lineHeight: 1.45 }}>
                  {r.steps.map((st, k) => <li key={k}>{st}</li>)}
                </ol>
                {ls.length > 0 && (
                  <button onClick={() => onAgregar(ls)} style={{ minHeight: 54, borderRadius: 27, border: 0, background: C.primary, color: "#fff", fontWeight: 800, fontSize: 15, cursor: "pointer" }}>
                    Agregar a mi bolsa · aprox. {dinero(Math.round(total))}
                  </button>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
