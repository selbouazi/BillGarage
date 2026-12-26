/**
 * Reglas del anuncio: qué datos lleva, qué falta, cómo se redacta y cómo se
 * traduce a los campos de Wallapop. Funciones puras, sin red.
 *
 * El texto sigue la plantilla que el cliente ya usa en sus anuncios, y la
 * redacta el código (no la IA) para que scripts/sync-wallapop.mjs siga
 * extrayendo garantía, ITV, propietarios y equipamiento.
 */

/** Valores que acepta Wallapop en la categoría Coches (id → texto). */
export const OPCIONES = {
  combustible: {
    gasoline: "Gasolina", gasoil: "Diésel", electric_hybrid: "Eléctrico",
    hybride: "Híbrido", hybride_plugin: "Híbrido enchufable",
    lpg: "Gas licuado (GLP)", cng: "GNC", others: "Otros",
  },
  cambio: { manual: "Manual", automatic: "Automático", semiautomatic: "Semiautomático" },
  carroceria: {
    small_car: "Pequeño", convertible_car: "Cabrio", coupe_cabrio: "Coupé",
    sedan: "Berlina", family_car: "Familiar", four_x_four: "SUV/4X4",
    pickup_car: "Pick up", mini_van: "Monovolumen", van: "Furgoneta", others: "Otros",
  },
  etiqueta: { zero: "0", eco: "ECO", c: "C", b: "B", not_available: "Sin etiqueta" },
  color: {
    black: "Negro", brown: "Marrón", beige: "Beige", gray: "Gris", white: "Blanco",
    blue: "Azul", green: "Verde", yellow: "Amarillo", orange: "Naranja", red: "Rojo",
    pink: "Rosa", purple: "Morado", gold: "Dorado", silver: "Plateado",
    violet: "Violeta", maroon: "Granate", other: "Otro",
  },
};

/** Campo nuestro → atributo de la API de Wallapop. */
const ATRIBUTOS = {
  marca: "brand", modelo: "model", version: "version", anio: "year", km: "km",
  cv: "horse_power", plazas: "seats", puertas: "doors", combustible: "engine",
  cambio: "gear_box", carroceria: "body_type", etiqueta: "eco_label", color: "color",
  garantia_meses: "warranty_months",
};

/**
 * Imprescindibles. Wallapop exige marca, modelo, versión, año y precio; el
 * resto los exige la web: sin ellos el sync descarta el coche.
 */
const OBLIGATORIOS = {
  marca: "la marca", modelo: "el modelo", version: "la versión o el motor (ej. 1.4 TDI)",
  anio: "el año", km: "los kilómetros", precio: "el precio",
  combustible: "el combustible", cambio: "si es manual o automático", cv: "los caballos",
};

const texto = (description) => ({ type: "string", description });
const entero = (description) => ({ type: "integer", description });
const opcion = (campo, description) => ({
  type: "string", enum: Object.keys(OPCIONES[campo]), description,
});
const lista = (description) => ({ type: "array", items: { type: "string" }, description });

/** Lo que devuelve la IA. Un dato que no se ha dicho se omite. */
export const ESQUEMA = {
  type: "object",
  additionalProperties: false,
  required: ["frase_estado", "puntos", "equipamiento", "dudas"],
  properties: {
    marca: texto("Marca con su grafía oficial"),
    modelo: texto("Modelo sin la marca ni la versión, ej. Polo, Serie 1"),
    version: texto("Motor y acabado, sin los caballos, ej. 1.4 TDI Sport"),
    anio: entero("Año de matriculación"),
    km: entero("Kilómetros"),
    precio: entero("Precio en euros"),
    combustible: opcion("combustible", "gasoil es diésel; electric_hybrid es eléctrico puro"),
    cambio: opcion("cambio", "Tipo de cambio"),
    marchas: entero("Número de velocidades"),
    cv: entero("Potencia en caballos"),
    carroceria: opcion("carroceria", "Puede deducirse del modelo"),
    puertas: entero("Número de puertas"),
    plazas: entero("Número de plazas"),
    etiqueta: opcion("etiqueta", "Distintivo ambiental de la DGT"),
    color: opcion("color", "Color exterior"),
    garantia_meses: entero("Meses de garantía"),
    no_negociable: { type: "boolean", description: "true solo si dice que el precio no se negocia" },
    frase_estado: texto("Una o dos frases sobre el estado del coche, solo con lo que se ha dicho; vacío si no se dice nada"),
    puntos: lista("Estado y papeles: propietarios, ITV, revisión, distribución, embrague, neumáticos, llaves…"),
    equipamiento: lista("Extras y equipamiento"),
    dudas: lista("Datos que suenan ambiguos o contradictorios, como pregunta corta al vendedor"),
  },
};

