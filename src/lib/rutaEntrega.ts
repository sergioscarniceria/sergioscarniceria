/**
 * Orden sugerido de entrega para los pedidos de un viaje.
 * Sin servicios de paga: ubica cada pedido por su pin del mapa (si lo tiene) o por la
 * población que se reconoce en la dirección, y arma el recorrido más corto saliendo de
 * la carnicería (vecino más cercano + mejora 2-opt, en línea recta).
 */

export type Poblacion = { nombre: string; lat: number; lng: number };

export const CARNICERIA = { lat: 20.6650, lng: -99.8990 };

const POB: Record<string, Poblacion> = {
  ezequiel: { nombre: "Ezequiel Montes", lat: 20.6650, lng: -99.8990 },
  bernal: { nombre: "Bernal", lat: 20.7400, lng: -99.9410 },
  cadereyta: { nombre: "Cadereyta", lat: 20.6930, lng: -99.8160 },
  tequis: { nombre: "Tequisquiapan", lat: 20.5220, lng: -99.8910 },
  sjr: { nombre: "San Juan del Río", lat: 20.3880, lng: -99.9960 },
  colon: { nombre: "Colón", lat: 20.7810, lng: -100.0470 },
  marques: { nombre: "El Marqués", lat: 20.6300, lng: -100.3000 },
  qro: { nombre: "Querétaro", lat: 20.5900, lng: -100.3900 },
};

/** Población por código postal (lo más confiable cuando viene en la dirección) */
function porCodigoPostal(t: string): Poblacion | null {
  const m = t.match(/\b(76\d{3})\b/);
  if (!m) return null;
  const cp = Number(m[1]);
  if (cp >= 76000 && cp <= 76239) return POB.qro;
  if (cp >= 76240 && cp <= 76269) return POB.marques;
  if (cp >= 76270 && cp <= 76299) return POB.colon;
  if (cp >= 76500 && cp <= 76599) return POB.cadereyta;
  if (cp >= 76650 && cp <= 76679) return POB.ezequiel;
  if (cp >= 76680 && cp <= 76699) return POB.bernal;
  if (cp >= 76750 && cp <= 76799) return POB.tequis;
  if (cp >= 76800 && cp <= 76899) return POB.sjr;
  return null;
}

// Carretera San Juan del Río–Xilitla (la 120): kilómetro aproximado en el que cae cada población
const KM_120: [number, Poblacion][] = [[0, POB.sjr], [19, POB.tequis], [37, POB.ezequiel], [48, POB.cadereyta]];

/** "km 39+950", "km 47.5": ubica el punto sobre la carretera 120, entre las dos poblaciones que le tocan */
function porKilometro(t: string): Poblacion | null {
  const m = t.match(/\bkm\.?\s*(\d{1,2})(?:\s*[.+]\s*(\d{1,3}))?/);
  if (!m) return null;
  // Si la dirección habla de otra carretera, el kilómetro no es de la 120
  // ("carretera a Tequisquiapan km 3" cuenta los kilómetros desde aquí, no es el kilómetro de la 120)
  if (/\b57\b|mexico-queretaro|amealco|huimilpan|(camino|salida|carretera|rumbo|entrada)\s+(antiguo\s+)?a\s/.test(t)) return null;
  const kmN = Number(m[1]) + (m[2] ? Number(`0.${m[2]}`) : 0);
  if (!(kmN >= 0 && kmN <= 55)) return null;
  for (let i = 0; i < KM_120.length - 1; i++) {
    const [k0, p0] = KM_120[i];
    const [k1, p1] = KM_120[i + 1];
    const ultimo = i === KM_120.length - 2;
    if (kmN >= k0 && (kmN <= k1 || ultimo)) {
      const f = Math.min(1.3, (kmN - k0) / (k1 - k0));
      const cerca = f < 0.5 ? p0 : p1;
      return { nombre: cerca.nombre, lat: p0.lat + (p1.lat - p0.lat) * f, lng: p0.lng + (p1.lng - p0.lng) * f };
    }
  }
  return null;
}

/**
 * Reconoce la población en una dirección escrita a mano.
 * Si no se reconoce ninguna, se asume Ezequiel Montes (las direcciones locales casi nunca dicen el pueblo).
 */
