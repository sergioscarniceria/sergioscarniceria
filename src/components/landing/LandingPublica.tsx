"use client";

// Portada pública de sergioscarniceria.com.
// Si la animación no carga, la página se lee y permite pedir igual: nada de lo
// que importa (precios, botones, horario) depende de GSAP.

import Link from "next/link";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Alfa_Slab_One, Archivo, Courier_Prime } from "next/font/google";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { useGSAP } from "@gsap/react";
import { getSupabaseClient } from "@/lib/supabase";
import { CORTES_SVG } from "./cortesSvg";
import "./landing.css";

const slab = Alfa_Slab_One({ weight: "400", subsets: ["latin"], variable: "--font-slab", display: "swap" });
const archivo = Archivo({ subsets: ["latin"], variable: "--font-archivo", display: "swap" });
const ticket = Courier_Prime({ weight: ["400", "700"], subsets: ["latin"], variable: "--font-ticket", display: "swap" });

gsap.registerPlugin(ScrollTrigger, useGSAP);

type Corte = { id: string; producto: string; nombre: string; frase: string; precio: number; foto?: string; rotulo?: string; tono?: "a" | "b" | "c" };

// `producto` es el nombre exacto en la tabla products: de ahí sale el precio en vivo.
// El precio escrito aquí solo se usa si la consulta falla.
const CORTES: Corte[] = [
  { id: "arrachera", producto: "Arrachera", nombre: "Arrachera", frase: "Suave y jugosa. La reina de la parrilla.", precio: 378.5, foto: "/landing/arrachera.jpg" },
  { id: "ribeye", producto: "Rib eye", nombre: "Rib eye", frase: "El más fino que tenemos, bien marmoleado.", precio: 464.5, foto: "/landing/rib-eye.jpg" },
  { id: "diezmillo", producto: "Diezmillo Marinado", nombre: "Diezmillo marinado", frase: "Ya viene marinado. Tú nada más préndele al carbón.", precio: 326.5, rotulo: "Ya marinado", tono: "a" },
  { id: "cecina", producto: "Cecina", nombre: "Cecina", frase: "Delgadita y salada, lista para el comal.", precio: 312.5, foto: "/landing/cecina.jpg" },
  { id: "pastor", producto: "Pastor", nombre: "Pastor adobado", frase: "Adobado en casa. Los tacos los pones tú.", precio: 164, rotulo: "Pa' los tacos", tono: "b" },
  { id: "picana", producto: "Picaña", nombre: "Picaña", frase: "Con su capa de grasa, como debe ser.", precio: 418.5, foto: "/landing/picana.jpg" },
  { id: "longaniza", producto: "Longaniza", nombre: "Longaniza", frase: "Receta de la casa desde 1976.", precio: 144, rotulo: "Receta de 1976", tono: "c" },
  { id: "chistorra", producto: "Chistorra", nombre: "Chistorra", frase: "Para botanear mientras sale lo demás.", precio: 266, foto: "/landing/chistorra.jpg" },
];

// Lo que va pesando la báscula del inicio, en el mismo orden que los dibujos de cortesSvg.ts
const HERO = [
  { producto: "Rib eye", nom: "Rib eye", precio: 464.5, kg: 1.25 },
  { producto: "Arrachera", nom: "Arrachera", precio: 378.5, kg: 2 },
  { producto: "Picaña", nom: "Picaña", precio: 418.5, kg: 1.5 },
  { producto: "Tomahawk", nom: "Tomahawk", precio: 486.5, kg: 1.4 },
];

const FRANJA = ["Arrachera", "Rib eye", "Cecina", "Pastor adobado", "Picaña", "Longaniza", "Chistorra", "Diezmillo marinado", "Hamburguesa de res", "Carbón"];

