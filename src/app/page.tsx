"use client";

import Link from "next/link";
import { useState, useEffect, useRef, useCallback } from "react";
import { getSupabaseClient, activarSesionEmpleado, cerrarSesionEmpleado } from "@/lib/supabase";
import NotificationBell from "@/components/NotificationBell";
import LandingPublica from "@/components/landing/LandingPublica";

// ─── Palette ───
const C = {
  bg: "#f7f1e8",
  bgSoft: "#fbf8f3",
  card: "rgba(255,255,255,0.82)",
  cardStrong: "rgba(255,255,255,0.92)",
  border: "rgba(92,27,17,0.10)",
  text: "#3b1c16",
  muted: "#7a5a52",
  primary: "#7b2218",
  primaryDark: "#5a190f",
  accent: "#d9c9a3",
  success: "#1f7a4d",
  warning: "#a66a10",
  danger: "#b42318",
  info: "#355c7d",
};

// ─── Data ───
const moduleCategories = {
  admin: {
    label: "Administración",
    roles: ["admin"],
    items: [
      { title: "Dashboard ventas", href: "/admin/dashboard", desc: "Resumen del negocio" },
      { title: "Movimientos totales", href: "/admin/movimientos", desc: "Todo lo que pasó en el día, minuto a minuto" },
      { title: "Cancelados", href: "/admin/cancelados", desc: "Tickets y cobros cancelados: quién, motivo, artículos y monto" },
      { title: "Gráficas", href: "/admin/graficas", desc: "Comportamiento de productos y clientes en el tiempo" },
      { title: "Historial clientes", href: "/admin/historial-clientes", desc: "Cuanto ha comprado cada cliente" },
      { title: "CRM WhatsApp", href: "/admin/crm", desc: "Lo que sabemos de cada cliente: gustos, pedidos, notas" },
      { title: "Programa de puntos", href: "/admin/puntos", desc: "Puntos por cliente y canje" },
      { title: "Cobranza por WhatsApp", href: "/admin/cobranza-whatsapp", desc: "Quién te debe y mándales su recordatorio" },
      { title: "Lista de difusión", href: "/admin/difusion", desc: "El mismo mensaje a tus clientes, uno por uno, desde el WhatsApp de la carnicería" },
      { title: "Recargas de saldo", href: "/admin/saldo", desc: "Autoriza las recargas por transferencia de tus clientes" },
      { title: "Bitácora de camioneta", href: "/admin/camioneta", desc: "Gasolina, kilómetros y cuánto cuesta llevar cada pedido" },
      { title: "Analisis por categoria", href: "/admin/categorias", desc: "Utilidad por linea + recuperacion de inversion" },
      { title: "Proveedores / CxP", href: "/admin/proveedores", desc: "Compras y pagos" },
      { title: "Gestión de PINs", href: "/admin/pins", desc: "Accesos por rol" },
      { title: "Pantalla cliente", href: "/admin/display", desc: "Imágenes y videos del display" },
    ],
  },
  contabilidad: {
    label: "Contabilidad",
    roles: ["contabilidad"],
    items: [
      { title: "Proveedores / CxP", href: "/admin/proveedores", desc: "Compras y pagos a proveedores" },
      { title: "CxC", href: "/cxc", desc: "Cuentas por cobrar a clientes" },
    ],
  },
  gestion: {
    label: "Gestión",
    roles: ["admin", "cajera"],
    items: [
      { title: "Admin clientes", href: "/admin/clientes", desc: "Altas y control" },
      { title: "Admin productos", href: "/admin/productos", desc: "Catálogo y precios" },
      { title: "Admin de precios", href: "/admin/precios", desc: "Costo, margen y precio de venta" },
      { title: "Inventario", href: "/inventario/complementos", desc: "Bodega y complementos" },
      { title: "Compras", href: "/inventario/compras", desc: "Órdenes a proveedores" },
      { title: "Auditoría", href: "/inventario/auditoria", desc: "Conteo físico y pérdidas" },
      { title: "Dashboard asistencia", href: "/admin/dashboard/asistencia", desc: "Control de asistencia" },
      { title: "Incidencias personal", href: "/admin/incidencias", desc: "Retardos, amonestaciones y faltas" },
    ],
  },
  caja: {
    label: "Caja y cobranza",
    roles: ["admin", "cajera"],
    items: [
      { title: "Caja", href: "/admin/caja", desc: "Flujo de efectivo" },
      { title: "Cobranza", href: "/cobranza", desc: "Cobrar tickets" },
      { title: "CxC", href: "/cxc", desc: "Cuentas por cobrar" },
      { title: "Gastos Externos", href: "/admin/gastos", desc: "Gastos fuera de caja" },
    ],
  },
  operacion: {
    label: "Operación diaria",
    roles: ["admin", "cajera", "carnicero"],
    items: [
      { title: "Pedidos", href: "/pedidos", desc: "Captura de pedidos" },
      { title: "Ventas Mostrador", href: "/ventas", desc: "Venta en tienda" },
      { title: "Producción", href: "/produccion", desc: "Preparar pedidos" },
      { title: "Repartidores", href: "/repartidores", desc: "Control de entregas" },
      { title: "Checador", href: "/asistencia/checador", desc: "Checar asistencia" },
      { title: "Recetario", href: "/admin/recetario", desc: "Recetas con costos" },
      { title: "Tienda Online", href: "/pedir", desc: "Pedidos de clientes" },
    ],
  },
  pantallas: {
    label: "Pantallas cliente",
    roles: ["admin", "cajera", "carnicero"],
    items: [
      { title: "Display mostrador", href: "/display/mostrador", desc: "Pantalla para cliente en mostrador", target: "_blank" as const },
      { title: "Display caja", href: "/display/caja", desc: "Pantalla para cliente en caja", target: "_blank" as const },
      { title: "Display TV", href: "/display/promo", desc: "Pantalla promocional para televisión", target: "_blank" as const },
    ],
  },
};

