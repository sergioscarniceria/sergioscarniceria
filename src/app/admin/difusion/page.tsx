"use client";

/**
 * Lista de difusión: el mismo mensaje a muchos clientes, uno por uno, desde el WhatsApp
 * de la carnicería (sin costo y sin esperar aprobación). Cada botón abre WhatsApp con el
 * mensaje ya escrito y con el nombre del cliente; aquí queda palomeado a quién ya se le mandó.
 */
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { getSupabaseClient } from "@/lib/supabase";
import { enviarPorWhatsApp } from "@/lib/whatsappEnvio";

type Mensaje = { id: string; titulo: string; texto: string };
type Cliente = { id: string; nombre: string; tel: string; mayoreo: boolean; ult: string | null; total: number };
type Filtro = "todos" | "tres_meses" | "anio" | "menudeo" | "mayoreo";
const C = { text: "#3b1c16", muted: "#7a5a52", line: "rgba(92,27,17,0.15)", primary: "#7b2218", green: "#1f7a4d", danger: "#b3261e", bg: "#f7f1e8", amber: "#8a5a00" };

function primerNombre(nombre: string): string {
  const p = (nombre || "").trim().split(/\s+/)[0] || "";
  return p ? p.charAt(0).toUpperCase() + p.slice(1).toLowerCase() : "";
}
function armar(texto: string, c: Cliente): string {
  return texto.replace(/\{nombre\}/gi, primerNombre(c.nombre) || "vecino");
}
function haceDias(fecha: string | null): number | null {
  if (!fecha) return null;
  return Math.floor((Date.now() - new Date(fecha + "T12:00:00").getTime()) / 86400000);
}