const RECETAS = [
  {
    titulo: "Arrachera al ajo y limón", tiempo: "25 min",
    ingredientes: ["1 kg de arrachera", "4 dientes de ajo picados", "Jugo de 3 limones", "2 cucharadas de aceite de oliva", "Sal y pimienta"],
    pasos: ["Mezcla ajo, limón, aceite, sal y pimienta.", "Marina la arrachera de 30 a 60 minutos.", "Cocina en parrilla o sartén bien caliente.", "Deja reposar 5 minutos y rebana en tiras finas.", "Acompaña con cebollitas, nopales o tortillas calientes."],
  },
  {
    titulo: "Rib eye a la mantequilla", tiempo: "20 min",
    ingredientes: ["2 rib eyes", "2 cucharadas de mantequilla", "2 dientes de ajo", "1 ramita de romero", "Sal gruesa y pimienta"],
    pasos: ["Sazona los rib eyes con sal y pimienta.", "Sella en sartén o parrilla muy caliente.", "Agrega mantequilla, ajo y romero.", "Baña la carne con la mantequilla mientras termina de cocerse.", "Deja reposar unos minutos antes de servir."],
  },
  {
    titulo: "Aguja marinada para parrilla", tiempo: "35 min",
    ingredientes: ["1.5 kg de aguja", "½ taza de salsa inglesa", "¼ de taza de jugo de naranja", "2 cucharadas de mostaza", "Sal, pimienta y ajo en polvo"],
    pasos: ["Mezcla todos los ingredientes del marinado.", "Deja reposar la carne al menos 1 hora.", "Asa a fuego medio hasta que tome buen color.", "Rebana y sirve con frijoles o guacamole."],
  },
];

// Los dibujos de la charola se pintan una sola vez. Si React los volviera a
// pintar, la animación se quedaría moviendo dibujos que ya no están en pantalla.
const Charola = memo(function Charola() {
  return <div className="cortes" id="lp-plato" dangerouslySetInnerHTML={{ __html: CORTES_SVG }} />;
});

