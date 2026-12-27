"use client";

// Botón "Carne que va a producción": se pesa la carne cruda que se manda a producción
// y, cuando regresa terminada, se vuelve a pesar para saber cuánto rindió.
// No genera ticket ni pasa por caja. (Sergio, 20 dic 2026)

import { useEffect, useMemo, useRef, useState } from "react";
import { getSupabaseClient } from "@/lib/supabase";
import { getScale } from "@/lib/scale";
import { DESTINOS_PRODUCCION, nombreDestino, BOLSAS_CARNE_SECA, CHICAS_POR_GRANDE } from "@/lib/produccionCarne";

const C = { text: "#2b1d16", muted: "#7a6a5f", line: "rgba(92,27,17,0.14)", primary: "#7b2218", green: "#1f7a4d", warn: "#a66a10", danger: "#b3261e", bg: "#f7f1e8" };

type Pesada = { id: string; tipo: "entrada" | "salida"; producto: string; kilos: number; piezas?: number | null; registrado_por: string | null; created_at: string };
type Lote = {
  id: string; destino: string; estado: string; creado_por: string | null; created_at: string; terminado_at: string | null;
  kg_entrada: number; kg_salida: number; rendimiento: number | null; pesadas: Pesada[];
  valor_carne?: number; valor_es_costo?: boolean; carne_por_kg?: number | null;
};
type Prod = { name: string; category: string | null };

