// Destinos de la carne que se manda a producción (botón "Carne que va a producción").
export const DESTINOS_PRODUCCION = [
  { id: "barbacoa", nombre: "Barbacoa", icono: "🍲" },
  { id: "pastor", nombre: "Pastor", icono: "🌮" },
  { id: "longaniza", nombre: "Longaniza", icono: "🌭" },
  { id: "chorizo_argentino", nombre: "Chorizo argentino", icono: "🌭" },
  { id: "chorizo_espanol", nombre: "Chorizo español", icono: "🌭" },
  { id: "carne_seca", nombre: "Carne seca", icono: "🥓" },
  { id: "arrachera", nombre: "Arrachera", icono: "🥩" },
  { id: "milanesa", nombre: "Milanesa", icono: "🍽️" },
  { id: "hamburguesa", nombre: "Hamburguesa", icono: "🍔" },
  { id: "cecina", nombre: "Cecina", icono: "🥩" },
  { id: "otro", nombre: "Otro", icono: "📦" },
] as const;

export const nombreDestino = (id: string) => DESTINOS_PRODUCCION.find((d) => d.id === id)?.nombre || id;
