"use client";

/**
 * Mapa para que el cliente marque dónde está su casa: arrastra el pin o toca el mapa.
 * Usa Leaflet con mapas de OpenStreetMap (gratis, sin cuenta ni llave). La librería se
 * carga solo cuando el cliente abre el mapa, para no hacer más pesada la tienda.
 */
import { useEffect, useRef, useState } from "react";

export type Punto = { lat: number; lng: number };

const LEAFLET_JS = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";
const LEAFLET_CSS = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css";
// Centro de Ezequiel Montes: de aquí parte el mapa si el cliente no ha marcado nada
const CENTRO: Punto = { lat: 20.6653, lng: -99.8997 };

/* eslint-disable @typescript-eslint/no-explicit-any */
let cargando: Promise<any> | null = null;
function cargarLeaflet(): Promise<any> {
  const w = window as any;
  if (w.L) return Promise.resolve(w.L);
  if (cargando) return cargando;
  cargando = new Promise((resolve, reject) => {
    if (!document.querySelector(`link[href="${LEAFLET_CSS}"]`)) {
      const css = document.createElement("link");
      css.rel = "stylesheet";
      css.href = LEAFLET_CSS;
      document.head.appendChild(css);
    }
    const s = document.createElement("script");
    s.src = LEAFLET_JS;
    s.async = true;
    s.onload = () => resolve(w.L);
    s.onerror = () => { cargando = null; reject(new Error("No se pudo cargar el mapa")); };
    document.head.appendChild(s);
  });
  return cargando;
}

export default function MapaUbicacion({ valor, onCambio }: { valor: Punto | null; onCambio: (p: Punto) => void }) {
  const cajaRef = useRef<HTMLDivElement | null>(null);
  const mapaRef = useRef<any>(null);
  const pinRef = useRef<any>(null);
  const onCambioRef = useRef(onCambio);
  onCambioRef.current = onCambio;
  const [error, setError] = useState("");
  const [buscando, setBuscando] = useState(false);

  useEffect(() => {
    let vivo = true;
    cargarLeaflet()
      .then((L) => {
        if (!vivo || !cajaRef.current || mapaRef.current) return;
        const inicio = valor || CENTRO;
        const mapa = L.map(cajaRef.current, { zoomControl: true, attributionControl: true }).setView([inicio.lat, inicio.lng], valor ? 17 : 15);
        L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(mapa);
        const icono = L.divIcon({
          className: "",
          html: '<div style="font-size:38px;line-height:38px;filter:drop-shadow(0 2px 2px rgba(0,0,0,.4))">📍</div>',
          iconSize: [38, 38],
          iconAnchor: [19, 36],
        });
        const pin = L.marker([inicio.lat, inicio.lng], { draggable: true, icon: icono }).addTo(mapa);
        pin.on("dragend", () => { const p = pin.getLatLng(); onCambioRef.current({ lat: p.lat, lng: p.lng }); });
        mapa.on("click", (e: any) => { pin.setLatLng(e.latlng); onCambioRef.current({ lat: e.latlng.lat, lng: e.latlng.lng }); });
        mapaRef.current = mapa;
        pinRef.current = pin;
        setTimeout(() => mapa.invalidateSize(), 150);
      })
      .catch(() => { if (vivo) setError("No pudimos cargar el mapa. Puedes seguir con tu pedido sin marcarlo."); });
    return () => {
      vivo = false;
      if (mapaRef.current) { mapaRef.current.remove(); mapaRef.current = null; pinRef.current = null; }
    };
    // El mapa se arma una sola vez; después lo mueve el propio cliente
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function usarMiUbicacion() {
    if (!navigator.geolocation) { setError("Tu teléfono no permite compartir la ubicación. Mueve el pin a tu casa."); return; }
    setBuscando(true);
    setError("");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setBuscando(false);
        const p = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        if (mapaRef.current && pinRef.current) {
          pinRef.current.setLatLng([p.lat, p.lng]);
          mapaRef.current.setView([p.lat, p.lng], 18);
        }
        onCambioRef.current(p);
      },
      () => { setBuscando(false); setError("No pudimos leer tu ubicación. Mueve el pin a tu casa."); },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 }
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div ref={cajaRef} style={{ height: 260, borderRadius: 14, overflow: "hidden", border: "1px solid rgba(92,27,17,0.15)", background: "#e9e4da", zIndex: 0 }} />
      <button type="button" onClick={usarMiUbicacion} disabled={buscando} style={{ minHeight: 46, borderRadius: 12, border: "1px solid rgba(92,27,17,0.2)", background: "#fff", fontWeight: 700, fontSize: 15, cursor: "pointer" }}>
        {buscando ? "Buscando tu ubicación…" : "📍 Estoy en mi casa: usar mi ubicación"}
      </button>
      <div style={{ fontSize: 13, color: "#7a5a52" }}>Toca el mapa o arrastra el pin hasta tu casa.</div>
      {error && <div style={{ fontSize: 13, color: "#b3261e", fontWeight: 600 }}>{error}</div>}
    </div>
  );
}