const pesos = (n: number) => "$" + n.toLocaleString("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export default function LandingPublica() {
  const raiz = useRef<HTMLDivElement>(null);
  const [precios, setPrecios] = useState<Record<string, number>>({});
  const preciosRef = useRef<Record<string, number>>({});
  const [carga, setCarga] = useState<Record<string, number>>({});
  const [abierto, setAbierto] = useState<{ cerrado: boolean; texto: string }>({ cerrado: false, texto: "Abrimos todos los días a las 7:30 am" });
  const [invitados, setInvitados] = useState(30);
  const [porcion, setPorcion] = useState(350);

  // Precios en vivo, de la misma tabla que usa el mostrador
  useEffect(() => {
    let cancelado = false;
    (async () => {
      try {
        const nombres = Array.from(new Set([...CORTES.map((c) => c.producto), ...HERO.map((h) => h.producto)]));
        const { data, error } = await getSupabaseClient().from("products").select("name, price").in("name", nombres).eq("is_active", true);
        if (error || !data || cancelado) return;
        const mapa: Record<string, number> = {};
        for (const p of data as { name: string; price: number | string | null }[]) {
          const v = Number(p.price);
          if (v > 0) mapa[p.name] = v;
        }
        preciosRef.current = mapa;
        setPrecios(mapa);
      } catch {
        // Si falla, se quedan los precios de respaldo. Nunca rompe la página.
      }
    })();
    return () => { cancelado = true; };
  }, []);

  // Abierto o cerrado, con la hora de Ezequiel Montes
  useEffect(() => {
    try {
      const partes = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/Mexico_City", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date()).map((x) => [x.type, x.value]));
      const min = (Number(partes.hour) % 24) * 60 + Number(partes.minute);
      const corto = partes.weekday === "Wed" || partes.weekday === "Sun";
      const cierre = corto ? 15 * 60 : 15 * 60 + 30;
      if (min >= 450 && min < cierre) setAbierto({ cerrado: false, texto: "Abierto ahorita, hasta las " + (corto ? "3:00" : "3:30") + " pm" });
      else setAbierto({ cerrado: true, texto: min < 450 ? "Abrimos hoy a las 7:30 am" : "Ya cerramos. Mañana abrimos a las 7:30 am" });
    } catch {
      // Se queda el texto genérico
    }
  }, []);

  const precioDe = (c: Corte) => precios[c.producto] ?? c.precio;

  const resumen = useMemo(() => {
    let kg = 0, imp = 0;
    const partes: string[] = [];
    for (const c of CORTES) {
      const k = carga[c.id] || 0;
      if (!k) continue;
      kg += k;
      imp += k * (precios[c.producto] ?? c.precio);
      partes.push(k + " kg de " + c.nombre.toLowerCase());
    }
    return { kg, imp, detalle: partes.join(", ") };
  }, [carga, precios]);

  function subele(id: string, tarjeta: HTMLElement | null) {
    setCarga((prev) => ({ ...prev, [id]: (prev[id] || 0) + 0.5 }));
    if (tarjeta && typeof window !== "undefined" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      gsap.fromTo(tarjeta, { y: 0 }, { y: 7, duration: 0.09, yoyo: true, repeat: 1, ease: "power1.in" });
    }
  }

  const kgEvento = Math.ceil((invitados * porcion) / 500) / 2; // se redondea al medio kilo de arriba
  const waEvento = "https://wa.me/524411185767?text=" + encodeURIComponent("Hola, quiero cotizar carne para un evento de " + invitados + " personas (unos " + kgEvento + " kg).");

  // ─── Movimiento ───
  useGSAP(() => {
    const el = raiz.current;
    if (!el) return;
    const q = <T extends Element = HTMLElement>(sel: string) => el.querySelector<T>(sel);
    // Se buscan en el momento, nunca se guardan: así siempre son los que están en pantalla
    const losDibujos = () => Array.from(el.querySelectorAll<SVGSVGElement>("#lp-plato svg"));
    let actual = -1;

    function pesa(i: number, animar: boolean) {
      const h = HERO[i];
      const precio = preciosRef.current[h.producto] ?? h.precio;
      const dibujos = losDibujos();
      const nom = q("#lp-hNom"), pre = q("#lp-hPre"), kgEl = q("#lp-hKg"), impEl = q("#lp-hImp");
      if (!nom || !pre || !kgEl || !impEl) return;
      nom.textContent = h.nom;
      pre.textContent = precio.toFixed(2);
      const v = { kg: 0 };
      const pinta = () => { kgEl.textContent = v.kg.toFixed(3); impEl.textContent = (v.kg * precio).toFixed(2); };
      if (!animar) {
        dibujos.forEach((d, k) => d.classList.toggle("ver", k === i));
        v.kg = h.kg; pinta(); actual = i;
        return;
      }
      // El corte anterior se levanta de la charola y el nuevo cae; la báscula marca al recibirlo
      const tl = gsap.timeline();
      if (actual >= 0 && actual !== i) {
        const viejo = dibujos[actual];
        tl.to(viejo, { y: -70, rotation: 6, autoAlpha: 0, duration: 0.35, ease: "power2.in", onComplete: () => { viejo.classList.remove("ver"); pinta(); } });
      }
      const nuevo = dibujos[i];
      if (!nuevo) return;
      tl.add(() => nuevo.classList.add("ver"))
        .fromTo(nuevo, { y: -150, rotation: -9, autoAlpha: 0, transformOrigin: "50% 60%" }, { y: 0, rotation: 0, autoAlpha: 1, duration: 0.5, ease: "power2.in" })
        .to(nuevo, { scaleY: 0.88, scaleX: 1.05, duration: 0.09, yoyo: true, repeat: 1, ease: "power1.out" })
        .fromTo(q(".charola"), { y: 0 }, { y: 9, duration: 0.09, yoyo: true, repeat: 1, ease: "power1.out" }, "<")
        .to(v, { kg: h.kg, duration: 1.1, ease: "power3.out", onUpdate: pinta }, "<");
      const cartel = nuevo.querySelector(".cartel");
      if (cartel) tl.fromTo(cartel, { y: -40, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.3, ease: "back.out(2.2)" }, "<0.15");
      actual = i;
    }

    const mm = gsap.matchMedia();
    mm.add({ mov: "(prefers-reduced-motion: no-preference)", quieto: "(prefers-reduced-motion: reduce)", ancho: "(min-width: 900px)" }, (ctx) => {
      const { mov, ancho } = ctx.conditions as { mov: boolean; ancho: boolean };
      if (!mov) { pesa(0, false); return; }

      // Titular: cada renglón sube desde atrás de su máscara, una sola vez
      gsap.from(el.querySelectorAll("#lp-titular b"), { yPercent: 110, duration: 0.9, ease: "power4.out", stagger: 0.12 });
      gsap.from(el.querySelectorAll(".charola, .poste, .caja, .patas"), { y: 40, autoAlpha: 0, duration: 0.7, ease: "power3.out", delay: 0.25 });

      // La báscula del inicio va pesando un corte tras otro
      let i = 0;
      losDibujos().forEach((d) => d.classList.remove("ver"));
      const arranque = gsap.delayedCall(0.9, () => pesa(0, true));
      const reloj = window.setInterval(() => { if (document.hidden) return; i = (i + 1) % HERO.length; pesa(i, true); }, 4200);

      // Mostrador: en pantalla grande se fija y los cortes pasan de lado con el scroll
      const sec = q(".mostrador"), riel = q("#lp-riel");
      if (ancho && sec && riel) {
        sec.classList.add("fijo");
        const dist = () => Math.max(0, riel.scrollWidth - window.innerWidth);
        gsap.to(riel, { x: () => -dist(), ease: "none", scrollTrigger: { trigger: sec, start: "top top", end: () => "+=" + dist(), pin: true, scrub: 0.6, invalidateOnRefresh: true } });
      }

      // Ruta: la línea se pinta y la camioneta baja conforme avanzas
      const ruta = q("#lp-ruta");
      if (ruta) {
        gsap.timeline({ scrollTrigger: { trigger: ruta, start: "top 75%", end: "bottom 55%", scrub: 0.5 } })
          .fromTo(q("#lp-linea"), { scaleY: 0 }, { scaleY: 1, ease: "none" }, 0)
          .fromTo(q("#lp-troca"), { y: 0 }, { y: () => ruta.offsetHeight - 32, ease: "none" }, 0);
      }

      // Ticket: sale de la impresora por pasos, como ticket térmico
      const tk = q("#lp-tk");
      if (tk) gsap.fromTo(tk, { clipPath: "inset(0 0 100% 0)", y: -30 }, { clipPath: "inset(0 0 0% 0)", y: 0, duration: 1.6, ease: "steps(14)", scrollTrigger: { trigger: tk, start: "top 80%", once: true } });

      return () => { window.clearInterval(reloj); arranque.kill(); sec?.classList.remove("fijo"); };
    });

    const alCargar = () => ScrollTrigger.refresh();
    window.addEventListener("load", alCargar);
    return () => window.removeEventListener("load", alCargar);
  }, { scope: raiz });

  return (
    <div ref={raiz} className={`lp ${slab.variable} ${archivo.variable} ${ticket.variable}`}>
      <header className="nav">
        <div className="wrap">
          <a href="#inicio" aria-label="Sergio's Carnicería, inicio"><img src="/logo-sm.png" alt="Sergio's Carnicería, desde 1976" /></a>
          <ul>
            <li><a href="#mostrador">Cortes</a></li>
            <li><a href="#eventos">Eventos y mayoreo</a></li>
            <li><a href="#entregas">Entregas</a></li>
            <li><a href="#recetas">Recetas</a></li>
            <li><a href="#ubicacion">Horario</a></li>
          </ul>
          <Link className="btn" href="/pedir">Pedir en línea</Link>
        </div>
      </header>

      <section className="hero" id="inicio">
        <div className="wrap">
          <div>
            <div className={"abierto" + (abierto.cerrado ? " cerrado" : "")}><i /><span>{abierto.texto}</span></div>
            <h1 id="lp-titular"><span><b>Aquí</b></span><span><b>empieza</b></span><span><b>el asado.</b></span></h1>
            <p className="sub">Carnicería de Ezequiel Montes desde 1976. Pide en línea y pasa por tu pedido ya listo, o te lo llevamos.</p>
            <div className="cta">
              <Link className="btn" href="/pedir">Pedir en línea</Link>
              <a className="btn claro" href="#mostrador">Ver los cortes</a>
            </div>
          </div>
          <div className="bascula" aria-hidden="true">
            <div className="charola">
              <div className="fondo" />
              <Charola />
            </div>
            <div className="poste" />
            <div className="caja">
              <div className="marca"><span>Sergio&apos;s</span><span>Báscula 40 kg</span></div>
              <div className="lcd">
                <div><b id="lp-hKg">{HERO[0].kg.toFixed(3)}</b><small>Peso kg</small></div>
                <div><b id="lp-hPre">{HERO[0].precio.toFixed(2)}</b><small>Precio $/kg</small></div>
                <div><b id="lp-hImp">{(HERO[0].kg * HERO[0].precio).toFixed(2)}</b><small>Total $</small></div>
              </div>
              <div className="teclas"><span className="prod" id="lp-hNom">{HERO[0].nom}</span><span className="pad">{Array.from({ length: 15 }, (_, k) => <i key={k} />)}</span></div>
            </div>
            <div className="patas"><i /><i /></div>
          </div>
        </div>
      </section>

      <div className="franja" aria-hidden="true"><div>{[...FRANJA, ...FRANJA].map((n, k) => <span key={k}>{n}</span>)}</div></div>

      <section className="mostrador" id="mostrador">
        <div className="wrap cab">
          <h2>Pásale al mostrador</h2>
          <p>Toca &quot;Súbele medio kilo&quot; y ve cómo va quedando tu asado en la báscula. Cuando te guste, lo pides en línea.</p>
        </div>
        <div className="riel" id="lp-riel" tabIndex={0} aria-label="Cortes del mostrador">
          {CORTES.map((c) => (
            <article className="corte" key={c.id}>
              {c.foto
                ? <div className="foto"><img src={c.foto} alt={c.nombre} loading="lazy" width={880} height={660} /></div>
                : <div className={"rotulo " + c.tono}>{c.rotulo}</div>}
              <div className="cuerpo">
                <h3>{c.nombre}</h3>
                <p>{c.frase}</p>
                <div className="pie">
                  <div className="precio">{pesos(precioDe(c))}<small>el kilo</small></div>
                  <button type="button" onClick={(e) => subele(c.id, e.currentTarget.closest<HTMLElement>(".corte"))}>Súbele medio kilo</button>
                </div>
              </div>
            </article>
          ))}
        </div>
        <p className="nota">Precios de hoy por kilo. El peso final lo da la báscula de la carnicería y sobre ese se cobra.</p>
      </section>

      <div className={"barra" + (resumen.kg > 0 ? " ver" : "")} role="status" aria-live="polite">
        <div className="tot"><b>{resumen.kg.toFixed(1)} kg, {pesos(resumen.imp)}</b><span>{resumen.detalle}</span></div>
        <button className="vaciar" type="button" onClick={() => setCarga({})}>Vaciar</button>
        <Link className="btn" href="/pedir">Pedir esto</Link>
      </div>

      <section className="familias">
        <div className="wrap">
          <p>Más de 250 familias comen nuestra carne cada día.<small>Cincuenta años atendiendo en el mismo pueblo. Si tu abuela ya nos compraba, sabes de qué hablamos.</small></p>
        </div>
      </section>

      <section className="eventos" id="eventos">
        <div className="wrap">
          <div className="txt">
            <h2>¿Taquiza, boda o restaurante?</h2>
            <p>Surtimos eventos y negocios con precio por volumen. Tú dinos cuántos van; nosotros te decimos cuánta carne, la dejamos porcionada y lista para servir.</p>
            <p>Cotización el mismo día.</p>
          </div>
          <form className="calc" onSubmit={(e) => e.preventDefault()}>
            <label htmlFor="lp-inv">¿Cuántos invitados? <output htmlFor="lp-inv">{invitados}</output></label>
            <input type="range" id="lp-inv" min={5} max={300} step={5} value={invitados} onChange={(e) => setInvitados(Number(e.target.value))} />
            <fieldset>
              <legend>¿Qué tan tragones son?</legend>
              {[{ g: 250, t: "Comen poquito" }, { g: 350, t: "Normales" }, { g: 450, t: "De buen diente" }].map((o) => (
                <label key={o.g}><input type="radio" name="lp-porcion" value={o.g} checked={porcion === o.g} onChange={() => setPorcion(o.g)} /><span>{o.t}</span></label>
              ))}
            </fieldset>
            <div className="res"><b>{kgEvento.toLocaleString("es-MX")} kg</b><span>de carne cruda, a {porcion} g por persona. Es un aproximado.</span></div>
            <a className="btn" href={waEvento} target="_blank" rel="noopener noreferrer">Cotizar por WhatsApp</a>
          </form>
        </div>
      </section>

      <section className="entregas" id="entregas">
        <div className="wrap">
          <h2>Te lo llevamos</h2>
          <div className="ruta" id="lp-ruta">
            <span className="linea" id="lp-linea" />
            <span className="troca" id="lp-troca" aria-hidden="true"><svg viewBox="0 0 24 24" fill="#F6C445"><path d="M2 6h11v9H2zM14 9h4l4 4v2h-8zM6.5 19a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4zm11 0a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4z" /></svg></span>
            <ol>
              <li><h3>Ezequiel Montes</h3><p>Llega en unos <b>40 minutos</b>. Pedidos para el mismo día hasta las 3:00 pm; miércoles y domingo, hasta las 2:30.</p></li>
              <li><h3>Tequisquiapan, San Juan del Río y Cadereyta</h3><p>La ruta sale <b>a mediodía</b>. Si pides después de las 12:00, sale al día siguiente.</p></li>
              <li><h3>Querétaro y El Marqués</h3><p>Vamos <b>los jueves</b>, y entregamos entre 12:00 del día y 9:00 de la noche.</p></li>
            </ol>
          </div>
          <p className="extra">Fuera de Ezequiel Montes el envío es gratis desde $300 de compra (desde $1,500 a Querétaro y El Marqués) y el pedido se paga por adelantado.</p>
        </div>
      </section>

      <section className="recetas" id="recetas">
        <div className="wrap">
          <h2>Ya la compraste. ¿Y ahora?</h2>
          {RECETAS.map((r) => (
            <details key={r.titulo}>
              <summary><h3>{r.titulo}</h3><span>{r.tiempo}</span></summary>
              <div className="dentro">
                <div><h4>Necesitas</h4><ul>{r.ingredientes.map((x) => <li key={x}>{x}</li>)}</ul></div>
                <div><h4>Así se hace</h4><ol>{r.pasos.map((x) => <li key={x}>{x}</li>)}</ol></div>
              </div>
            </details>
          ))}
        </div>
      </section>

      <section className="resena">
        <div className="wrap">
          <p>5% de descuento por tu reseña<small>Califícanos con 5 estrellas en Google Maps, manda tu captura por WhatsApp y te lo aplicamos en tu siguiente compra.</small></p>
          <a className="btn" href="https://maps.app.goo.gl/XeRuLcML1HRg4U8G8" target="_blank" rel="noopener noreferrer">Calificar en Google Maps</a>
        </div>
      </section>

      <section className="cierre" id="ubicacion">
        <div className="wrap">
          <h2>Aquí nos encuentras</h2>
          <div className="tk" id="lp-tk">
            <img src="/logo.png" alt="" width={520} height={379} />
            <p className="t">SERGIO&apos;S</p>
            <p className="c">CARNICERÍA</p>
            <p className="c">H. Colegio Militar No. 122<br />Ezequiel Montes, Qro.</p>
            <hr />
            <dl>
              <dt>Lun, mar, jue, vie y sáb</dt><dd>7:30 a 3:30</dd>
              <dt>Miércoles y domingo</dt><dd>7:30 a 3:00</dd>
            </dl>
            <hr />
            <dl>
              <dt>Tel. y WhatsApp</dt><dd><a href="https://wa.me/524411185767" target="_blank" rel="noopener noreferrer">441 118 5767</a></dd>
              <dt>WhatsApp</dt><dd><a href="https://wa.me/524411153314" target="_blank" rel="noopener noreferrer">441 115 3314</a></dd>
              <dt>Pagas con</dt><dd>efectivo, tarjeta<br />o transferencia</dd>
            </dl>
            <hr />
            <p className="tot"><span>ABIERTO</span><span>365 DÍAS</span></p>
            <hr />
            <p className="c">sergioscarniceria.com<br />¡Gracias por su compra!</p>
          </div>
          <div className="redes">
            <a className="btn" href="https://maps.app.goo.gl/XeRuLcML1HRg4U8G8" target="_blank" rel="noopener noreferrer">Cómo llegar</a>
            <a className="btn" href="https://www.instagram.com/sergioscarniceria" target="_blank" rel="noopener noreferrer">Instagram</a>
            <a className="btn" href="https://www.facebook.com/share/1RS83jZX6D/" target="_blank" rel="noopener noreferrer">Facebook</a>
          </div>
          <div className="mapa">
            <iframe
              src="https://www.google.com/maps/embed?pb=!1m18!1m12!1m3!1d934.2!2d-99.8990919!3d20.6649555!2m3!1f0!2f0!3f0!3m2!1i1024!2i768!4f13.1!3m3!1m2!1s0x85d382807e0d8b7d%3A0x10cabfa794775e2c!2sCarnicer%C3%ADa%20Sergio&#39;s!5e0!3m2!1ses!2smx!4v1700000000000"
              allowFullScreen loading="lazy" referrerPolicy="no-referrer-when-downgrade" title="Ubicación de Sergio's Carnicería" />
          </div>
        </div>
      </section>
    </div>
  );
}
