"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { enviarPorWhatsApp, textoAbono } from "@/lib/whatsappEnvio";
import { getCaja } from "@/lib/caja";

function quienCobra(): string | null {
  // Con la clave de administrador no hay nombre de empleado: se guarda el rol ("admin")
  try { return window.sessionStorage.getItem("pin_name") || window.sessionStorage.getItem("pin_role") || null; } catch { return null; }
}
import { getSupabaseClient } from "@/lib/supabase";
import { logAudit } from "@/lib/audit-log";

type Customer = {
  id: string;
  name: string;
  phone?: string | null;
  email?: string | null;
  credit_enabled?: boolean | null;
  credit_days?: number | null;
};

type CxcNote = {
  id: string;
  customer_id: string;
  customer_name: string;
  note_number?: string | null;
  note_date: string;
  due_date?: string | null;
  total_amount: number;
  balance_due: number;
  status: string;
  notes?: string | null;
};

type PaymentMethod = "efectivo" | "tarjeta" | "transferencia";

const COLORS = {
  bg: "#f7f1e8",
  bgSoft: "#fbf8f3",
  card: "rgba(255,255,255,0.82)",
  cardStrong: "rgba(255,255,255,0.92)",
  border: "rgba(92, 27, 17, 0.10)",
  text: "#3b1c16",
  muted: "#7a5a52",
  primary: "#7b2218",
  primaryDark: "#5a190f",
  success: "#1f7a4d",
  warning: "#a66a10",
  danger: "#b42318",
  info: "#355c7d",
  shadow: "0 10px 30px rgba(91, 25, 15, 0.08)",
};

function money(n: number) { return Math.ceil(n).toLocaleString("en-US"); }