export default function DifusionPage() {
  const [mensajes, setMensajes] = useState<Mensaje[]>([]);
  const [mensajeId, setMensajeId] = useState("");
  const [clientes, setClientes] = useState<Cliente[]>([]);
  const [enviados, setEnviados] = useState<Set<string>>(new Set());
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState("");
  const [filtro, setFiltro] = useState<Filtro>("tres_meses");
  const [verEnviados, setVerEnviados] = useState(false);
  const [buscar, setBuscar] = useState("");
  const [editando, setEditando] = useState(false);
  const [titulo, setTitulo] = useState("");
  const [texto, setTexto] = useState("");
  const [esNuevo, setEsNuevo] = useState(false);
  const [guardando, setGuardando] = useState(false);

  async function api(body: Record<string, unknown>) {
    const { data: ses } = await getSupabaseClient().auth.getSession();
    const res = await fetch("/api/admin/difusion", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, access_token: ses.session?.access_token || "" }) });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok && data?.success === true, data };
  }
  async function cargar(id?: string) {
    const r = await api({ accion: "listar", mensaje_id: id || undefined });
    setCargando(false);
    if (!r.ok) { setError(String(r.data?.error || "No se pudo cargar.")); return; }
    setError("");
    setMensajes(r.data.mensajes || []);
    setMensajeId(String(r.data.mensaje_id || ""));
    setClientes(r.data.clientes || []);
    setEnviados(new Set(((r.data.enviados || []) as { customer_id: string }[]).map((e) => e.customer_id)));
  }
  useEffect(() => { cargar(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  const mensaje = mensajes.find((m) => m.id === mensajeId) || null;

  const delFiltro = useMemo(() => {
    const q = buscar.trim().toLowerCase();
    return clientes.filter((c) => {
      if (q && !c.nombre.toLowerCase().includes(q) && !c.tel.includes(q)) return false;
      const d = haceDias(c.ult);
      if (filtro === "tres_meses") return d !== null && d <= 92;
      if (filtro === "anio") return d !== null && d <= 366;
      if (filtro === "menudeo") return !c.mayoreo;
      if (filtro === "mayoreo") return c.mayoreo;
      return true;
    });
  }, [clientes, filtro, buscar]);
  const faltan = delFiltro.filter((c) => !enviados.has(c.id));
  const yaVan = delFiltro.length - faltan.length;
  const visibles = (verEnviados ? delFiltro : faltan).slice(0, 80);

  async function mandar(c: Cliente) {
    if (!mensaje) return;
    const abrio = await enviarPorWhatsApp(c.tel, armar(mensaje.texto, c));
    if (abrio === false) return;
    setEnviados((s) => new Set(s).add(c.id));
    const r = await api({ accion: "marcar", mensaje_id: mensaje.id, customer_id: c.id, phone: c.tel });
    if (!r.ok) {
      setEnviados((s) => { const n = new Set(s); n.delete(c.id); return n; });
      alert("Se abrió WhatsApp, pero no se pudo palomear aquí. Vuelve a intentar para no mandarlo doble.");
    }
  }
  async function desmarcar(c: Cliente) {
    if (!mensaje) return;
    const r = await api({ accion: "desmarcar", mensaje_id: mensaje.id, customer_id: c.id });
    if (r.ok) setEnviados((s) => { const n = new Set(s); n.delete(c.id); return n; });
  }
  async function guardar() {
    if (guardando) return;
    setGuardando(true);
    const r = await api({ accion: "guardar", id: esNuevo ? undefined : mensajeId, titulo, texto });
    setGuardando(false);
    if (!r.ok) { alert(r.data?.error || "No se pudo guardar."); return; }
    setEditando(false);
    cargar(String(r.data.id));
  }

  const tarjeta: React.CSSProperties = { background: "#fff", border: `1px solid ${C.line}`, borderRadius: 16, padding: 14 };
  const btn = (bg: string, color = "#fff"): React.CSSProperties => ({ padding: "11px 14px", borderRadius: 12, border: bg === "#fff" ? `1px solid ${C.line}` : "none", background: bg, color, fontWeight: 800, fontSize: 14, cursor: "pointer", fontFamily: "inherit" });
  const chip = (activo: boolean): React.CSSProperties => ({ ...btn(activo ? C.primary : "#fff", activo ? "#fff" : C.text), padding: "8px 12px", fontSize: 13 });
  const campo: React.CSSProperties = { width: "100%", padding: 11, borderRadius: 12, border: `1px solid ${C.line}`, fontSize: 15, fontFamily: "inherit", boxSizing: "border-box" };
  const siguiente = faltan[0] || null;

  return (
    <div style={{ minHeight: "100vh", background: C.bg, color: C.text, padding: 16, paddingBottom: 120 }}>
      <div style={{ maxWidth: 820, margin: "0 auto", display: "grid", gap: 12 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <h1 style={{ margin: 0, fontSize: 24 }}>📣 Lista de difusión</h1>
          <Link href="/" style={{ ...btn("#fff", C.text), textDecoration: "none" }}>Inicio</Link>
        </div>

        {cargando && <div style={tarjeta}>Cargando…</div>}
        {error && <div style={{ ...tarjeta, color: C.danger, fontWeight: 700 }}>{error}</div>}

        {!cargando && !error && (
          <>
            <div style={{ ...tarjeta, display: "grid", gap: 10 }}>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <select value={mensajeId} onChange={(e) => { setEditando(false); cargar(e.target.value); }} style={{ ...campo, flex: 1, minWidth: 180, width: "auto", fontWeight: 800 }}>
                  {mensajes.length === 0 && <option value="">Sin mensajes todavía</option>}
                  {mensajes.map((m) => <option key={m.id} value={m.id}>{m.titulo}</option>)}
                </select>
                {mensaje && <button onClick={() => { setEsNuevo(false); setTitulo(mensaje.titulo); setTexto(mensaje.texto); setEditando(true); }} style={btn("#fff", C.text)}>Editar</button>}
                <button onClick={() => { setEsNuevo(true); setTitulo(""); setTexto("Hola, {nombre}.\n\n"); setEditando(true); }} style={btn("#fff", C.text)}>+ Nuevo mensaje</button>
              </div>
              {editando ? (
                <>
                  <input value={titulo} onChange={(e) => setTitulo(e.target.value)} placeholder="Título (solo para ti)" style={campo} />
                  <textarea value={texto} onChange={(e) => setTexto(e.target.value)} rows={10} style={{ ...campo, resize: "vertical" }} />
                  <div style={{ fontSize: 13, color: C.muted }}>Escribe <b>{"{nombre}"}</b> donde quieras que salga el nombre de cada cliente.</div>
                  <div style={{ display: "flex", gap: 8 }}>
                    <button onClick={guardar} disabled={guardando} style={btn(C.green)}>{guardando ? "Guardando…" : "Guardar mensaje"}</button>
                    <button onClick={() => setEditando(false)} style={btn("#fff", C.text)}>Cancelar</button>
                  </div>
                </>
              ) : mensaje ? (
                <div style={{ whiteSpace: "pre-wrap", fontSize: 14, background: C.bg, borderRadius: 10, padding: 10 }}>{mensaje.texto}</div>
              ) : (
                <div style={{ color: C.muted }}>Crea tu primer mensaje con “+ Nuevo mensaje”.</div>
              )}
            </div>

            {mensaje && !editando && (
              <>
                <div style={{ ...tarjeta, display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 10, textAlign: "center" }}>
                  <div><div style={{ fontSize: 13, color: C.muted, fontWeight: 700 }}>En esta lista</div><div style={{ fontSize: 26, fontWeight: 900 }}>{delFiltro.length}</div></div>
                  <div><div style={{ fontSize: 13, color: C.muted, fontWeight: 700 }}>Ya enviados</div><div style={{ fontSize: 26, fontWeight: 900, color: C.green }}>{yaVan}</div></div>
                  <div><div style={{ fontSize: 13, color: C.muted, fontWeight: 700 }}>Faltan</div><div style={{ fontSize: 26, fontWeight: 900, color: C.primary }}>{faltan.length}</div></div>
                </div>

                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button onClick={() => setFiltro("tres_meses")} style={chip(filtro === "tres_meses")}>Compraron en 3 meses</button>
                  <button onClick={() => setFiltro("anio")} style={chip(filtro === "anio")}>Compraron este año</button>
                  <button onClick={() => setFiltro("menudeo")} style={chip(filtro === "menudeo")}>Menudeo</button>
                  <button onClick={() => setFiltro("mayoreo")} style={chip(filtro === "mayoreo")}>Mayoreo</button>
                  <button onClick={() => setFiltro("todos")} style={chip(filtro === "todos")}>Todos</button>
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                  <input value={buscar} onChange={(e) => setBuscar(e.target.value)} placeholder="Buscar por nombre o celular" style={{ ...campo, flex: 1, minWidth: 180, width: "auto" }} />
                  <button onClick={() => setVerEnviados((v) => !v)} style={btn("#fff", C.text)}>{verEnviados ? "Ver solo los que faltan" : "Ver también los enviados"}</button>
                </div>

                <div style={{ ...tarjeta, background: "#fff4d6", color: C.amber, fontWeight: 700, fontSize: 13.5 }}>
                  Manda por tandas (unos 30 a 40 y descansa un rato). Si WhatsApp ve cientos de mensajes iguales de golpe, puede bloquear el número de la carnicería.
                </div>

                {visibles.map((c) => {
                  const ya = enviados.has(c.id);
                  const d = haceDias(c.ult);
                  return (
                    <div key={c.id} style={{ ...tarjeta, display: "flex", gap: 10, alignItems: "center", borderLeft: `5px solid ${ya ? C.green : C.line}`, opacity: ya ? 0.7 : 1 }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontWeight: 800, fontSize: 16 }}>{c.nombre}{c.mayoreo ? " · mayoreo" : ""}</div>
                        <div style={{ fontSize: 13, color: C.muted }}>{c.tel} · {d === null ? "sin compras registradas" : d <= 0 ? "compró hoy" : `compró hace ${d} día${d === 1 ? "" : "s"}`}</div>
                      </div>
                      {ya ? (
                        <button onClick={() => desmarcar(c)} style={btn("#fff", C.green)}>✓ Enviado</button>
                      ) : (
                        <button onClick={() => mandar(c)} style={btn(C.green)}>💬 Enviar</button>
                      )}
                    </div>
                  );
                })}
                {(verEnviados ? delFiltro : faltan).length > visibles.length && (
                  <div style={{ textAlign: "center", color: C.muted, fontSize: 13 }}>Se muestran los primeros {visibles.length}. Conforme mandas, van apareciendo los siguientes.</div>
                )}
                {faltan.length === 0 && delFiltro.length > 0 && <div style={{ ...tarjeta, textAlign: "center", fontWeight: 800, color: C.green }}>Ya se les mandó a todos los de esta lista. 🎉</div>}
              </>
            )}
          </>
        )}
      </div>

      {mensaje && !editando && siguiente && (
        <div style={{ position: "fixed", left: 0, right: 0, bottom: 0, background: "#fff", borderTop: `1px solid ${C.line}`, padding: 12 }}>
          <div style={{ maxWidth: 820, margin: "0 auto" }}>
            <button onClick={() => mandar(siguiente)} style={{ ...btn(C.green), width: "100%", fontSize: 16, padding: 15 }}>💬 Enviar al siguiente: {siguiente.nombre} · faltan {faltan.length}</button>
          </div>
        </div>
      )}
    </div>
  );
}