const recipes = [
  {
    title: "Arrachera al ajo y limón",
    description: "Rápida, lucidora, suave y jugosa.",
    image: "https://images.unsplash.com/photo-1529692236671-f1f6cf9683ba?auto=format&fit=crop&w=800&q=75",
    time: "25 min",
    ingredients: ["1 kg de arrachera", "4 dientes de ajo picados", "Jugo de 3 limones", "2 cucharadas de aceite de oliva", "Sal y pimienta al gusto"],
    steps: ["Mezcla ajo, limón, aceite, sal y pimienta.", "Marina la arrachera por 30 a 60 minutos.", "Cocina en parrilla o sartén bien caliente.", "Deja reposar 5 minutos y rebana en tiras finas.", "Acompaña con cebollitas, nopales o tortillas calientes."],
  },
  {
    title: "Rib eye a la mantequilla",
    description: "Elegante, con ajo y romero.",
    image: "https://images.unsplash.com/photo-1558030006-450675393462?auto=format&fit=crop&w=800&q=75",
    time: "20 min",
    ingredients: ["2 rib eyes", "2 cucharadas de mantequilla", "2 dientes de ajo", "1 ramita de romero", "Sal gruesa y pimienta"],
    steps: ["Sazona los rib eyes con sal y pimienta.", "Sella en sartén o parrilla muy caliente.", "Agrega mantequilla, ajo y romero.", "Baña la carne con la mantequilla mientras termina su cocción.", "Deja reposar unos minutos antes de servir."],
  },
  {
    title: "Aguja marinada para parrilla",
    description: "Rendidora para reuniones familiares.",
    image: "https://images.unsplash.com/photo-1544025162-d76694265947?auto=format&fit=crop&w=800&q=75",
    time: "35 min",
    ingredients: ["1.5 kg de aguja", "1/2 taza de salsa inglesa", "1/4 taza de jugo de naranja", "2 cucharadas de mostaza", "Sal, pimienta y ajo en polvo"],
    steps: ["Mezcla todos los ingredientes del marinado.", "Deja reposar la carne al menos 1 hora.", "Asa a fuego medio hasta obtener buen color.", "Rebana y sirve con frijoles o guacamole.", "Perfecta para tacos o plato fuerte."],
  },
];

