import { createClient } from "@supabase/supabase-js";
import { jsPDF } from "jspdf";
import { itemSubtotal } from "@/lib/itemSubtotal";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Item = { product: string; kilos: number | null; prepared_kilos: number | null; price: number | null; sale_type: string | null; quantity: number | null; is_fixed_price_piece: boolean | null };

const pesos = (n: number) => `$${Math.ceil(n).toLocaleString("es-MX")}`;
const fechaLarga = (d: Date) => d.toLocaleDateString("es-MX", { timeZone: "America/Mexico_City", day: "numeric", month: "long", year: "numeric" });

/**
 * Ticket a crédito con pagaré, en PDF. Se abre con la liga que se manda por WhatsApp
 * para que el cliente lo firme y lo regrese. El id es imposible de adivinar.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return new Response("No encontrado", { status: 404 });

  const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { autoRefreshToken: false, persistSession: false } });
  const { data: o } = await sb
    .from("orders")
    .select("id, customer_name, created_at, status, payment_status, discount_amount, order_items(product, kilos, prepared_kilos, price, sale_type, quantity, is_fixed_price_piece)")
    .eq("id", id)
    .maybeSingle();
  if (!o || !["credito", "credito_autorizado"].includes(String(o.payment_status || ""))) return new Response("No encontrado", { status: 404 });

  const { data: nota } = await sb.from("cxc_notes").select("due_date, total_amount").eq("source_id", id).order("created_at", { ascending: false }).limit(1).maybeSingle();

  const items = ((o.order_items as Item[]) || []).filter((i) => i.product);
  const subtotal = items.reduce((a, i) => a + itemSubtotal(i), 0);
  const descuento = Number(o.discount_amount || 0);
  const total = nota?.total_amount != null ? Number(nota.total_amount) : Math.max(0, subtotal - descuento);
  const folio = `TK-${String(o.id).slice(0, 6)}`;
  const fecha = fechaLarga(new Date(o.created_at));
  const vence = nota?.due_date ? fechaLarga(new Date(`${nota.due_date}T12:00:00-06:00`)) : null;
  const cliente = String(o.customer_name || "").trim();

  const doc = new jsPDF({ unit: "mm", format: "letter", compress: true });
  const W = doc.internal.pageSize.getWidth();
  const M = 20;
  let y = 22;
  const linea = () => { doc.setDrawColor(150); doc.line(M, y, W - M, y); y += 6; };
  const fila = (izq: string, der: string, negrita = false, tam = 11) => {
    doc.setFont("helvetica", negrita ? "bold" : "normal"); doc.setFontSize(tam);
    doc.text(izq, M, y); doc.text(der, W - M, y, { align: "right" }); y += tam * 0.55;
  };
  const salto = (alto: number) => { if (y + alto > 262) { doc.addPage(); y = 22; } };

  // Logo de la carnicería (si por algo no carga, el PDF sale igual con el nombre)
  try {
    const r = await fetch(new URL("/logo.png", req.url), { cache: "force-cache" });
    if (r.ok) {
      const dataUrl = `data:image/png;base64,${Buffer.from(await r.arrayBuffer()).toString("base64")}`;
      const prop = doc.getImageProperties(dataUrl);
      const ancho = 40;
      const alto = (ancho * prop.height) / prop.width;
      // Comprimido: sin esto el PDF pesa más de 7 MB y no conviene mandarlo por WhatsApp
      doc.addImage(dataUrl, "PNG", (W - ancho) / 2, 10, ancho, alto, undefined, "FAST");
      y = 10 + alto + 7;
    }
  } catch {
    /* sin logo */
  }

  doc.setFont("helvetica", "bold"); doc.setFontSize(18);
  doc.text("SERGIO'S CARNICERÍA", W / 2, y, { align: "center" }); y += 6;
  doc.setFont("helvetica", "normal"); doc.setFontSize(9);
  doc.text("H. Colegio Militar No. 122, Ezequiel Montes, Qro. · Tel. 441 118 5767 · sergioscarniceria.com", W / 2, y, { align: "center" }); y += 8;
  doc.setFont("helvetica", "bold"); doc.setFontSize(13);
  doc.text("TICKET A CRÉDITO", W / 2, y, { align: "center" }); y += 7;
  linea();
  fila(`Folio: ${folio}`, fecha);
  fila(`Cliente: ${cliente}`, vence ? `Vence: ${vence}` : "");
  y += 1; linea();

  for (const i of items) {
    salto(12);
    const fijo = Boolean(i.is_fixed_price_piece);
    const kg = Number(i.prepared_kilos || 0) > 0 ? Number(i.prepared_kilos) : Number(i.kilos || 0);
    fila(String(i.product), pesos(itemSubtotal(i)), true, 10.5);
    doc.setFont("helvetica", "normal"); doc.setFontSize(9); doc.setTextColor(90);
    doc.text(fijo ? `${Number(i.quantity || 0)} pza x $${Number(i.price || 0).toFixed(2)}` : `${kg} kg x $${Number(i.price || 0).toFixed(2)}`, M, y);
    doc.setTextColor(0); y += 6;
  }
  linea();
  if (descuento > 0) { fila("Subtotal", pesos(subtotal)); fila("Descuento", `-${pesos(descuento)}`); }
  fila("TOTAL A CRÉDITO", pesos(total), true, 14);
  y += 6;

  salto(95);
  doc.setDrawColor(0); doc.setLineWidth(0.5); doc.rect(M, y, W - 2 * M, 88); doc.setLineWidth(0.2);
  y += 9;
  doc.setFont("helvetica", "bold"); doc.setFontSize(15);
  doc.text("P A G A R É", W / 2, y, { align: "center" }); y += 9;
  doc.setFont("helvetica", "normal"); doc.setFontSize(11);
  const texto = `Debo y pagaré incondicionalmente a la orden de SERGIO VEGA MARIN la cantidad de ${pesos(total)} MXN, por concepto de compra de productos cárnicos a crédito (folio ${folio}).`;
  const renglones = doc.splitTextToSize(texto, W - 2 * M - 12) as string[];
  doc.text(renglones, M + 6, y); y += renglones.length * 5.5 + 3;
  doc.text(`Fecha: ${fecha}`, M + 6, y); y += 6;
  if (vence) { doc.setFont("helvetica", "bold"); doc.text(`Fecha de pago: ${vence}`, M + 6, y); doc.setFont("helvetica", "normal"); y += 6; }
  y += 18;
  doc.line(W / 2 - 45, y, W / 2 + 45, y); y += 5;
  doc.setFont("helvetica", "bold"); doc.text("Firma del deudor", W / 2, y, { align: "center" }); y += 5.5;
  doc.setFont("helvetica", "normal"); doc.text(`Nombre: ${cliente || "______________________"}`, W / 2, y, { align: "center" });

  doc.setFontSize(9); doc.setTextColor(90);
  doc.text("Firma este documento y envíalo de regreso por WhatsApp al mismo número que te lo mandó.", W / 2, 270, { align: "center" });

  const pdf = doc.output("arraybuffer");
  return new Response(pdf, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="Ticket-credito-${folio}.pdf"`,
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}
