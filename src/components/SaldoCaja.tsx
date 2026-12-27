"use client";

/**
 * Saldo a favor en Caja: recargar el saldo de un cliente y cobrar un ticket con saldo.
 * Todo pasa por el servidor (/api/caja/saldo) con la sesión del empleado; el navegador
 * nunca toca las tablas de saldo.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { getSupabaseClient } from "@/lib/supabase";
import { getCaja } from "@/lib/caja";
import { smartPrintTicket } from "@/lib/printer";

type ClienteMin = { id: string; name: string };
const C = { text: "#3b1c16", muted: "#7a5a52", line: "rgba(92,27,17,0.15)", primary: "#7b2218", green: "#1f7a4d", greenSoft: "#e8f3ec", danger: "#b3261e" };
const pesos = (n: number) => `$${(Math.round(n * 100) / 100).toLocaleString("es-MX", { minimumFractionDigits: n % 1 ? 2 : 0 })}`;

async function api(body: Record<string, unknown>): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  try {
    const { data: ses } = await getSupabaseClient().auth.getSession();
    const res = await fetch("/api/caja/saldo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, access_token: ses.session?.access_token || "" }),
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok && data?.success === true, data };
  } catch {
    return { ok: false, data: { error: "Sin conexión. Intenta de nuevo." } };
  }
}

/** Cuánto adelanto tiene disponible un cliente (lo que dejó pagado para un pedido futuro) */
export async function consultarAdelanto(customerId: string): Promise<{ adelanto: number; lista: { concepto: string | null; disponible: number; created_at: string }[] } | null> {
  const r = await api({ accion: "adelantos", customer_id: customerId });
  if (!r.ok) return null;
  return { adelanto: Number(r.data.adelanto || 0), lista: (r.data.lista as { concepto: string | null; disponible: number; created_at: string }[]) || [] };
}

