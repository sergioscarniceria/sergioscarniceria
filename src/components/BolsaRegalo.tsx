"use client";

// Botón "Bolsa de regalo" de Cobranza: registra a quién se le dio su bolsa de Navidad.
// La condición es que el cliente deje su celular. Una bolsa por cliente por temporada.
// No genera ticket ni mueve la caja. (Sergio, 24 dic 2026)

import { useEffect, useRef, useState } from "react";
import { getSupabaseClient } from "@/lib/supabase";
import { getCaja } from "@/lib/caja";

const C = { text: "#3b1c16", muted: "#7a5a52", line: "rgba(92,27,17,0.15)", primary: "#7b2218", green: "#1f7a4d", greenSoft: "#e8f3ec", danger: "#b3261e", warn: "#a66a10" };

type Cliente = { id: string; name: string; tiene_telefono: boolean; telefono_fin: string; poblacion: string; ya: string | null };
type Bolsa = { id: string; nombre: string; poblacion: string | null; entregada_por: string | null; caja: number | null; created_at: string; cliente_nuevo: boolean; telefono_nuevo: boolean };

const cuando = (s: string) => new Date(s).toLocaleString("es-MX", { timeZone: "America/Mexico_City", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

async function api(body: Record<string, unknown>): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  try {
    const { data: ses } = await getSupabaseClient().auth.getSession();
    const res = await fetch("/api/bolsa-regalo", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, access_token: ses.session?.access_token || "" }) });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok && data?.success === true, data };
  } catch {
    return { ok: false, data: { error: "Sin conexión. Intenta de nuevo." } };
  }
}

const overlay: React.CSSProperties = { position: "fixed", inset: 0, background: "rgba(0,0,0,0.55)", zIndex: 1200, display: "flex", alignItems: "flex-start", justifyContent: "center", padding: 16, overflowY: "auto" };
const caja: React.CSSProperties = { background: "#fff", borderRadius: 20, padding: 22, width: "100%", maxWidth: 520, display: "grid", gap: 12, color: C.text };
const input: React.CSSProperties = { width: "100%", padding: "14px 14px", borderRadius: 12, border: `1px solid ${C.line}`, fontSize: 17, boxSizing: "border-box" };
const btn = (fondo: string, color = "#fff"): React.CSSProperties => ({ padding: "14px 16px", borderRadius: 12, border: fondo === "#fff" ? `1px solid ${C.line}` : "none", background: fondo, color, fontWeight: 800, fontSize: 16, cursor: "pointer" });