const limpio = (v) => String(v ?? "").replace(/\s+/g, " ").trim();

/** La web solo reconoce "Único propietario" y "2 propietarios". */
const propietarios = (x) =>
  x.replace(/^(?:único|unico|un solo|1) (?:dueño|propietario)$/i, "Único propietario")
    .replace(/^(\d+|dos|tres|cuatro) (?:dueños|propietarios)$/i, (_, n) => `${{ dos: 2, tres: 3, cuatro: 4 }[n.toLowerCase()] ?? n} propietarios`);

/** Datos que la IA tiende a suponer: solo valen si el vendedor los nombra. */
const MENCION = {
  puertas: /(?:\d|dos|tres|cuatro|cinco)\s+puertas/i,
  plazas: /plazas/i,
  garantia_meses: /garant/i,
  etiqueta: /etiqueta|pegatina|distintivo|ambiental/i,
  no_negociable: /negocia/i,
};

export function quitarSupuestos(d, dicho) {
  return Object.fromEntries(Object.entries(d).filter(([campo]) => !MENCION[campo] || MENCION[campo].test(dicho)));
}

const APROXIMADO = /y tantos|y pico|más o menos|mas o menos|aproximad|alrededor de|creo que|no me acuerdo|no estoy segur/i;
const COMBUSTIBLE = /gasolina|di[eé]sel|gasoil|gas[oó]leo|el[eé]ctrico|h[ií]brido|glp|gnc|\b(?:tdi|hdi|cdti|cdi|dci|crdi|jtd|mjt|multijet|tsi|tfsi|mpi)\b/i;

/** Avisos que no dependen de que la IA se dé cuenta. */
export function dudasSeguras(d, notas) {
  const dudas = [];
  if (APROXIMADO.test(notas.at(-1))) dudas.push("Has dicho algún dato aproximado. ¿Están bien los kilómetros, el año y el precio?");
  if (d.combustible && !COMBUSTIBLE.test(notas.join(" "))) {
    dudas.push(`No has dicho el combustible. ¿Es ${OPCIONES.combustible[d.combustible].toLowerCase()}?`);
  }
  return { ...d, dudas: [...dudas, ...d.dudas] };
}

/** Comprueba y normaliza lo que devuelve la IA. Lo que no encaja se descarta. */
export function normalizar(crudo) {
  if (!crudo || typeof crudo !== "object") throw new Error("La IA no devolvió datos");
  const d = {};
  for (const [campo, regla] of Object.entries(ESQUEMA.properties)) {
    const v = crudo[campo];
    if (regla.type === "array") {
      const items = Array.isArray(v) ? v : [];
      d[campo] = [...new Set(items.map((x) => propietarios(limpio(x).replace(/^[-•]\s*/, ""))).filter(Boolean))];
    } else if (v == null) {
      continue;
    } else if (regla.type === "integer") {
      if (Number.isInteger(v) && (v > 0 || campo === "km")) d[campo] = v;
    } else if (regla.type === "boolean") {
      d[campo] = v === true;
    } else if (regla.enum) {
      if (regla.enum.includes(v)) d[campo] = v;
    } else if (limpio(v)) {
      d[campo] = limpio(v);
    }
  }
  return d;
}

