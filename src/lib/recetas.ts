// Recetas de la tienda en línea (antes vivían dentro del portal /cliente).
// productMatch: parte del nombre del producto en el catálogo.

export type RecipeIngredient = {
  name: string;
  productMatch: string; // partial name to match in product catalog
  kgPerPerson: number; // kg (or pieces) per person
  unit: "kg" | "pza";
  isFromStore: boolean; // true = we sell it, false = bring your own
};

export type Recipe = {
  id: string;
  title: string;
  description: string;
  image: string;
  time: string;
  basePeople: number;
  emoji: string;
  ingredients: RecipeIngredient[];
  otherIngredients: string[]; // things we don't sell
  steps: string[];
};

export const RECIPES: Recipe[] = [
  {
    id: "arrachera-ajo-limon",
    title: "Arrachera al ajo y limon",
    description: "Rapida, lucidora y con mucho sabor. Perfecta para impresionar.",
    image: "https://images.unsplash.com/photo-1529692236671-f1f6cf9683ba?auto=format&fit=crop&w=600&q=80",
    time: "25 min",
    basePeople: 4,
    emoji: "🥩",
    ingredients: [
      { name: "Arrachera", productMatch: "Arrachera", kgPerPerson: 0.25, unit: "kg", isFromStore: true },
    ],
    otherIngredients: ["4 dientes de ajo picados", "Jugo de 3 limones", "Aceite de oliva", "Sal y pimienta"],
    steps: [
      "Mezcla ajo, limon, aceite, sal y pimienta.",
      "Marina la arrachera por 30 a 60 minutos.",
      "Cocina en parrilla o sarten bien caliente.",
      "Deja reposar 5 minutos y rebana en tiras finas.",
      "Acompaña con cebollitas o tortillas calientes.",
    ],
  },
  {
    id: "rib-eye-mantequilla",
    title: "Rib eye a la mantequilla",
    description: "Para una cena especial, con acabado elegante de ajo y romero.",
    image: "https://images.unsplash.com/photo-1558030006-450675393462?auto=format&fit=crop&w=600&q=80",
    time: "20 min",
    basePeople: 2,
    emoji: "🥩",
    ingredients: [
      { name: "Rib eye", productMatch: "Rib eye", kgPerPerson: 0.35, unit: "kg", isFromStore: true },
    ],
    otherIngredients: ["Mantequilla", "Dientes de ajo", "Ramita de romero", "Sal gruesa y pimienta"],
    steps: [
      "Sazona los rib eyes con sal y pimienta.",
      "Sella en sarten o parrilla muy caliente.",
      "Agrega mantequilla, ajo y romero.",
      "Baña la carne con la mantequilla mientras termina su coccion.",
      "Deja reposar unos minutos antes de servir.",
    ],
  },
  {
    id: "aguja-parrilla",
    title: "Aguja marinada para parrilla",
    description: "Rendidora y perfecta para reuniones familiares o con amigos.",
    image: "https://images.unsplash.com/photo-1544025162-d76694265947?auto=format&fit=crop&w=600&q=80",
    time: "35 min",
    basePeople: 6,
    emoji: "🥩",
    ingredients: [
      { name: "Aguja", productMatch: "Aguja", kgPerPerson: 0.25, unit: "kg", isFromStore: true },
    ],
    otherIngredients: ["Salsa inglesa", "Jugo de naranja", "Mostaza", "Sal, pimienta y ajo en polvo"],
    steps: [
      "Mezcla todos los ingredientes del marinado.",
      "Deja reposar la carne al menos 1 hora.",
      "Asa a fuego medio hasta obtener buen color.",
      "Rebana y sirve con frijoles o guacamole.",
    ],
  },
  {
    id: "tacos-bistec",
    title: "Tacos de bistec",
    description: "El clasico que nunca falla. Rapido, sabroso y para toda la familia.",
    image: "https://images.unsplash.com/photo-1551504734-5ee1c4a1479b?auto=format&fit=crop&w=600&q=80",
    time: "15 min",
    basePeople: 4,
    emoji: "🌮",
    ingredients: [
      { name: "Bistec de res", productMatch: "Bistec de res", kgPerPerson: 0.2, unit: "kg", isFromStore: true },
    ],
    otherIngredients: ["Tortillas", "Cebolla", "Cilantro", "Limon", "Salsa verde"],
    steps: [
      "Corta el bistec en tiras finas.",
      "Sazona con sal y pimienta.",
      "Cocina en sarten caliente con poco aceite.",
      "Sirve en tortillas con cebolla y cilantro.",
    ],
  },
  {
    id: "costillas-bbq",
    title: "Costillas BBQ de cerdo",
    description: "Costillas tiernas y jugosas con salsa barbecue. Ideales para el fin de semana.",
    image: "https://images.unsplash.com/photo-1544025162-d76694265947?auto=format&fit=crop&w=600&q=80",
    time: "2 hrs",
    basePeople: 4,
    emoji: "🐷",
    ingredients: [
      { name: "Costilla de cerdo", productMatch: "Costilla de cerdo", kgPerPerson: 0.35, unit: "kg", isFromStore: true },
    ],
    otherIngredients: ["Salsa BBQ", "Miel", "Vinagre de manzana", "Paprika", "Ajo en polvo"],
    steps: [
      "Sazona las costillas con especias.",
      "Envuelve en aluminio y hornea a 150°C por 1.5 hrs.",
      "Retira el aluminio, baña con salsa BBQ.",
      "Hornea 20 min mas para caramelizar.",
    ],
  },
  {
    id: "hamburguesas",
    title: "Hamburguesas caseras",
    description: "Jugosas, con queso y todos los complementos. Las favoritas de los niños.",
    image: "https://images.unsplash.com/photo-1568901346375-23c9450c58cd?auto=format&fit=crop&w=600&q=80",
    time: "20 min",
    basePeople: 4,
    emoji: "🍔",
    ingredients: [
      { name: "Hamburguesa", productMatch: "Hamburguesa", kgPerPerson: 0.2, unit: "kg", isFromStore: true },
    ],
    otherIngredients: ["Pan para hamburguesa", "Queso americano", "Lechuga", "Tomate", "Cebolla", "Catsup y mostaza"],
    steps: [
      "Forma las hamburguesas con la carne, sal y pimienta.",
      "Cocina en sarten o parrilla 4 min por lado.",
      "Agrega queso los ultimos 2 minutos.",
      "Arma con pan, lechuga, tomate y salsas.",
    ],
  },
  {
    id: "tacos-pastor",
    title: "Tacos al pastor",
    description: "El sabor de la taqueria en tu casa. Con piña y salsa.",
    image: "https://images.unsplash.com/photo-1551504734-5ee1c4a1479b?auto=format&fit=crop&w=600&q=80",
    time: "30 min",
    basePeople: 5,
    emoji: "🌮",
    ingredients: [
      { name: "Pastor", productMatch: "Pastor", kgPerPerson: 0.2, unit: "kg", isFromStore: true },
    ],
    otherIngredients: ["Tortillas", "Piña en rodajas", "Cebolla", "Cilantro", "Limon", "Salsa roja"],
    steps: [
      "Calienta un sarten o comal a fuego alto.",
      "Cocina la carne al pastor hasta que este dorada y jugosa.",
      "Asa las rodajas de piña junto a la carne.",
      "Pica la piña y mezcla con la carne.",
      "Sirve en tortillas con cebolla, cilantro y salsa.",
    ],
  },
  {
    id: "costillas-asadas",
    title: "Costillas para asar a la parrilla",
    description: "Corte grueso y jugoso, perfecto para el carbon con sal de la casa.",
    image: "https://images.unsplash.com/photo-1558030006-450675393462?auto=format&fit=crop&w=600&q=80",
    time: "40 min",
    basePeople: 4,
    emoji: "🥩",
    ingredients: [
      { name: "Costilla para asar", productMatch: "Costilla para asar", kgPerPerson: 0.3, unit: "kg", isFromStore: true },
      { name: "Sal Ahumada de la casa", productMatch: "Sal Ahumada", kgPerPerson: 0.02, unit: "kg", isFromStore: true },
    ],
    otherIngredients: ["Pimienta negra", "Limon"],
    steps: [
      "Sazona las costillas con sal ahumada y pimienta.",
      "Deja reposar 15 minutos a temperatura ambiente.",
      "Asa en carbon a fuego medio-alto, 7 min por lado.",
      "Deja reposar 5 minutos antes de servir.",
      "Acompaña con limon y salsa.",
    ],
  },
  {
    id: "new-york-parrilla",
    title: "New York a la parrilla",
    description: "Corte premium, solo necesita sal y buena brasa. Para conocedores.",
    image: "https://images.unsplash.com/photo-1558030006-450675393462?auto=format&fit=crop&w=600&q=80",
    time: "20 min",
    basePeople: 2,
    emoji: "🥩",
    ingredients: [
      { name: "New York", productMatch: "New York", kgPerPerson: 0.35, unit: "kg", isFromStore: true },
    ],
    otherIngredients: ["Sal gruesa", "Pimienta negra", "Mantequilla (opcional)"],
    steps: [
      "Saca la carne del refrigerador 30 min antes.",
      "Sazona generosamente con sal gruesa y pimienta.",
      "Asa a fuego alto 4-5 min por lado (termino medio).",
      "Deja reposar 5 minutos cubierto con aluminio.",
      "Sirve con un toque de mantequilla si gustas.",
    ],
  },
  {
    id: "discada-norteña",
    title: "Discada norteña",
    description: "La clasica del norte. Mezcla de carnes con chorizo y tocino.",
    image: "https://images.unsplash.com/photo-1544025162-d76694265947?auto=format&fit=crop&w=600&q=80",
    time: "45 min",
    basePeople: 6,
    emoji: "🔥",
    ingredients: [
      { name: "Bistec de res", productMatch: "Bistec de res", kgPerPerson: 0.1, unit: "kg", isFromStore: true },
      { name: "Pastor", productMatch: "Pastor", kgPerPerson: 0.08, unit: "kg", isFromStore: true },
      { name: "Chorizo ranchero", productMatch: "Chorizo ranchero", kgPerPerson: 0.05, unit: "kg", isFromStore: true },
      { name: "Tocino economico", productMatch: "Tocino econ", kgPerPerson: 0.05, unit: "kg", isFromStore: true },
      { name: "Longaniza", productMatch: "Longaniza", kgPerPerson: 0.05, unit: "kg", isFromStore: true },
    ],
    otherIngredients: ["Cebolla", "Chile jalapeño", "Tomate", "Tortillas de harina"],
    steps: [
      "Pica toda la carne en trozos pequeños.",
      "En el disco o sarten grande, frie el tocino primero.",
      "Agrega chorizo y longaniza, cocina 5 min.",
      "Agrega la carne de res y pastor, mezcla bien.",
      "Incorpora cebolla, chile y tomate picado.",
      "Cocina hasta que todo este bien dorado.",
      "Sirve con tortillas de harina calientes.",
    ],
  },
  {
    id: "chuletas-cerdo",
    title: "Chuletas de cerdo al grill",
    description: "Jugosas y faciles de preparar. Perfectas entre semana.",
    image: "https://images.unsplash.com/photo-1544025162-d76694265947?auto=format&fit=crop&w=600&q=80",
    time: "25 min",
    basePeople: 4,
    emoji: "🐷",
    ingredients: [
      { name: "Chuleta de cerdo", productMatch: "Chuleta de cerdo", kgPerPerson: 0.25, unit: "kg", isFromStore: true },
    ],
    otherIngredients: ["Ajo en polvo", "Paprika", "Aceite de oliva", "Sal y pimienta", "Limon"],
    steps: [
      "Mezcla ajo en polvo, paprika, sal y pimienta con aceite.",
      "Unta la mezcla en las chuletas.",
      "Deja reposar 15 minutos.",
      "Asa en parrilla o sarten 5-6 min por lado.",
      "Sirve con limon y ensalada.",
    ],
  },
  {
    id: "caldo-res",
    title: "Caldo de res",
    description: "Reconfortante y lleno de sabor. Ideal para el fin de semana.",
    image: "https://images.unsplash.com/photo-1547592166-23ac45744acd?auto=format&fit=crop&w=600&q=80",
    time: "2 hrs",
    basePeople: 6,
    emoji: "🍲",
    ingredients: [
      { name: "Costilla para caldo", productMatch: "Costilla para caldo", kgPerPerson: 0.2, unit: "kg", isFromStore: true },
      { name: "Chambarete", productMatch: "Chambarete", kgPerPerson: 0.15, unit: "kg", isFromStore: true },
    ],
    otherIngredients: ["Elote en rodajas", "Zanahoria", "Papa", "Calabaza", "Cilantro", "Cebolla", "Chile serrano", "Limon"],
    steps: [
      "Hierve la carne en agua con cebolla y sal por 1 hora.",
      "Retira la espuma que se forme.",
      "Agrega las verduras cortadas en trozos grandes.",
      "Cocina 40 min mas hasta que las verduras esten suaves.",
      "Sirve con cilantro, limon y chile serrano.",
    ],
  },
];
