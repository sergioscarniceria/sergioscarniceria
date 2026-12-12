import AccessGate from "@/components/AccessGate";

export default function RutasLayout({ children }: { children: React.ReactNode }) {
  return (
    <AccessGate allowedRoles={["admin", "empleado"]} title="Próximas rutas" subtitle="Ingresa tu PIN para continuar">
      {children}
    </AccessGate>
  );
}
