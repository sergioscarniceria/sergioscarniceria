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

// Carne seca: no sale por peso, sale en bolsas. `carne` son los kilos de carne por bolsa (sin la salsa).
export const BOLSAS_CARNE_SECA = [
  { clave: "chica", producto: "Carne seca chica", nombre: "Bolsa chica", detalle: "80 g: 70 g de carne + 1 sobre de salsa", carne: 0.07 },
  { clave: "grande", producto: "Carne seca grande", nombre: "Bolsa grande", detalle: "400 g: 350 g de carne + 5 sobres de salsa", carne: 0.35 },
] as const;
// Una bolsa grande (350 g de carne y 5 sobres) se reparte exacto en 5 chicas (70 g y 1 sobre cada una).
export const CHICAS_POR_GRANDE = 5;
