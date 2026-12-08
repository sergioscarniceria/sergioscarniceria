/**
 * Caja 1 / Caja 2.
 * Cada computadora que cobra queda marcada como una caja (se guarda en el propio
 * equipo). Todo lo que registre —cobros, abonos, gastos, apertura, corte— lleva
 * ese número, y así cada cajón tiene su propio corte. Sin configurar = Caja 1.
 */
export type NumCaja = 1 | 2;
const LLAVE = "caja_num";

export function getCaja(): NumCaja {
  try {
    return window.localStorage.getItem(LLAVE) === "2" ? 2 : 1;
  } catch {
    return 1;
  }
}

export function setCajaEquipo(n: NumCaja) {
  try {
    window.localStorage.setItem(LLAVE, String(n));
  } catch {
    /* sin almacenamiento: se queda como Caja 1 */
  }
}

export function otraCaja(n: NumCaja): NumCaja {
  return n === 1 ? 2 : 1;
}

/** Valida la clave de administrador (la misma de siempre). */
export async function esClaveAdmin(pin: string): Promise<boolean> {
  const limpio = String(pin || "").trim();
  if (!/^\d{4}$/.test(limpio)) return false;
  try {
    const res = await fetch("/api/auth/verify-pin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin: limpio }),
    });
    if (!res.ok) return false;
    const data = await res.json();
    return data.role === "admin";
  } catch {
    return false;
  }
}
