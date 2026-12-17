"use client";

/**
 * Cobranza por WhatsApp: quién debe, cuánto y desde cuándo, con dos caminos para avisarle:
 * el WhatsApp de la carnicería (gratis, uno por uno) o Twilio (a varios de un jalón).
 * Nada se manda solo: siempre lo dispara el administrador desde aquí.
 */
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { getSupabaseClient } from "@/lib/supabase";
import { enviarPorWhatsApp, guardarCelularDeCliente } from "@/lib/whatsappEnvio";

type Fila = { id: string; nombre: string; telefono: string; texto_estado?: string; debe: number; notas: number; desde: string; dias: number; vencido: boolean; baja: boolean; ultimo_aviso: { fecha: string; status: string } | null; texto: string };
const C = { text: "#3b1c16", muted: "#7a5a52", line: "rgba(92,27,17,0.15)", primary: "#7b2218", green: "#1f7a4d", danger: "#b3261e", bg: "#f7f1e8", amber: "#8a5a00" };
const pesos = (n: number) => `$${Number(n || 0).toLocaleString("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export default function CobranzaWhatsAppPage() {
  const [filas, setFilas] = useState<Fila[]>([]);
  const [total, setTotal] = useState(0);
  const [twilioListo, setTwilioListo] = useState(false);
  const [hoy, setHoy] = useState("");
  const [elegidos, setElegidos] = useState<Set<string>>(new Set());
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [resultado, setResultado] = useState<{ nombre: string; ok: boolean; motivo?: string }[] | null>(null);
  const [abiertos, setAbiertos] = useState<Set<string>>(new Set());

  async function api(body: Record<string, unknown>) {
    const { data: ses } = await getSupabaseClient().auth.getSession();
    const res = await fetch("/api/admin/cobranza-whatsapp", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, access_token: ses.session?.access_token || "" }) });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok && data?.success === true, data };
  }
  async function cargar(marcar: boolean) {
    const r = await api({ accion: "listar" });
    setCargando(false);
    if (!r.ok) { setError(String(r.data?.error || "No se pudo cargar.")); return; }
    setError("");
    const lista = (r.data.clientes || []) as Fila[];
    setFilas(lista);
    setTotal(Number(r.data.total || 0));
    setTwilioListo(Boolean(r.data.twilio_listo));
    setHoy(String(r.data.hoy || ""));
    // De entrada quedan marcados los que sí se les puede mandar y no han recibido aviso hoy
    if (marcar) setElegidos(new Set(lista.filter((c) => c.telefono && !c.baja && c.ultimo_aviso?.fecha !== r.data.hoy).map((c) => c.id)));
  }
  useEffect(() => { cargar(true); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  const sePuede = (c: Fila) => Boolean(c.telefono) && !c.baja && c.ultimo_aviso?.fecha !== hoy;
  const marcados = useMemo(() => filas.filter((c) => elegidos.has(c.id) && sePuede(c)), [filas, elegidos, hoy]); // eslint-disable-line react-hooks/exhaustive-deps
  const vencidos = filas.filter((c) => c.vencido);

  function alternar(id: string) {
    setElegidos((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  }
  async function enviarTwilio() {
    if (marcados.length === 0 || enviando) return;
    const suma = marcados.reduce((s, c) => s + c.debe, 0);
    if (!window.confirm(`Se va a mandar un WhatsApp de cobranza a ${marcados.length} cliente${marcados.length === 1 ? "" : "s"} (deben ${pesos(suma)} entre todos), desde el número automático.\n\n${marcados.filter((c) => c.vencido).length} recibirán el mensaje de adeudo vencido.\n\n¿Mandar ahora?`)) return;
    setEnviando(true); setResultado(null);
    const r = await api({ accion: "enviar", customer_ids: marcados.map((c) => c.id) });
    setEnviando(false);
    if (!r.ok) { alert(r.data?.error || "No se pudo enviar."); return; }
    setResultado(r.data.resultados || []);
    cargar(true);
  }

  const tarjeta: React.CSSProperties = { background: "#fff", border: `1px solid ${C.line}`, borderRadius: 16, padding: 14 };
  const btn = (bg: string, color = "#fff"): React.CSSProperties => ({ padding: "11px 14px", borderRadius: 12, border: bg === "#fff" ? `1px solid ${C.line}` : "none", background: bg, color, fontWeight: 800, fontSize: 14, cursor: "pointer", fontFamily: "inherit" });

  return (
    <div style={{ minHeight: "100vh", background: C.bg, color: C.text, padding: 16, paddingBottom: 110 }}>
      <div style={{ maxWidth: 820, margin: "0 auto", display: "grid", gap: 12 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <h1 style={{ margin: 0, fontSize: 24 }}>📲 Cobranza por WhatsApp</h1>
          <Link href="/" style={{ ...btn("#fff", C.text), textDecoration: "none" }}>Inicio</Link>
        </div>

        {cargando && <div style={tarjeta}>Cargando…</div>}
        {error && <div style={{ ...tarjeta, color: C.danger, fontWeight: 700 }}>{error}</div>}

        {!cargando && !error && (
          <>
            <div style={{ ...tarjeta, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10, textAlign: "center" }}>
              <div><div style={{ fontSize: 13, color: C.muted, fontWeight: 700 }}>Te deben</div><div style={{ fontSize: 26, fontWeight: 900, color: C.primary }}>{pesos(total)}</div></div>
              <div><div style={{ fontSize: 13, color: C.muted, fontWeight: 700 }}>Clientes</div><div style={{ fontSize: 26, fontWeight: 900 }}>{filas.length}</div></div>
              <div><div style={{ fontSize: 13, color: C.muted, fontWeight: 700 }}>Con más de 30 días</div><div style={{ fontSize: 26, fontWeight: 900, color: C.danger }}>{vencidos.length}</div></div>
            </div>

            {!twilioListo && (
              <div style={{ ...tarjeta, background: "#fff4d6", color: C.amber, fontWeight: 700, fontSize: 14 }}>
                El envío a varios por el número automático todavía espera la aprobación de WhatsApp. Mientras, puedes mandar uno por uno con el botón verde, desde el WhatsApp de la carnicería (sin costo).
              </div>
            )}

            {resultado && (
              <div style={{ ...tarjeta, fontSize: 14 }}>
                <div style={{ fontWeight: 800, marginBottom: 6 }}>Resultado del envío: {resultado.filter((r) => r.ok).length} enviados de {resultado.length}</div>
                {resultado.filter((r) => !r.ok).map((r, i) => <div key={i} style={{ color: C.danger }}>{r.nombre}: {r.motivo || "no se envió"}</div>)}
              </div>
            )}

            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button onClick={() => setElegidos(new Set(filas.filter(sePuede).map((c) => c.id)))} style={btn("#fff", C.text)}>Marcar todos</button>
              <button onClick={() => setElegidos(new Set(filas.filter((c) => sePuede(c) && c.vencido).map((c) => c.id)))} style={btn("#fff", C.text)}>Solo los de más de 30 días</button>
              <button onClick={() => setElegidos(new Set())} style={btn("#fff", C.text)}>Quitar todos</button>
            </div>

            {filas.map((c) => {
              const puede = sePuede(c);
              return (
                <div key={c.id} style={{ ...tarjeta, display: "grid", gap: 8, borderLeft: `5px solid ${c.vencido ? C.danger : C.green}` }}>
                  <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
                    <input type="checkbox" checked={elegidos.has(c.id) && puede} disabled={!puede} onChange={() => alternar(c.id)} style={{ width: 24, height: 24, marginTop: 2, flex: "0 0 auto" }} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 800, fontSize: 16 }}>{c.nombre}</div>
                      <div style={{ fontSize: 13, color: C.muted }}>
                        {c.notas} nota{c.notas === 1 ? "" : "s"} · la más vieja de hace {c.dias} día{c.dias === 1 ? "" : "s"} · {c.telefono || "sin celular"}
                      </div>
                      <div style={{ fontSize: 13, fontWeight: 700, color: c.vencido ? C.danger : C.green }}>{c.vencido ? "Mensaje de adeudo vencido" : "Recordatorio amable"}</div>
                      {c.baja && <div style={{ fontSize: 13, fontWeight: 700, color: C.amber }}>Pidió no recibir avisos del número automático</div>}
                      {c.ultimo_aviso && <div style={{ fontSize: 13, color: C.muted }}>Último aviso automático: {c.ultimo_aviso.fecha}{c.ultimo_aviso.fecha === hoy ? " (hoy)" : ""}</div>}
                    </div>
                    <div style={{ fontWeight: 900, fontSize: 18, color: C.primary, whiteSpace: "nowrap" }}>{pesos(c.debe)}</div>
                  </div>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <button onClick={() => enviarPorWhatsApp(c.telefono || null, c.texto, guardarCelularDeCliente(c.id, () => { cargar(false); }))} style={btn(C.green)}>💬 Recordar adeudo</button>
                    <button onClick={() => enviarPorWhatsApp(c.telefono || null, c.texto_estado || c.texto, guardarCelularDeCliente(c.id, () => { cargar(false); }))} style={btn("#355c7d")}>📄 Mandar estado de cuenta</button>
                    <button onClick={() => setAbiertos((s) => { const n = new Set(s); if (n.has(c.id)) n.delete(c.id); else n.add(c.id); return n; })} style={btn("#fff", C.text)}>{abiertos.has(c.id) ? "Ocultar mensajes" : "Ver mensajes"}</button>
                    <Link href={`/cxc/estado-cuenta?customer_id=${c.id}`} style={{ ...btn("#fff", C.text), textDecoration: "none" }}>Estado de cuenta</Link>
                  </div>
                  {abiertos.has(c.id) && (
                    <>
                      <div style={{ fontSize: 12, fontWeight: 800, color: C.muted }}>RECORDAR ADEUDO (pide el pago)</div>
                      <div style={{ whiteSpace: "pre-wrap", fontSize: 13.5, background: C.bg, borderRadius: 10, padding: 10 }}>{c.texto}</div>
                      <div style={{ fontSize: 12, fontWeight: 800, color: C.muted }}>ESTADO DE CUENTA (solo informa, no cobra)</div>
                      <div style={{ whiteSpace: "pre-wrap", fontSize: 13.5, background: C.bg, borderRadius: 10, padding: 10 }}>{c.texto_estado}</div>
                    </>
                  )}
                </div>
              );
            })}
            {filas.length === 0 && <div style={tarjeta}>Nadie te debe en este momento.</div>}
          </>
        )}
      </div>

      {!cargando && !error && filas.length > 0 && (
        <div style={{ position: "fixed", left: 0, right: 0, bottom: 0, background: "#fff", borderTop: `1px solid ${C.line}`, padding: 12 }}>
          <div style={{ maxWidth: 820, margin: "0 auto" }}>
            <button onClick={enviarTwilio} disabled={!twilioListo || marcados.length === 0 || enviando} style={{ ...btn(C.primary), width: "100%", padding: "15px 16px", fontSize: 16, opacity: !twilioListo || marcados.length === 0 || enviando ? 0.5 : 1 }}>
              {enviando ? "Enviando…" : twilioListo ? `Mandar por el número automático a ${marcados.length} marcado${marcados.length === 1 ? "" : "s"}` : "Número automático: en espera de aprobación"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
