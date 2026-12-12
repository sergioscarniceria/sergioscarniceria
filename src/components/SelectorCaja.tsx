"use client";

/**
 * Botón "Caja 1 / Caja 2" para las pantallas que cobran.
 * Cada acceso directo del iPad guarda su caja por separado, así que la caja se
 * elige en la misma pantalla donde se cobra. Sin elegir = Caja 1.
 * Cambiarla pide la clave de administrador (igual que en la pantalla de Caja).
 */
import { useEffect, useState } from "react";
import { getCaja, setCajaEquipo, otraCaja, esClaveAdmin, type NumCaja } from "@/lib/caja";

export default function SelectorCaja({ etiqueta = "Caja" }: { etiqueta?: string }) {
  const [caja, setCaja] = useState<NumCaja | null>(null);
  const [abierto, setAbierto] = useState(false);
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");
  const [validando, setValidando] = useState(false);

  useEffect(() => { setCaja(getCaja()); }, []);
  if (!caja) return null;
  const otra = otraCaja(caja);

  async function cambiar() {
    if (validando) return;
    setError("");
    setValidando(true);
    const ok = await esClaveAdmin(pin);
    setValidando(false);
    if (!ok) { setError("Clave de administrador incorrecta"); return; }
    setCajaEquipo(otra);
    window.location.reload();
  }

  return (
    <>
      <button
        type="button"
        onClick={() => { setPin(""); setError(""); setAbierto(true); }}
        title="Cambiar de caja"
        style={{ fontSize: 14, fontWeight: 800, padding: "6px 12px", borderRadius: 999, border: "none", cursor: "pointer", background: caja === 2 ? "#1f5c3b" : "rgba(92,27,17,0.10)", color: caja === 2 ? "#fff" : "#3b1c16", verticalAlign: "middle", fontFamily: "inherit" }}
      >
        {etiqueta} {caja} ▾
      </button>
      {abierto && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 2000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }} onClick={() => setAbierto(false)}>
          <div onClick={(e) => e.stopPropagation()} style={{ background: "white", borderRadius: 20, padding: 22, width: "100%", maxWidth: 420, display: "grid", gap: 12, textAlign: "left" }}>
            <div style={{ margin: 0, color: "#3b1c16", fontSize: 20, fontWeight: 800 }}>Esta pantalla cobra en la Caja {caja}</div>
            <div style={{ color: "#7a5a52", fontSize: 14, fontWeight: 400 }}>
              Si la cambias a Caja {otra}, lo que se cobre desde aquí entra al corte de la Caja {otra}. El cambio se queda guardado en esta pantalla.
            </div>
            <div>
              <div style={{ fontSize: 13, fontWeight: 700, color: "#7a5a52", marginBottom: 6 }}>Clave de administrador</div>
              <input
                type="password" inputMode="numeric" value={pin} autoFocus placeholder="••••"
                onChange={(e) => setPin(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && cambiar()}
                style={{ width: "100%", boxSizing: "border-box", padding: "12px 14px", borderRadius: 12, border: "1px solid rgba(92,27,17,0.2)", fontSize: 18 }}
              />
            </div>
            {error && <div style={{ color: "#b3261e", fontWeight: 700, fontSize: 14 }}>{error}</div>}
            <div style={{ display: "flex", gap: 10 }}>
              <button type="button" onClick={() => setAbierto(false)} style={{ flex: 1, padding: "12px 14px", borderRadius: 12, border: "1px solid rgba(92,27,17,0.2)", background: "white", color: "#3b1c16", fontWeight: 700, fontSize: 15, cursor: "pointer" }}>Cancelar</button>
              <button type="button" onClick={cambiar} disabled={validando} style={{ flex: 1, padding: "12px 14px", borderRadius: 12, border: "none", background: "#7b2218", color: "white", fontWeight: 800, fontSize: 15, cursor: "pointer", opacity: validando ? 0.6 : 1 }}>
                {validando ? "Revisando…" : `Cambiar a Caja ${otra}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