const kg = (n: number) => `${Number(n).toLocaleString("es-MX", { minimumFractionDigits: 3, maximumFractionDigits: 3 })} kg`;
const pesos = (n: number) => `$${Number(n).toLocaleString("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const cuando = (s: string) => new Date(s).toLocaleString("es-MX", { timeZone: "America/Mexico_City", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

async function api(body: Record<string, unknown>) {
  try {
    const { data: ses } = await getSupabaseClient().auth.getSession();
    const res = await fetch("/api/produccion-carne", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, access_token: ses.session?.access_token || "" }) });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok && data?.success === true, data };
  } catch {
    return { ok: false, data: { error: "Sin conexión. Intenta de nuevo." } as Record<string, unknown> };
  }
}

export default function ProduccionCarne({ quien, estiloBoton }: { quien?: string; estiloBoton?: React.CSSProperties }) {
  const [abierto, setAbierto] = useState(false);
  const [modo, setModo] = useState<"entrada" | "salida">("entrada");
  const [destino, setDestino] = useState("");
  const [loteId, setLoteId] = useState("");
  const [producto, setProducto] = useState("");
  const [buscar, setBuscar] = useState("");
  const [kilosTexto, setKilosTexto] = useState("");
  const [cerrar, setCerrar] = useState(true);
  const [productos, setProductos] = useState<Prod[]>([]);
  const [abiertos, setAbiertos] = useState<Lote[]>([]);
  const [terminados, setTerminados] = useState<Lote[]>([]);
  const [esAdmin, setEsAdmin] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [aviso, setAviso] = useState<{ tipo: "ok" | "error"; texto: string } | null>(null);
  const [bolsas, setBolsas] = useState<Record<string, string>>({});
  const [grandesAbiertas, setGrandesAbiertas] = useState("");
  const [verConversion, setVerConversion] = useState(false);
  const [peso, setPeso] = useState(0);
  const [conBascula, setConBascula] = useState(false);
  const pesoDesde = useRef(0); // cuándo cambió el peso por última vez

  function recibir(d: Record<string, unknown>) {
    setAbiertos((d.abiertos as Lote[]) || []);
    setTerminados((d.terminados as Lote[]) || []);
    setEsAdmin(d.es_admin === true);
  }

  useEffect(() => {
    if (!abierto) return;
    api({ accion: "estado" }).then((r) => { if (r.ok) recibir(r.data); else setAviso({ tipo: "error", texto: String(r.data?.error || "No se pudo cargar.") }); });
    getSupabaseClient().from("products").select("name, category, fixed_piece_price, is_active").eq("is_active", true).order("name").range(0, 999)
      .then(({ data }) => setProductos(((data as (Prod & { fixed_piece_price: number | null })[]) || []).filter((p) => !(Number(p.fixed_piece_price || 0) > 0))));
    const scale = getScale();
    setConBascula(scale.isConnected);
    const quitar = scale.onWeight((w) => { pesoDesde.current = Date.now(); setPeso(w); setConBascula(scale.isConnected); });
    const t = setInterval(() => setConBascula(scale.isConnected), 2000);
    return () => { quitar(); clearInterval(t); };
  }, [abierto]);

  const lista = useMemo(() => {
    const q = buscar.trim().toLowerCase();
    return productos.filter((p) => !q || p.name.toLowerCase().includes(q)).slice(0, 40);
  }, [productos, buscar]);

  const kilos = conBascula ? peso : Number(kilosTexto);
  const loteElegido = abiertos.find((l) => l.id === loteId) || null;
  // La carne seca no sale por peso: se cuentan bolsas chicas y grandes
  const porBolsas = modo === "salida" && loteElegido?.destino === "carne_seca";
  const nBolsas = (clave: string) => Math.max(0, Math.floor(Number(bolsas[clave] || 0)));
  const kgCarneBolsas = BOLSAS_CARNE_SECA.reduce((a, b) => a + nBolsas(b.clave) * b.carne, 0);

  async function guardarBolsas() {
    setAviso(null);
    if (!loteElegido) return setAviso({ tipo: "error", texto: "Escoge de qué lote salió." });
    const total = BOLSAS_CARNE_SECA.reduce((a, b) => a + nBolsas(b.clave), 0);
    if (total === 0) return setAviso({ tipo: "error", texto: "Pon cuántas bolsas salieron." });
    const resumen = BOLSAS_CARNE_SECA.filter((b) => nBolsas(b.clave) > 0).map((b) => `${nBolsas(b.clave)} ${b.nombre.toLowerCase()}${nBolsas(b.clave) === 1 ? "" : "s"}`).join(" y ");
    if (!window.confirm(`Vas a registrar ${resumen} de carne seca.\n\nSe suman solas al inventario.\n\n¿Es correcto?`)) return;
    setGuardando(true);
    const r = await api({ accion: "salida_bolsas", lote_id: loteElegido.id, cerrar, quien: quien || "", ...Object.fromEntries(BOLSAS_CARNE_SECA.map((b) => [b.clave, nBolsas(b.clave)])) });
    setGuardando(false);
    if (!r.ok) return setAviso({ tipo: "error", texto: String(r.data?.error || "No se pudo guardar.") });
    recibir(r.data);
    const l = [...((r.data.abiertos as Lote[]) || []), ...((r.data.terminados as Lote[]) || [])].find((x) => x.id === loteElegido.id);
    setAviso({ tipo: "ok", texto: `Guardado: ${resumen}. Ya están en el inventario.${l && l.rendimiento !== null ? ` Entraron ${kg(l.kg_entrada)} de carne y salieron ${kg(l.kg_salida)} ya seca: rinde ${l.rendimiento}%.` : ""}` });
    setBolsas({});
    if (cerrar) setLoteId("");
  }
  const loteDelDestino = abiertos.find((l) => l.destino === destino) || null;

  async function convertirBolsas() {
    setAviso(null);
    const n = Math.max(0, Math.floor(Number(grandesAbiertas || 0)));
    if (n === 0) return setAviso({ tipo: "error", texto: "Pon cuántas bolsas grandes abriste." });
    if (!window.confirm(`Vas a registrar que abriste ${n} bolsa${n === 1 ? "" : "s"} grande${n === 1 ? "" : "s"} de carne seca para hacer ${n * CHICAS_POR_GRANDE} chicas.\n\nEl inventario se ajusta solo.\n\n¿Es correcto?`)) return;
    setGuardando(true);
    const r = await api({ accion: "convertir_bolsas", grandes: n, quien: quien || "" });
    setGuardando(false);
    if (!r.ok) return setAviso({ tipo: "error", texto: String(r.data?.error || "No se pudo guardar.") });
    setAviso({ tipo: "ok", texto: `Listo: salieron ${n} grande${n === 1 ? "" : "s"} del inventario y entraron ${n * CHICAS_POR_GRANDE} chicas.` });
    setGrandesAbiertas("");
    setVerConversion(false);
  }

  async function guardar() {
    if (porBolsas) return guardarBolsas();
    setAviso(null);
    if (modo === "entrada" && !destino) return setAviso({ tipo: "error", texto: "Escoge para qué es la carne." });
    if (modo === "salida" && !loteId) return setAviso({ tipo: "error", texto: "Escoge de qué lote salió." });
    if (!producto) return setAviso({ tipo: "error", texto: "Escoge el producto." });
    if (!(kilos > 0)) return setAviso({ tipo: "error", texto: conBascula ? "Pon la carne en la báscula." : "Escribe el peso en kilos." });
    if (kilos < 0.05) return setAviso({ tipo: "error", texto: "El peso es menor a 50 gramos. Revisa la báscula." });
    if (conBascula && getScale().msSinLectura > 4000) return setAviso({ tipo: "error", texto: "La báscula no está mandando peso nuevo. Levanta la carne y vuelve a ponerla; si no cambia, reconecta la báscula." });
    // El peso tiene que llevar quieto un momento: si acaba de cambiar, todavía están acomodando la carne
    if (conBascula && Date.now() - pesoDesde.current < 1500) return setAviso({ tipo: "error", texto: "El peso se está moviendo. Espera a que se quede quieto y vuelve a guardar." });
    if (modo === "salida" && loteElegido && loteElegido.kg_entrada > 0) {
      const rinde = ((loteElegido.kg_salida + kilos) / loteElegido.kg_entrada) * 100;
      if (cerrar && rinde < 25 && !window.confirm(`OJO: entraron ${kg(loteElegido.kg_entrada)} y solo estarían saliendo ${kg(loteElegido.kg_salida + kilos)} (${rinde.toFixed(0)}%).\n\n¿Está toda la carne en la báscula?\n\nAceptar = sí, guardar así. Cancelar = volver a pesar.`)) return;
      if (rinde > 300 && !window.confirm(`OJO: entraron ${kg(loteElegido.kg_entrada)} y estarían saliendo ${kg(loteElegido.kg_salida + kilos)} (${rinde.toFixed(0)}%).\n\n¿Es correcto?\n\nAceptar = sí, guardar así. Cancelar = revisar.`)) return;
    }
    if (modo === "entrada" && loteDelDestino && loteDelDestino.kg_salida === 0 && Date.now() - new Date(loteDelDestino.created_at).getTime() > 45 * 60000
      && !window.confirm(`Ya hay ${kg(loteDelDestino.kg_entrada)} de carne en producción para ${nombreDestino(destino)}.\n\n¿Estás mandando MÁS carne cruda?\n\nAceptar = sí, es más carne cruda.\nCancelar = no, es lo que ya salió hecho (usa "Pesar lo que salió").`)) return;
    setGuardando(true);
    const r = await api({ accion: modo, destino, lote_id: loteId, producto, kilos, cerrar: modo === "salida" ? cerrar : undefined, quien: quien || "" });
    setGuardando(false);
    if (!r.ok) return setAviso({ tipo: "error", texto: String(r.data?.error || "No se pudo guardar.") });
    recibir(r.data);
    if (modo === "entrada") {
      setAviso({ tipo: "ok", texto: `Guardado: ${kg(kilos)} de ${producto} para ${nombreDestino(destino)}.` });
    } else {
      const l = [...((r.data.abiertos as Lote[]) || []), ...((r.data.terminados as Lote[]) || [])].find((x) => x.id === loteId);
      setAviso({ tipo: "ok", texto: l && l.rendimiento !== null
        ? `Guardado. Entraron ${kg(l.kg_entrada)} y han salido ${kg(l.kg_salida)}: rinde ${l.rendimiento}%.`
        : `Guardado: ${kg(kilos)} de ${producto}.` });
      if (cerrar) setLoteId("");
    }
    setProducto(""); setBuscar(""); setKilosTexto("");
  }

  async function quitarPesada(p: Pesada) {
    if (!window.confirm(Number(p.piezas || 0) > 0 ? `¿Quitar estas bolsas?\n\n${p.piezas} de ${p.producto}\n\nTambién se sacan del inventario.` : `¿Quitar esta pesada?\n\n${p.tipo === "entrada" ? "Entró" : "Salió"} ${kg(p.kilos)} de ${p.producto}`)) return;
    const r = await api({ accion: "quitar_pesada", pesada_id: p.id, quien: quien || "" });
    if (!r.ok) return setAviso({ tipo: "error", texto: String(r.data?.error || "No se pudo quitar.") });
    recibir(r.data);
    setAviso({ tipo: "ok", texto: "Pesada quitada. Vuelve a pesar si hace falta." });
  }
  const sePuedeQuitar = (p: Pesada) => esAdmin || Date.now() - new Date(p.created_at).getTime() < 30 * 60000;

  const chip = (activo: boolean): React.CSSProperties => ({ padding: "12px 14px", borderRadius: 12, border: `1px solid ${activo ? C.primary : C.line}`, background: activo ? C.primary : "white", color: activo ? "white" : C.text, fontWeight: 800, fontSize: 15, cursor: "pointer" });

  const tarjetaLote = (l: Lote) => (
    <div key={l.id} style={{ border: `1px solid ${C.line}`, borderRadius: 12, padding: 10, display: "grid", gap: 4, background: "white" }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
        <b>{nombreDestino(l.destino)}</b>
        <span style={{ color: C.muted, fontSize: 13 }}>{cuando(l.created_at)} · {l.creado_por || ""}</span>
      </div>
      <div style={{ fontSize: 14 }}>
        Entró <b>{kg(l.kg_entrada)}</b>{l.kg_salida > 0 ? <> · Salió <b>{kg(l.kg_salida)}</b></> : " · todavía no sale nada"}
        {l.rendimiento !== null && <> · Rinde <b style={{ color: C.green }}>{l.rendimiento}%</b></>}
      </div>
      <div style={{ fontSize: 12, color: C.muted, display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
        {l.pesadas.map((p) => (
          <span key={p.id} style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
            {p.tipo === "entrada" ? "↓" : "↑"} {p.producto} {Number(p.piezas || 0) > 0 ? `${p.piezas} bolsa${p.piezas === 1 ? "" : "s"} (${Number(p.kilos).toFixed(3)} kg de carne)` : Number(p.kilos).toFixed(3)}
            {sePuedeQuitar(p) && <button onClick={() => quitarPesada(p)} style={{ padding: "6px 10px", borderRadius: 8, border: `1px solid ${C.danger}`, background: "white", color: C.danger, fontWeight: 800, fontSize: 12, cursor: "pointer" }}>✕ Me equivoqué</button>}
          </span>
        ))}
      </div>
      {esAdmin && l.valor_carne !== undefined && (
        <div style={{ fontSize: 13, color: C.primary, fontWeight: 700 }}>
          Carne: {pesos(l.valor_carne)} {l.valor_es_costo ? "(a costo de compra)" : "(a precio de mostrador)"}
          {l.carne_por_kg ? ` · ${pesos(l.carne_por_kg)} de carne por kilo terminado` : ""}
        </div>
      )}
    </div>
  );

  return (
    <>
      <button onClick={() => { setAbierto(true); setAviso(null); }} style={estiloBoton || { padding: "14px 20px", borderRadius: 14, border: `1px solid ${C.line}`, background: "white", color: C.primary, fontWeight: 700, cursor: "pointer", fontSize: 16 }}>
        🥩 Carne que va a producción{abiertos.length > 0 ? ` (${abiertos.length})` : ""}
      </button>
      {abierto && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 1200, display: "flex", alignItems: "flex-start", justifyContent: "center", padding: 12, overflowY: "auto" }}>
          <div style={{ background: C.bg, borderRadius: 18, padding: 18, width: "100%", maxWidth: 760, display: "grid", gap: 12, color: C.text }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
              <h2 style={{ margin: 0, fontSize: 22 }}>🥩 Carne que va a producción</h2>
              <button onClick={() => setAbierto(false)} style={{ ...chip(false), padding: "10px 16px" }}>Cerrar</button>
            </div>
            <div style={{ fontSize: 14, color: C.muted }}>Esto no saca ticket ni va a caja. Solo registra cuánta carne se manda y cuánto regresa.</div>

            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button onClick={() => { setModo("entrada"); setAviso(null); setProducto(""); }} style={chip(modo === "entrada")}>↓ Mandar carne a producción</button>
              <button onClick={() => { setModo("salida"); setAviso(null); setProducto(""); }} style={chip(modo === "salida")}>↑ Pesar lo que salió ({abiertos.length})</button>
            </div>

            {modo === "entrada" ? (
              <div style={{ display: "grid", gap: 8 }}>
                <b>1. ¿Para qué es?</b>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {DESTINOS_PRODUCCION.map((d) => <button key={d.id} onClick={() => setDestino(d.id)} style={chip(destino === d.id)}>{d.icono} {d.nombre}</button>)}
                </div>
                {destino && loteDelDestino && <div style={{ fontSize: 13, color: C.warn, fontWeight: 700 }}>Se suma al lote abierto de {nombreDestino(destino)}: ya lleva {kg(loteDelDestino.kg_entrada)}.</div>}
              </div>
            ) : (
              <div style={{ display: "grid", gap: 8 }}>
                <b>1. ¿De qué lote salió?</b>
                {abiertos.length === 0 && <div style={{ color: C.muted }}>No hay carne en producción pendiente de pesar.</div>}
                {abiertos.map((l) => (
                  <button key={l.id} onClick={() => setLoteId(l.id)} style={{ ...chip(loteId === l.id), textAlign: "left" }}>
                    {nombreDestino(l.destino)} · entró {kg(l.kg_entrada)}{l.kg_salida > 0 ? ` · ya salió ${kg(l.kg_salida)}` : ""} · {cuando(l.created_at)}
                  </button>
                ))}
              </div>
            )}

            {porBolsas && (
              <div style={{ display: "grid", gap: 10 }}>
                <b>2. ¿Cuántas bolsas salieron?</b>
                <div style={{ fontSize: 14, color: C.muted }}>La carne seca no se pesa: cuenta las bolsas. Entran solas al inventario.</div>
                {BOLSAS_CARNE_SECA.map((b) => (
                  <label key={b.clave} style={{ display: "flex", gap: 10, alignItems: "center", background: "white", border: `1px solid ${C.line}`, borderRadius: 12, padding: 10 }}>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontWeight: 800, fontSize: 16 }}>{b.nombre}</div>
                      <div style={{ fontSize: 13, color: C.muted }}>{b.detalle}</div>
                    </div>
                    <input type="number" inputMode="numeric" min="0" step="1" value={bolsas[b.clave] || ""} onChange={(e) => setBolsas((x) => ({ ...x, [b.clave]: e.target.value }))} placeholder="0" style={{ width: 110, padding: 12, borderRadius: 12, border: `1px solid ${C.line}`, fontSize: 24, fontWeight: 900, textAlign: "center" }} />
                  </label>
                ))}
                <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 15, fontWeight: 700 }}>
                  <input type="checkbox" checked={cerrar} onChange={(e) => setCerrar(e.target.checked)} style={{ width: 22, height: 22 }} />
                  Ya salió todo de este lote (si falta embolsar más, quítale la palomita)
                </label>
                {loteElegido && kgCarneBolsas > 0 && (
                  <div style={{ fontSize: 14, color: C.muted }}>Entraron {kg(loteElegido.kg_entrada)} de carne. Con estas bolsas van {kg(loteElegido.kg_salida + kgCarneBolsas)} de carne ya seca: {((loteElegido.kg_salida + kgCarneBolsas) / Math.max(0.001, loteElegido.kg_entrada) * 100).toFixed(1)}% de rendimiento.</div>
                )}
              </div>
            )}

            {!porBolsas && (<>
            <div style={{ display: "grid", gap: 8 }}>
              <b>2. {modo === "entrada" ? "¿Qué carne mandas?" : "¿Qué producto salió?"}</b>
              {producto ? (
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <span style={{ ...chip(true), cursor: "default" }}>{producto}</span>
                  <button onClick={() => setProducto("")} style={chip(false)}>Cambiar</button>
                </div>
              ) : (
                <>
                  <input id="prod-carne-buscar" value={buscar} onChange={(e) => setBuscar(e.target.value)} placeholder="Buscar producto del catálogo" style={{ padding: 12, borderRadius: 12, border: `1px solid ${C.line}`, fontSize: 16 }} />
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", maxHeight: 190, overflowY: "auto" }}>
                    {lista.map((p) => <button key={p.name} onClick={() => setProducto(p.name)} style={{ ...chip(false), padding: "10px 12px", fontSize: 14 }}>{p.name}</button>)}
                  </div>
                </>
              )}
            </div>

            <div style={{ display: "grid", gap: 8 }}>
              <b>3. Peso</b>
              {conBascula ? (
                <div style={{ border: `2px ${peso > 0 ? "solid" : "dashed"} ${peso > 0 ? C.green : C.warn}`, borderRadius: 14, padding: 14, fontSize: 34, fontWeight: 900, textAlign: "center", color: peso > 0 ? C.green : C.warn, background: "white" }}>{peso.toFixed(3)} kg</div>
              ) : (
                <input id="prod-carne-kilos" type="number" inputMode="decimal" step="0.001" min="0" value={kilosTexto} onChange={(e) => setKilosTexto(e.target.value)} placeholder="Kilos (la báscula no está conectada)" style={{ padding: 14, borderRadius: 12, border: `1px solid ${C.line}`, fontSize: 22, fontWeight: 800 }} />
              )}
              {modo === "salida" && (
                <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 15, fontWeight: 700 }}>
                  <input id="prod-carne-cerrar" type="checkbox" checked={cerrar} onChange={(e) => setCerrar(e.target.checked)} style={{ width: 22, height: 22 }} />
                  Ya salió todo de este lote (si falta otra pesada, quítale la palomita)
                </label>
              )}
              {modo === "salida" && loteElegido && kilos > 0 && (
                <div style={{ fontSize: 14, color: C.muted }}>Entraron {kg(loteElegido.kg_entrada)}. Con esta pesada saldrían {kg(loteElegido.kg_salida + kilos)}: {((loteElegido.kg_salida + kilos) / Math.max(0.001, loteElegido.kg_entrada) * 100).toFixed(1)}% de rendimiento.</div>
              )}
            </div>

            </>)}

            {aviso && <div style={{ padding: 12, borderRadius: 12, fontWeight: 800, background: aviso.tipo === "ok" ? "rgba(31,122,77,0.12)" : "rgba(179,38,30,0.10)", color: aviso.tipo === "ok" ? C.green : C.danger }}>{aviso.texto}</div>}

            <button onClick={guardar} disabled={guardando} style={{ padding: 16, borderRadius: 14, border: "none", background: C.primary, color: "white", fontWeight: 900, fontSize: 18, cursor: "pointer", opacity: guardando ? 0.6 : 1 }}>
              {guardando ? "Guardando…" : modo === "entrada" ? "Guardar: se va a producción" : porBolsas ? "Guardar bolsas: entran al inventario" : "Guardar: salió de producción"}
            </button>

            <div style={{ background: "white", border: `1px solid ${C.line}`, borderRadius: 12, padding: 10, display: "grid", gap: 8 }}>
              <button onClick={() => setVerConversion((v) => !v)} style={{ ...chip(verConversion), textAlign: "left" }}>🔄 Carne seca: abrí una bolsa grande para hacer chicas</button>
              {verConversion && (
                <>
                  <div style={{ fontSize: 14, color: C.muted }}>Cada bolsa grande rinde {CHICAS_POR_GRANDE} chicas (350 g de carne y 5 sobres de salsa).</div>
                  <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                    <span style={{ fontWeight: 800 }}>Grandes que abrí:</span>
                    <input type="number" inputMode="numeric" min="0" step="1" value={grandesAbiertas} onChange={(e) => setGrandesAbiertas(e.target.value)} placeholder="0" style={{ width: 100, padding: 12, borderRadius: 12, border: `1px solid ${C.line}`, fontSize: 22, fontWeight: 900, textAlign: "center" }} />
                    <span style={{ fontWeight: 800, color: C.green }}>= {Math.max(0, Math.floor(Number(grandesAbiertas || 0))) * CHICAS_POR_GRANDE} chicas</span>
                  </div>
                  <button onClick={convertirBolsas} disabled={guardando} style={{ padding: 14, borderRadius: 12, border: "none", background: C.green, color: "white", fontWeight: 900, fontSize: 16, cursor: "pointer", opacity: guardando ? 0.6 : 1 }}>Guardar conversión</button>
                </>
              )}
            </div>

            {abiertos.length > 0 && (
              <div style={{ display: "grid", gap: 8 }}>
                <b>En producción ahorita</b>
                {abiertos.map(tarjetaLote)}
              </div>
            )}
            {terminados.length > 0 && (
              <div style={{ display: "grid", gap: 8 }}>
                <b>Últimos lotes terminados</b>
                {terminados.slice(0, esAdmin ? 30 : 6).map(tarjetaLote)}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