const socialLinks = [
  { title: "WhatsApp", subtitle: "+52 441 115 3314", href: "https://wa.me/524411153314", color: "#25D366" },
  { title: "WhatsApp", subtitle: "+52 441 118 5767", href: "https://wa.me/524411185767", color: "#25D366" },
  { title: "Instagram", subtitle: "@sergioscarniceria", href: "https://www.instagram.com/sergioscarniceria?igsh=OGRycjY4bGNpdmk2", color: "#E1306C" },
  { title: "Facebook", subtitle: "Sergios Carnicería", href: "https://www.facebook.com/share/1RS83jZX6D/?mibextid=wwXIfr", color: "#1877F2" },
  { title: "Correo", subtitle: "contacto@sergioscarniceria.com", href: "mailto:contacto@sergioscarniceria.com", color: "#7b2218" },
  { title: "Cotizaciones", subtitle: "cotizaciones@sergioscarniceria.com", href: "mailto:cotizaciones@sergioscarniceria.com", color: "#a66a10" },
];

/**
 * Qué se promociona en la portada.
 *
 * OJO: NO están ordenados por volumen de venta, sino por UTILIDAD.
 * Sergio fue claro: la barbacoa es lo que más vende pero lo que menos
 * le deja, así que no encabeza la página. Aquí van los preparados y
 * marinados (donde se cobra el trabajo, no solo la carne), los cortes
 * finos de ticket alto y el carbón, que es el complemento con mejor
 * margen de los que sí tienen costo capturado.
 *
 * Los nombres deben coincidir EXACTO con la columna `name` de `products`
 * — la BD guarda el nombre, no el id, así que un typo deja el hueco vacío.
 * Todos los de esta lista tienen foto verificada.
 */
const PRODUCTOS_ESTRELLA = [
  "Arrachera",
  "Rib eye",
  "Cecina",
  "Diezmillo Marinado",
  "Pastor",
  "Longaniza",
  "Hamburguesa",
  "carbon",
];

/**
 * Nombres bonitos solo para mostrar en la web.
 * NO se renombra en la base de datos: `order_items` guarda el nombre
 * del producto, así que cambiarlo rompería reportes e inventario.
 */
const NOMBRE_PUBLICO: Record<string, string> = {
  carbon: "Carbón",
  "Rib eye": "Rib Eye",
  Pastor: "Pastor adobado",
  Hamburguesa: "Hamburguesa de res",
};

/** Frase corta que acompaña a cada producto, para antojar. */
const ANTOJO: Record<string, string> = {
  Arrachera: "Suave y jugosa, la reina de la parrilla",
  "Rib eye": "Nuestro corte más fino, marmoleado",
  Cecina: "Delgada y salada, lista para el comal",
  "Diezmillo Marinado": "Ya marinado, solo lo pones al fuego",
  Pastor: "Adobado en casa, para tus tacos",
  Longaniza: "Receta de la casa, desde 1976",
  Hamburguesa: "Carne molida prensada, gruesa",
  carbon: "Para que no te falte nada",
};

type Destacado = {
  id: string;
  name: string;
  price: number | null;
  image_url: string | null;
  sale_type: string | null;
  fixed_piece_price: number | null;
  category: string | null;
};