export function detectarPoblacion(direccion: string | null | undefined): { pob: Poblacion; segura: boolean } {
  const original = String(direccion || "");
  const cp = porCodigoPostal(original);
  if (cp) return { pob: cp, segura: true };
  const limpio = original.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const porKm = porKilometro(limpio);
  if (porKm) return { pob: porKm, segura: true };
  // "camino a Bernal", "salida a Tequisquiapan", "carretera a Amealco": hablan de un rumbo, no del pueblo
  const RUMBO = /\b(antiguo\s+)?(camino|salida|carretera|rumbo|entrada)\s+(antiguo\s+)?a\s+[a-z]+(\s+(del|de)\s+[a-z]+)?/g;
  const rumbos = limpio.match(RUMBO) || [];
  const t = limpio.replace(RUMBO, " ");
  const reglas: [Poblacion, RegExp][] = [
    [POB.cadereyta, /cadereyta/],
    [POB.colon, /\bcolon\b(?!ia)/],
    [POB.tequis, /tequis|\btx\b/],
    [POB.sjr, /san juan/],
    [POB.marques, /marques|zibata|la canada/],
    [POB.bernal, /bernal/],
    [POB.ezequiel, /ezequiel/],
    [POB.qro, /queretaro/],
  ];
  for (const [pob, re] of reglas) if (re.test(t)) return { pob, segura: true };
  // Solo dice el rumbo ("antiguo camino a Bernal"): queda a medio camino entre la carnicería y ese pueblo,
  // y se agrupa con ese pueblo para que la ruta lo junte con las entregas de allá.
  for (const r of rumbos) {
    for (const [pob, re] of reglas) {
      if (pob !== POB.ezequiel && re.test(r)) {
        return { pob: { nombre: pob.nombre, lat: (POB.ezequiel.lat + pob.lat) / 2, lng: (POB.ezequiel.lng + pob.lng) / 2 }, segura: true };
      }
    }
  }
  return { pob: POB.ezequiel, segura: false };
}

const RAD = Math.PI / 180;
function km(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const dLat = (b.lat - a.lat) * RAD;
  const dLng = (b.lng - a.lng) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLng / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

export type ParadaEntrada = { id: string; direccion: string; lat?: number | null; lng?: number | null };
export type ParadaUbicada = ParadaEntrada & { punto: { lat: number; lng: number }; poblacion: string; exacta: boolean };

export function ubicar(p: ParadaEntrada): ParadaUbicada {
  const tienePin = p.lat != null && p.lng != null && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng));
  const det = detectarPoblacion(p.direccion);
  if (tienePin) {
    const punto = { lat: Number(p.lat), lng: Number(p.lng) };
    // Con pin, la población es la más cercana al punto
    const cercana = Object.values(POB).reduce((m, x) => (km(punto, x) < km(punto, m) ? x : m), POB.ezequiel);
    return { ...p, punto, poblacion: cercana.nombre, exacta: true };
  }
  return { ...p, punto: { lat: det.pob.lat, lng: det.pob.lng }, poblacion: det.segura ? det.pob.nombre : `${det.pob.nombre} (probable)`, exacta: false };
}

/** Devuelve los ids en el orden sugerido de entrega */
export function ordenarRuta(paradas: ParadaEntrada[], origen = CARNICERIA): string[] {
  const ps = paradas.map(ubicar);
  if (ps.length <= 1) return ps.map((p) => p.id);
  // 1) Vecino más cercano desde la carnicería
  const pendientes = [...ps];
  const ruta: ParadaUbicada[] = [];
  let actual = origen;
  while (pendientes.length) {
    let mejor = 0;
    for (let i = 1; i < pendientes.length; i++) if (km(actual, pendientes[i].punto) < km(actual, pendientes[mejor].punto)) mejor = i;
    const [p] = pendientes.splice(mejor, 1);
    ruta.push(p);
    actual = p.punto;
  }
  // 2) Mejora 2-opt sobre el recorrido completo (salir y regresar a la carnicería)
  const pts = [origen, ...ruta.map((p) => p.punto), origen];
  const orden = ruta.map((_, i) => i);
  const P = (i: number) => (i === 0 || i === orden.length + 1 ? origen : ruta[orden[i - 1]].punto);
  let mejoro = true;
  let vueltas = 0;
  while (mejoro && vueltas++ < 50) {
    mejoro = false;
    for (let i = 1; i < orden.length; i++) {
      for (let j = i + 1; j <= orden.length; j++) {
        const antes = km(P(i - 1), P(i)) + km(P(j), P(j + 1));
        const despues = km(P(i - 1), P(j)) + km(P(i), P(j + 1));
        if (despues + 0.01 < antes) {
          const tramo = orden.slice(i - 1, j).reverse();
          orden.splice(i - 1, j - i + 1, ...tramo);
          mejoro = true;
        }
      }
    }
  }
  void pts;
  let final = orden.map((i) => ruta[i]);
  // El recorrido se puede hacer en cualquier sentido: se empieza por la parada más cercana
  if (km(origen, final[final.length - 1].punto) + 0.01 < km(origen, final[0].punto)) final = final.reverse();
  return final.map((p) => p.id);
}

/** Liga de Google Maps con las paradas pendientes en orden (sale de donde está el chofer) */
export function ligaRutaGoogle(paradas: ParadaEntrada[]): string | null {
  if (paradas.length === 0) return null;
  const txt = (p: ParadaEntrada) => (p.lat != null && p.lng != null ? `${p.lat},${p.lng}` : (() => { const d = detectarPoblacion(p.direccion); return `${p.direccion.replace(/\n/g, " ")}${d.segura ? "" : ", Ezequiel Montes"}, Querétaro`; })());
  const lista = paradas.slice(0, 10);
  const destino = lista[lista.length - 1];
  const intermedias = lista.slice(0, -1).map(txt).join("|");
  return `https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=${encodeURIComponent(txt(destino))}${intermedias ? `&waypoints=${encodeURIComponent(intermedias)}` : ""}`;
}
