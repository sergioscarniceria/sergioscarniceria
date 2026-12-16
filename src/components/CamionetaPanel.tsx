"use client";

/**
 * Bitácora de la camioneta para el chofer: salir, regresar y cargar gasolina.
 * El kilometraje se pide solo al regresar; el de salida es el último que quedó registrado.
 */
import { useEffect, useMemo, useState } from "react";
import { getSupabaseClient } from "@/lib/supabase";
import { ordenarRuta, ubicar, ligaRutaGoogle } from "@/lib/rutaEntrega";

type Vehiculo = { id: string; nombre: string; placas: string | null; km_actual: number | null; solo_admin?: boolean };
type Abierto = { id: string; vehiculo_id: string; chofer: string; tipo: string; motivo: string | null; salida_at: string; km_inicio: number | null; pedidos?: string[]; orden_manual?: string[] | null; orden_por?: string | null };
type PedidoLista = { id: string; cliente: string; direccion: string; enCamino: boolean; repartidor: string };
type PedidoRuta = { id: string; cliente: string; direccion: string; lat: number | null; lng: number | null; estado: string; telefono: string | null };
const C = { text: "#3b1c16", muted: "#7a5a52", line: "rgba(92,27,17,0.15)", primary: "#7b2218", green: "#1f7a4d", amber: "#fff4d6", danger: "#b3261e" };
const TIPOS: { id: string; titulo: string; ayuda: string }[] = [
  { id: "reparto", titulo: "🥩 Entregar pedidos", ayuda: "Reparto a clientes" },
  { id: "negocio", titulo: "🏪 Vuelta del negocio", ayuda: "Ir por personal, compras, banco…" },
  { id: "personal", titulo: "🧺 Mandado ajeno al negocio", ayuda: "Favores y mandados que no son de la carnicería" },
];
const km = (n: number | null | undefined) => (n === null || n === undefined ? "—" : `${Number(n).toLocaleString("es-MX")} km`);
const hora = (s: string) => new Date(s).toLocaleTimeString("es-MX", { timeZone: "America/Mexico_City", hour: "2-digit", minute: "2-digit" });

async function api(body: Record<string, unknown>) {
  try {
    const { data: ses } = await getSupabaseClient().auth.getSession();
    const res = await fetch("/api/camioneta", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, access_token: ses.session?.access_token || "" }) });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok && data?.success === true, data };
  } catch {
    return { ok: false, data: { error: "Sin conexión. Intenta de nuevo." } as Record<string, unknown> };
  }
}

const overlay: React.CSSProperties = { position: "fixed", inset: 0, background: "rgba(0,0,0,0.55)", zIndex: 1200, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 };
const caja: React.CSSProperties = { background: "#fff", borderRadius: 20, padding: 20, width: "100%", maxWidth: 420, maxHeight: "92vh", overflowY: "auto", display: "grid", gap: 12, color: C.text };
const input: React.CSSProperties = { width: "100%", padding: "14px", borderRadius: 12, border: `1px solid ${C.line}`, fontSize: 20, fontWeight: 800, boxSizing: "border-box" };
const btn = (bg: string, color = "#fff"): React.CSSProperties => ({ padding: "14px 16px", borderRadius: 12, border: bg === "#fff" ? `1px solid ${C.line}` : "none", background: bg, color, fontWeight: 800, fontSize: 16, cursor: "pointer" });