// ─── Scroll reveal hook ───
function useReveal() {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    // Si el navegador no soporta IntersectionObserver, mostrar todo de una
    // vez. Antes la sección se quedaba invisible para siempre.
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }

    // Si la sección ya está en pantalla al cargar (o el usuario entró con la
    // página a medio scroll), mostrarla sin esperar.
    const rect = el.getBoundingClientRect();
    if (rect.top < window.innerHeight && rect.bottom > 0) {
      setVisible(true);
      return;
    }

    const observer = new IntersectionObserver(
      ([entry]) => { if (entry.isIntersecting) { setVisible(true); observer.disconnect(); } },
      { threshold: 0, rootMargin: "0px 0px 200px 0px" }
    );
    observer.observe(el);

    // Red de seguridad: si por lo que sea el observer nunca dispara, a los
    // 2 segundos se muestra igual. Más vale sin animación que en blanco.
    const rescate = setTimeout(() => setVisible(true), 2000);

    return () => { observer.disconnect(); clearTimeout(rescate); };
  }, []);

  return { ref, visible };
}

// ─── Animated counter ───
function AnimatedCounter({ target, prefix = "", suffix = "", duration = 1200 }: { target: number; prefix?: string; suffix?: string; duration?: number }) {
  const [count, setCount] = useState(0);
  const { ref, visible } = useReveal();

  useEffect(() => {
    if (!visible) return;
    let start = 0;
    const step = Math.max(1, Math.floor(target / (duration / 16)));
    const timer = setInterval(() => {
      start += step;
      if (start >= target) { setCount(target); clearInterval(timer); }
      else setCount(start);
    }, 16);
    return () => clearInterval(timer);
  }, [visible, target, duration]);

  return <span ref={ref}>{prefix}{count.toLocaleString("es-MX")}{suffix}</span>;
}

// ─── PIN entry ───
function PinEntry({ onSuccess }: { onSuccess: (role: string, name: string) => void }) {
  const supabase = getSupabaseClient();
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);

  async function checkPin() {
    if (!pin.trim()) return;
    setChecking(true);
    setError("");

    // Timeout de 10 segundos para evitar cuelgue
    const timeout = setTimeout(() => {
      setChecking(false);
      setError("Conexión lenta. Intenta de nuevo.");
    }, 10000);

    try {
      // El PIN se valida en el servidor (ya no se lee la tabla desde el navegador)
      // y de regreso viene la identidad del empleado para la base de datos.
      const res = await fetch("/api/auth/verify-pin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin: pin.trim() }),
      });
      clearTimeout(timeout);
      if (res.ok) {
        const data = await res.json();
        await activarSesionEmpleado(data.session);
        onSuccess(data.role, data.name || "");
        setChecking(false);
        return;
      }
      setError(res.status === 429 ? "Demasiados intentos, espera un minuto" : "PIN incorrecto");
      setChecking(false);
    } catch {
      clearTimeout(timeout);
      setError("Error de conexión. Intenta de nuevo.");
      setChecking(false);
    }
  }

  return (
    <div>
      <input value={pin} onChange={(e) => { setPin(e.target.value); setError(""); }} onKeyDown={(e) => e.key === "Enter" && checkPin()} type="password" placeholder="PIN" autoFocus
        style={{ padding: "14px 18px", borderRadius: 14, border: `1.5px solid ${C.border}`, outline: "none", fontSize: 20, textAlign: "center", letterSpacing: 8, width: "100%", maxWidth: 220, marginBottom: 10, color: C.text, background: "rgba(255,255,255,0.8)" }} />
      {error && <div style={{ color: C.danger, fontSize: 13, fontWeight: 700, marginBottom: 8 }}>{error}</div>}
      <button onClick={checkPin} disabled={checking} style={{ padding: "12px 32px", borderRadius: 14, border: "none", background: C.primary, color: "white", fontWeight: 800, cursor: "pointer", fontSize: 15 }}>
        {checking ? "..." : "Entrar"}
      </button>
    </div>
  );
}

