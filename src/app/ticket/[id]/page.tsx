import { createClient } from "@supabase/supabase-js";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { itemSubtotal } from "@/lib/itemSubtotal";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Tu ticket | Sergio's Carnicería", robots: { index: false, follow: false } };

type Item = { product: string; kilos: number | null; prepared_kilos: number | null; price: number | null; sale_type: string | null; quantity: number | null; is_fixed_price_piece: boolean | null };

const C = { bg: "#f7f1e8", card: "#ffffff", line: "rgba(92,27,17,0.12)", text: "#3b1c16", muted: "#7a5a52", primary: "#7b2218", green: "#1f7a4d" };
const pesos = (n: number) => `$${Math.ceil(n).toLocaleString("es-MX")}`;

/** Ticket público: se abre con la liga que se manda por WhatsApp. El id es imposible de adivinar. */
export default async function TicketPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();

  const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { autoRefreshToken: false, persistSession: false } });
  const { data: o } = await sb
    .from("orders")
    .select("id, customer_name, created_at, paid_at, status, payment_status, payment_method, discount_amount, order_items(product, kilos, prepared_kilos, price, sale_type, quantity, is_fixed_price_piece)")
    .eq("id", id)
    .maybeSingle();
  if (!o) notFound();

  const items = ((o.order_items as Item[]) || []).filter((i) => i.product);
  const subtotal = items.reduce((a, i) => a + itemSubtotal(i), 0);
  const descuento = Number(o.discount_amount || 0);
  const total = Math.max(0, subtotal - descuento);
  const cancelado = o.status === "cancelado" || o.payment_status === "cancelado";
  const estado = cancelado ? "Cancelado" : o.payment_status === "pagado" ? "Pagado" : o.payment_status === "credito" || o.payment_status === "credito_autorizado" ? "A crédito" : "Pendiente de pago";
  const fecha = new Date(o.paid_at || o.created_at).toLocaleString("es-MX", { timeZone: "America/Mexico_City", day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit" });
  const folio = `TK-${String(o.id).slice(0, 6)}`;

  return (
    <main style={{ minHeight: "100vh", background: C.bg, padding: 16, fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, sans-serif", color: C.text }}>
      <div style={{ maxWidth: 460, margin: "0 auto", display: "flex", flexDirection: "column", gap: 14 }}>
        <div style={{ textAlign: "center" }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.png" alt="Sergio's Carnicería" style={{ width: 110, height: "auto" }} />
        </div>
        <div style={{ background: C.card, borderRadius: 18, border: `1px solid ${C.line}`, padding: 18, display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 10 }}>
            <div style={{ fontSize: 20, fontWeight: 800 }}>Ticket {folio}</div>
            <div style={{ fontSize: 13, fontWeight: 800, color: cancelado ? "#b3261e" : estado === "Pagado" ? C.green : C.primary }}>{estado}</div>
          </div>
          <div style={{ fontSize: 14, color: C.muted }}>
            {o.customer_name && String(o.customer_name).toUpperCase() !== "MOSTRADOR" ? <div>{o.customer_name}</div> : null}
            <div>{fecha}</div>
          </div>
          <div style={{ borderTop: `1px solid ${C.line}` }} />
          {items.map((i, k) => {
            const fijo = Boolean(i.is_fixed_price_piece);
            const kg = Number(i.prepared_kilos || 0) > 0 ? Number(i.prepared_kilos) : Number(i.kilos || 0);
            const sub = itemSubtotal(i);
            return (
              <div key={k} style={{ display: "flex", justifyContent: "space-between", gap: 12, fontSize: 15 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 700 }}>{i.product}</div>
                  <div style={{ fontSize: 13, color: C.muted }}>
                    {fijo ? `${Number(i.quantity || 0)} pza × $${Number(i.price || 0).toFixed(2)}` : `${kg} kg × $${Number(i.price || 0).toFixed(2)}`}
                  </div>
                </div>
                <div style={{ fontWeight: 700, whiteSpace: "nowrap" }}>{Number(i.price || 0) === 0 ? "Regalo" : pesos(sub)}</div>
              </div>
            );
          })}
          <div style={{ borderTop: `1px solid ${C.line}` }} />
          {descuento > 0 && (
            <>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 14, color: C.muted }}><span>Subtotal</span><span>{pesos(subtotal)}</span></div>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 14, color: C.muted }}><span>Descuento</span><span>−{pesos(descuento)}</span></div>
            </>
          )}
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 22, fontWeight: 900 }}><span>Total</span><span>{pesos(total)}</span></div>
          {o.payment_method && !cancelado ? <div style={{ fontSize: 13, color: C.muted }}>Forma de pago: {String(o.payment_method).replace(/_/g, " ")}</div> : null}
        </div>
        <a href="/pedir" style={{ display: "block", textAlign: "center", background: C.primary, color: "#fff", fontWeight: 800, padding: "14px 18px", borderRadius: 26, textDecoration: "none" }}>Hacer mi próximo pedido en línea</a>
        <div style={{ textAlign: "center", fontSize: 13, color: C.muted, lineHeight: 1.6 }}>
          Sergio&apos;s Carnicería · Heroico Colegio Militar 122, Ezequiel Montes<br />
          <a href="tel:+524411185767" style={{ color: C.primary, fontWeight: 700 }}>441 118 5767</a>
        </div>
      </div>
    </main>
  );
}