export default function BolsaRegalo({ quien, estiloBoton }: { quien?: string; estiloBoton?: React.CSSProperties }) {
  const [abierto, setAbierto] = useState(false);
  const [total, setTotal] = useState<number | null>(null);
  const [ultimas, setUltimas] = useState<Bolsa[]>([]);
  const [q, setQ] = useState("");
  const [resultados, setResultados] = useState<Cliente[]>([]);
  const [buscando, setBuscando] = useState(false);
  const [elegido, setElegido] = useState<Cliente | null>(null);
  const [nuevo, setNuevo] = useState(false);
  const [nombre, setNombre] = useState("");
  const [telefono, setTelefono] = useState("");
  const [poblacion, setPoblacion] = useState("");
  const [guardando, setGuardando] = useState(false);
  const [aviso, setAviso] = useState<{ tipo: "ok" | "error"; texto: string } | null>(null);
  const turno = useRef(0);

  function recibirLista(d: Record<string, unknown>) {
    setTotal(Number(d.total || 0));
    setUltimas((d.ultimas as Bolsa[]) || []);
  }

  useEffect(() => {
    if (!abierto) return;
    api({ accion: "lista" }).then((r) => { if (r.ok) recibirLista(r.data); });
  }, [abierto]);

  // Búsqueda mientras escribe (espera a que deje de teclear)
  useEffect(() => {
    if (!abierto || elegido || nuevo) return;
    const texto = q.trim();
    if (texto.length < 2) { setResultados([]); return; }
    const mio = ++turno.current;
    setBuscando(true);
    const t = setTimeout(async () => {
      const r = await api({ accion: "buscar", q: texto });
      if (mio !== turno.current) return;
      setBuscando(false);
      setResultados(r.ok ? ((r.data.clientes as Cliente[]) || []) : []);
    }, 350);
    return () => clearTimeout(t);
  }, [q, abierto, elegido, nuevo]);

  function limpiar() {
    setElegido(null); setNuevo(false); setNombre(""); setTelefono(""); setPoblacion(""); setQ(""); setResultados([]);
  }

  async function entregar() {
    if (guardando) return;
    setAviso(null);
    const tel = telefono.replace(/\D/g, "");
    if (elegido) {
      if (!elegido.tiene_telefono && tel.length !== 10) return setAviso({ tipo: "error", texto: "Anota su celular a 10 dígitos. Es la condición para la bolsa." });
    } else {
      if (nombre.trim().length < 3) return setAviso({ tipo: "error", texto: "Escribe el nombre del cliente." });
      if (tel.length !== 10) return setAviso({ tipo: "error", texto: "Anota su celular a 10 dígitos. Es la condición para la bolsa." });
      if (!poblacion.trim()) return setAviso({ tipo: "error", texto: "Anota de dónde es (su población o colonia)." });
    }
    setGuardando(true);
    const r = await api({ accion: "entregar", customer_id: elegido?.id || "", nombre, telefono: tel, poblacion, quien: quien || "", caja: getCaja() });
    setGuardando(false);
    if (!r.ok) return setAviso({ tipo: "error", texto: String(r.data?.error || "No se pudo registrar.") });
    recibirLista(r.data);
    setAviso({ tipo: "ok", texto: `🎁 Entrégale su bolsa a ${String(r.data.nombre || "")}. Van ${Number(r.data.total || 0)} bolsas.` });
    limpiar();
  }

  return (
    <>
      <button onClick={() => { setAbierto(true); setAviso(null); limpiar(); }} style={estiloBoton || btn("#fff", C.primary)}>
        🎁 Bolsa de regalo{total !== null ? ` (${total})` : ""}
      </button>
      {abierto && (
        <div style={overlay}>
          <div style={caja}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
              <h2 style={{ margin: 0, fontSize: 22 }}>🎁 Bolsa de regalo</h2>
              <button onClick={() => setAbierto(false)} style={{ ...btn("#fff", C.text), padding: "10px 16px" }}>Cerrar</button>
            </div>
            <div style={{ fontSize: 14, color: C.muted }}>
              Una bolsa por cliente. Para dársela tiene que dejar su celular. Esto no saca ticket ni mueve la caja.
              {total !== null && <b style={{ color: C.text }}> Van {total} entregadas.</b>}
            </div>

            {aviso && <div style={{ padding: 12, borderRadius: 12, fontWeight: 800, background: aviso.tipo === "ok" ? C.greenSoft : "rgba(179,38,30,0.10)", color: aviso.tipo === "ok" ? C.green : C.danger }}>{aviso.texto}</div>}

            {!elegido && !nuevo && (
              <>
                <input id="bolsa-buscar" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Busca al cliente por nombre o celular" style={input} />
                {buscando && <div style={{ color: C.muted, fontSize: 14 }}>Buscando…</div>}
                <div style={{ display: "grid", gap: 6 }}>
                  {resultados.map((c) => (
                    <button key={c.id} disabled={!!c.ya} onClick={() => { setElegido(c); setPoblacion(""); setTelefono(""); setAviso(null); }}
                      style={{ ...btn("#fff", C.text), textAlign: "left", opacity: c.ya ? 0.55 : 1, cursor: c.ya ? "not-allowed" : "pointer", display: "grid", gap: 2 }}>
                      <span>{c.name}</span>
                      <span style={{ fontSize: 13, fontWeight: 600, color: c.ya ? C.danger : c.tiene_telefono ? C.green : C.warn }}>
                        {c.ya ? `Ya recibió su bolsa el ${cuando(c.ya)}` : c.tiene_telefono ? `Celular registrado (termina en ${c.telefono_fin})` : "Sin celular: hay que pedírselo"}
                        {c.poblacion ? ` · ${c.poblacion.slice(0, 40)}` : ""}
                      </span>
                    </button>
                  ))}
                  {q.trim().length >= 2 && !buscando && resultados.length === 0 && <div style={{ color: C.muted, fontSize: 14 }}>No aparece. Dalo de alta con el botón de abajo.</div>}
                </div>
                <button onClick={() => { setNuevo(true); setNombre(/\d{6,}/.test(q) ? "" : q.trim()); setTelefono(/\d{6,}/.test(q) ? q.replace(/\D/g, "").slice(-10) : ""); setAviso(null); }} style={btn("#fff", C.primary)}>
                  ➕ Cliente nuevo (no está registrado)
                </button>
              </>
            )}

            {elegido && (
              <div style={{ display: "grid", gap: 10 }}>
                <div style={{ padding: 12, borderRadius: 12, background: "#f7f1e8" }}>
                  <div style={{ fontWeight: 900, fontSize: 18 }}>{elegido.name}</div>
                  <div style={{ fontSize: 14, color: elegido.tiene_telefono ? C.green : C.warn, fontWeight: 700 }}>
                    {elegido.tiene_telefono ? `Ya tiene celular registrado (termina en ${elegido.telefono_fin})` : "No tiene celular registrado: pídeselo"}
                  </div>
                </div>
                {!elegido.tiene_telefono && (
                  <input id="bolsa-telefono" type="tel" inputMode="numeric" autoFocus value={telefono} onChange={(e) => setTelefono(e.target.value)} placeholder="Celular (10 dígitos)" style={input} />
                )}
                {!elegido.poblacion && (
                  <input id="bolsa-poblacion" value={poblacion} onChange={(e) => setPoblacion(e.target.value)} placeholder="¿De dónde es? (población o colonia) — opcional" style={input} />
                )}
              </div>
            )}

            {nuevo && (
              <div style={{ display: "grid", gap: 10 }}>
                <b>Cliente nuevo</b>
                <input id="bolsa-nombre" autoFocus value={nombre} onChange={(e) => setNombre(e.target.value)} placeholder="Nombre completo" style={input} />
                <input id="bolsa-telefono-nuevo" type="tel" inputMode="numeric" value={telefono} onChange={(e) => setTelefono(e.target.value)} placeholder="Celular (10 dígitos)" style={input} />
                <input id="bolsa-poblacion-nuevo" value={poblacion} onChange={(e) => setPoblacion(e.target.value)} placeholder="¿De dónde es? (población o colonia)" style={input} />
              </div>
            )}

            {(elegido || nuevo) && (
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button onClick={entregar} disabled={guardando} style={{ ...btn(C.primary), flex: 1, opacity: guardando ? 0.6 : 1 }}>{guardando ? "Guardando…" : "🎁 Registrar bolsa entregada"}</button>
                <button onClick={() => { limpiar(); setAviso(null); }} style={btn("#fff", C.text)}>Atrás</button>
              </div>
            )}

            {ultimas.length > 0 && !elegido && !nuevo && (
              <div style={{ display: "grid", gap: 4 }}>
                <b style={{ fontSize: 14 }}>Últimas entregadas</b>
                {ultimas.map((b) => (
                  <div key={b.id} style={{ fontSize: 13, color: C.muted, borderTop: `1px solid ${C.line}`, paddingTop: 4 }}>
                    <b style={{ color: C.text }}>{b.nombre}</b>{b.cliente_nuevo ? " · cliente nuevo" : b.telefono_nuevo ? " · dejó su celular" : ""} · {cuando(b.created_at)} · Caja {b.caja || 1}{b.entregada_por ? ` · ${b.entregada_por}` : ""}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
