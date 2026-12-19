"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { getSupabaseClient } from "@/lib/supabase";

type Vehiculo = { id: string; nombre: string; placas: string | null; km_actual: number | null; costoKm?: number | null; kmPorLitro?: number | null; cargas?: number };
type Viaje = { id: string; chofer: string; tipo: string; motivo: string | null; salida_at: string; regreso_at: string; km: number; horas: number; regreso_tarde?: boolean; km_inicio?: number; km_fin?: number; alertas?: string[]; gas: number | null; sueldo: number; total: number | null; pedidos: number; destinos: string[]; por_pedido: number | null; clientes: string[] };
type Tipo = { tipo: string; viajes: number; km: number; horas: number; gas: number; sueldo: number; pedidos: number };
type Destino = { destino: string; viajes: number; pedidos: number; costo: number; por_pedido: number };
type Carga = { id: string; chofer: string; monto: number; litros: number | null; km: number; created_at: string };
type Chofer = { chofer: string; sueldo_semanal: number; prestaciones_pct: number; horas_semana: number };
type Costeo = { id: string; cliente: string; destino: string; salida_at: string; chofer: string; pedidos_en_viaje: number; km_viaje: number; venta: number; envio_cobrado: number; costo: number; pct: number | null };
type Datos = { costeo_pedidos?: Costeo[]; vehiculos: Vehiculo[]; choferes: Chofer[]; abiertos: { id: string; chofer: string; tipo: string; motivo: string | null; salida_at: string }[]; viajes: Viaje[]; por_tipo: Tipo[]; por_destino: Destino[]; cargas: Carga[]; gasolina_periodo: number };

