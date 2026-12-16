"use client";

/**
 * Caja acomoda el orden de entrega de una ruta que ya salió: por si un pedido urge más que los demás.
 * El chofer ve el cambio en su pantalla de repartidores (se actualiza sola cada medio minuto).
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { getSupabaseClient } from "@/lib/supabase";
import { ordenarRuta, ubicar } from "@/lib/rutaEntrega";

type Pedido = { id: string; cliente: string; direccion: string; lat: number | null; lng: number | null; estado: string; notas: string };
type Ruta = { id: string; chofer: string; camioneta: string; salida_at: string; orden_manual: string[] | null; orden_por: string | null; pedidos: Pedido[] };

const C = { text: "#3b1c16", muted: "#7a5a52", line: "rgba(92,27,17,0.15)", primary: "#7b2218", green: "#1f7a4d", danger: "#b3261e", bg: "#f7f1e8", blue: "#355c7d", amber: "#fff4d6" };
const hora = (s: string) => new Date(s).toLocaleTimeString("es-MX", { timeZone: "America/Mexico_City", hour: "2-digit", minute: "2-digit" });
const hecho = (e: string) => e === "entregado" || e === "no_entregado";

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

const sugeridoDe = (r: Ruta) => ordenarRuta(r.pedidos.map((p) => ({ id: p.id, direccion: p.direccion, lat: p.lat, lng: p.lng })));
function ordenDe(r: Ruta): string[] {
  const sug = sugeridoDe(r);
  const m = r.orden_manual && r.orden_manual.length ? r.orden_manual : null;
  return m ? [...m.filter((id) => sug.includes(id)), ...sug.filter((id) => !m.includes(id))] : sug;
}

export default function OrdenRutaPage() {
  const [rutas, setRutas] = useState<Ruta[]>([]);
  const [orden, setOrden] = useState<Record<string, string[]>>({});
  const [sucio, setSucio] = useState<Record<string, boolean>>({});
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState("");
  const [msg, setMsg] = useState("");
  const [guardando, setGuardando] = useState("");

  async function cargar() {
    const r = await api({ accion: "rutas_abiertas" });
    setCargando(false);
    if (!r.ok) { setError(String(r.data?.error || "No se pudo cargar.")); return; }
    setError("");
    const lista = (r.data.rutas as Ruta[]) || [];
    setRutas(lista);
    // No pisar lo que la cajera está acomodando y todavía no guarda
    setOrden((o) => { const n: Record<string, string[]> = {}; for (const x of lista) n[x.id] = sucioRef[x.id] && o[x.id] ? o[x.id] : ordenDe(x); return n; });
  }
  const sucioRef = sucio;
  useEffect(() => {
    cargar();
    const t = setInterval(cargar, 30000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sucio]);

  function cambiar(rutaId: string, ids: string[]) {
    setOrden((o) => ({ ...o, [rutaId]: ids }));
    setSucio((s) => ({ ...s, [rutaId]: true }));
    setMsg("");
  }
  function mover(r: Ruta, id: string, paso: number) {
    const ids = [...(orden[r.id] || [])];
    const i = ids.indexOf(id); const j = i + paso;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    cambiar(r.id, ids);
  }
  // "Urge": lo sube a la siguiente entrega (primero de los que faltan)
  function urge(r: Ruta, id: string) {
    const ids = (orden[r.id] || []).filter((x) => x !== id);
    const estado = new Map(r.pedidos.map((p) => [p.id, p.estado]));
    const primeroPendiente = ids.findIndex((x) => !hecho(estado.get(x) || ""));
    ids.splice(primeroPendiente < 0 ? ids.length : primeroPendiente, 0, id);
    cambiar(r.id, ids);
  }
  async function guardar(r: Ruta, lista: string[]) {
    setGuardando(r.id); setMsg("");
    let quien = "Caja";
    try { quien = sessionStorage.getItem("pin_name") || "Caja"; } catch { /* sin almacenamiento */ }
    const res = await api({ accion: "ruta_orden", viaje_id: r.id, orden: lista, quien });
    setGuardando("");
    if (!res.ok) { setMsg(String(res.data?.error || "No se pudo guardar.")); return; }
    setSucio((s) => ({ ...s, [r.id]: false }));
    setMsg(lista.length ? `Orden guardado. ${r.chofer} lo ve en su pantalla en menos de un minuto; si urge, avísale por teléfono.` : "Se regresó al orden sugerido por cercanía.");
  }

  const tarjeta: React.CSSProperties = { background: "#fff", border: `1px solid ${C.line}`, borderRadius: 16, padding: 16, display: "grid", gap: 10 };
  const mini = (bg = "#fff", color = C.text): React.CSSProperties => ({ border: bg === "#fff" ? `1px solid ${C.line}` : "none", background: bg, color, borderRadius: 10, padding: "8px 12px", fontWeight: 800, fontSize: 14, cursor: "pointer", textDecoration: "none" });

  return (
    <div style={{ minHeight: "100vh", background: C.bg, color: C.text, padding: 16 }}>
      <div style={{ maxWidth: 760, margin: "0 auto", display: "grid", gap: 14 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <h1 style={{ margin: 0, fontSize: 24 }}>🔀 Orden de ruta</h1>
          <div style={{ display: "flex", gap: 8 }}>
            <Link href="/cobranza" style={mini()}>← Cobranza</Link>
            <Link href="/rutas" style={mini()}>Próximas rutas</Link>
          </div>
        </div>
        <div style={{ fontSize: 14, color: C.muted }}>El sistema acomoda la ruta por cercanía. Si un cliente solo puede recibir a cierta hora o un pedido urge, súbelo aquí y guarda.</div>
        {cargando && <div>Cargando…</div>}
        {error && <div style={{ color: C.danger, fontWeight: 700 }}>{error}</div>}
        {msg && <div style={{ ...tarjeta, background: C.amber, fontWeight: 800 }}>{msg}</div>}
        {!cargando && !error && rutas.length === 0 && (
          <div style={tarjeta}>
            <div style={{ fontWeight: 800 }}>Ahorita no hay ninguna ruta fuera.</div>
            <div style={{ fontSize: 14, color: C.muted }}>La ruta aparece aquí cuando el repartidor toca “Salgo en camioneta” y palomea los pedidos que lleva.</div>
          </div>
        )}
        {rutas.map((r) => {
          const ids = orden[r.id] || [];
          const faltan = r.pedidos.filter((p) => !hecho(p.estado)).length;
          const primeroPendiente = ids.find((id) => !hecho(r.pedidos.find((p) => p.id === id)?.estado || ""));
          return (
            <div key={r.id} style={tarjeta}>
              <div>
                <div style={{ fontWeight: 900, fontSize: 18 }}>🚚 {r.chofer} · {r.camioneta}</div>
                <div style={{ fontSize: 13, color: C.muted }}>Salió a las {hora(r.salida_at)} · faltan {faltan} de {r.pedidos.length}{r.orden_manual?.length ? ` · orden acomodado por ${r.orden_por || "alguien"}` : " · orden sugerido por cercanía"}</div>
              </div>
              {r.pedidos.length === 0 && <div style={{ fontSize: 14, color: C.muted }}>Esta salida no tiene pedidos palomeados.</div>}
              {ids.map((id, i) => {
                const p = r.pedidos.find((x) => x.id === id);
                if (!p) return null;
                const listo = hecho(p.estado);
                const u = ubicar({ id: p.id, direccion: p.direccion, lat: p.lat, lng: p.lng });
                return (
                  <div key={id} style={{ display: "flex", gap: 10, alignItems: "flex-start", padding: "10px 0", borderTop: `1px solid ${C.line}`, opacity: listo ? 0.5 : 1 }}>
                    <div style={{ width: 30, height: 30, borderRadius: 999, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 900, color: "#fff", background: listo ? C.green : id === primeroPendiente ? C.blue : "#b9a9a4" }}>{listo ? "✓" : i + 1}</div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 900 }}>{p.cliente}{id === primeroPendiente ? <span style={{ marginLeft: 8, fontSize: 12, color: C.blue }}>SIGUIENTE</span> : null}</div>
                      <div style={{ fontSize: 13, color: C.muted }}>{u.poblacion} · {p.direccion || "Sin dirección"}</div>
                      {p.notas && <div style={{ fontSize: 13, color: C.text }}>📝 {p.notas.slice(0, 140)}</div>}
                      {listo
                        ? <div style={{ fontSize: 13, fontWeight: 800, color: p.estado === "entregado" ? C.green : C.danger }}>{p.estado === "entregado" ? "Ya entregado" : "No se entregó"}</div>
                        : (
                          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6 }}>
                            {id !== primeroPendiente && <button onClick={() => urge(r, id)} style={mini(C.primary, "#fff")}>⚡ Urge: entregar primero</button>}
                            <button onClick={() => mover(r, id, -1)} disabled={i === 0} style={mini()}>↑ Subir</button>
                            <button onClick={() => mover(r, id, 1)} disabled={i === ids.length - 1} style={mini()}>↓ Bajar</button>
                          </div>
                        )}
                    </div>
                  </div>
                );
              })}
              {r.pedidos.length > 0 && (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button disabled={!sucio[r.id] || guardando === r.id} onClick={() => guardar(r, ids)} style={{ ...mini(sucio[r.id] ? C.green : "#ddd", sucio[r.id] ? "#fff" : C.muted), padding: "12px 16px", fontSize: 16, flex: "1 1 200px" }}>{guardando === r.id ? "Guardando…" : sucio[r.id] ? "Guardar este orden" : "Sin cambios"}</button>
                  {(r.orden_manual?.length || sucio[r.id]) ? <button disabled={guardando === r.id} onClick={() => { setOrden((o) => ({ ...o, [r.id]: sugeridoDe(r) })); guardar(r, []); }} style={{ ...mini(), padding: "12px 16px" }}>Volver al orden por cercanía</button> : null}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
