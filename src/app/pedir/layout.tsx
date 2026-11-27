import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Pide en línea",
  description: "Pide tu carne desde el celular: cortes frescos del día, paquetes para carne asada y envío gratis en Ezequiel Montes, Tequisquiapan, San Juan del Río y Cadereyta.",
  alternates: { canonical: "/pedir" },
};

export default function PedirLayout({ children }: { children: React.ReactNode }) {
  return children;
}
