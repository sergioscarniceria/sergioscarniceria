"use client";

/**
 * Rastreo del pedido para el cliente: recibido → preparando → listo → en camino → afuera → entregado.
 * La camioneta baja a la parada del paso actual. Solo lee lo que el sistema ya registra;
 * no escribe nada.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";

export type PedidoRastreo = {
  id: string;
  created_at: string;
  status: string | null;
  delivery_status: string | null;
  delivery_started_at?: string | null;
  delivery_arrived_at?: string | null;
  delivered_at?: string | null;
  delivery_driver?: string | null;
  delivery_address?: string | null;
  butcher_name?: string | null;
  payment_status?: string | null;
};

const T = { vino: "#7B2218", maiz: "#F6C445", papel: "#FFF8E7", tinta: "#2A0E0A", cilantro: "#2E7A4B" };
const SLAB = "var(--font-slab), Georgia, serif";
const TICKET = "var(--font-ticket), 'Courier New', monospace";

const hora = (s?: string | null) => (s ? new Date(s).toLocaleTimeString("es-MX", { timeZone: "America/Mexico_City", hour: "numeric", minute: "2-digit" }) : "");
const primerNombre = (s?: string | null) => (s || "").trim().split(" ")[0] || "";

export function esRecoger(p: PedidoRastreo) {
  const d = (p.delivery_address || "").toLowerCase();
  return !d || d.includes("recoge") || d.includes("pasa a la carn") || d.includes("pasa por");
}

/** Paso actual del pedido (índice dentro de pasosDe). -1 si está cancelado. */
export function pasoActual(p: PedidoRastreo): number {
  if (p.status === "cancelado" || p.payment_status === "cancelado") return -1;
  const recoger = esRecoger(p);
  const entregado = p.delivery_status === "entregado" || p.status === "entregado";
  if (recoger) {
    if (entregado) return 3;
    if (p.status === "terminado") return 2;
    if (p.status === "proceso" || p.butcher_name) return 1;
    return 0;
  }
  if (entregado) return 5;
  if (p.delivery_status === "en_camino") return p.delivery_arrived_at ? 4 : 3;
  if (p.status === "terminado") return 2;
  if (p.status === "proceso" || p.butcher_name) return 1;
  return 0;
}

/** ¿Vale la pena mostrar el rastreo? Pedidos recientes que siguen vivos, o entregados hace poco. */
export function esRastreable(p: PedidoRastreo): boolean {
  const paso = pasoActual(p);
  if (paso < 0) return false;
  const edadH = (Date.now() - new Date(p.created_at).getTime()) / 3600000;
  const ultimo = esRecoger(p) ? 3 : 5;
  if (paso === ultimo) {
    const fin = p.delivered_at ? (Date.now() - new Date(p.delivered_at).getTime()) / 3600000 : edadH;
    return fin < 2;
  }
  return edadH < 48;
}

export function pasosDe(p: PedidoRastreo): { titulo: string; texto: string; hora: string }[] {
  const carnicero = primerNombre(p.butcher_name);
  const repartidor = primerNombre(p.delivery_driver);
  const base = [
    { titulo: "Recibimos tu pedido", texto: "Ya lo tienen los carniceros en su pantalla.", hora: hora(p.created_at) },
    { titulo: "Lo estamos preparando", texto: carnicero ? `${carnicero} está cortando y pesando tu carne.` : "Estamos cortando y pesando tu carne.", hora: "" },
  ];
  if (esRecoger(p)) {
    return [
      ...base,
      { titulo: "Listo. Pasa por él", texto: "Ya está pesado y empacado en la carnicería.", hora: "" },
      { titulo: "Entregado. ¡Buen provecho!", texto: "Gracias por tu compra.", hora: hora(p.delivered_at) },
    ];
  }
  return [
    ...base,
    { titulo: "Listo y empacado", texto: "Ya está pesado. Sale en la siguiente vuelta.", hora: "" },
    { titulo: "Va en camino", texto: repartidor ? `Lo lleva ${repartidor}.` : "Ya salió de la carnicería.", hora: hora(p.delivery_started_at) },
    { titulo: "¡Ya está afuera!", texto: repartidor ? `${repartidor} está en tu puerta. Sal a recibirlo.` : "El repartidor está en tu puerta. Sal a recibirlo.", hora: hora(p.delivery_arrived_at) },
    { titulo: "Entregado. ¡Buen provecho!", texto: "Gracias por tu compra.", hora: hora(p.delivered_at) },
  ];
}

