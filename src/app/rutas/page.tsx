"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { getSupabaseClient } from "@/lib/supabase";
import { enviarPorWhatsApp, guardarCelularDeCliente } from "@/lib/whatsappEnvio";

type Pedido = { orden: number; id: string; cliente: string; direccion: string; poblacion: string; estado: string; preparado: boolean; pagado: boolean; repartidor: string | null; telefono: string | null };
type Cliente = { id: string; nombre: string; telefono: string; direccion: string; poblacion: string; tiene_pedido: boolean; baja: boolean; avisado: boolean };
type Datos = { fecha: string; cuando: string; aviso_automatico: boolean; dias_sin_repetir: number; pedidos: Pedido[]; poblaciones: string[]; clientes: Cliente[] };

const C = { text: "#3b1c16", muted: "#7a5a52", line: "rgba(92,27,17,0.15)", primary: "#7b2218", green: "#1f7a4d", danger: "#b3261e", bg: "#f7f1e8", blue: "#355c7d" };
const hoyMX = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Mexico_City" });
const masDias = (f: string, n: number) => new Date(new Date(`${f}T12:00:00`).getTime() + n * 86400000).toISOString().slice(0, 10);
const etiquetaDia = (f: string, i: number) => (i === 0 ? "Hoy" : i === 1 ? "Mañana" : new Date(`${f}T12:00:00`).toLocaleDateString("es-MX", { weekday: "short", day: "numeric" }));
const ESTADO: Record<string, [string, string]> = { pendiente: ["Pendiente", "#8a5a00"], en_camino: ["En camino", "#355c7d"], entregado: ["Entregado", "#1f7a4d"], no_entregado: ["No entregado", "#b3261e"] };

