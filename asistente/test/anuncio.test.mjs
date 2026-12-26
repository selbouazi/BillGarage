import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { atributos, descripcion, dudasSeguras, ESQUEMA, faltan, normalizar, OPCIONES, quitarSupuestos, resumen, titulo } from "../src/anuncio.js";
import { polo } from "./fixtures/polo.mjs";

const { attributes: esquema } = JSON.parse(readFileSync(new URL("./fixtures/atributos-coches.json", import.meta.url)));

/** Las funciones reales con las que la web lee los anuncios. */
const fuente = readFileSync(new URL("../../scripts/sync-wallapop.mjs", import.meta.url), "utf8");
const trozo = fuente.slice(fuente.indexOf("const MESES = {"), fuente.indexOf("/** String desde los formatos"));
const web = new Function(`${trozo}; return { parseItv, parsePropietarios, parseGarantia, cleanDescription, extractEquipamiento };`)();

test("la web entiende la descripción que escribe el asistente", () => {
  const t = descripcion(normalizar(polo));
  assert.equal(web.parseItv(t), "2027-08");
  assert.equal(web.parsePropietarios(t), 1);
  assert.equal(web.parseGarantia(t), 12);
  assert.deepEqual(web.extractEquipamiento(t), polo.equipamiento);
  assert.match(t, /Se vende Volkswagen Polo 1\.4 85cv Gasolina del 2012 con 211\.000km, 5 velocidades manual\./);
  assert.match(t, /- Pegatina medioambiental C/);
});

test("las opciones coinciden con el esquema real de Wallapop", () => {
  const ids = { combustible: "engine", cambio: "gear_box", carroceria: "body_type", etiqueta: "eco_label", color: "color" };
  for (const [campo, id] of Object.entries(ids)) {
    const reales = esquema.find((a) => a.id === id).options.values.map((v) => v.id).sort();
    assert.deepEqual(Object.keys(OPCIONES[campo]).sort(), reales, campo);
  }
});

test("atributos: válidos pasan, imposibles se señalan", () => {
  const ok = atributos(normalizar(polo), esquema, "ref-1");
  assert.deepEqual(ok.problemas, []);
  assert.equal(ok.atributos.brand, "Volkswagen");
  assert.equal(ok.atributos.engine, "gasoline");
  assert.equal(ok.atributos.external_id, "ref-1");
  assert.match(atributos({ ...normalizar(polo), anio: 3012 }, esquema, "x").problemas[0], /year/);
  const { version, ...sin } = normalizar(polo);
  assert.match(atributos(sin, esquema, "x").problemas[0], /version/);
});

test("faltan: pide lo que no se ha dicho", () => {
  assert.deepEqual(faltan(normalizar(polo), 3), []);
  const { precio, km, ...sin } = polo;
  assert.deepEqual(faltan(normalizar(sin), 0), ["los kilómetros", "el precio", "al menos una foto"]);
});

test("normalizar descarta lo que no encaja", () => {
  const d = normalizar({ ...polo, precio: "mucho", cambio: "raro", puntos: ["- Dos llaves", "Dos llaves"], inventado: 1 });
  assert.equal(d.precio, undefined);
  assert.equal(d.cambio, undefined);
  assert.equal(d.inventado, undefined);
  assert.deepEqual(d.puntos, ["Dos llaves"]);
  assert.throws(() => normalizar(null));
});

test("lo que la IA supone sin que se haya dicho no pasa", () => {
  const d = quitarSupuestos(normalizar(polo), "tiene un roce en la puerta y pegatina C");
  assert.equal(d.puertas, undefined);
  assert.equal(d.plazas, undefined);
  assert.equal(d.garantia_meses, undefined);
  assert.equal(d.etiqueta, "c");
  assert.equal(quitarSupuestos(normalizar(polo), "cinco puertas").puertas, 5);
});

test("dueños se escribe como lo entiende la web", () => {
  const { puntos } = normalizar({ ...polo, puntos: ["Único dueño", "2 dueños", "Tres propietarios"], garantia_meses: 0 });
  assert.deepEqual(puntos, ["Único propietario", "2 propietarios", "3 propietarios"]);
});

test("avisa siempre de datos aproximados y de combustible sin decir", () => {
  const d = normalizar(polo);
  assert.equal(dudasSeguras(d, ["Polo de gasolina, 211 mil kilómetros"]).dudas.length, 0);
  assert.match(dudasSeguras(d, ["gasolina, doscientos y pico mil"]).dudas[0], /aproximado/);
  assert.equal(dudasSeguras(d, ["gasolina, doscientos y pico mil", "son 211.000"]).dudas.length, 0);
  assert.match(dudasSeguras(d, ["un Polo"]).dudas[0], /¿Es gasolina\?/);
  assert.equal(dudasSeguras(d, ["un 1.4 TDI"]).dudas.length, 0);
});

test("título, resumen y esquema dentro de los límites", () => {
  const d = normalizar({ ...polo, dudas: Array.from({ length: 40 }, (_, i) => `¿Seguro del dato número ${i} del coche?`) });
  assert.equal(titulo(d), "Volkswagen Polo 2012");
  assert.ok(resumen(d, 2).length <= 900);
  const opcionales = Object.keys(ESQUEMA.properties).length - ESQUEMA.required.length;
  assert.ok(opcionales <= 24, "la API admite 24 campos opcionales");
});