const Camioneta = ({ size = 24 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill={T.maiz} aria-hidden="true">
    <path d="M2 6h11v9H2zM14 9h4l4 4v2h-8zM6.5 19a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4zm11 0a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4z" />
  </svg>
);

/** Aviso corto para el inicio de la tienda. */
export function AvisoRastreo({ pedido, onVer }: { pedido: PedidoRastreo; onVer: () => void }) {
  const paso = pasoActual(pedido);
  const pasos = pasosDe(pedido);
  if (paso < 0 || !pasos[paso]) return null;
  return (
    <button onClick={onVer} style={{ display: "flex", alignItems: "center", gap: 12, textAlign: "left", width: "100%", background: T.tinta, color: T.papel, border: `3px solid ${T.tinta}`, borderRadius: 4, boxShadow: `4px 4px 0 ${T.vino}`, padding: "12px 14px", cursor: "pointer", fontFamily: "inherit" }}>
      <Camioneta size={34} />
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: "block", fontFamily: SLAB, fontSize: 18, lineHeight: 1.1, color: T.maiz }}>{pasos[paso].titulo}</span>
        <span style={{ display: "block", fontSize: 13, opacity: 0.9 }}>{pasos[paso].texto}</span>
      </span>
      <span style={{ fontWeight: 800, fontSize: 13, textDecoration: "underline" }}>Ver</span>
    </button>
  );
}

export default function RastreoPedido({ pedido, resumen }: { pedido: PedidoRastreo; resumen?: string }) {
  const paso = pasoActual(pedido);
  const pasos = pasosDe(pedido);
  const lista = useRef<HTMLOListElement>(null);
  const [y, setY] = useState(0);
  const [listo, setListo] = useState(false);

  const medir = () => {
    const items = lista.current?.children;
    if (!items || !items[paso]) return;
    setY((items[paso] as HTMLElement).offsetTop - (items[0] as HTMLElement).offsetTop);
  };
  useLayoutEffect(() => { medir(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [paso, pasos.length]);
  useEffect(() => {
    // La primera vez la camioneta aparece ya en su lugar; después, cada cambio de paso se anima
    const t = setTimeout(() => setListo(true), 60);
    window.addEventListener("resize", medir);
    return () => { clearTimeout(t); window.removeEventListener("resize", medir); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (paso < 0) return null;
  const mover = listo ? "transform .9s cubic-bezier(.6,0,.3,1), height .9s cubic-bezier(.6,0,.3,1)" : "none";

  return (
    <div className="rastreo-pedido" style={{ background: T.papel, border: `3px solid ${T.tinta}`, borderRadius: 4, boxShadow: `5px 5px 0 ${T.tinta}`, padding: "14px 14px 6px", color: T.tinta }}>
      <style>{`@media (prefers-reduced-motion: reduce){.rastreo-pedido *{transition:none!important}}`}</style>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8, borderBottom: `2px dashed ${T.tinta}`, paddingBottom: 8, marginBottom: 4 }}>
        <span style={{ fontFamily: SLAB, fontSize: 20, lineHeight: 1.05, color: T.vino }}>Sigue tu pedido</span>
        {resumen ? <span style={{ fontFamily: TICKET, fontWeight: 700, fontSize: 13, textAlign: "right" }}>{resumen}</span> : null}
      </div>
      <div style={{ position: "relative", padding: "10px 0 6px 46px" }}>
        <span style={{ position: "absolute", left: 17, top: 22, bottom: 30, width: 6, background: "rgba(42,14,10,.18)", borderRadius: 3 }} />
        <span style={{ position: "absolute", left: 17, top: 22, width: 6, height: y, background: T.vino, borderRadius: 3, transition: mover }} />
        <span aria-hidden="true" style={{ position: "absolute", left: 0, top: 4, width: 40, height: 40, background: T.vino, border: `3px solid ${T.tinta}`, borderRadius: "50%", display: "grid", placeItems: "center", zIndex: 2, boxShadow: `2px 2px 0 ${T.tinta}`, transform: `translateY(${y}px)`, transition: mover }}>
          <Camioneta />
        </span>
        <ol ref={lista} aria-live="polite" style={{ listStyle: "none", padding: 0, margin: 0 }}>
          {pasos.map((s, i) => {
            const hoy = i === paso;
            return (
              <li key={s.titulo} style={{ minHeight: 70, padding: "6px 0 10px", opacity: i <= paso ? 1 : 0.42, transition: "opacity .3s" }}>
                <div style={hoy ? { fontFamily: SLAB, fontSize: 21, lineHeight: 1.05, color: T.vino } : { fontSize: 16, fontWeight: 800, lineHeight: 1.15 }}>{s.titulo}</div>
                <div style={{ fontSize: 13.5 }}>{s.texto}</div>
                {s.hora && i <= paso ? <div style={{ fontFamily: TICKET, fontWeight: 700, fontSize: 12.5, opacity: 0.8 }}>{s.hora}</div> : null}
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}