// ─── Quick Stats ───
function QuickStats({ showInventory = false }: { showInventory?: boolean }) {
  const supabase = getSupabaseClient();
  const [stats, setStats] = useState<{ pedidosHoy: number; ventasHoy: number; pendientes: number; enCamino: number; inventoryValue: number } | null>(null);

  useEffect(() => {
    async function load() {
      const today = new Date();
      const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
      const ordersPromise = supabase.from("orders").select("id, status, delivery_status").gte("created_at", `${todayStr}T00:00:00`);
      // Ventas reales cobradas (cash_movements tipo venta del día)
      const cashPromise = supabase.from("cash_movements").select("amount, type").gte("created_at", `${todayStr}T00:00:00`).eq("type", "venta");
      const bodegaPromise = showInventory ? supabase.from("bodega_items").select("stock, cost").eq("is_active", true) : Promise.resolve({ data: [] as any[] });
      const complementosPromise = showInventory ? supabase.from("products").select("stock, purchase_price, category, fixed_piece_price").eq("is_active", true) : Promise.resolve({ data: [] as any[] });
      const [{ data: ordersData }, { data: cashData }, { data: bodegaData }, { data: productsData }] = await Promise.all([ordersPromise, cashPromise, bodegaPromise, complementosPromise]);
      const orders = ordersData || [];
      const ventasHoy = (cashData || []).reduce((acc: number, m: any) => acc + Number(m.amount || 0), 0);
      const pendientes = orders.filter((o: any) => o.status === "nuevo" || o.status === "proceso").length;
      const enCamino = orders.filter((o: any) => o.delivery_status === "en_camino").length;
      const bodegaValue = (bodegaData || []).reduce((acc: number, i: any) => acc + (Number(i.stock) || 0) * (Number(i.cost) || 0), 0);
      const complementos = (productsData || []).filter((p: any) => p.category === "Complementos" || (p.fixed_piece_price !== null && Number(p.fixed_piece_price) > 0));
      const complementosValue = complementos.reduce((acc: number, p: any) => acc + (Number(p.stock) || 0) * (Number(p.purchase_price) || 0), 0);
      setStats({ pedidosHoy: orders.length, ventasHoy, pendientes, enCamino, inventoryValue: bodegaValue + complementosValue });
    }
    load();
  }, [showInventory]);

  if (!stats) return null;
  return (
    <div className="qs-grid" style={{ display: "grid", gridTemplateColumns: `repeat(${showInventory ? 5 : 4}, 1fr)`, gap: 10, marginBottom: 16 }}>
      {[
        { label: "Pedidos hoy", value: stats.pedidosHoy, color: C.text },
        { label: "Ventas hoy", value: `$${stats.ventasHoy.toLocaleString("es-MX", { maximumFractionDigits: 0 })}`, color: C.primary },
        { label: "En producción", value: stats.pendientes, color: stats.pendientes > 0 ? C.warning : C.success },
        { label: "En camino", value: stats.enCamino, color: stats.enCamino > 0 ? C.info : C.muted },
        ...(showInventory ? [{ label: "Inventario", value: `$${stats.inventoryValue.toLocaleString("es-MX", { maximumFractionDigits: 0 })}`, color: C.primary }] : []),
      ].map((s) => (
        <div key={s.label} style={{ background: C.bgSoft, border: `1px solid ${C.border}`, borderRadius: 14, padding: "10px 14px", textAlign: "center" }}>
          <div style={{ fontSize: 11, color: C.muted, fontWeight: 700 }}>{s.label}</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: s.color }}>{s.value}</div>
        </div>
      ))}
    </div>
  );
}

// ─── Section wrapper with animation ───
function Section({ children, id, delay = 0, className = "" }: { children: React.ReactNode; id?: string; delay?: number; className?: string }) {
  const { ref, visible } = useReveal();
  return (
    <div ref={ref} id={id} className={className} style={{
      opacity: visible ? 1 : 0,
      transform: visible ? "translateY(0)" : "translateY(40px)",
      transition: `opacity 0.7s ease ${delay}s, transform 0.7s ease ${delay}s`,
      willChange: "opacity, transform",
    }}>
      {children}
    </div>
  );
}