export default function RutasPage() {
  const hoy = hoyMX();
  const dias = useMemo(() => Array.from({ length: 7 }, (_, i) => masDias(hoy, i)), [hoy]);
  const [fecha, setFecha] = useState(hoy);
  const [d, setD] = useState<Datos | null>(null);
  const [error, setError] = useState("");
  const [cargando, setCargando] = useState(true);
  const [abiertos, setAbiertos] = useState<string[]>([]);
  const [enviando, setEnviando] = useState("");
  const [msg, setMsg] = useState("");
  const [yaMandados, setYaMandados] = useState<string[]>([]);

  async function api(body: Record<string, unknown>) {
    const { data: ses } = await getSupabaseClient().auth.getSession();
    const res = await fetch("/api/rutas", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, access_token: ses.session?.access_token || "" }) });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok && data?.success === true, data };
  }
  async function cargar(f = fecha) {
    setCargando(true);
    const r = await api({ accion: "datos", fecha: f });
    setCargando(false);
    if (!r.ok) { setError(String(r.data?.error || "No se pudo cargar.")); return; }
    setError(""); setD(r.data as Datos);
  }
  useEffect(() => { setMsg(""); cargar(fecha); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [fecha]);

  const textoInvitacion = (c: Cliente) =>
    `Hola ${c.nombre.split(/\s+/)[0]} 👋 ${d?.cuando || "Hoy"} vamos a andar repartiendo en ${c.poblacion} con Sergio's Carnicería 🥩\n\n¿Te llevamos algo? Dinos qué necesitas por aquí o haz tu pedido en https://sergioscarniceria.com/pedir y te lo dejamos en tu casa.`;

  async function avisarTodos(poblacion: string, cuantos: number) {
    if (!d) return;
    if (!window.confirm(`¿Mandar el aviso automático por WhatsApp a ${cuantos} clientes de ${poblacion}?\n\nNo se les manda a quien ya tiene pedido ese día, a quien ya se le avisó en los últimos ${d.dias_sin_repetir} días, ni a quien pidió BAJA.`)) return;
    setEnviando(poblacion); setMsg("");
    const r = await api({ accion: "avisar", fecha, poblacion });
    setEnviando("");
    if (!r.ok) { setMsg(String(r.data?.error || "No se pudo enviar.")); return; }
    setMsg(`Listo: se mandó el aviso a ${r.data.enviados} clientes de ${poblacion}.`);
    cargar();
  }

  const tarjeta: React.CSSProperties = { background: "#fff", border: `1px solid ${C.line}`, borderRadius: 16, padding: 16, display: "grid", gap: 10 };
  const chip = (activo: boolean): React.CSSProperties => ({ padding: "8px 14px", borderRadius: 999, border: activo ? "none" : `1px solid ${C.line}`, background: activo ? C.primary : "#fff", color: activo ? "#fff" : C.text, fontWeight: 800, cursor: "pointer" });
  const mini = (bg = "#fff", color = C.text): React.CSSProperties => ({ border: bg === "#fff" ? `1px solid ${C.line}` : "none", background: bg, color, borderRadius: 10, padding: "8px 12px", fontWeight: 800, cursor: "pointer", fontSize: 13, textDecoration: "none" });

  return (
    <div style={{ minHeight: "100vh", background: C.bg, color: C.text, padding: 16 }}>
      <div style={{ maxWidth: 900, margin: "0 auto", display: "grid", gap: 14 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <h1 style={{ margin: 0, fontSize: 24 }}>🚚 Próximas rutas</h1>
          <div style={{ display: "flex", gap: 8 }}>
            <Link href="/cobranza" style={mini()}>← Cobranza</Link>
            <Link href="/repartidores" style={mini()}>Repartidores</Link>
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {dias.map((f, i) => <button key={f} onClick={() => setFecha(f)} style={chip(fecha === f)}>{etiquetaDia(f, i)}</button>)}
        </div>
        {error && <div style={{ ...tarjeta, color: C.danger, fontWeight: 700 }}>{error}</div>}
        {msg && <div style={{ ...tarjeta, color: msg.startsWith("Listo") ? C.green : C.danger, fontWeight: 700 }}>{msg}</div>}
        {cargando && !d ? <div style={tarjeta}>Cargando…</div> : d && (
          d.pedidos.length === 0 ? (
            <div style={tarjeta}><div style={{ fontWeight: 800 }}>No hay pedidos fuera de Ezequiel Montes para {d.cuando.toLowerCase()}.</div><div style={{ fontSize: 13, color: C.muted }}>Aquí salen los pedidos a Bernal, Cadereyta, Tequisquiapan, San Juan del Río, Querétaro, El Marqués y Colón.</div></div>
          ) : (
            <>
              <div style={tarjeta}>
                <div style={{ fontWeight: 900, fontSize: 18 }}>{d.cuando}: {d.pedidos.length} pedidos fuera de Ezequiel · {d.poblaciones.join(" → ")}</div>
                <div style={{ fontSize: 13, color: C.muted }}>En el orden sugerido de entrega, saliendo de la carnicería.</div>
                {d.pedidos.map((p) => {
                  const [txt, col] = ESTADO[p.estado] || ESTADO.pendiente;
                  return (
                    <div key={p.id} style={{ borderTop: `1px solid ${C.line}`, paddingTop: 10, display: "flex", gap: 12, alignItems: "flex-start" }}>
                      <div style={{ minWidth: 28, height: 28, borderRadius: 999, background: p.estado === "entregado" ? C.green : C.blue, color: "#fff", display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 900, fontSize: 13 }}>{p.estado === "entregado" ? "✓" : p.orden}</div>
                      <div style={{ flex: 1 }}>
                        <div style={{ fontWeight: 900 }}>{p.cliente} <span style={{ fontSize: 12, fontWeight: 800, color: C.muted }}>· {p.poblacion}</span></div>
                        <div style={{ fontSize: 13, color: C.muted }}>{p.direccion}</div>
                        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 4, fontSize: 12, fontWeight: 800 }}>
                          <span style={{ color: col }}>{txt}{p.repartidor && p.estado !== "pendiente" ? ` · ${p.repartidor}` : ""}</span>
                          <span style={{ color: p.preparado ? C.green : "#8a5a00" }}>{p.preparado ? "Ya preparado" : "Falta preparar"}</span>
                          <span style={{ color: p.pagado ? C.green : C.muted }}>{p.pagado ? "Pagado" : "Por cobrar"}</span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {d.poblaciones.map((pob) => {
                const cs = d.clientes.filter((c) => c.poblacion === pob);
                const disponibles = cs.filter((c) => !c.tiene_pedido && !c.baja && !c.avisado);
                const abierto = abiertos.includes(pob);
                return (
                  <div key={pob} style={tarjeta}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                      <div>
                        <div style={{ fontWeight: 900, fontSize: 17 }}>Aprovecha la ruta a {pob}</div>
                        <div style={{ fontSize: 13, color: C.muted }}>{cs.length} clientes viven ahí · {disponibles.length} por avisar</div>
                      </div>
                      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                        {d.aviso_automatico && disponibles.length > 0 && (
                          <button disabled={enviando === pob} onClick={() => avisarTodos(pob, disponibles.length)} style={mini(C.green, "#fff")}>{enviando === pob ? "Enviando…" : `📣 Avisar a todos (${disponibles.length})`}</button>
                        )}
                        <button onClick={() => setAbiertos(abierto ? abiertos.filter((x) => x !== pob) : [...abiertos, pob])} style={mini()}>{abierto ? "Ocultar clientes" : "Ver clientes"}</button>
                      </div>
                    </div>
                    {!d.aviso_automatico && <div style={{ fontSize: 12, color: "#8a5a00", fontWeight: 700 }}>El aviso automático a todos se activa cuando WhatsApp apruebe el mensaje. Mientras, usa el botón de cada cliente.</div>}
                    {abierto && cs.map((c) => {
                      const mandado = yaMandados.includes(c.id);
                      return (
                        <div key={c.id} style={{ borderTop: `1px solid ${C.line}`, paddingTop: 8, display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center" }}>
                          <div>
                            <div style={{ fontWeight: 800 }}>{c.nombre}</div>
                            <div style={{ fontSize: 12, color: C.muted }}>{c.direccion.slice(0, 80)}</div>
                          </div>
                          {c.tiene_pedido ? <span style={{ fontSize: 12, fontWeight: 800, color: C.green }}>Ya tiene pedido</span>
                            : c.baja ? <span style={{ fontSize: 12, fontWeight: 800, color: C.muted }}>Pidió no recibir avisos</span>
                            : (
                              <button onClick={async () => { const ok = await enviarPorWhatsApp(c.telefono, textoInvitacion(c), guardarCelularDeCliente(c.id, () => { cargar(); })); if (ok) setYaMandados([...yaMandados, c.id]); }} style={mini(mandado || c.avisado ? "#fff" : "#25D366", mandado || c.avisado ? C.muted : "#fff")}>
                                {mandado ? "✓ Mandado" : c.avisado ? "Ya avisado · otra vez" : "WhatsApp"}
                              </button>
                            )}
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </>
          )
        )}
      </div>
    </div>
  );
}