const C = { text: "#3b1c16", muted: "#7a5a52", line: "rgba(92,27,17,0.15)", primary: "#7b2218", green: "#1f7a4d", danger: "#b3261e", bg: "#f7f1e8" };
const pesos = (n: number | null | undefined) => (n === null || n === undefined ? "—" : `$${Number(n).toLocaleString("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const fecha = (s: string) => new Date(s).toLocaleString("es-MX", { timeZone: "America/Mexico_City", weekday: "short", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
const NOMBRE_TIPO: Record<string, string> = { reparto: "🥩 Reparto de pedidos", negocio: "🏪 Vueltas del negocio", personal: "🧺 Mandados ajenos al negocio" };

export default function AdminCamionetaPage() {
  const [dias, setDias] = useState(30);
  const [d, setD] = useState<Datos | null>(null);
  const [error, setError] = useState("");
  const [abierto, setAbierto] = useState("");
  const [desde, setDesde] = useState("");
  const [hasta, setHasta] = useState("");
  const [orden, setOrden] = useState<"caro" | "eficiente" | "fecha">("caro");
  const [filtroViajes, setFiltroViajes] = useState<"todos" | "reparto" | "negocio" | "personal" | "brincos">("todos");

  async function api(body: Record<string, unknown>) {
    const { data: ses } = await getSupabaseClient().auth.getSession();
    const res = await fetch("/api/camioneta", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, access_token: ses.session?.access_token || "" }) });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok && data?.success === true, data };
  }
  async function cargar(n = dias) {
    const r = await api({ accion: "resumen", dias: n, ...(desde && hasta ? { desde, hasta } : {}) });
    if (!r.ok) { setError(String(r.data?.error || "No se pudo cargar.")); return; }
    setError(""); setD(r.data as Datos);
  }
  useEffect(() => { cargar(dias); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [dias, desde, hasta]);
  const hoyMx = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Mexico_City" });
  function esteMes() { const h = hoyMx(); setDesde(`${h.slice(0, 8)}01`); setHasta(h); }

  // Costeo por pedido. Semáforo: el reparto se come hasta 5% de la venta = conviene; más de 10% = no conviene.
  const costeo = d?.costeo_pedidos || [];
  const nivel = (c: Costeo): "bien" | "regular" | "mal" => (c.pct === null || c.pct > 10 ? "mal" : c.pct > 5 ? "regular" : "bien");
  const costeoOrdenado = [...costeo].sort((a, b) =>
    orden === "caro" ? b.costo - a.costo : orden === "eficiente" ? (a.pct ?? 9999) - (b.pct ?? 9999) : (a.salida_at < b.salida_at ? 1 : -1));
  const masCaro = costeo.length ? [...costeo].sort((a, b) => b.costo - a.costo)[0] : null;
  const masEficiente = costeo.filter((c) => c.pct !== null).sort((a, b) => (a.pct as number) - (b.pct as number))[0] || null;
  const ventaCosteo = costeo.reduce((a, c) => a + c.venta, 0);
  const costoCosteo = costeo.reduce((a, c) => a + c.costo, 0);
  const conBrinco = (d?.viajes || []).filter((v) => (v.alertas || []).length > 0).length;
  const cuenta = (t: string) => (d?.viajes || []).filter((v) => v.tipo === t).length;
  const viajesFiltrados = (d?.viajes || []).filter((v) => filtroViajes === "todos" ? true : filtroViajes === "brincos" ? (v.alertas || []).length > 0 : v.tipo === filtroViajes);
  const COLOR_NIVEL = { bien: "#1f7a4d", regular: "#a66a10", mal: "#b3261e" } as const;
  const TXT_NIVEL = { bien: "Conviene", regular: "Regular", mal: "No conviene" } as const;

  async function editarVehiculo(v: Vehiculo) {
    const nombre = window.prompt("Nombre de la camioneta:", v.nombre); if (nombre === null) return;
    const placas = window.prompt("Placas (opcional):", v.placas || ""); if (placas === null) return;
    const kmTxt = window.prompt("Kilometraje actual del tablero (déjalo igual si no quieres cambiarlo):", v.km_actual === null ? "" : String(v.km_actual)); if (kmTxt === null) return;
    await api({ accion: "config_vehiculo", id: v.id, nombre, placas, ...(kmTxt.trim() ? { km_actual: Number(kmTxt) } : {}) });
    cargar();
  }
  async function nuevaCamioneta() {
    const nombre = window.prompt("Nombre de la nueva camioneta (ej. Camioneta 02):"); if (!nombre?.trim()) return;
    await api({ accion: "config_vehiculo", nombre }); cargar();
  }
  async function editarChofer(c?: Chofer) {
    const chofer = c?.chofer || window.prompt("Nombre del chofer, igual que en la lista de repartidores (ej. Beto):"); if (!chofer?.trim()) return;
    const sueldo = window.prompt(`Sueldo semanal de ${chofer} ($):`, String(c?.sueldo_semanal ?? 0)); if (sueldo === null) return;
    const pct = window.prompt("Prestaciones de ley como % extra sobre el sueldo (seguro, aguinaldo, etc.). Ej. 30:", String(c?.prestaciones_pct ?? 0)); if (pct === null) return;
    const horas = window.prompt("Horas que trabaja a la semana:", String(c?.horas_semana ?? 48)); if (horas === null) return;
    await api({ accion: "config_chofer", chofer: chofer.trim(), sueldo_semanal: Number(sueldo), prestaciones_pct: Number(pct), horas_semana: Number(horas) });
    cargar();
  }
  async function anular(tabla: "viaje" | "carga", id: string) {
    if (!window.confirm("¿Borrar este registro de la bitácora? Úsalo solo si se capturó mal.")) return;
    await api({ accion: "anular", tabla, id }); cargar();
  }

  const tarjeta: React.CSSProperties = { background: "#fff", border: `1px solid ${C.line}`, borderRadius: 16, padding: 16, display: "grid", gap: 10 };
  const chip = (activo: boolean): React.CSSProperties => ({ padding: "8px 14px", borderRadius: 999, border: activo ? "none" : `1px solid ${C.line}`, background: activo ? C.primary : "#fff", color: activo ? "#fff" : C.text, fontWeight: 800, cursor: "pointer" });
  const mini: React.CSSProperties = { border: `1px solid ${C.line}`, background: "#fff", borderRadius: 10, padding: "6px 10px", fontWeight: 700, cursor: "pointer", fontSize: 13 };
  const v0 = d?.vehiculos[0];
  const totalTodo = (d?.por_tipo || []).reduce((a, t) => a + t.gas + t.sueldo, 0);

  return (
    <div style={{ minHeight: "100vh", background: C.bg, color: C.text, padding: 16 }}>
      <div style={{ maxWidth: 860, margin: "0 auto", display: "grid", gap: 14 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <h1 style={{ margin: 0, fontSize: 24 }}>🚚 Bitácora de camioneta</h1>
          <Link href="/" style={{ ...mini, textDecoration: "none", color: C.text }}>Inicio</Link>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {[7, 30, 90].map((n) => <button key={n} onClick={() => { setDesde(""); setHasta(""); setDias(n); }} style={chip(!(desde && hasta) && dias === n)}>Últimos {n} días</button>)}
          <button onClick={esteMes} style={chip(Boolean(desde && hasta) && desde.endsWith("-01") && hasta === hoyMx())}>Este mes</button>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", fontSize: 14, fontWeight: 700 }}>
          <span>Desde</span>
          <input type="date" value={desde} onChange={(e) => setDesde(e.target.value)} style={{ padding: "8px 10px", borderRadius: 10, border: `1px solid ${C.line}`, fontSize: 15 }} />
          <span>Hasta</span>
          <input type="date" value={hasta} onChange={(e) => setHasta(e.target.value)} style={{ padding: "8px 10px", borderRadius: 10, border: `1px solid ${C.line}`, fontSize: 15 }} />
          {desde && hasta ? null : (desde || hasta) ? <span style={{ color: C.muted, fontWeight: 600 }}>Pon las dos fechas</span> : null}
        </div>
        {error && <div style={{ ...tarjeta, color: C.danger, fontWeight: 700 }}>{error}</div>}
        {!d ? !error && <div style={tarjeta}>Cargando…</div> : (
          <>
            {d.abiertos.length > 0 && <div style={{ ...tarjeta, background: "#fff4d6" }}>{d.abiertos.map((a) => <div key={a.id} style={{ fontWeight: 700 }}>Ahorita anda fuera: {a.chofer} · {NOMBRE_TIPO[a.tipo]}{a.motivo ? ` · ${a.motivo}` : ""} · salió {fecha(a.salida_at)}</div>)}</div>}

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 10 }}>
              <div style={tarjeta}><div style={{ fontSize: 13, color: C.muted, fontWeight: 700 }}>Gasolina por kilómetro</div><div style={{ fontSize: 26, fontWeight: 900 }}>{v0?.costoKm ? pesos(v0.costoKm) : "—"}</div><div style={{ fontSize: 12, color: C.muted }}>{v0?.costoKm ? (v0.kmPorLitro ? `${v0.kmPorLitro.toFixed(1)} km por litro` : "Sale de todas las cargas") : `Faltan cargas: se necesitan 2 (van ${v0?.cargas || 0})`}</div></div>
              <div style={tarjeta}><div style={{ fontSize: 13, color: C.muted, fontWeight: 700 }}>Gasolina cargada</div><div style={{ fontSize: 26, fontWeight: 900 }}>{pesos(d.gasolina_periodo)}</div><div style={{ fontSize: 12, color: C.muted }}>{d.cargas.length} cargas en el periodo</div></div>
              <div style={tarjeta}><div style={{ fontSize: 13, color: C.muted, fontWeight: 700 }}>Costo de los viajes</div><div style={{ fontSize: 26, fontWeight: 900 }}>{pesos(totalTodo)}</div><div style={{ fontSize: 12, color: C.muted }}>Gasolina + sueldo del chofer</div></div>
            </div>

            <div style={tarjeta}>
              <div style={{ fontWeight: 800, fontSize: 17 }}>En qué se usa la camioneta</div>
              {d.por_tipo.map((t) => (
                <div key={t.tipo} style={{ borderTop: `1px solid ${C.line}`, paddingTop: 10, display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                  <div>
                    <div style={{ fontWeight: 800 }}>{NOMBRE_TIPO[t.tipo]}</div>
                    <div style={{ fontSize: 13, color: C.muted }}>{t.viajes} viajes · {t.km.toLocaleString("es-MX")} km · {t.horas.toFixed(1)} h{t.tipo === "reparto" ? ` · ${t.pedidos} pedidos` : ""}</div>
                    <div style={{ fontSize: 13, color: C.muted }}>Gasolina {pesos(t.gas)} + sueldo {pesos(t.sueldo)}</div>
                  </div>
                  <div style={{ textAlign: "right" }}>
                    <div style={{ fontSize: 22, fontWeight: 900 }}>{pesos(t.gas + t.sueldo)}</div>
                    {t.tipo === "reparto" && t.pedidos > 0 && <div style={{ fontSize: 13, fontWeight: 800, color: C.green }}>{pesos((t.gas + t.sueldo) / t.pedidos)} por pedido</div>}
                  </div>
                </div>
              ))}
            </div>

            <div style={tarjeta}>
              <div style={{ fontWeight: 800, fontSize: 17 }}>💰 Costeo por pedido ({costeo.length})</div>
              <div style={{ fontSize: 13, color: C.muted }}>A cada pedido le toca su parte del viaje (gasolina + sueldo del chofer, entre los pedidos que iban). Conviene si llevarlo costó hasta 5% de lo que se vendió; no conviene si pasó de 10%.</div>
              {costeo.length === 0 ? <div style={{ color: C.muted }}>No hay pedidos con viaje registrado en estas fechas.</div> : (
                <>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 8 }}>
                    <div style={{ border: `1px solid ${C.line}`, borderRadius: 12, padding: 10 }}><div style={{ fontSize: 12, color: C.muted, fontWeight: 700 }}>Reparto / venta</div><div style={{ fontSize: 20, fontWeight: 900 }}>{ventaCosteo > 0 ? `${((costoCosteo / ventaCosteo) * 100).toFixed(1)}%` : "—"}</div><div style={{ fontSize: 12, color: C.muted }}>{pesos(costoCosteo)} de {pesos(ventaCosteo)}</div></div>
                    <div style={{ border: `1px solid ${C.line}`, borderRadius: 12, padding: 10 }}><div style={{ fontSize: 12, color: C.muted, fontWeight: 700 }}>Promedio por pedido</div><div style={{ fontSize: 20, fontWeight: 900 }}>{pesos(costoCosteo / costeo.length)}</div><div style={{ fontSize: 12, color: C.muted }}>{costeo.filter((c) => nivel(c) === "bien").length} convienen · {costeo.filter((c) => nivel(c) === "mal").length} no</div></div>
                    {masCaro && <div style={{ border: `1px solid ${C.line}`, borderRadius: 12, padding: 10 }}><div style={{ fontSize: 12, color: C.muted, fontWeight: 700 }}>El más costoso</div><div style={{ fontSize: 20, fontWeight: 900, color: C.danger }}>{pesos(masCaro.costo)}</div><div style={{ fontSize: 12, color: C.muted }}>{masCaro.cliente} · {masCaro.destino}</div></div>}
                    {masEficiente && <div style={{ border: `1px solid ${C.line}`, borderRadius: 12, padding: 10 }}><div style={{ fontSize: 12, color: C.muted, fontWeight: 700 }}>El más eficiente</div><div style={{ fontSize: 20, fontWeight: 900, color: C.green }}>{masEficiente.pct}%</div><div style={{ fontSize: 12, color: C.muted }}>{masEficiente.cliente} · {pesos(masEficiente.costo)} de {pesos(masEficiente.venta)}</div></div>}
                  </div>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <button onClick={() => setOrden("caro")} style={chip(orden === "caro")}>Más costosos</button>
                    <button onClick={() => setOrden("eficiente")} style={chip(orden === "eficiente")}>Más eficientes</button>
                    <button onClick={() => setOrden("fecha")} style={chip(orden === "fecha")}>Por fecha</button>
                  </div>
                  {costeoOrdenado.map((c, i) => (
                    <div key={`${c.id}-${i}`} style={{ borderTop: `1px solid ${C.line}`, paddingTop: 8, display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                      <div>
                        <div style={{ fontWeight: 800 }}>{i + 1}. {c.cliente}</div>
                        <div style={{ fontSize: 13, color: C.muted }}>{fecha(c.salida_at)} · {c.chofer} · {c.destino} · iba con {c.pedidos_en_viaje} pedido{c.pedidos_en_viaje === 1 ? "" : "s"} · {c.km_viaje.toLocaleString("es-MX")} km el viaje</div>
                        <div style={{ fontSize: 13, color: C.muted }}>Venta {pesos(c.venta)}{c.envio_cobrado > 0 ? ` (incluye ${pesos(c.envio_cobrado)} de envío cobrado)` : ""}</div>
                      </div>
                      <div style={{ textAlign: "right" }}>
                        <div style={{ fontSize: 18, fontWeight: 900 }}>{pesos(c.costo)}</div>
                        <div style={{ fontSize: 13, fontWeight: 800, color: COLOR_NIVEL[nivel(c)] }}>{c.pct === null ? "Sin venta" : `${c.pct}% de la venta`} · {TXT_NIVEL[nivel(c)]}</div>
                      </div>
                    </div>
                  ))}
                </>
              )}
            </div>

            {d.por_destino.length > 0 && (
              <div style={tarjeta}>
                <div style={{ fontWeight: 800, fontSize: 17 }}>Costo por pedido según el destino</div>
                {d.por_destino.map((x) => (
                  <div key={x.destino} style={{ borderTop: `1px solid ${C.line}`, paddingTop: 8, display: "flex", justifyContent: "space-between", gap: 10 }}>
                    <span><b>{x.destino}</b> <span style={{ color: C.muted, fontSize: 13 }}>· {x.viajes} viajes · {x.pedidos} pedidos</span></span>
                    <b>{pesos(x.por_pedido)} por pedido</b>
                  </div>
                ))}
              </div>
            )}

            <div style={tarjeta}>
              <div style={{ fontWeight: 800, fontSize: 17 }}>Viajes ({viajesFiltrados.length})</div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button onClick={() => setFiltroViajes("todos")} style={chip(filtroViajes === "todos")}>Todos</button>
                <button onClick={() => setFiltroViajes("reparto")} style={chip(filtroViajes === "reparto")}>🥩 Repartos ({cuenta("reparto")})</button>
                <button onClick={() => setFiltroViajes("negocio")} style={chip(filtroViajes === "negocio")}>🏪 Vueltas del negocio ({cuenta("negocio")})</button>
                <button onClick={() => setFiltroViajes("personal")} style={chip(filtroViajes === "personal")}>🧺 Mandados ajenos ({cuenta("personal")})</button>
                <button onClick={() => setFiltroViajes("brincos")} style={{ ...chip(filtroViajes === "brincos"), ...(filtroViajes !== "brincos" && conBrinco > 0 ? { color: C.danger, borderColor: C.danger } : {}) }}>⚠️ Brincos que no coinciden ({conBrinco})</button>
              </div>
              {filtroViajes !== "todos" && viajesFiltrados.length > 0 && (
                <div style={{ fontSize: 13, color: C.muted }}>
                  {viajesFiltrados.reduce((a, v) => a + v.km, 0).toLocaleString("es-MX")} km · {viajesFiltrados.reduce((a, v) => a + v.horas, 0).toFixed(1)} h · costo {pesos(viajesFiltrados.reduce((a, v) => a + (v.total || 0), 0))}
                </div>
              )}
              {viajesFiltrados.length === 0 && <div style={{ color: C.muted }}>{filtroViajes === "brincos" ? "Todo coincide: no hay brincos en estas fechas." : "No hay viajes de este tipo en estas fechas."}</div>}
              {viajesFiltrados.map((v) => (
                <div key={v.id} style={{ borderTop: `1px solid ${C.line}`, paddingTop: 10, display: "grid", gap: 4 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                    <div>
                      <div style={{ fontWeight: 800 }}>{fecha(v.salida_at)} · {v.chofer}</div>
                      <div style={{ fontSize: 13, color: C.muted }}>{NOMBRE_TIPO[v.tipo]}{v.motivo ? ` · ${v.motivo}` : ""}{v.destinos.length ? ` · ${v.destinos.join(", ")}` : ""}</div>
                      <div style={{ fontSize: 13, color: C.muted }}>{v.km.toLocaleString("es-MX")} km · {v.horas.toFixed(1)} h{v.regreso_tarde ? " (estimado: el regreso se marcó tarde)" : ""} · gasolina {pesos(v.gas)} + sueldo {pesos(v.sueldo)}</div>
                    </div>
                    <div style={{ textAlign: "right" }}>
                      <div style={{ fontSize: 20, fontWeight: 900 }}>{pesos(v.total)}</div>
                      {v.tipo === "reparto" && <div style={{ fontSize: 13, fontWeight: 800, color: v.pedidos ? C.green : C.danger }}>{v.pedidos ? `${v.pedidos} pedidos · ${pesos(v.por_pedido)} c/u` : "Sin pedidos ligados"}</div>}
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 8 }}>
                    {v.pedidos > 0 && <button onClick={() => setAbierto(abierto === v.id ? "" : v.id)} style={mini}>{abierto === v.id ? "Ocultar" : "Ver pedidos"}</button>}
                    <button onClick={() => anular("viaje", v.id)} style={{ ...mini, color: C.danger }}>Borrar</button>
                  </div>
                  {(v.alertas || []).length > 0 && (
                    <div style={{ fontSize: 13, color: C.danger, fontWeight: 700, background: "rgba(179,38,30,0.07)", borderRadius: 10, padding: "6px 10px" }}>
                      {(v.alertas || []).filter(Boolean).map((a, i) => <div key={i}>⚠️ {a}</div>)}
                      <div style={{ color: C.muted, fontWeight: 600 }}>Salió con {Number(v.km_inicio || 0).toLocaleString("es-MX")} km · regresó con {Number(v.km_fin || 0).toLocaleString("es-MX")} km</div>
                    </div>
                  )}
                  {abierto === v.id && <div style={{ fontSize: 13, color: C.muted }}>{v.clientes.join(" · ")}</div>}
                </div>
              ))}
            </div>

            <div style={tarjeta}>
              <div style={{ fontWeight: 800, fontSize: 17 }}>Cargas de gasolina</div>
              {d.cargas.length === 0 && <div style={{ color: C.muted }}>Todavía no hay cargas registradas.</div>}
              {d.cargas.map((c) => (
                <div key={c.id} style={{ borderTop: `1px solid ${C.line}`, paddingTop: 8, display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center", fontSize: 14 }}>
                  <span>{fecha(c.created_at)} · {c.chofer} · {Number(c.km).toLocaleString("es-MX")} km{c.litros ? ` · ${c.litros} L` : ""}</span>
                  <span style={{ display: "flex", gap: 8, alignItems: "center" }}><b>{pesos(c.monto)}</b><button onClick={() => anular("carga", c.id)} style={{ ...mini, color: C.danger }}>Borrar</button></span>
                </div>
              ))}
            </div>

            <div style={tarjeta}>
              <div style={{ fontWeight: 800, fontSize: 17 }}>Configuración</div>
              {d.vehiculos.map((v) => (
                <div key={v.id} style={{ borderTop: `1px solid ${C.line}`, paddingTop: 8, display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center" }}>
                  <span><b>{v.nombre}</b>{v.placas ? ` · ${v.placas}` : ""} · {v.km_actual === null ? "sin kilometraje" : `${Number(v.km_actual).toLocaleString("es-MX")} km`}</span>
                  <button onClick={() => editarVehiculo(v)} style={mini}>Editar</button>
                </div>
              ))}
              <button onClick={nuevaCamioneta} style={mini}>+ Agregar camioneta</button>
              <div style={{ fontWeight: 800, marginTop: 6 }}>Sueldo de los choferes</div>
              <div style={{ fontSize: 13, color: C.muted }}>Se usa para calcular cuánto cuesta el tiempo del chofer en cada viaje (sueldo semanal + prestaciones, entre sus horas de la semana).</div>
              {d.choferes.map((c) => (
                <div key={c.chofer} style={{ borderTop: `1px solid ${C.line}`, paddingTop: 8, display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center" }}>
                  <span><b>{c.chofer}</b> · {pesos(c.sueldo_semanal)} a la semana + {c.prestaciones_pct}% · {c.horas_semana} h · {pesos((c.sueldo_semanal * (1 + c.prestaciones_pct / 100)) / Math.max(1, c.horas_semana))} por hora</span>
                  <button onClick={() => editarChofer(c)} style={mini}>Editar</button>
                </div>
              ))}
              <button onClick={() => editarChofer()} style={mini}>+ Agregar chofer</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