function todayDateString() {
  const now = new Date();
  const year = now.getFullYear();
  const month = `${now.getMonth() + 1}`.padStart(2, "0");
  const day = `${now.getDate()}`.padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function normalizeDateOnly(value?: string | null) {
  if (!value) return null;
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return match ? `${match[1]}-${match[2]}-${match[3]}` : null;
}

function formatDate(value?: string | null) {
  const normalized = normalizeDateOnly(value);
  if (!normalized) return "Sin fecha";
  const date = new Date(`${normalized}T12:00:00`);
  if (isNaN(date.getTime())) return normalized;
  return date.toLocaleDateString();
}

export default function NuevoPagoCxcPage() {
  const supabase = getSupabaseClient();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [customers, setCustomers] = useState<Customer[]>([]);
  const [customerSearch, setCustomerSearch] = useState("");
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);

  const [openNotes, setOpenNotes] = useState<CxcNote[]>([]);

  const [paymentDate, setPaymentDate] = useState(todayDateString());
  const [amount, setAmount] = useState("");
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>("efectivo");
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");
  // Caja de este equipo: se muestra para que quien cobra vea a qué cajón entra el abono
  const [cajaAqui, setCajaAqui] = useState<number | null>(null);
  useEffect(() => { setCajaAqui(getCaja()); }, []);
  // Último abono guardado, para poder mandar su recibo por WhatsApp
  const [ultimoAbono, setUltimoAbono] = useState<{ id: string; clienteId: string; nombre: string; telefono: string | null; monto: number; saldo: number } | null>(null);

  useEffect(() => {
    loadCustomers();
  }, []);

  async function loadCustomers() {
    setLoading(true);
    try {
      // Traer clientes que tengan notas abiertas (con saldo > 0), no solo los de crédito activo
      const { data: notesWithBalance } = await supabase
        .from("cxc_notes")
        .select("customer_id")
        .eq("status", "abierta")
        .gt("balance_due", 0);

      const customerIdsWithBalance = [...new Set((notesWithBalance || []).map((n: any) => n.customer_id).filter(Boolean))];

      const { data, error } = await supabase
        .from("customers")
        .select("id, name, phone, email, credit_enabled, credit_days")
        .in("id", customerIdsWithBalance.length > 0 ? customerIdsWithBalance : ["__none__"])
        .order("name", { ascending: true });

      if (error) {
        console.log("Error cargando clientes con crédito:", error);
        return;
      }

      setCustomers((data as Customer[]) || []);
    } catch (err) {
      console.log("Error en loadCustomers:", err);
    } finally {
      setLoading(false);
    }
  }

  async function selectCustomer(customer: Customer) {
    setSelectedCustomer(customer);
    try {
      const { data, error } = await supabase
        .from("cxc_notes")
        .select("id, customer_id, customer_name, note_number, note_date, due_date, total_amount, balance_due, status, notes")
        .eq("customer_id", customer.id)
        .gt("balance_due", 0)
        .order("note_date", { ascending: true })
        .order("created_at", { ascending: true });

      if (error) {
        console.log("Error cargando notas abiertas:", error);
        return;
      }

      setOpenNotes((data as CxcNote[]) || []);
    } catch (err) {
      console.log("Error en selectCustomer:", err);
    }
  }

  function clearForm() {
    setSelectedCustomer(null);
    setOpenNotes([]);
    setCustomerSearch("");
    setPaymentDate(todayDateString());
    setAmount("");
    setPaymentMethod("efectivo");
    setReference("");
    setNotes("");
  }

  const filteredCustomers = useMemo(() => {
    const q = customerSearch.toLowerCase().trim();
    if (!q) return customers.slice(0, 20);

    return customers
      .filter((customer) => {
        return (
          (customer.name || "").toLowerCase().includes(q) ||
          (customer.phone || "").toLowerCase().includes(q) ||
          (customer.email || "").toLowerCase().includes(q)
        );
      })
      .slice(0, 20);
  }, [customers, customerSearch]);

  const totalPending = useMemo(() => {
    return openNotes.reduce((acc, note) => acc + Number(note.balance_due || 0), 0);
  }, [openNotes]);

  function printAbonoTicket(info: {
    customerName: string;
    paymentDate: string;
    paymentAmount: number;
    paymentMethod: string;
    appliedDetails: { noteNumber: string; applied: number; newBalance: number }[];
    newTotalBalance: number;
  }, preWin?: Window | null) {
    const methodLabel: Record<string, string> = {
      efectivo: "Efectivo",
      tarjeta: "Tarjeta",
      transferencia: "Transferencia",
    };
    const rows = info.appliedDetails
      .map(
        (d) =>
          `<tr>
            <td style="padding:2px 6px;border-bottom:1px dashed #ccc">${d.noteNumber}</td>
            <td style="padding:2px 6px;border-bottom:1px dashed #ccc;text-align:right">$${d.applied.toFixed(2)}</td>
            <td style="padding:2px 6px;border-bottom:1px dashed #ccc;text-align:right">$${d.newBalance.toFixed(2)}</td>
          </tr>`
      )
      .join("");

    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"/>
      <title>Recibo de Abono</title>
      <style>
        @page { margin: 0; }
        body { font-family: monospace; font-size: 12px; width: 280px; margin: 0 auto; padding: 8px; }
        h2 { text-align: center; margin: 4px 0; font-size: 14px; }
        .center { text-align: center; }
        .line { border-top: 1px dashed #000; margin: 6px 0; }
        table { width: 100%; border-collapse: collapse; }
        th { text-align: left; padding: 2px 6px; font-size: 11px; border-bottom: 1px solid #000; }
        th:nth-child(2), th:nth-child(3) { text-align: right; }
        .total-row { font-weight: bold; font-size: 13px; }
      </style></head><body>
      <h2>SERGIO'S CARNICERÍA</h2>
      <p class="center" style="margin:2px 0">RECIBO DE ABONO</p>
      <div class="line"></div>
      <p><strong>Cliente:</strong> ${info.customerName}</p>
      <p><strong>Fecha:</strong> ${info.paymentDate}</p>
      <p><strong>Método:</strong> ${methodLabel[info.paymentMethod] || info.paymentMethod}</p>
      <p class="total-row"><strong>Abono:</strong> $${info.paymentAmount.toFixed(2)}</p>
      <div class="line"></div>
      <p style="font-size:11px;margin-bottom:2px"><strong>Aplicado a:</strong></p>
      <table>
        <tr><th>Nota</th><th>Abonado</th><th>Resta</th></tr>
        ${rows}
      </table>
      <div class="line"></div>
      <p class="total-row center">SALDO RESTANTE: $${info.newTotalBalance.toFixed(2)}</p>
      <div class="line"></div>
      <p class="center" style="font-size:10px;margin-top:8px">¡Gracias por su pago!</p>
      <script>window.onload=function(){window.print();setTimeout(function(){window.close()},600);}</script>
    </body></html>`;

    // Se usa la ventana que se abrió en el mismo clic de "Guardar". Si se abre
    // hasta aquí (después de guardar), el navegador la bloquea cuando la base
    // tarda unos segundos y el recibo no sale.
    const win =
      preWin && !preWin.closed
        ? preWin
        : window.open("", "_blank", "width=320,height=600");
    if (win) {
      win.document.write(html);
      win.document.close();
      return;
    }

    // El navegador bloqueó la ventana emergente. Antes esto fallaba en
    // silencio: el abono quedaba registrado y el cliente se iba sin recibo.
    alert(
      "El navegador bloqueó la ventana del recibo.\n\n" +
      "El abono SÍ quedó registrado. Para imprimirlo:\n" +
      "1. Permite ventanas emergentes (icono en la barra de direcciones)\n" +
      "2. O reimprímelo desde Caja → Movimientos → Reimprimir"
    );
  }

  async function savePaymentBase() {
  if (!selectedCustomer) {
    alert("Selecciona un cliente");
    return;
  }

  const paymentAmount = Number(amount || 0);

  if (!paymentAmount || paymentAmount <= 0) {
    alert("Captura un monto válido");
    return;
  }

  if (openNotes.length === 0) {
    alert("Ese cliente no tiene notas abiertas");
    return;
  }

  const totalPendingAmount = openNotes.reduce(
    (acc, note) => acc + Number(note.balance_due || 0),
    0
  );

  if (paymentAmount > Math.ceil(totalPendingAmount)) {
    alert("El monto es mayor al saldo pendiente del cliente");
    return;
  }

  // Abrir la ventana del recibo AHORA, dentro del clic, para que el navegador
  // no la bloquee. Se llena al terminar de guardar.
  // La Caja 2 no tiene impresora: ahí el recibo se manda por WhatsApp (franja verde).
  const sinImpresora = getCaja() === 2;
  const receiptWin = sinImpresora ? null : window.open("", "_blank", "width=320,height=600");
  let receiptUsed = false;
  const closeUnusedReceipt = () => {
    if (!receiptUsed && receiptWin && !receiptWin.closed) receiptWin.close();
  };

  setSaving(true);
  try {
    const { data: paymentData, error: paymentError } = await supabase
      .from("cxc_payments")
      .insert([
        {
          customer_id: selectedCustomer.id,
          customer_name: selectedCustomer.name,
          payment_date: paymentDate,
          amount: Number(paymentAmount.toFixed(2)),
          payment_method: paymentMethod,
          reference: reference.trim() || null,
          notes: notes.trim() || null,
        },
      ])
      .select()
      .single();

    if (paymentError || !paymentData) {
      console.log("Error guardando pago:", paymentError);
      return;
    }
    const { error: cashMovementError } = await supabase
    .from("cash_movements")
    .insert([
      {
        type: "cxc_pago",
        source: "cxc",
        amount: Number(paymentAmount.toFixed(2)),
        payment_method: paymentMethod,
        reference_id: paymentData.id,
        // Quién recibió el abono y en qué caja entró el dinero
        cashier_name: quienCobra(),
        caja: getCaja(),
      },
    ]);

    if (cashMovementError) {
      // El pago YA quedó guardado. Antes aquí había un return que se comía
      // la impresión del recibo: el cliente pagaba y se iba sin comprobante.
      console.log("El pago se guardó, pero falló el movimiento de caja:", cashMovementError);
      alert(
        "El pago se guardó, pero no se registró en caja.\n\n" +
        "Avísale a Sergio para que lo revise. El recibo sí se va a imprimir."
      );
    }

    let remaining = paymentAmount;
    const appliedDetails: { noteNumber: string; applied: number; newBalance: number }[] = [];
    let newTotalBalance = 0;

    for (const note of openNotes) {
      if (remaining <= 0) {
        newTotalBalance += Number(note.balance_due || 0);
        continue;
      }

      const currentBalance = Number(note.balance_due || 0);
      if (currentBalance <= 0) continue;

      const amountApplied = Math.min(remaining, currentBalance);
      const newBalance = Number((currentBalance - amountApplied).toFixed(2));

      appliedDetails.push({
        noteNumber: note.note_number || note.id.slice(0, 8),
        applied: amountApplied,
        newBalance,
      });
      newTotalBalance += newBalance;

      const { error: updateError } = await supabase
        .from("cxc_notes")
        .update({
          balance_due: newBalance,
          status: newBalance <= 0 ? "pagada" : "abierta",
        })
        .eq("id", note.id);

      if (updateError) {
        // Igual que arriba: no cortamos el flujo, porque el dinero ya entró
        // y el cliente necesita su comprobante en la mano.
        console.log("El pago se guardó, pero falló la aplicación a las notas:", updateError);
        alert(
          `El pago se guardó, pero no se pudo aplicar a la nota ${note.note_number || note.id.slice(0, 8)}.\n\n` +
          "Avísale a Sergio. El recibo sí se va a imprimir."
        );
        break;
      }

      remaining = Number((remaining - amountApplied).toFixed(2));
    }

    // Guardar desglose de notas afectadas en el pago
    if (appliedDetails.length > 0) {
      await supabase
        .from("cxc_payments")
        .update({ applied_notes: appliedDetails })
        .eq("id", paymentData.id);
    }

    logAudit({
      action: "cxc_pago",
      amount: paymentAmount,
      entity_type: "cxc_payment",
      entity_id: paymentData.id,
      details: {
        descripcion: `Abono de ${selectedCustomer.name} por ${paymentMethod}. Saldo queda en $${newTotalBalance.toFixed(2)}`,
      },
    });

    // ─── Imprimir ticket de abono ───
    receiptUsed = true;
    if (!sinImpresora) printAbonoTicket({
      customerName: selectedCustomer.name,
      paymentDate,
      paymentAmount,
      paymentMethod,
      appliedDetails,
      newTotalBalance,
    }, receiptWin);

    setUltimoAbono({ id: paymentData.id, clienteId: selectedCustomer.id, nombre: selectedCustomer.name, telefono: selectedCustomer.phone || null, monto: paymentAmount, saldo: newTotalBalance });
    alert("Pago registrado y aplicado correctamente");

    clearForm();
    await loadCustomers();
  } catch (err) {
    console.log("Error en savePaymentBase:", err);
  } finally {
    closeUnusedReceipt();
    setSaving(false);
  }
}

  if (loading) {
    return (
      <div style={loadingPageStyle}>
        <div style={loadingCardStyle}>Cargando nuevo pago...</div>
      </div>
    );
  }

  return (
    <div style={pageStyle}>
      <div style={glowTopLeft} />
      <div style={glowTopRight} />

      {ultimoAbono && (
        <div style={{ position: "relative", zIndex: 5, maxWidth: 720, margin: "12px auto", padding: "14px 16px", borderRadius: 16, background: "rgba(31,122,77,0.12)", border: "1px solid rgba(31,122,77,0.3)", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
          <div style={{ fontWeight: 700, color: "#1f5c3b" }}>Abono de {ultimoAbono.nombre} guardado: ${Math.ceil(ultimoAbono.monto).toLocaleString("es-MX")}</div>
          <div style={{ display: "flex", gap: 8 }}>
            <button
              onClick={() => enviarPorWhatsApp(ultimoAbono.telefono, textoAbono({ nombre: ultimoAbono.nombre, monto: ultimoAbono.monto, saldo: ultimoAbono.saldo, id: ultimoAbono.id }), async (tel) => {
                // El celular se pidió porque el cliente no tenía: se le deja guardado (nunca se pisa uno existente).
                const { data } = await supabase.from("customers").select("phone").eq("id", ultimoAbono.clienteId).maybeSingle();
                if (data && !String(data.phone || "").replace(/\D/g, "")) await supabase.from("customers").update({ phone: tel }).eq("id", ultimoAbono.clienteId);
              })}
              style={{ padding: "12px 16px", borderRadius: 12, border: "none", background: "#1f7a4d", color: "white", fontWeight: 800, cursor: "pointer" }}
            >
              📲 Mandar recibo por WhatsApp
            </button>
            <button onClick={() => setUltimoAbono(null)} style={{ padding: "12px 14px", borderRadius: 12, border: "1px solid rgba(31,122,77,0.3)", background: "white", color: "#1f5c3b", fontWeight: 700, cursor: "pointer" }}>Cerrar</button>
          </div>
        </div>
      )}


      <div style={shellStyle}>
        <div style={topBarStyle}>
          <div>
            <h1 style={{ margin: 0, color: COLORS.text }}>
              Registrar pago CxC{" "}
              {cajaAqui && (
                <span style={{ fontSize: 14, fontWeight: 800, padding: "4px 10px", borderRadius: 999, background: cajaAqui === 2 ? "#1f5c3b" : "rgba(92,27,17,0.10)", color: cajaAqui === 2 ? "#fff" : COLORS.text, verticalAlign: "middle" }}>
                  Esta es la Caja {cajaAqui}
                </span>
              )}
            </h1>
            <p style={{ margin: "6px 0 0 0", color: COLORS.muted }}>
              Aplica un abono a un cliente con crédito
            </p>
          </div>

          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <Link href="/cxc/nueva" style={secondaryButtonStyle}>
              Nueva nota
            </Link>
            <Link href="/cxc/pagos" style={secondaryButtonStyle}>
              Volver a pagos
            </Link>
            <Link href="/cxc" style={secondaryButtonStyle}>
              Volver a CxC
            </Link>
          </div>
        </div>

        <div style={mainGridStyle}>
          <div style={leftColumnStyle}>
            <div style={panelStyle}>
              <div style={panelHeaderStyle}>
                <div>
                  <h2 style={panelTitleStyle}>1. Cliente</h2>
                  <p style={panelSubtitleStyle}>Busca un cliente con saldo pendiente</p>
                </div>
              </div>

              <input
                placeholder="Buscar cliente por nombre, teléfono o correo"
                value={customerSearch}
                onChange={(e) => setCustomerSearch(e.target.value)}
                style={inputStyle}
              />

              <div style={customersListStyle}>
                {filteredCustomers.length === 0 ? (
                  <div style={emptyBoxStyle}>No encontramos clientes</div>
                ) : (
                  filteredCustomers.map((customer) => (
                    <button
                      key={customer.id}
                      onClick={() => selectCustomer(customer)}
                      style={customerRowStyle}
                    >
                      <div style={{ minWidth: 0, textAlign: "left" }}>
                        <div style={customerNameStyle}>{customer.name}</div>
                        <div style={metaTextStyle}>
                          {customer.phone || "Sin teléfono"}
                        </div>
                      </div>

                      <div style={badgeStyle}>Seleccionar</div>
                    </button>
                  ))
                )}
              </div>
            </div>

            <div style={panelStyle}>
              <div style={panelHeaderStyle}>
                <div>
                  <h2 style={panelTitleStyle}>2. Datos del pago</h2>
                  <p style={panelSubtitleStyle}>Captura el abono del cliente</p>
                </div>
              </div>

              <div style={formGridStyle}>
                <div>
                  <div style={fieldLabelStyle}>Fecha de pago</div>
                  <input
                    type="date"
                    value={paymentDate}
                    onChange={(e) => setPaymentDate(e.target.value)}
                    style={inputStyle}
                  />
                </div>

                <div>
                  <div style={fieldLabelStyle}>Monto</div>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    style={inputStyle}
                    placeholder="0.00"
                  />
                </div>

                <div>
                  <div style={fieldLabelStyle}>Método de pago</div>
                  <select
                    value={paymentMethod}
                    onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}
                    style={inputStyle}
                  >
                    <option value="efectivo">Efectivo</option>
                    <option value="tarjeta">Tarjeta</option>
                    <option value="transferencia">Transferencia</option>
                  </select>
                </div>

                <div>
                  <div style={fieldLabelStyle}>Referencia</div>
                  <input
                    value={reference}
                    onChange={(e) => setReference(e.target.value)}
                    style={inputStyle}
                    placeholder="Folio, transferencia, terminal..."
                  />
                </div>
              </div>

              <div style={fieldLabelStyle}>Notas</div>
              <textarea
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                style={textareaStyle}
                placeholder="Observaciones del pago"
              />

              <div style={buttonRowStyle}>
                <button
                  onClick={clearForm}
                  type="button"
                  style={secondaryGhostButtonStyle}
                >
                  Limpiar
                </button>

                <button
                  onClick={savePaymentBase}
                  disabled={saving}
                  type="button"
                  style={primaryButtonStyle}
                >
                  {saving ? "Guardando..." : "Continuar"}
                </button>
              </div>
            </div>
          </div>

          <div style={rightColumnStyle}>
            <div style={panelStyle}>
              <div style={panelHeaderStyle}>
                <div>
                  <h2 style={panelTitleStyle}>Resumen</h2>
                  <p style={panelSubtitleStyle}>Estado actual del cliente</p>
                </div>
              </div>

              {!selectedCustomer ? (
                <div style={emptyBoxStyle}>Primero selecciona un cliente</div>
              ) : (
                <>
                  <div style={selectedCustomerBoxStyle}>
                    <div style={customerNameBigStyle}>{selectedCustomer.name}</div>
                    <div style={metaTextStyle}>
                      Crédito a {selectedCustomer.credit_days || 0} días
                    </div>
                  </div>

                  <div style={summaryStackStyle}>
                    <div style={summaryRowStyle}>
                      <span>Notas abiertas</span>
                      <b>{openNotes.length}</b>
                    </div>

                    <div style={summaryRowStyle}>
                      <span>Saldo pendiente</span>
                      <b>${money(totalPending)}</b>
                    </div>

                    <div style={summaryRowStyle}>
                      <span>Monto capturado</span>
                      <b>${money(Number(amount || 0))}</b>
                    </div>
                  </div>
                </>
              )}
            </div>

            <div style={panelStyle}>
              <div style={panelHeaderStyle}>
                <div>
                  <h2 style={panelTitleStyle}>Notas abiertas</h2>
                  <p style={panelSubtitleStyle}>Estas son las que vamos a afectar</p>
                </div>
              </div>

              {selectedCustomer && openNotes.length === 0 ? (
                <div style={emptyBoxStyle}>Ese cliente no tiene notas abiertas</div>
              ) : !selectedCustomer ? (
                <div style={emptyBoxStyle}>Selecciona un cliente para ver sus notas</div>
              ) : (
                <div style={notesListStyle}>
                  {openNotes.map((note) => (
                    <div key={note.id} style={noteCardStyle}>
                      <div style={noteHeaderStyle}>
                        <div style={{ minWidth: 0 }}>
                          <div style={noteTitleStyle}>
                            {note.note_number || "Sin folio"}
                          </div>
                          <div style={metaTextStyle}>
                            Fecha: <b>{formatDate(note.note_date)}</b>
                          </div>
                          <div style={metaTextStyle}>
                            Vence: <b>{formatDate(note.due_date || note.note_date)}</b>
                          </div>
                        </div>

                        <div style={amountBadgeStyle}>
                          ${money(note.balance_due)}
                        </div>
                      </div>

                      {note.notes ? (
                        <div style={noteNotesStyle}>
                          <b>Notas:</b> {note.notes}
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

const loadingPageStyle: React.CSSProperties = {
  minHeight: "100vh",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  background: `linear-gradient(180deg, ${COLORS.bgSoft} 0%, ${COLORS.bg} 100%)`,
  fontFamily: "Arial, sans-serif",
};

const loadingCardStyle: React.CSSProperties = {
  padding: "18px 22px",
  borderRadius: 18,
  background: COLORS.cardStrong,
  border: `1px solid ${COLORS.border}`,
  boxShadow: COLORS.shadow,
  color: COLORS.text,
};

const pageStyle: React.CSSProperties = {
  minHeight: "100vh",
  background: `linear-gradient(180deg, ${COLORS.bgSoft} 0%, ${COLORS.bg} 100%)`,
  padding: 16,
  position: "relative",
  overflow: "hidden",
  fontFamily: "Arial, sans-serif",
};

const glowTopLeft: React.CSSProperties = {
  position: "absolute",
  top: -120,
  left: -100,
  width: 300,
  height: 300,
  borderRadius: "50%",
  background: "rgba(123, 34, 24, 0.08)",
  filter: "blur(45px)",
};

const glowTopRight: React.CSSProperties = {
  position: "absolute",
  top: -80,
  right: -60,
  width: 280,
  height: 280,
  borderRadius: "50%",
  background: "rgba(217, 201, 163, 0.35)",
  filter: "blur(45px)",
};

const shellStyle: React.CSSProperties = {
  maxWidth: 1450,
  margin: "0 auto",
  position: "relative",
  zIndex: 2,
};

const topBarStyle: React.CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  gap: 16,
  flexWrap: "wrap",
  marginBottom: 20,
};

const mainGridStyle: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "minmax(0, 1.08fr) minmax(360px, 0.92fr)",
  gap: 20,
  alignItems: "start",
};

const leftColumnStyle: React.CSSProperties = {
  display: "grid",
  gap: 20,
};

const rightColumnStyle: React.CSSProperties = {
  display: "grid",
  gap: 20,
};

const panelStyle: React.CSSProperties = {
  background: COLORS.card,
  backdropFilter: "blur(10px)",
  border: `1px solid ${COLORS.border}`,
  borderRadius: 24,
  padding: 18,
  boxShadow: COLORS.shadow,
};

const panelHeaderStyle: React.CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  gap: 12,
  marginBottom: 14,
};

const panelTitleStyle: React.CSSProperties = {
  margin: 0,
  color: COLORS.text,
};

const panelSubtitleStyle: React.CSSProperties = {
  margin: "6px 0 0 0",
  color: COLORS.muted,
  fontSize: 14,
};

const formGridStyle: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
  gap: 14,
};

const fieldLabelStyle: React.CSSProperties = {
  color: COLORS.muted,
  fontSize: 14,
  marginBottom: 8,
  fontWeight: 700,
};

const inputStyle: React.CSSProperties = {
  width: "100%",
  padding: 14,
  borderRadius: 16,
  border: `1px solid ${COLORS.border}`,
  boxSizing: "border-box",
  outline: "none",
  background: "rgba(255,255,255,0.82)",
  color: COLORS.text,
  fontSize: 15,
};

const textareaStyle: React.CSSProperties = {
  width: "100%",
  minHeight: 110,
  padding: 14,
  borderRadius: 16,
  border: `1px solid ${COLORS.border}`,
  boxSizing: "border-box",
  outline: "none",
  background: "rgba(255,255,255,0.82)",
  color: COLORS.text,
  fontSize: 15,
  resize: "vertical",
};

const customersListStyle: React.CSSProperties = {
  display: "grid",
  gap: 10,
  marginTop: 14,
  maxHeight: 380,
  overflowY: "auto",
};

const customerRowStyle: React.CSSProperties = {
  width: "100%",
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  gap: 12,
  padding: 14,
  borderRadius: 16,
  border: `1px solid ${COLORS.border}`,
  background: COLORS.bgSoft,
  cursor: "pointer",
};

const customerNameStyle: React.CSSProperties = {
  fontWeight: 800,
  color: COLORS.text,
  fontSize: 17,
};

const customerNameBigStyle: React.CSSProperties = {
  fontWeight: 800,
  color: COLORS.text,
  fontSize: 22,
};

const selectedCustomerBoxStyle: React.CSSProperties = {
  padding: 16,
  borderRadius: 18,
  background: COLORS.bgSoft,
  border: `1px solid ${COLORS.border}`,
  marginBottom: 14,
};

const badgeStyle: React.CSSProperties = {
  display: "inline-block",
  padding: "6px 10px",
  borderRadius: 999,
  fontSize: 12,
  fontWeight: 700,
  background: "rgba(123, 34, 24, 0.10)",
  color: COLORS.primary,
  flexShrink: 0,
};

const summaryStackStyle: React.CSSProperties = {
  display: "grid",
  gap: 10,
};

const summaryRowStyle: React.CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  padding: 12,
  borderRadius: 14,
  background: COLORS.bgSoft,
  border: `1px solid ${COLORS.border}`,
  color: COLORS.text,
};

const notesListStyle: React.CSSProperties = {
  display: "grid",
  gap: 12,
};

const noteCardStyle: React.CSSProperties = {
  padding: 14,
  borderRadius: 18,
  background: COLORS.bgSoft,
  border: `1px solid ${COLORS.border}`,
};

const noteHeaderStyle: React.CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "flex-start",
  gap: 12,
  marginBottom: 10,
};

const noteTitleStyle: React.CSSProperties = {
  color: COLORS.text,
  fontWeight: 800,
  fontSize: 18,
};

const amountBadgeStyle: React.CSSProperties = {
  padding: "10px 14px",
  borderRadius: 16,
  background: COLORS.warning,
  color: "white",
  fontWeight: 800,
  fontSize: 16,
  whiteSpace: "nowrap",
  flexShrink: 0,
};

const noteNotesStyle: React.CSSProperties = {
  marginTop: 10,
  padding: 12,
  borderRadius: 14,
  background: "rgba(255,255,255,0.7)",
  border: `1px solid ${COLORS.border}`,
  color: COLORS.text,
};

const metaTextStyle: React.CSSProperties = {
  color: COLORS.muted,
  fontSize: 14,
  marginTop: 4,
};

const buttonRowStyle: React.CSSProperties = {
  display: "flex",
  justifyContent: "flex-end",
  gap: 10,
  flexWrap: "wrap",
  marginTop: 14,
};

const emptyBoxStyle: React.CSSProperties = {
  padding: 16,
  borderRadius: 18,
  background: COLORS.bgSoft,
  border: `1px dashed ${COLORS.border}`,
  color: COLORS.muted,
};

const secondaryGhostButtonStyle: React.CSSProperties = {
  padding: "12px 18px",
  borderRadius: 14,
  border: `1px solid ${COLORS.border}`,
  background: "rgba(255,255,255,0.75)",
  color: COLORS.text,
  fontWeight: 700,
  cursor: "pointer",
};

const secondaryButtonStyle: React.CSSProperties = {
  display: "inline-block",
  padding: "12px 18px",
  borderRadius: 14,
  border: `1px solid ${COLORS.border}`,
  background: "rgba(255,255,255,0.75)",
  color: COLORS.text,
  textDecoration: "none",
  fontWeight: 700,
};

const primaryButtonStyle: React.CSSProperties = {
  display: "inline-block",
  padding: "12px 18px",
  borderRadius: 14,
  border: "none",
  background: `linear-gradient(180deg, ${COLORS.primary} 0%, ${COLORS.primaryDark} 100%)`,
  color: "white",
  textDecoration: "none",
  fontWeight: 700,
  boxShadow: "0 8px 18px rgba(123, 34, 24, 0.20)",
  cursor: "pointer",
};