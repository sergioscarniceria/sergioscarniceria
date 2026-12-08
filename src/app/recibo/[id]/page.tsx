import { createClient } from "@supabase/supabase-js";
import { notFound } from "next/navigation";
import type { Metadata } from "next";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Tu recibo de abono | Sergio's Carnicería", robots: { index: false, follow: false } };

const C = { bg: "#f7f1e8", card: "#ffffff", line: "rgba(92,27,17,0.12)", text: "#3b1c16", muted: "#7a5a52", primary: "#7b2218", green: "#1f7a4d" };
const pesos = (n: number) => `$${Math.ceil(n).toLocaleString("es-MX")}`;

/** Recibo público de un abono a crédito: se abre con la liga que se manda por WhatsApp. */
export default async function ReciboPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();

  const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { autoRefreshToken: false, persistSession: false } });
  const { data: p } = await sb.from("cxc_payments").select("id, customer_id, customer_name, payment_date, amount, payment_method, applied_notes").eq("id", id).maybeSingle();
  if (!p) notFound();

  const { data: notas } = await sb.from("cxc_notes").select("balance_due").eq("customer_id", p.customer_id).gt("balance_due", 0).limit(1000);
  const saldoHoy = ((notas as { balance_due: number }[]) || []).reduce((a, n) => a + Number(n.balance_due || 0), 0);
  const aplicado = (Array.isArray(p.applied_notes) ? p.applied_notes : []) as { applied?: number; newBalance?: number; noteNumber?: string }[];
  const fecha = new Date(`${p.payment_date}T12:00:00`).toLocaleDateString("es-MX", { day: "numeric", month: "long", year: "numeric" });

  return (
    <main style={{ minHeight: "100vh", background: C.bg, padding: 16, fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, sans-serif", color: C.text }}>
      <div style={{ maxWidth: 460, margin: "0 auto", display: "flex", flexDirection: "column", gap: 14 }}>
        <div style={{ textAlign: "center" }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.png" alt="Sergio's Carnicería" style={{ width: 110, height: "auto" }} />
        </div>
        <div style={{ background: C.card, borderRadius: 18, border: `1px solid ${C.line}`, padding: 18, display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ fontSize: 20, fontWeight: 800 }}>Recibo de abono</div>
          <div style={{ fontSize: 14, color: C.muted }}>
            <div>{p.customer_name}</div>
            <div>{fecha}</div>
          </div>
          <div style={{ background: "#e8f3ec", borderRadius: 14, padding: 14, textAlign: "center" }}>
            <div style={{ fontSize: 13, color: "#1f5c3b", fontWeight: 700 }}>Abonaste</div>
            <div style={{ fontSize: 34, fontWeight: 900, color: "#1f5c3b", lineHeight: 1.1 }}>{pesos(Number(p.amount || 0))}</div>
            {p.payment_method ? <div style={{ fontSize: 13, color: "#1f5c3b" }}>{String(p.payment_method).replace(/_/g, " ")}</div> : null}
          </div>
          {aplicado.length > 0 && (
            <>
              <div style={{ fontSize: 14, fontWeight: 800 }}>Se aplicó a</div>
              {aplicado.map((a, k) => (
                <div key={k} style={{ display: "flex", justifyContent: "space-between", gap: 12, fontSize: 14, borderTop: `1px solid ${C.line}`, paddingTop: 8 }}>
                  <div>
                    <div style={{ fontWeight: 700 }}>Nota {String(a.noteNumber || "").slice(0, 9)}</div>
                    <div style={{ fontSize: 13, color: C.muted }}>Queda en {pesos(Number(a.newBalance || 0))}</div>
                  </div>
                  <div style={{ fontWeight: 700, whiteSpace: "nowrap" }}>{pesos(Number(a.applied || 0))}</div>
                </div>
              ))}
            </>
          )}
          <div style={{ borderTop: `1px solid ${C.line}` }} />
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 18, fontWeight: 900 }}><span>Tu saldo pendiente hoy</span><span>{pesos(saldoHoy)}</span></div>
        </div>
        <div style={{ textAlign: "center", fontSize: 13, color: C.muted, lineHeight: 1.6 }}>
          Sergio&apos;s Carnicería · Heroico Colegio Militar 122, Ezequiel Montes<br />
          <a href="tel:+524411185767" style={{ color: C.primary, fontWeight: 700 }}>441 118 5767</a>
        </div>
      </div>
    </main>
  );
}
