import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // jsPDF usa fflate que tiene Worker threads en Node.
  // Marcarlo como externo evita que Turbopack lo bundlee en SSR.
  serverExternalPackages: ["jspdf", "fflate"],
  // Una sola tienda para clientes: /pedir. Las ligas viejas (/tienda y /cliente,
  // incluidas las de PIN y las de regreso de Mercado Pago) llegan ahí con sus datos.
  // El portal anterior sigue disponible como respaldo en /cliente?clasico=1.
  async redirects() {
    return [
      { source: "/tienda", destination: "/pedir", permanent: false },
      { source: "/cliente", missing: [{ type: "query", key: "clasico" }], destination: "/pedir", permanent: false },
    ];
  },
};

export default nextConfig;