export default function CamionetaPanel({ chofer, pedidos = [], onSalidaConPedidos, todos = [], onEntregado, onNoEntregado }: {
  chofer: string;
  pedidos?: PedidoLista[];
  onSalidaConPedidos?: (ids: string[], quien?: string) => void | Promise<void>;
  todos?: PedidoRuta[];
  onEntregado?: (id: string) => void;
  onNoEntregado?: (id: string) => void;
}) {
  const [elegidos, setElegidos] = useState<string[]>([]);
  const [verRuta, setVerRuta] = useState(false);
  const [ordenManual, setOrdenManual] = useState<string[] | null>(null);
  const [vehiculos, setVehiculos] = useState<Vehiculo[]>([]);
  const [abiertos, setAbiertos] = useState<Abierto[]>([]);
  const [modal, setModal] = useState<null | "salir" | "regresar" | "carga">(null);
  const [vehiculoId, setVehiculoId] = useState("");
  const [tipo, setTipo] = useState("reparto");
  const [motivo, setMotivo] = useState("");
  const [kmTexto, setKmTexto] = useState("");
  const [clave, setClave] = useState("");
  const [monto, setMonto] = useState("");
  const [litros, setLitros] = useState("");
  const [error, setError] = useState("");
  const [aviso, setAviso] = useState("");
  const [guardando, setGuardando] = useState(false);
  const [confirmar, setConfirmar] = useState(false);

  async function cargar() {
    const r = await api({ accion: "estado" });
    if (!r.ok) return;
    const vs = (r.data.vehiculos as Vehiculo[]) || [];
    setVehiculos(vs);
    setAbiertos((r.data.abiertos as Abierto[]) || []);
    setVehiculoId((actual) => actual || vs[0]?.id || "");
  }
  useEffect(() => {
    cargar();
    const t = setInterval(cargar, 30000);
    return () => clearInterval(t);
  }, []);

  const vehiculo = vehiculos.find((v) => v.id === vehiculoId) || vehiculos[0];
  const abierto = vehiculo ? abiertos.find((a) => a.vehiculo_id === vehiculo.id) : undefined;

  // Ruta del viaje abierto: los pedidos palomeados, en el orden sugerido (o el que el chofer acomodó)
  const claveOrden = abierto ? `ruta_${abierto.id}` : "";
  useEffect(() => {
    if (!claveOrden) { setOrdenManual(null); return; }
    try { const g = localStorage.getItem(claveOrden); setOrdenManual(g ? JSON.parse(g) : null); } catch { setOrdenManual(null); }
  }, [claveOrden]);
  const paradas = useMemo(() => {
    if (!abierto || abierto.tipo !== "reparto") return [] as (PedidoRuta & { poblacion: string; exacta: boolean })[];
    const ids = abierto.pedidos || [];
    const lista = ids.map((id) => todos.find((t) => t.id === id)).filter(Boolean) as PedidoRuta[];
    const sugerido = ordenarRuta(lista.map((p) => ({ id: p.id, direccion: p.direccion, lat: p.lat, lng: p.lng })));
    // Manda el orden guardado en el sistema (lo pudo acomodar la cajera); si no hay, el de este teléfono
    const manual = abierto.orden_manual && abierto.orden_manual.length ? abierto.orden_manual : ordenManual;
    const orden = manual && manual.length ? [...manual.filter((id) => sugerido.includes(id)), ...sugerido.filter((id) => !manual.includes(id))] : sugerido;
    void ordenManual;
    return orden.map((id) => { const p = lista.find((x) => x.id === id)!; const u = ubicar({ id, direccion: p.direccion, lat: p.lat, lng: p.lng }); return { ...p, poblacion: u.poblacion, exacta: u.exacta }; });
  }, [abierto, todos, ordenManual]);
  function mover(id: string, paso: number) {
    const ids = paradas.map((p) => p.id);
    const i = ids.indexOf(id); const j = i + paso;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    setOrdenManual(ids);
    try { localStorage.setItem(claveOrden, JSON.stringify(ids)); } catch { /* sin almacenamiento */ }
    if (abierto) {
      setAbiertos((l) => l.map((a) => (a.id === abierto.id ? { ...a, orden_manual: ids, orden_por: chofer || a.chofer } : a)));
      api({ accion: "ruta_orden", viaje_id: abierto.id, orden: ids, quien: chofer });
    }
  }
  const hecho = (e: string) => e === "entregado" || e === "no_entregado";
  const faltan = paradas.filter((p) => !hecho(p.estado));
  const siguiente = faltan[0]?.id;

  if (!vehiculo) return null;

  function abrir(cual: "salir" | "regresar" | "carga") {
    if (!chofer.trim() && cual !== "regresar" && !vehiculo?.solo_admin) { alert("Primero elige tu nombre en la lista de repartidores."); return; }
    setClave(""); setError(""); setKmTexto(""); setMonto(""); setLitros(""); setMotivo(""); setTipo("reparto"); setConfirmar(false);
    // Ya vienen palomeados los que este chofer tiene "en camino"
    setElegidos(pedidos.filter((p) => p.enCamino && p.repartidor === chofer.trim()).map((p) => p.id));
    setModal(cual);
  }
  async function enviar(body: Record<string, unknown>, listo: string) {
    if (guardando) return;
    setGuardando(true); setError("");
    const r = await api({ ...body, confirmar });
    setGuardando(false);
    if (!r.ok) {
      setError(String(r.data.error || "No se pudo guardar."));
      if (r.data.pide_confirmar) setConfirmar(true);
      return;
    }
    if (body.accion === "salir" && Array.isArray(body.pedidos) && body.pedidos.length > 0) {
      if (onSalidaConPedidos) await onSalidaConPedidos(body.pedidos as string[], vehiculo?.solo_admin ? "Sergio" : undefined);
      setVerRuta(true);
    }
    setModal(null); setAviso(listo); setTimeout(() => setAviso(""), 6000);
    cargar();
  }

  return (
    <div style={{ background: "rgba(255,255,255,0.92)", border: `1px solid ${C.line}`, borderRadius: 22, padding: 16, marginBottom: 16, display: "grid", gap: 10 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <div>
          <div style={{ fontWeight: 900, fontSize: 17, color: C.text }}>🚚 {vehiculo.nombre}</div>
          <div style={{ fontSize: 13, color: C.muted }}>{vehiculo.solo_admin ? "🔒 Solo con clave de administrador" : `Último kilometraje: ${km(vehiculo.km_actual)}`}</div>
        </div>
        {vehiculos.length > 1 && (
          <select value={vehiculo.id} onChange={(e) => setVehiculoId(e.target.value)} style={{ padding: "8px 10px", borderRadius: 10, border: `1px solid ${C.line}`, fontWeight: 700 }}>
            {vehiculos.map((v) => <option key={v.id} value={v.id}>{v.nombre}</option>)}
          </select>
        )}
      </div>
      {abierto && (
        <div style={{ background: C.amber, borderRadius: 12, padding: 12, fontWeight: 700, color: C.text }}>
          Anda fuera desde las {hora(abierto.salida_at)} · {abierto.chofer} · {TIPOS.find((t) => t.id === abierto.tipo)?.titulo}{abierto.motivo ? ` · ${abierto.motivo}` : ""}{abierto.tipo === "reparto" ? ` · ${(abierto.pedidos || []).length} pedidos` : ""}
        </div>
      )}
      {aviso && <div style={{ color: C.green, fontWeight: 800 }}>{aviso}</div>}
      {abierto?.tipo === "reparto" && paradas.length > 0 && (
        <button onClick={() => setVerRuta(!verRuta)} style={btn(verRuta ? "#fff" : "#355c7d", verRuta ? C.text : "#fff")}>
          {verRuta ? "Ocultar ruta" : `🧭 En ruta · faltan ${faltan.length} de ${paradas.length}`}
        </button>
      )}
      {verRuta && abierto?.tipo === "reparto" && paradas.length > 0 && (
        <div style={{ display: "grid", gap: 0 }}>
          {faltan.length > 0 && (
            <button onClick={() => { const url = ligaRutaGoogle(faltan); if (url) window.open(url, "_blank"); }} style={{ ...btn("#fff", C.text), marginBottom: 10 }}>
              🗺️ Abrir la ruta completa en Google Maps
            </button>
          )}
          {paradas.map((p, i) => {
            const listo = p.estado === "entregado";
            const fallo = p.estado === "no_entregado";
            const esSig = p.id === siguiente;
            return (
              <div key={p.id} style={{ display: "flex", gap: 10 }}>
                <div style={{ display: "flex", flexDirection: "column", alignItems: "center", width: 30 }}>
                  <div style={{ width: 28, height: 28, borderRadius: 999, display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 900, fontSize: 13, color: "#fff", background: listo ? C.green : fallo ? C.danger : esSig ? "#355c7d" : "#b9a9a4" }}>{listo ? "✓" : fallo ? "✕" : i + 1}</div>
                  {i < paradas.length - 1 && <div style={{ flex: 1, width: 3, background: listo || fallo ? C.green : C.line, minHeight: 16 }} />}
                </div>
                <div style={{ flex: 1, paddingBottom: 14, opacity: listo || fallo ? 0.55 : 1 }}>
                  <div style={{ fontWeight: 900, color: C.text }}>{p.cliente}{esSig ? <span style={{ marginLeft: 8, fontSize: 12, color: "#355c7d" }}>SIGUIENTE</span> : null}</div>
                  <div style={{ fontSize: 13, color: C.muted }}>{p.poblacion}{p.exacta ? " · 📍 ubicación exacta" : ""}</div>
                  <div style={{ fontSize: 13, color: C.muted }}>{p.direccion || "Sin dirección"}</div>
                  {!listo && !fallo && (
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6 }}>
                      <button onClick={() => window.open(p.lat != null && p.lng != null ? `https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lng}` : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(p.direccion)}`, "_blank")} style={{ ...btn("#fff", C.text), padding: "8px 10px", fontSize: 13 }}>📍 Ir</button>
                      {p.telefono && <a href={`tel:${p.telefono}`} style={{ ...btn("#fff", C.text), padding: "8px 10px", fontSize: 13, textDecoration: "none" }}>📞</a>}
                      {onEntregado && <button onClick={() => onEntregado(p.id)} style={{ ...btn(C.green), padding: "8px 10px", fontSize: 13 }}>✅ Entregado</button>}
                      {onNoEntregado && <button onClick={() => onNoEntregado(p.id)} style={{ ...btn("#fff", C.danger), padding: "8px 10px", fontSize: 13 }}>No se entregó</button>}
                      <button onClick={() => mover(p.id, -1)} disabled={i === 0} style={{ ...btn("#fff", C.text), padding: "8px 10px", fontSize: 13 }}>↑</button>
                      <button onClick={() => mover(p.id, 1)} disabled={i === paradas.length - 1} style={{ ...btn("#fff", C.text), padding: "8px 10px", fontSize: 13 }}>↓</button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
          {faltan.length === 0 && <div style={{ fontWeight: 800, color: C.green }}>¡Ruta terminada! Al llegar a la carnicería toca “Ya regresé”.</div>}
          {abierto.orden_manual && abierto.orden_manual.length > 0 && abierto.orden_por && abierto.orden_por !== chofer.trim()
            ? <div style={{ fontSize: 13, fontWeight: 800, color: "#8a5a00", background: C.amber, borderRadius: 10, padding: "8px 10px" }}>⚠️ {abierto.orden_por} acomodó el orden de entrega. Sigue este orden.</div>
            : <div style={{ fontSize: 12, color: C.muted }}>Orden sugerido según las direcciones; con ↑ ↓ lo puedes cambiar.</div>}
        </div>
      )}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {abierto
          ? <button onClick={() => abrir("regresar")} style={{ ...btn(C.green), flex: "1 1 160px" }}>✅ Ya regresé</button>
          : <button onClick={() => abrir("salir")} style={{ ...btn(C.primary), flex: "1 1 160px" }}>🚚 Salgo en camioneta</button>}
        {!vehiculo.solo_admin && <button onClick={() => abrir("carga")} style={{ ...btn("#fff", C.text), flex: "1 1 160px" }}>⛽ Cargué gasolina</button>}
      </div>

      {modal === "salir" && (
        <div style={overlay}><div style={caja}>
          <div style={{ fontSize: 20, fontWeight: 900 }}>🚚 Salida · {vehiculo.solo_admin ? vehiculo.nombre : chofer}</div>
          <div style={{ fontSize: 14, color: C.muted }}>¿A qué sales?</div>
          {TIPOS.map((t) => (
            <button key={t.id} onClick={() => setTipo(t.id)} style={{ ...btn(tipo === t.id ? C.primary : "#fff", tipo === t.id ? "#fff" : C.text), textAlign: "left" }}>
              {t.titulo}<div style={{ fontSize: 12, fontWeight: 600, opacity: 0.85 }}>{t.ayuda}</div>
            </button>
          ))}
          {tipo === "reparto" && (
            <div style={{ display: "grid", gap: 6 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <div style={{ fontSize: 14, fontWeight: 800 }}>¿Qué pedidos llevas? ({elegidos.length})</div>
                {pedidos.length > 0 && <button onClick={() => setElegidos(elegidos.length === pedidos.length ? [] : pedidos.map((p) => p.id))} style={{ border: 0, background: "none", color: C.primary, fontWeight: 800, cursor: "pointer" }}>{elegidos.length === pedidos.length ? "Quitar todos" : "Todos"}</button>}
              </div>
              {pedidos.length === 0 && <div style={{ fontSize: 13, color: C.muted }}>No hay pedidos listos para entregar.</div>}
              {pedidos.map((p) => {
                const si = elegidos.includes(p.id);
                return (
                  <button key={p.id} onClick={() => setElegidos(si ? elegidos.filter((x) => x !== p.id) : [...elegidos, p.id])} style={{ display: "flex", gap: 10, alignItems: "center", textAlign: "left", padding: "10px 12px", borderRadius: 12, border: `1.5px solid ${si ? C.green : C.line}`, background: si ? "#e8f3ec" : "#fff", cursor: "pointer", color: C.text }}>
                    <span style={{ fontSize: 20 }}>{si ? "✅" : "⬜"}</span>
                    <span><b>{p.cliente}</b><div style={{ fontSize: 12, color: C.muted }}>{p.direccion || "Sin dirección"}{p.enCamino && p.repartidor && p.repartidor !== chofer.trim() ? ` · lo lleva ${p.repartidor}` : ""}</div></span>
                  </button>
                );
              })}
              <div style={{ fontSize: 12, color: C.muted }}>Los que palomees quedan “en camino” a tu nombre; ya no tienes que marcarlos abajo.</div>
            </div>
          )}
          {tipo !== "reparto" && <input value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder={tipo === "negocio" ? "¿A qué vas? Ej. por Celeste a Bernal" : "¿Qué mandado? Ej. llevar mandado a Bernal"} style={{ ...input, fontSize: 16, fontWeight: 600 }} />}
          {vehiculo.solo_admin && <input type="password" inputMode="numeric" autoComplete="off" value={clave} onChange={(e) => setClave(e.target.value)} placeholder="Clave de administrador" style={input} />}
          {vehiculo.km_actual === null || vehiculo.solo_admin
            ? <input type="number" inputMode="numeric" value={kmTexto} onChange={(e) => setKmTexto(e.target.value)} placeholder="Kilometraje del tablero" style={input} />
            : <div style={{ fontSize: 14, color: C.muted }}>Sales con {km(vehiculo.km_actual)}. El kilometraje se te pide al regresar.</div>}
          {error && <div style={{ color: C.danger, fontWeight: 700, fontSize: 14 }}>{error}</div>}
          <button disabled={guardando} onClick={() => enviar({ accion: "salir", vehiculo_id: vehiculo.id, chofer, tipo, motivo, clave, km_inicio: kmTexto, pedidos: tipo === "reparto" ? elegidos : [] }, "Salida registrada. Al regresar toca “Ya regresé”.")} style={btn(C.green)}>{guardando ? "Guardando…" : "Registrar salida"}</button>
          <button onClick={() => setModal(null)} style={btn("#fff", C.text)}>Cancelar</button>
        </div></div>
      )}

      {modal === "regresar" && abierto && (
        <div style={overlay}><div style={caja}>
          <div style={{ fontSize: 20, fontWeight: 900 }}>✅ Regreso · {abierto.chofer}</div>
          <div style={{ fontSize: 14, color: C.muted }}>Saliste a las {hora(abierto.salida_at)} con {km(abierto.km_inicio)}. ¿Cuánto marca el tablero ahora?</div>
          <input type="number" inputMode="numeric" value={kmTexto} onChange={(e) => { setKmTexto(e.target.value); setConfirmar(false); }} placeholder="Kilometraje del tablero" style={input} autoFocus />
          {Number(kmTexto) > Number(abierto.km_inicio || 0) && <div style={{ fontWeight: 800, color: C.green }}>Recorriste {(Number(kmTexto) - Number(abierto.km_inicio || 0)).toLocaleString("es-MX")} km</div>}
          {error && <div style={{ color: C.danger, fontWeight: 700, fontSize: 14 }}>{error}</div>}
          <button disabled={guardando} onClick={() => enviar({ accion: "regresar", viaje_id: abierto.id, km_fin: kmTexto }, "Regreso registrado. ¡Gracias!")} style={btn(C.green)}>{guardando ? "Guardando…" : confirmar ? "Sí, el número está bien" : "Registrar regreso"}</button>
          <button onClick={() => { if (window.confirm("¿Borrar esta salida? Úsalo solo si se registró por error y la camioneta no salió.")) enviar({ accion: "cancelar_salida", viaje_id: abierto.id, chofer }, "Salida borrada."); }} style={btn("#fff", C.danger)}>No salí, fue un error</button>
          <button onClick={() => setModal(null)} style={btn("#fff", C.text)}>Cerrar</button>
        </div></div>
      )}

      {modal === "carga" && (
        <div style={overlay}><div style={caja}>
          <div style={{ fontSize: 20, fontWeight: 900 }}>⛽ Carga de gasolina · {chofer}</div>
          <input type="number" inputMode="decimal" value={monto} onChange={(e) => setMonto(e.target.value)} placeholder="¿Cuánto dinero? $" style={input} autoFocus />
          <input type="number" inputMode="decimal" value={litros} onChange={(e) => setLitros(e.target.value)} placeholder="¿Cuántos litros? (del ticket)" style={input} />
          <input type="number" inputMode="numeric" value={kmTexto} onChange={(e) => { setKmTexto(e.target.value); setConfirmar(false); }} placeholder="Kilometraje del tablero" style={input} />
          <div style={{ fontSize: 13, color: C.muted }}>Último registrado: {km(vehiculo.km_actual)}</div>
          {error && <div style={{ color: C.danger, fontWeight: 700, fontSize: 14 }}>{error}</div>}
          <button disabled={guardando} onClick={() => enviar({ accion: "carga", vehiculo_id: vehiculo.id, chofer, monto, litros, km: kmTexto }, "Carga de gasolina registrada.")} style={btn(C.green)}>{guardando ? "Guardando…" : confirmar ? "Sí, el número está bien" : "Guardar carga"}</button>
          <button onClick={() => setModal(null)} style={btn("#fff", C.text)}>Cancelar</button>
        </div></div>
      )}
    </div>
  );
}
