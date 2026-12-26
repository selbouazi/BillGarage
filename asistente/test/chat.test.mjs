/** Chat privado de la web: contraseña, fotos, audio y anuncio. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mundo } from "./mundo.mjs";

const JPG = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]);

async function web(opciones) {
  const w = await mundo(opciones);
  let sesion = "";
  w.pide = (ruta, body, cabeceras = {}) =>
    w.mf.dispatchFetch(`https://asistente.test/chat/api/${ruta}`, {
      method: body === undefined ? "GET" : "POST", body,
      headers: { Origin: "https://web.test", Authorization: `Bearer ${sesion}`, ...cabeceras },
    });
  w.entra = async (clave = "clave de prueba") => {
    const r = await w.pide("entrar", JSON.stringify({ clave }));
    const j = await r.json();
    if (j.sesion) sesion = j.sesion;
    return r.status;
  };
  w.manda = (tipo, body, id = crypto.randomUUID()) =>
    w.pide(`${tipo}?id=${id}`, body instanceof Uint8Array ? body : JSON.stringify(body));
  w.espera = async (cond) => {
    for (let i = 0; i < 200; i++) {
      const { mensajes, ocupado } = await (await w.pide("mensajes")).json();
      if (!ocupado && cond(mensajes)) return mensajes;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error("No ha pasado");
  };
  w.cambiaSesion = (s) => { sesion = s; };
  return w;
}

const caso = (nombre, opciones, fn) => test(nombre, async () => {
  const w = await web(opciones);
  try { await fn(w); } finally { await w.mf.dispose(); }
});

const conAnuncio = (ms) => ms.some((m) => m.anuncio);

caso("sin contraseña no se lee ni se envía nada", {}, async (w) => {
  assert.equal((await w.pide("mensajes")).status, 401);
  assert.equal((await w.manda("texto", { texto: "hola" })).status, 401);
  w.cambiaSesion(`${Date.now() + 1e9}.${"0".repeat(64)}`);
  assert.equal((await w.pide("mensajes")).status, 401, "sesión inventada");
  assert.equal(await w.entra("otra"), 401);
  assert.equal(await w.entra(), 200);
  assert.equal((await w.pide("mensajes")).status, 200);
});

caso("sin CHAT_CLAVE el chat queda cerrado", { CHAT_CLAVE: "" }, async (w) => {
  assert.equal(await w.entra(""), 503);
});

caso("frena a quien prueba contraseñas", {}, async (w) => {
  for (let i = 0; i < 10; i++) assert.equal(await w.entra("mal"), 401);
  assert.equal(await w.entra(), 429);
});

caso("solo la web puede leer las respuestas", {}, async (w) => {
  const permiso = async (Origin) => (await w.pide("mensajes", undefined, { Origin })).headers.get("access-control-allow-origin");
  assert.equal(await permiso("https://web.test"), "https://web.test");
  assert.equal(await permiso("https://mala.test"), null);
});

caso("sin Wallapop: fotos + audio → anuncio para copiar → siguiente coche", { WALLAPOP_REFRESH_TOKEN: "" }, async (w) => {
  await w.entra();
  const ids = [crypto.randomUUID(), crypto.randomUUID()];
  for (const id of ids) assert.equal((await w.manda("foto", JPG, id)).status, 200);
  await w.manda("foto", JPG, ids[0]); // reintento: no se duplica
  assert.equal((await w.manda("audio", new TextEncoder().encode("audio1"))).status, 200);
  const ms = await w.espera(conAnuncio);
  assert.match(ms.find((m) => m.voz).texto, /transcrito audio1/);
  const { anuncio, botones } = ms.at(-1);
  assert.equal(anuncio.titulo, "Volkswagen Polo 2012");
  assert.match(anuncio.descripcion, /^Se vende|GARANTIA/);
  assert.deepEqual(anuncio.fotos, ids);
  assert.deepEqual(botones.map((b) => b[1]), ["Siguiente coche", "Borrar"]);
  const foto = await w.mf.dispatchFetch(`https://asistente.test/foto/${ids[0]}.jpg`);
  assert.deepEqual(new Uint8Array(await foto.arrayBuffer()), JPG);
  await w.manda("boton", { boton: botones[0][0] });
  await w.espera((x) => /no se sube solo a Wallapop/.test(x.at(-1).texto));
  await w.manda("foto", JPG);
  const otro = await w.espera((x) => /^Tengo/.test(x.at(-1).texto));
  assert.match(otro.at(-1).texto, /Tengo 1 foto\./, "el coche anterior no se mezcla");
  assert.equal(w.creados.length + w.enviados.length, 0, "ni Wallapop ni WhatsApp");
});

caso("con Wallapop conectado publica al pulsar", {}, async (w) => {
  await w.entra();
  await w.manda("foto", JPG);
  await w.manda("texto", { texto: "un polo" });
  const ms = await w.espera(conAnuncio);
  assert.equal(w.creados.length, 0);
  await w.manda("boton", { boton: ms.at(-1).botones[0][0] });
  await w.espera((x) => /^Publicado/.test(x.at(-1).texto));
  assert.equal(w.creados.length, 1);
  assert.equal(w.enviados.length, 0);
});

caso("rechaza lo que no es una foto JPG y lo que no lleva id", {}, async (w) => {
  await w.entra();
  assert.equal((await w.manda("foto", new Uint8Array([1, 2, 3]))).status, 415);
  assert.equal((await w.manda("texto", { texto: "x" }, "../x")).status, 400);
});

const CLAVE = "clave-del-portal-de-wallapop";
const conecta = async (w, clave) => {
  const r = await w.pide("wallapop", JSON.stringify({ clave }));
  return [r.status, (await r.json()).error];
};
const conectado = async (w) => (await (await w.pide("mensajes")).json()).wallapop;

caso("conectar Wallapop desde el chat y publicar solo", { WALLAPOP_REFRESH_TOKEN: "", MODO_PUBLICACION: "auto" }, async (w) => {
  assert.equal((await w.pide("wallapop", JSON.stringify({ clave: CLAVE }))).status, 401, "sin contraseña no");
  await w.entra();
  assert.equal(await conectado(w), false);
  assert.equal((await conecta(w, "corta"))[0], 400);
  assert.match((await conecta(w, CLAVE))[1], /vale una sola vez/);
  assert.equal(await conectado(w), false, "una clave mala no cuenta como conectada");
  w.refresh = CLAVE;
  assert.deepEqual(await conecta(w, CLAVE), [200, undefined]);
  assert.equal(await conectado(w), true);
  await w.manda("foto", JPG);
  await w.manda("audio", new TextEncoder().encode("audio1"));
  const ms = await w.espera(conAnuncio); // no figura como ocupado en la cuenta atrás
  assert.match(ms.at(-1).texto, /Lo publico en 1 segundos/);
  await w.espera((x) => /^Publicado/.test(x.at(-1).texto));
  assert.equal(w.creados.length, 1);
  assert.equal(w.creados[0].item.price.cash_amount, 4500);
});

caso("una clave mala no estropea la conexión que ya había", {}, async (w) => {
  await w.entra();
  assert.equal((await conecta(w, CLAVE))[0], 422);
  assert.equal(await conectado(w), true);
});

caso("si el plan no incluye la API, lo dice", { WALLAPOP_REFRESH_TOKEN: "" }, async (w) => {
  await w.entra();
  w.refresh = CLAVE;
  w.sinPlan = true;
  const [status, error] = await conecta(w, CLAVE);
  assert.equal(status, 422);
  assert.match(error, /suscripción comercial/);
  assert.equal(await conectado(w), false);
});