/** Datos imprescindibles que aún no se han dicho, en palabras. */
export function faltan(d, numFotos) {
  const huecos = Object.entries(OBLIGATORIOS)
    .filter(([campo]) => d[campo] == null || (campo === "precio" && d.precio === 0))
    .map(([, nombre]) => nombre);
  if (numFotos === 0) huecos.push("al menos una foto");
  return huecos;
}

export const titulo = (d) => `${d.marca} ${d.modelo} ${d.anio}`;

/** Redacta la descripción con la plantilla de siempre del cliente. */
export function descripcion(d) {
  const guiones = (items) => items.map((x) => `- ${x}`).join("\n");
  const cambio = d.marchas
    ? `${d.marchas} velocidades ${OPCIONES.cambio[d.cambio].toLowerCase()}`
    : `cambio ${OPCIONES.cambio[d.cambio].toLowerCase()}`;

  const puntos = d.puntos.filter((p) => !/pegatina|distintivo|etiqueta (?:medio)?ambiental/i.test(p));
  if (d.etiqueta && d.etiqueta !== "not_available") {
    puntos.unshift(`Pegatina medioambiental ${OPCIONES.etiqueta[d.etiqueta]}`);
  }

  return [
    d.garantia_meses ? `${d.garantia_meses} MESES DE GARANTIA` : "",
    `Se vende ${d.marca} ${d.modelo} ${d.version} ${d.cv}cv ${OPCIONES.combustible[d.combustible]} ` +
      `del ${d.anio} con ${d.km.toLocaleString("es-ES", { useGrouping: "always" })}km, ${cambio}.`,
    d.frase_estado ?? "",
    guiones(puntos),
    d.equipamiento.length ? `Equipamiento:\n\n${guiones(d.equipamiento)}` : "",
    "Para más información contactar\nSe acepta todo tipo de prueba mecánica",
    d.no_negociable ? "NO NEGOCIABLE" : "",
  ].filter(Boolean).join("\n\n");
}

/**
 * Atributos para la API, comprobados contra el esquema vigente de la categoría
 * (GET /items/categories/{id}/attributes). Devuelve también los problemas.
 */
export function atributos(d, esquema, externalId) {
  const valores = { external_id: externalId };
  for (const [campo, id] of Object.entries(ATRIBUTOS)) if (d[campo] != null) valores[id] = d[campo];

  const salida = {};
  const problemas = [];
  for (const a of esquema) {
    const v = valores[a.id];
    if (v == null) {
      if (a.is_mandatory) problemas.push(`Wallapop exige «${a.id}»`);
      continue;
    }
    const { greater_than_or_equal: min = -Infinity, less_than_or_equal: max = Infinity } = a.range ?? {};
    const valido =
      a.type === "numeric" ? v >= min && v <= max
      : a.type === "discrete_values" ? a.options.values.some((o) => o.id === v)
      : String(v).length <= a.max_length;
    if (valido) salida[a.id] = a.type === "text" ? String(v) : v;
    else problemas.push(`Wallapop no acepta «${v}» en «${a.id}»`);
  }
  return { atributos: salida, problemas };
}

/** Resumen corto para el botón de confirmación (WhatsApp: máx. 1024). */
export function resumen(d, numFotos) {
  const lineas = [
    `*${titulo(d)}*`,
    `${d.version} · ${d.cv} cv · ${OPCIONES.combustible[d.combustible]} · ${OPCIONES.cambio[d.cambio]}`,
    `${d.km.toLocaleString("es-ES", { useGrouping: "always" })} km · ${numFotos} foto${numFotos === 1 ? "" : "s"}`,
    d.carroceria ? `Tipo: ${OPCIONES.carroceria[d.carroceria]}` : "",
    `Precio: *${d.precio.toLocaleString("es-ES", { useGrouping: "always" })} €*`,
  ].filter(Boolean);
  if (d.dudas.length) lineas.push("", "Revisa esto:", ...d.dudas.map((x) => `• ${x}`));
  const t = lineas.join("\n");
  return t.length > 900 ? `${t.slice(0, 899)}…` : t;
}
