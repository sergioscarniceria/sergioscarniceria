"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { getSupabaseClient } from "@/lib/supabase";

type Solicitud = { id: string; cliente: string; telefono: string | null; monto: number; nota: string | null; estado: string; motivo_rechazo: string | null; bono: number | null; resuelta_por: string | null; created_at: string };
const C = { text: "#3b1c16", muted: "#7a5a52", line: "rgba(92,27,17,0.15)", primary: "#7b2218", green: "#1f7a4d", danger: "#b3261e", bg: "#f7f1e8" };
const pesos = (n: number) => `$${Number(n || 0).toLocaleString("es-MX", { minimumFractionDigits: 2 })}`;
const fecha = (s: string) => new Date(s).toLocaleString("es-MX", { timeZone: "America/Mexico_City", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

export default function AdminSaldoPage() {
  const [solicitudes, setSolicitudes] = useState<Solicitud[]>([]);
  const [datos, setDatos] = useState("");
  const [datosGuardados, setDatosGuardados] = useState("");
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const [cargando, setCargando] = useState(true);
  const [ocupado, setOcupado] = useState("");

  async function api(body: Record<string, unknown>) {
    const { data: ses } = await getSupabaseClient().auth.getSession();
    const res = await fetch("/api/admin/saldo-recargas", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, access_token: ses.session?.access_token || "" }) });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok && data?.success === true, data };
  }
  async function cargar() {
    const r = await api({ accion: "listar" });
    setCargando(false);
    if (!r.ok) { setError(String(r.data?.error || "No se pudo cargar.")); return; }
    setError("");
    setSolicitudes(r.data.solicitudes || []);
    setDatosGuardados(r.data.datos_transferencia || "");
    setDatos((d) => d || r.data.datos_transferencia || "");
  }
  useEffect(() => {
    cargar();
    const t = setInterval(cargar, 30000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function aprobar(s: Solicitud) {
    if (!window.confirm(`¿Ya viste en el banco la transferencia de ${pesos(s.monto)} de ${s.cliente}?\n\nAl aprobar se le abona el saldo y entra al corte de la Caja 1 de hoy como transferencia.`)) return;
    setOcupado(s.id); setMsg("");
    const r = await api({ accion: "aprobar", id: s.id });
    setOcupado("");
    if (!r.ok) { alert(r.data?.error || "No se pudo aprobar."); } else setMsg(`Aprobada: ${s.cliente} quedó con saldo de ${pesos(r.data.saldo)}${r.data.bono > 0 ? ` (incluye ${pesos(r.data.bono)} de regalo)` : ""}.`);
    cargar();
  }
  async function rechazar(s: Solicitud) {
    const motivo = window.prompt(`Rechazar la recarga de ${pesos(s.monto)} de ${s.cliente}.\n\nMotivo (el cliente lo va a ver):`, "No encontramos tu transferencia");
    if (motivo === null) return;
    setOcupado(s.id);
    const r = await api({ accion: "rechazar", id: s.id, motivo });
    setOcupado("");
    if (!r.ok) alert(r.data?.error || "No se pudo rechazar.");
    cargar();
  }
  async function guardarDatos() {
    const r = await api({ accion: "guardar_datos", texto: datos });
    if (r.ok) { setDatosGuardados(datos.trim()); setMsg("Datos de transferencia guardados."); } else alert(r.data?.error || "No se pudo guardar.");
  }

  const pendientes = solicitudes.filter((s) => s.estado === "pendiente");
  const resueltas = solicitudes.filter((s) => s.estado !== "pendiente");
  const tarjeta: React.CSSProperties = { background: "#fff", border: `1px solid ${C.line}`, borderRadius: 16, padding: 16, display: "grid", gap: 10 };
  const btn = (bg: string, color = "#fff"): React.CSSProperties => ({ padding: "12px 16px", borderRadius: 12, border: bg === "#fff" ? `1px solid ${C.line}` : "none", background: bg, color, fontWeight: 800, fontSize: 15, cursor: "pointer" });

  return (
    <div style={{ minHeight: "100vh", background: C.bg, color: C.text, padding: 16 }}>
      <div style={{ maxWidth: 760, margin: "0 auto", display: "grid", gap: 14 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <h1 style={{ margin: 0, fontSize: 24 }}>💰 Recargas de saldo por transferencia</h1>
          <Link href="/" style={{ ...btn("#fff", C.text), textDecoration: "none" }}>Inicio</Link>
        </div>
        {error && <div style={{ ...tarjeta, color: C.danger, fontWeight: 700 }}>{error}</div>}
        {msg && <div style={{ ...tarjeta, color: C.green, fontWeight: 700 }}>{msg}</div>}

        <div style={tarjeta}>
          <div style={{ fontWeight: 800, fontSize: 17 }}>Por confirmar ({pendientes.length})</div>
          {cargando ? <div style={{ color: C.muted }}>Cargando…</div> : pendientes.length === 0 ? <div style={{ color: C.muted }}>No hay recargas esperando.</div> : pendientes.map((s) => (
            <div key={s.id} style={{ borderTop: `1px solid ${C.line}`, paddingTop: 10, display: "grid", gap: 8 }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                <div>
                  <div style={{ fontWeight: 800 }}>{s.cliente}</div>
                  <div style={{ fontSize: 13, color: C.muted }}>{fecha(s.created_at)}{s.telefono ? ` · ${s.telefono}` : ""}</div>
                  {s.nota && <div style={{ fontSize: 14 }}>“{s.nota}”</div>}
                </div>
                <div style={{ fontSize: 24, fontWeight: 900, whiteSpace: "nowrap" }}>{pesos(s.monto)}</div>
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <button disabled={ocupado === s.id} onClick={() => aprobar(s)} style={{ ...btn(C.green), flex: 1 }}>Sí llegó: aprobar</button>
                <button disabled={ocupado === s.id} onClick={() => rechazar(s)} style={btn("#fff", C.danger)}>Rechazar</button>
              </div>
            </div>
          ))}
          <div style={{ fontSize: 13, color: C.muted }}>Aprueba solo cuando veas el dinero en tu banco. Lo aprobado entra al corte de la Caja 1 del día como transferencia.</div>
        </div>

        <div style={tarjeta}>
          <div style={{ fontWeight: 800, fontSize: 17 }}>Datos para transferir (lo que ve el cliente)</div>
          <textarea value={datos} onChange={(e) => setDatos(e.target.value)} rows={6} placeholder={"Banco:\nCLABE:\nTitular:"} style={{ width: "100%", boxSizing: "border-box", borderRadius: 12, border: `1px solid ${C.line}`, padding: 12, fontSize: 16, fontFamily: "inherit" }} />
          {!datosGuardados && <div style={{ fontSize: 13, color: C.danger, fontWeight: 700 }}>Mientras esto esté vacío, a los clientes no les aparece la opción de recargar por transferencia.</div>}
          <button onClick={guardarDatos} disabled={datos.trim() === datosGuardados} style={{ ...btn(C.primary), opacity: datos.trim() === datosGuardados ? 0.5 : 1 }}>Guardar datos</button>
        </div>

        {resueltas.length > 0 && (
          <div style={tarjeta}>
            <div style={{ fontWeight: 800, fontSize: 17 }}>Últimas resueltas</div>
            {resueltas.map((s) => (
              <div key={s.id} style={{ borderTop: `1px solid ${C.line}`, paddingTop: 8, display: "flex", justifyContent: "space-between", gap: 10, fontSize: 14 }}>
                <span>{fecha(s.created_at)} · {s.cliente} · <b style={{ color: s.estado === "aprobada" ? C.green : C.danger }}>{s.estado === "aprobada" ? "Aprobada" : `Rechazada${s.motivo_rechazo ? `: ${s.motivo_rechazo}` : ""}`}</b>{s.resuelta_por ? ` (${s.resuelta_por})` : ""}</span>
                <b style={{ whiteSpace: "nowrap" }}>{pesos(s.monto)}</b>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