/** Tarjeta de cliente leída por el lector: CLI-<uuid> (tolera teclados que cambian el guion) */
function idDeTarjeta(texto: string): string | null {
  const m = (texto || "").toLowerCase().replace(/[^a-z0-9]/g, "").match(/cli([0-9a-f]{32})/);
  if (!m) return null;
  const h = m[1];
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const overlay: React.CSSProperties = { position: "fixed", inset: 0, background: "rgba(0,0,0,0.55)", zIndex: 1200, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 };
const caja: React.CSSProperties = { background: "#fff", borderRadius: 20, padding: 22, width: "100%", maxWidth: 460, maxHeight: "92vh", overflowY: "auto", display: "grid", gap: 12, color: C.text };
const input: React.CSSProperties = { width: "100%", padding: "14px 14px", borderRadius: 12, border: `1px solid ${C.line}`, fontSize: 17, boxSizing: "border-box" };
const btn = (fondo: string, color = "#fff"): React.CSSProperties => ({ padding: "14px 16px", borderRadius: 12, border: fondo === "#fff" ? `1px solid ${C.line}` : "none", background: fondo, color, fontWeight: 800, fontSize: 16, cursor: "pointer" });

/** Segundo camino para autorizar: la clave del administrador (cuando el cliente no tiene cuenta o NIP). */
function ClaveAdmin({ tipo, solicitudId, texto }: { tipo: "saldo" | "canje"; solicitudId: string; texto: string }) {
  const [abierto, setAbierto] = useState(false);
  const [clave, setClave] = useState("");
  const [error, setError] = useState("");
  const [enviando, setEnviando] = useState(false);
  async function autorizar() {
    if (enviando) return;
    setError("");
    if (!/^\d{4}$/.test(clave)) { setError("Escribe la clave de administrador (4 números)."); return; }
    setEnviando(true);
    const r = await api({ accion: "autorizar_admin", tipo, solicitud_id: solicitudId, clave });
    setEnviando(false);
    setClave("");
    // Si quedó autorizada, la ventana lo detecta sola en unos segundos
    if (!r.ok) setError(String(r.data.error || "No se pudo autorizar."));
  }
  if (!abierto) return <button onClick={() => setAbierto(true)} style={btn("#fff", C.text)}>🔑 Autorizar con clave de administrador</button>;
  return (
    <div style={{ border: `1px solid ${C.line}`, borderRadius: 14, padding: 12, display: "grid", gap: 8 }}>
      <div style={{ fontSize: 14, fontWeight: 700, color: C.muted }}>{texto}</div>
      <input type="password" inputMode="numeric" maxLength={4} value={clave} autoFocus placeholder="Clave de administrador" onChange={(e) => setClave(e.target.value.replace(/\D/g, "").slice(0, 4))} onKeyDown={(e) => e.key === "Enter" && autorizar()} style={{ ...input, textAlign: "center", letterSpacing: 6 }} />
      {error && <div style={{ color: C.danger, fontWeight: 700, fontSize: 14 }}>{error}</div>}
      <button onClick={autorizar} disabled={enviando} style={btn(C.primary)}>{enviando ? "Revisando…" : "Autorizar"}</button>
    </div>
  );
}

/**
 * Canje de puntos: antes de aplicar el regalo, lo autoriza el cliente en su celular con su NIP
 * o el administrador con su clave. Así nadie puede usar los puntos de otro cliente.
 */
export function CanjePuntosModal({
  customerId, customerName, orderId, puntos, regalo, onAutorizado, onClose,
}: {
  customerId: string;
  customerName: string;
  orderId: string;
  puntos: number;
  regalo: string;
  onAutorizado: () => void;
  onClose: () => void;
}) {
  const [solicitud, setSolicitud] = useState<string | null>(null);
  const [info, setInfo] = useState<{ tiene_cuenta: boolean; tiene_pin: boolean } | null>(null);
  const [error, setError] = useState("");
  const vivo = useRef(true);
  const solicitudRef = useRef<string | null>(null);
  const resuelto = useRef(false);

  useEffect(() => {
    vivo.current = true;
    (async () => {
      const r = await api({ accion: "canje_solicitar", customer_id: customerId, order_id: orderId, puntos, regalo, caja: getCaja() });
      if (!vivo.current) return;
      if (!r.ok) { setError(String(r.data.error || "No se pudo pedir la autorización.")); return; }
      solicitudRef.current = String(r.data.solicitud_id);
      setSolicitud(solicitudRef.current);
      setInfo({ tiene_cuenta: Boolean(r.data.tiene_cuenta), tiene_pin: Boolean(r.data.tiene_pin) });
    })();
    return () => {
      vivo.current = false;
      if (solicitudRef.current && !resuelto.current) api({ accion: "canje_cancelar", solicitud_id: solicitudRef.current });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!solicitud) return;
    const t = setInterval(async () => {
      const r = await api({ accion: "canje_estado", solicitud_id: solicitud });
      if (!vivo.current || !r.ok) return;
      const estado = String(r.data.estado);
      if (estado === "pendiente") return;
      clearInterval(t);
      resuelto.current = true;
      if (estado === "autorizada") { onAutorizado(); return; }
      setSolicitud(null);
      setError(estado === "rechazada" ? "El cliente no autorizó usar sus puntos." : "Se acabó el tiempo y nadie lo autorizó. Vuelve a pedir el descuento de puntos.");
    }, 2000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [solicitud]);

  return (
    <div style={overlay}>
      <div style={caja}>
        <div style={{ fontSize: 22, fontWeight: 900 }}>⭐ Descontar {puntos.toLocaleString("es-MX")} puntos</div>
        <div style={{ fontWeight: 800, fontSize: 17 }}>{regalo} · {customerName}</div>
        {solicitud && info && (
          <>
            <div style={{ background: "#fff4d6", borderRadius: 14, padding: 16, textAlign: "center" }}>
              <div style={{ fontSize: 34 }}>📱</div>
              {info.tiene_cuenta ? (
                <>
                  <div style={{ fontWeight: 800, fontSize: 17 }}>Pídele al cliente que abra “Mi cuenta” en su celular</div>
                  <div style={{ color: C.muted, marginTop: 4 }}>Le aparece el descuento para autorizarlo con su NIP{info.tiene_pin ? "" : " (lo crea ahí mismo)"}. Tiene 3 minutos.</div>
                </>
              ) : (
                <>
                  <div style={{ fontWeight: 800, fontSize: 17 }}>Este cliente todavía no tiene cuenta en la tienda</div>
                  <div style={{ color: C.muted, marginTop: 4 }}>Invítalo a registrarse en sergioscarniceria.com/pedir para autorizar con su NIP, o que lo autorice el administrador.</div>
                </>
              )}
            </div>
            <ClaveAdmin tipo="canje" solicitudId={solicitud} texto="El administrador autoriza este descuento de puntos con su clave." />
          </>
        )}
        {!solicitud && !error && <div style={{ textAlign: "center", fontWeight: 700, padding: 12, color: C.muted }}>Pidiendo autorización…</div>}
        {error && <div style={{ color: C.danger, fontWeight: 800 }}>{error}</div>}
        <button onClick={onClose} style={btn("#fff", C.text)}>{error ? "Cerrar" : "Cancelar"}</button>
      </div>
    </div>
  );
}

/** Paso común: identificar al cliente con su tarjeta (lector) o por nombre */
function ElegirCliente({ clientes, sugerido, onElegir }: { clientes: ClienteMin[]; sugerido?: ClienteMin | null; onElegir: (c: ClienteMin) => void }) {
  const [texto, setTexto] = useState("");
  const [aviso, setAviso] = useState("");
  const ref = useRef<HTMLInputElement | null>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  const norm = (t: string) => t.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, " ").trim();
  const coincidencias = useMemo(() => {
    const q = norm(texto);
    if (q.length < 2 || idDeTarjeta(texto)) return [];
    return clientes.filter((c) => norm(c.name).includes(q)).slice(0, 8);
  }, [texto, clientes]);

  function alEnter() {
    const id = idDeTarjeta(texto);
    if (!id) { if (coincidencias.length === 1) onElegir(coincidencias[0]); return; }
    const c = clientes.find((x) => x.id === id);
    if (c) onElegir(c);
    else { setAviso("Esa tarjeta no corresponde a un cliente registrado."); setTexto(""); }
  }

  return (
    <>
      <div style={{ fontSize: 14, color: C.muted }}>Pasa la tarjeta del cliente por el lector, o escribe su nombre.</div>
      <input ref={ref} value={texto} onChange={(e) => { setTexto(e.target.value); setAviso(""); }} onKeyDown={(e) => { if (e.key === "Enter") alEnter(); }} placeholder="Tarjeta o nombre del cliente" style={input} autoComplete="off" />
      {aviso && <div style={{ color: C.danger, fontWeight: 700, fontSize: 14 }}>{aviso}</div>}
      {sugerido && !texto && (
        <button onClick={() => onElegir(sugerido)} style={btn(C.greenSoft, "#1f5c3b")}>Es el cliente del ticket: {sugerido.name}</button>
      )}
      {coincidencias.map((c) => (
        <button key={c.id} onClick={() => onElegir(c)} style={{ ...btn("#fff", C.text), textAlign: "left", fontWeight: 700 }}>{c.name}</button>
      ))}
    </>
  );
}

/** Recarga de saldo: el dinero entra al corte de esta caja y se abona al cliente */
export function RecargaSaldoModal({ clientes, onClose }: { clientes: ClienteMin[]; onClose: () => void }) {
  const [cliente, setCliente] = useState<ClienteMin | null>(null);
  const [info, setInfo] = useState<{ saldo: number; bono_pct: number; bono_minimo: number; debe: number } | null>(null);
  const [monto, setMonto] = useState("");
  const [metodo, setMetodo] = useState<"efectivo" | "tarjeta" | "transferencia">("efectivo");
  const [error, setError] = useState("");
  const [guardando, setGuardando] = useState(false);
  const [listo, setListo] = useState<{ saldo: number; bono: number; monto: number } | null>(null);

  async function elegir(c: ClienteMin) {
    setError("");
    const r = await api({ accion: "consulta", customer_id: c.id });
    if (!r.ok) { setError(String(r.data.error || "No se pudo consultar el saldo.")); return; }
    setCliente(c);
    setInfo({ saldo: Number(r.data.saldo || 0), bono_pct: Number(r.data.bono_pct || 0), bono_minimo: Number(r.data.bono_minimo || 0), debe: Number(r.data.debe || 0) });
  }

  const m = Math.round(Number(monto) * 100) / 100;
  const bono = info && info.bono_pct > 0 && m >= info.bono_minimo ? Math.round(m * info.bono_pct) / 100 : 0;

  async function guardar() {
    if (!cliente || guardando) return;
    if (!m || m <= 0) { setError("Escribe cuánto deposita."); return; }
    if (!window.confirm(`¿Registrar recarga de ${pesos(m)} en ${metodo} para ${cliente.name}?\n\nEl dinero entra al corte de la Caja ${getCaja()}.`)) return;
    setGuardando(true);
    setError("");
    const r = await api({ accion: "recarga", customer_id: cliente.id, monto: m, metodo, caja: getCaja() });
    setGuardando(false);
    if (!r.ok) { setError(String(r.data.error || "No se pudo registrar la recarga.")); return; }
    setListo({ saldo: Number(r.data.saldo || 0), bono: Number(r.data.bono || 0), monto: m });
  }

  return (
    <div style={overlay}>
      <div style={caja}>
        <div style={{ fontSize: 22, fontWeight: 900 }}>💰 Recargar saldo de cliente</div>
        {listo && cliente ? (
          <>
            <div style={{ background: C.greenSoft, borderRadius: 14, padding: 16, textAlign: "center" }}>
              <div style={{ fontWeight: 800, color: "#1f5c3b" }}>Recarga registrada · {cliente.name}</div>
              <div style={{ fontSize: 15, color: "#1f5c3b", marginTop: 4 }}>Depositó {pesos(listo.monto)}{listo.bono > 0 ? ` + ${pesos(listo.bono)} de regalo` : ""}</div>
              <div style={{ fontSize: 34, fontWeight: 900, color: "#1f5c3b", marginTop: 6 }}>Saldo: {pesos(listo.saldo)}</div>
            </div>
            <button onClick={onClose} style={btn(C.primary)}>Cerrar</button>
          </>
        ) : !cliente ? (
          <>
            <ElegirCliente clientes={clientes} onElegir={elegir} />
            {error && <div style={{ color: C.danger, fontWeight: 700, fontSize: 14 }}>{error}</div>}
            <button onClick={onClose} style={btn("#fff", C.text)}>Cancelar</button>
          </>
        ) : (
          <>
            <div style={{ fontWeight: 800, fontSize: 18 }}>{cliente.name}</div>
            <div style={{ color: C.muted }}>Saldo actual: <b>{pesos(info?.saldo || 0)}</b></div>
            <input type="number" inputMode="decimal" value={monto} onChange={(e) => setMonto(e.target.value)} placeholder="¿Cuánto deposita?" style={{ ...input, fontSize: 24, fontWeight: 800 }} autoFocus />
            <div style={{ display: "flex", gap: 8 }}>
              {[500, 1000, 2000].map((v) => <button key={v} onClick={() => setMonto(String(v))} style={{ ...btn("#fff", C.text), flex: 1 }}>{pesos(v)}</button>)}
            </div>
            {info && info.bono_pct > 0 && (
              <div style={{ fontSize: 14, color: bono > 0 ? "#1f5c3b" : C.muted, fontWeight: 700 }}>
                {bono > 0 ? `🎁 Se le abonan ${pesos(m + bono)} (${pesos(bono)} de regalo)` : `Desde ${pesos(info.bono_minimo)} se le regala ${info.bono_pct}% extra`}
              </div>
            )}
            <div style={{ display: "flex", gap: 8 }}>
              {(["efectivo", "tarjeta", "transferencia"] as const).map((x) => (
                <button key={x} onClick={() => setMetodo(x)} style={{ ...btn(metodo === x ? C.primary : "#fff", metodo === x ? "#fff" : C.text), flex: 1, fontSize: 14, textTransform: "capitalize" }}>{x}</button>
              ))}
            </div>
            {info && info.debe > 0 && (
              <div style={{ fontSize: 14, color: "#8a5a00", fontWeight: 700 }}>Este cliente debe {pesos(info.debe)} de crédito: la recarga se registra normal, pero sin el regalo extra hasta que liquide.</div>
            )}
            {error && <div style={{ color: C.danger, fontWeight: 700, fontSize: 14 }}>{error}</div>}
            <button onClick={guardar} disabled={guardando} style={btn(C.green)}>{guardando ? "Guardando…" : "Registrar recarga"}</button>
            <button onClick={onClose} style={btn("#fff", C.text)}>Cancelar</button>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * Adelanto para un pedido futuro: el cliente deja dinero hoy por algo que recoge después.
 * Entra al corte de hoy, se le imprime su comprobante y al cobrar el pedido solo paga la diferencia.
 */
export function AdelantoModal({ clientes, cajera, onClose }: { clientes: ClienteMin[]; cajera?: string | null; onClose: () => void }) {
  const [cliente, setCliente] = useState<ClienteMin | null>(null);
  const [esNuevo, setEsNuevo] = useState(false);
  const [nombre, setNombre] = useState("");
  const [telefono, setTelefono] = useState("");
  const [monto, setMonto] = useState("");
  const [concepto, setConcepto] = useState("");
  const [metodo, setMetodo] = useState<"efectivo" | "tarjeta" | "transferencia">("efectivo");
  const [error, setError] = useState("");
  const [guardando, setGuardando] = useState(false);
  const [listo, setListo] = useState<{ nombre: string; monto: number; metodo: string; concepto: string; folio: string; total: number; aviso?: string } | null>(null);

  const m = Math.round(Number(monto) * 100) / 100;
  const hayCliente = Boolean(cliente) || esNuevo;

  function imprimir(d: { nombre: string; monto: number; metodo: string; concepto: string; folio: string; total: number }) {
    smartPrintTicket({
      folio: `ADELANTO ${d.folio}`,
      customerName: d.nombre,
      cashier: cajera || null,
      items: [{ product: `ADELANTO: ${d.concepto}`, quantity: 1, price: d.monto, sale_type: "pieza", is_fixed_price_piece: true, total: d.monto }],
      subtotal: d.monto,
      total: d.monto,
      paymentMethod: d.metodo,
      type: "cobro",
      notes: `COMPROBANTE DE ADELANTO. No es venta: se descuenta al recoger tu pedido. Adelanto a tu favor: $${d.total.toLocaleString("es-MX")}. Consérvalo.`,
    }).catch(() => { /* si no imprime, el adelanto ya quedó guardado */ });
  }

  async function guardar() {
    if (guardando) return;
    setError("");
    if (!hayCliente) { setError("Escoge al cliente."); return; }
    if (esNuevo && nombre.trim().length < 3) { setError("Escribe el nombre del cliente."); return; }
    if (esNuevo && telefono.replace(/\D/g, "").length !== 10) { setError("Escribe su celular a 10 dígitos."); return; }
    if (!m || m <= 0) { setError("Escribe cuánto deja de adelanto."); return; }
    if (concepto.trim().length < 3) { setError("Escribe qué encargó y para cuándo."); return; }
    const quien = cliente ? cliente.name : nombre.trim();
    if (!window.confirm(`¿Registrar adelanto de ${pesos(m)} en ${metodo} de ${quien}?\n\nPor: ${concepto.trim()}\n\nEl dinero entra al corte de la Caja ${getCaja()}.`)) return;
    setGuardando(true);
    const r = await api({ accion: "adelanto", customer_id: cliente?.id, nuevo: esNuevo ? { nombre: nombre.trim(), telefono } : undefined, monto: m, metodo, caja: getCaja(), concepto: concepto.trim() });
    setGuardando(false);
    if (!r.ok) { setError(String(r.data.error || "No se pudo registrar el adelanto.")); return; }
    const d = { nombre: String(r.data.nombre || quien), monto: m, metodo, concepto: concepto.trim(), folio: String(r.data.folio || ""), total: Number(r.data.adelanto_total || m), aviso: r.data.aviso ? String(r.data.aviso) : undefined };
    setListo(d);
    imprimir(d);
  }

  return (
    <div style={overlay}>
      <div style={caja}>
        <div style={{ fontSize: 22, fontWeight: 900 }}>💵 Adelanto para un pedido</div>
        {listo ? (
          <>
            <div style={{ background: C.greenSoft, borderRadius: 14, padding: 16, textAlign: "center" }}>
              <div style={{ fontWeight: 800, color: "#1f5c3b" }}>Adelanto registrado · {listo.nombre}</div>
              <div style={{ fontSize: 34, fontWeight: 900, color: "#1f5c3b", marginTop: 6 }}>{pesos(listo.monto)}</div>
              <div style={{ fontSize: 15, color: "#1f5c3b", marginTop: 4 }}>{listo.concepto}</div>
              <div style={{ fontSize: 14, color: "#1f5c3b", marginTop: 6, fontWeight: 700 }}>Ya entró al corte de hoy. Al cobrar su pedido se le descuenta solo.</div>
            </div>
            {listo.aviso && <div style={{ color: "#8a5a00", fontWeight: 700, fontSize: 14 }}>{listo.aviso}</div>}
            <button onClick={() => imprimir(listo)} style={btn("#fff", C.text)}>🖨️ Volver a imprimir comprobante</button>
            <button onClick={onClose} style={btn(C.primary)}>Cerrar</button>
          </>
        ) : !hayCliente ? (
          <>
            <ElegirCliente clientes={clientes} onElegir={(c) => { setCliente(c); setError(""); }} />
            <button onClick={() => { setEsNuevo(true); setError(""); }} style={btn("#fff", C.text)}>➕ Es cliente nuevo</button>
            {error && <div style={{ color: C.danger, fontWeight: 700, fontSize: 14 }}>{error}</div>}
            <button onClick={onClose} style={btn("#fff", C.text)}>Cancelar</button>
          </>
        ) : (
          <>
            {cliente ? (
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <div style={{ fontWeight: 800, fontSize: 18 }}>{cliente.name}</div>
                <button onClick={() => setCliente(null)} style={{ ...btn("#fff", C.text), padding: "8px 12px", fontSize: 14 }}>Cambiar</button>
              </div>
            ) : (
              <>
                <input value={nombre} onChange={(e) => setNombre(e.target.value)} placeholder="Nombre del cliente" style={input} autoFocus />
                <input value={telefono} inputMode="numeric" onChange={(e) => setTelefono(e.target.value.replace(/\D/g, "").slice(0, 10))} placeholder="Celular (10 dígitos)" style={input} />
                <button onClick={() => { setEsNuevo(false); setNombre(""); setTelefono(""); }} style={{ ...btn("#fff", C.text), padding: "8px 12px", fontSize: 14 }}>Mejor buscarlo en la lista</button>
              </>
            )}
            <input type="number" inputMode="decimal" value={monto} onChange={(e) => setMonto(e.target.value)} placeholder="¿Cuánto deja de adelanto?" style={{ ...input, fontSize: 24, fontWeight: 800 }} />
            <div style={{ display: "flex", gap: 8 }}>
              {[200, 500, 1000].map((v) => <button key={v} onClick={() => setMonto(String(v))} style={{ ...btn("#fff", C.text), flex: 1 }}>{pesos(v)}</button>)}
            </div>
            <input value={concepto} onChange={(e) => setConcepto(e.target.value)} placeholder="¿Qué encargó y para cuándo? Ej. 1 cabeza para el sábado" style={input} />
            <div style={{ display: "flex", gap: 8 }}>
              {(["efectivo", "tarjeta", "transferencia"] as const).map((x) => (
                <button key={x} onClick={() => setMetodo(x)} style={{ ...btn(metodo === x ? C.primary : "#fff", metodo === x ? "#fff" : C.text), flex: 1, fontSize: 14, textTransform: "capitalize" }}>{x}</button>
              ))}
            </div>
            {error && <div style={{ color: C.danger, fontWeight: 700, fontSize: 14 }}>{error}</div>}
            <button onClick={guardar} disabled={guardando} style={btn(C.green)}>{guardando ? "Guardando…" : "Registrar adelanto e imprimir comprobante"}</button>
            <button onClick={onClose} style={btn("#fff", C.text)}>Cancelar</button>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * Cobro con saldo: Caja pide autorización, el cliente la aprueba en su celular con su PIN y
 * entonces se cobra el ticket. Si el cobro no se completa, el saldo se regresa solo.
 */
export function PagoSaldoModal({
  clientes, clienteDelTicket, orderId, monto, cobrar, onClose,
}: {
  clientes: ClienteMin[];
  clienteDelTicket: ClienteMin | null;
  orderId: string;
  monto: number;
  /** Cobra el ticket con método "saldo" y dice cómo quedó. "desconocido" = no se pudo confirmar. */
  cobrar: () => Promise<"pagado" | "no_pagado" | "desconocido">;
  onClose: () => void;
}) {
  const [cliente, setCliente] = useState<ClienteMin | null>(null);
  const [info, setInfo] = useState<{ saldo: number; tiene_pin: boolean; adelanto: number } | null>(null);
  const [porAdelanto, setPorAdelanto] = useState(false);
  const [solicitud, setSolicitud] = useState<string | null>(null);
  const [fase, setFase] = useState<"elegir" | "confirmar" | "esperando" | "cobrando" | "error">("elegir");
  const [error, setError] = useState("");
  const vivo = useRef(true);
  const solicitudRef = useRef<string | null>(null);
  const terminado = useRef(false);
  // Mientras el ticket se está cobrando, cerrar la ventana NO regresa el saldo: lo decide el resultado del cobro
  const cobrando = useRef(false);

  useEffect(() => {
    vivo.current = true;
    return () => {
      vivo.current = false;
      // Si se cierra a medias, se cancela o se regresa el saldo
      if (solicitudRef.current && !terminado.current && !cobrando.current) api({ accion: "revertir", solicitud_id: solicitudRef.current });
    };
  }, []);

  async function elegir(c: ClienteMin) {
    setError("");
    const r = await api({ accion: "consulta", customer_id: c.id });
    if (!r.ok) { setError(String(r.data.error || "No se pudo consultar el saldo.")); return; }
    setCliente(c);
    setInfo({ saldo: Number(r.data.saldo || 0), tiene_pin: Boolean(r.data.tiene_pin), adelanto: Number(r.data.adelanto || 0) });
    setFase("confirmar");
  }

  async function pedir() {
    if (!cliente) return;
    setError("");
    const r = await api({ accion: "solicitar", customer_id: cliente.id, order_id: orderId, monto, caja: getCaja() });
    if (!r.ok) { setError(String(r.data.error || "No se pudo pedir la autorización.")); return; }
    const id = String(r.data.solicitud_id);
    solicitudRef.current = id;
    setPorAdelanto(Boolean(r.data.por_adelanto));
    setSolicitud(id);
    setFase("esperando");
  }

  // Mientras el cliente autoriza en su celular
  useEffect(() => {
    if (fase !== "esperando" || !solicitud) return;
    const t = setInterval(async () => {
      const r = await api({ accion: "estado", solicitud_id: solicitud });
      if (!vivo.current || !r.ok || cobrando.current) return;
      const estado = String(r.data.estado);
      if (estado === "pendiente") return;
      clearInterval(t);
      if (estado === "autorizada") {
        cobrando.current = true;
        setFase("cobrando");
        let resultado: "pagado" | "no_pagado" | "desconocido" = "desconocido";
        try { resultado = await cobrar(); } catch { resultado = "desconocido"; }
        if (resultado === "pagado") {
          terminado.current = true;
          await api({ accion: "cobrada", solicitud_id: solicitud });
          onClose();
        } else if (resultado === "no_pagado") {
          await api({ accion: "revertir", solicitud_id: solicitud });
          terminado.current = true;
          if (vivo.current) { setError("El ticket no se pudo cobrar. El saldo del cliente se regresó completo."); setFase("error"); }
        } else {
          // No se sabe si el ticket quedó pagado: NO se regresa el saldo para no regalar la compra.
          terminado.current = true;
          if (vivo.current) { setError("El saldo ya se descontó, pero no se pudo confirmar si el ticket quedó cobrado. Búscalo en Reimprimir: si NO aparece pagado, avísale a Sergio para regresar el saldo."); setFase("error"); }
        }
      } else {
        terminado.current = true;
        setError(estado === "rechazada" ? "El cliente rechazó el cobro." : "Se acabó el tiempo y el cliente no autorizó.");
        setFase("error");
      }
    }, 2000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fase, solicitud]);

  const alcanza = (info?.saldo || 0) >= monto;
  // Lo cubre un adelanto que ya pagó en caja: no hace falta NIP ni clave
  const cubreAdelanto = (info?.adelanto || 0) + 0.005 >= monto;

  return (
    <div style={overlay}>
      <div style={caja}>
        <div style={{ fontSize: 22, fontWeight: 900 }}>💳 Cobrar con saldo · {pesos(monto)}</div>
        {fase === "elegir" && (
          <>
            <ElegirCliente clientes={clientes} sugerido={clienteDelTicket} onElegir={elegir} />
            {error && <div style={{ color: C.danger, fontWeight: 700, fontSize: 14 }}>{error}</div>}
            <button onClick={onClose} style={btn("#fff", C.text)}>Cancelar</button>
          </>
        )}
        {fase === "confirmar" && cliente && info && (
          <>
            <div style={{ fontWeight: 800, fontSize: 18 }}>{cliente.name}</div>
            <div style={{ background: alcanza ? C.greenSoft : "#fde8e6", borderRadius: 14, padding: 14, textAlign: "center" }}>
              <div style={{ fontSize: 14, fontWeight: 700, color: alcanza ? "#1f5c3b" : C.danger }}>Saldo disponible</div>
              <div style={{ fontSize: 32, fontWeight: 900, color: alcanza ? "#1f5c3b" : C.danger }}>{pesos(info.saldo)}</div>
              {!alcanza && <div style={{ fontSize: 14, fontWeight: 700, color: C.danger }}>No le alcanza para todo el ticket. Cierra esta ventana, entra a 🔀 Pago mixto y pon {pesos(info.saldo)} en “Saldo a favor del cliente”; el resto se cobra en efectivo, tarjeta o transferencia.</div>}
            </div>
            {alcanza && cubreAdelanto && <div style={{ fontSize: 14, color: "#1f5c3b", fontWeight: 800 }}>Es adelanto que el cliente ya dejó pagado ({pesos(info.adelanto)}). No necesita NIP ni clave.</div>}
            {alcanza && !cubreAdelanto && !info.tiene_pin && <div style={{ fontSize: 14, color: "#8a5a00", fontWeight: 700 }}>Este cliente aún no tiene PIN de pagos. Lo puede crear en su celular (Mi cuenta) al autorizar, o autoriza el administrador con su clave.</div>}
            {error && <div style={{ color: C.danger, fontWeight: 700, fontSize: 14 }}>{error}</div>}
            {alcanza && <button onClick={pedir} style={btn(C.green)}>{cubreAdelanto ? `Descontar ${pesos(monto)} de su adelanto` : "Pedir autorización al cliente"}</button>}
            <button onClick={onClose} style={btn("#fff", C.text)}>Cancelar</button>
          </>
        )}
        {fase === "esperando" && porAdelanto && <div style={{ textAlign: "center", fontWeight: 800, padding: 20 }}>Descontando su adelanto…</div>}
        {fase === "esperando" && !porAdelanto && (
          <>
            <div style={{ background: "#fff4d6", borderRadius: 14, padding: 16, textAlign: "center" }}>
              <div style={{ fontSize: 34 }}>📱</div>
              <div style={{ fontWeight: 800, fontSize: 17 }}>Pídele al cliente que abra “Mi cuenta” en su celular</div>
              <div style={{ color: C.muted, marginTop: 4 }}>Le aparece el cobro de {pesos(monto)} para autorizarlo con su PIN. Tiene 3 minutos.</div>
            </div>
            {solicitud && <ClaveAdmin tipo="saldo" solicitudId={solicitud} texto="Si el cliente no tiene cuenta o NIP, el administrador autoriza este cobro con su clave." />}
            <button onClick={onClose} style={btn("#fff", C.text)}>Cancelar cobro con saldo</button>
          </>
        )}
        {fase === "cobrando" && <div style={{ textAlign: "center", fontWeight: 800, padding: 20 }}>Autorizado. Cobrando el ticket…</div>}
        {fase === "error" && (
          <>
            <div style={{ color: C.danger, fontWeight: 800 }}>{error}</div>
            <button onClick={onClose} style={btn(C.primary)}>Cerrar</button>
          </>
        )}
      </div>
    </div>
  );
}