// ═══════════ MAIN COMPONENT ═══════════
export default function HomePage() {
  const [openRecipe, setOpenRecipe] = useState<string | null>(null);
  const [showOps, setShowOps] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [empRole, setEmpRole] = useState<string | null>(null);
  const [empName, setEmpName] = useState("");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [customerCount, setCustomerCount] = useState(1580000);
  const [productCount, setProductCount] = useState(168);
  const [destacados, setDestacados] = useState<Destacado[]>([]);

  useEffect(() => {
    const role = typeof window !== "undefined" ? sessionStorage.getItem("pin_role") : null;
    if (role) setEmpRole(role);
    // Conteos estáticos para no saturar Supabase con tráfico público.
    // Productos: 168 activos, verificado en la tabla `products` (sep 2026).
    // Clientes: acumulado histórico de los 50 años, cifra que definió Sergio.
    setCustomerCount(1580000);
    setProductCount(168);
  }, []);

  // Precios en vivo de los productos más vendidos.
  // Se leen de la misma tabla que usa el mostrador, así que la página
  // nunca muestra un precio viejo: si Sergio lo cambia en admin, cambia aquí.
  useEffect(() => {
    let cancelado = false;

    async function cargarDestacados() {
      try {
        const supabase = getSupabaseClient();
        const { data, error } = await supabase
          .from("products")
          .select("id, name, price, image_url, sale_type, fixed_piece_price, category")
          .in("name", PRODUCTOS_ESTRELLA)
          .eq("is_active", true);

        if (error || !data || cancelado) return;

        // Respetar el orden de PRODUCTOS_ESTRELLA (van de más a menos vendido)
        const ordenados = PRODUCTOS_ESTRELLA
          .map((nombre) => data.find((p) => p.name === nombre))
          .filter(Boolean) as Destacado[];

        setDestacados(ordenados);
      } catch {
        // Si falla, la sección simplemente no se muestra. Nunca rompe la página.
      }
    }

    cargarDestacados();
    return () => { cancelado = true; };
  }, []);

  useEffect(() => {
    const handleScroll = () => setScrolled(window.scrollY > 60);
    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => window.removeEventListener("scroll", handleScroll);
  }, []);

  return (
    <>
      {/* Portada pública: vive en src/components/landing/LandingPublica.tsx */}
      <LandingPublica />

      {/* Lo de abajo es solo para el personal y queda fuera de la portada
          para que sus estilos no se mezclen. */}
      <style dangerouslySetInnerHTML={{ __html: `
        @media (max-width: 700px) { .qs-grid { grid-template-columns: repeat(2, 1fr) !important; } }
        @keyframes slideInLeft { from { opacity: 0; transform: translateX(-30px); } to { opacity: 1; transform: translateX(0); } }
        .mod-link { transition: all 0.2s ease; }
        .mod-link:hover { background: rgba(123,34,24,0.06) !important; transform: translateX(4px); }
      ` }} />
      <div style={{ background: "#4A120B", padding: "0 20px 84px", fontFamily: "'Segoe UI', system-ui, -apple-system, Arial, sans-serif" }}>
        {/* ─── CENTRO DE OPERACIONES (solo personal) ───
            Antes era un botón rojo grande a media página: el cliente que
            entraba a comprar carne veía un acceso al sistema interno.
            Ahora es un enlace discreto, del tamaño del texto legal. */}
        <Section>
          <div style={{ textAlign: "center", padding: "20px 0 40px" }}>
            <div style={{ display: "flex", gap: 12, justifyContent: "center", flexWrap: "wrap" }}>
              <button onClick={() => setShowOps(!showOps)} style={{
                padding: "8px 14px", borderRadius: 10, border: "none",
                background: "transparent",
                color: "#F3B3A6", cursor: "pointer", fontWeight: 500, fontSize: 12,
                opacity: showOps ? 1 : 0.45, textDecoration: showOps ? "underline" : "none",
              }}>
                {showOps ? "Cerrar panel" : "Acceso personal"}
              </button>
            </div>

            {showOps && (
              <div style={{
                marginTop: 16, padding: 24, borderRadius: 24,
                background: "rgba(255,255,255,0.95)", border: `1px solid ${C.border}`,
                boxShadow: "0 16px 50px rgba(91,25,15,0.10)", maxWidth: 960,
                marginLeft: "auto", marginRight: "auto", textAlign: "left",
                animation: "slideInLeft 0.3s ease",
              }}>
                {empRole ? (
                  <>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16, flexWrap: "wrap", gap: 10 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        <div style={{ width: 40, height: 40, borderRadius: 12, background: C.primary, display: "flex", alignItems: "center", justifyContent: "center", color: "white", fontWeight: 800, fontSize: 18 }}>
                          {empRole === "admin" ? "A" : empRole === "cajera" ? "C" : empRole === "contabilidad" ? "$" : "K"}
                        </div>
                        <div>
                          <div style={{ fontWeight: 800, color: C.text, fontSize: 16 }}>
                            {empRole === "admin" ? "Administrador" : empRole === "cajera" ? "Cajera" : empRole === "contabilidad" ? "Contabilidad" : "Carnicero"}
                            {empName && <span style={{ fontWeight: 600, color: C.muted }}> — {empName}</span>}
                          </div>
                          <div style={{ fontSize: 12, color: C.muted }}>Centro de operaciones</div>
                        </div>
                        <NotificationBell />
                      </div>
                      <button onClick={() => { setEmpRole(null); setEmpName(""); sessionStorage.removeItem("pin_role"); sessionStorage.removeItem("pin_name"); cerrarSesionEmpleado(); }}
                        style={{ padding: "8px 16px", borderRadius: 10, border: `1px solid ${C.border}`, background: "white", color: C.muted, fontWeight: 700, cursor: "pointer", fontSize: 13 }}>
                        Cerrar sesión
                      </button>
                    </div>

                    {(empRole === "admin" || empRole === "cajera") && <QuickStats showInventory={empRole === "admin"} />}

                    {Object.entries(moduleCategories).map(([key, cat]) => {
                      if (!cat.roles.includes(empRole!)) return null;
                      return (
                        <div key={key} style={{ marginBottom: 16 }}>
                          <div style={{ fontSize: 13, fontWeight: 800, color: C.muted, marginBottom: 8, textTransform: "uppercase", letterSpacing: 0.5 }}>
                            {cat.label}
                          </div>
                          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 8 }}>
                            {cat.items.map((m) => (
                              <Link key={m.href} href={m.href} {...("target" in m ? { target: (m as any).target } : {})} className="mod-link" style={{
                                display: "flex", alignItems: "center", gap: 10, padding: "12px 14px",
                                borderRadius: 14, background: C.bgSoft, border: `1px solid ${C.border}`,
                                color: C.text, textDecoration: "none",
                              }}>
                                <div>
                                  <div style={{ fontWeight: 700, fontSize: 14 }}>{m.title}</div>
                                  <div style={{ fontSize: 11, color: C.muted, marginTop: 2 }}>{m.desc}</div>
                                </div>
                              </Link>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </>
                ) : (
                  <div style={{ textAlign: "center", padding: "24px 0" }}>
                    <div style={{ marginBottom: 14, fontWeight: 800, color: C.text, fontSize: 18 }}>Centro de operaciones</div>
                    <div style={{ marginBottom: 16, color: C.muted, fontSize: 15 }}>Ingresa tu PIN para acceder</div>
                    <PinEntry onSuccess={(role, name) => { setEmpRole(role); setEmpName(name); sessionStorage.setItem("pin_role", role); }} />
                  </div>
                )}
              </div>
            )}
          </div>
        </Section>

        <div style={{ textAlign: "center", padding: "8px 0 24px" }}>
          <div style={{ color: "#F3B3A6", opacity: 0.7, fontSize: 13 }}>
            © {new Date().getFullYear()} Sergio&apos;s Carnicería, Ezequiel Montes, Qro.
          </div>
        </div>
      </div>
    </>
  );
}
