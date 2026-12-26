import { test } from "node:test";
import assert from "node:assert/strict";
import { Response } from "miniflare";
import { mundo, YO } from "./mundo.mjs";
import { polo } from "./fixtures/polo.mjs";

const espera = (ms) => new Promise((r) => setTimeout(r, ms));

test("asistente", { concurrency: 6 }, async (t) => {
  const caso = (nombre, opciones, fn) => t.test(nombre, async () => {
    const w = await mundo(opciones);
    try { await fn(w); } finally { await w.mf.dispose(); }
  });

  await Promise.all([
    caso("30 fotos + audio → un resumen → publicar → anuncio con todas las fotos en orden", {}, async (w) => {
      for (let i = 0; i < 30; i++) await w.foto(`foto${i}`);
      await w.audio("audio1");
      await w.listo();
      assert.equal(w.enviados.length, 2, "una descripción y un resumen, no 30 respuestas");
      assert.equal(w.creados.length, 0, "no publica sin permiso");
      assert.match(w.peticionesIA[0].messages[0].content, /transcrito audio1/);
      await w.pulsa(w.botones()[0]);
      await w.dice(/^Publicado/);
      const [{ item, main_image }] = w.creados;
      assert.equal(item.title, "Volkswagen Polo 2012");
      assert.deepEqual(item.price, { cash_amount: 4500, currency: "EUR" });
      assert.equal(item.category_leaf_id, "100");
      const urls = [main_image.url, ...w.fotos.map((f) => f.url)];
      const contenido = await Promise.all(urls.map(async (u) => {
        const r = await w.mf.dispatchFetch(u);
        assert.equal(r.headers.get("content-type"), "image/jpeg");
        return r.text();
      }));
      assert.deepEqual(contenido, Array.from({ length: 30 }, (_, i) => `foto${i}`));
      assert.deepEqual(w.fotos.map((f) => f.order), Array.from({ length: 29 }, (_, i) => i));
      assert.deepEqual(w.refrescos, ["R0"], "un solo uso del refresh token");
    }),

    caso("si falta el precio lo pide y una corrección lo completa", {}, async (w) => {
      const { precio, ...sin } = polo;
      w.datos = sin;
      await w.foto("foto0");
      await w.audio("audio1");
      await w.dice(/Me falta: el precio/);
      assert.equal(w.botones(), undefined);
      w.datos = polo;
      await w.texto("son 4500 euros");
      await w.listo();
      assert.match(w.peticionesIA[1].messages[0].content, /audio1[\s\S]*4500 euros/);
    }),

    caso("solo publica una vez: doble toque, aviso repetido y botón antiguo", {}, async (w) => {
      await w.foto("foto0");
      await w.audio("audio1");
      await w.listo();
      const viejo = w.botones()[0];
      await w.texto("cambia algo");
      await w.hasta(() => w.botones()[0] !== viejo, "segundo resumen");
      await w.pulsa(viejo);
      await w.dice(/resumen antiguo/);
      assert.equal(w.creados.length, 0);
      const m = { type: "interactive", interactive: { button_reply: { id: w.botones()[0] } } };
      await w.manda({ ...m, id: "wamid.x" });
      await w.manda({ ...m, id: "wamid.x" });
      await w.manda(m);
      await w.dice(/^Publicado/);
      await espera(1000);
      assert.equal(w.creados.length, 1);
    }),

    caso("respuesta dudosa de Wallapop: avisa y no repite", {}, async (w) => {
      w.alCrear = () => new Response("", { status: 502 });
      await w.foto("foto0");
      await w.audio("audio1");
      await w.listo();
      await w.pulsa(w.botones()[0]);
      await w.dice(/no me ha confirmado/);
      await espera(1000);
      assert.equal(w.creados.length, 1);
    }),

    caso("rechazo de Wallapop: lo explica y deja reintentar", {}, async (w) => {
      w.alCrear = () => Response.json({ code: "USER_LOCATION_MISSING", message: "x" }, { status: 400 });
      await w.foto("foto0");
      await w.audio("audio1");
      await w.listo();
      await w.pulsa(w.botones()[0]);
      await w.dice(/no tiene ubicación/);
      w.alCrear = null;
      await w.pulsa(w.botones()[0]);
      await w.dice(/^Publicado/);
    }),

    caso("clave de Wallapop caducada: avisa sin publicar", {}, async (w) => {
      w.tokenFalla = true;
      await w.foto("foto0");
      await w.audio("audio1");
      await w.listo();
      await w.pulsa(w.botones()[0]);
      await w.dice(/ha caducado/);
      assert.equal(w.creados.length, 0);
      await w.pulsa(w.botones()[0]);
      await espera(800);
      assert.equal(w.refrescos.length, 1, "no insiste con una clave muerta");
    }),

    caso("fotos: tope de Wallapop y plan lleno", {}, async (w) => {
      w.inactivo = true;
      w.alSubir = ({ order }) => order >= 2 ? Response.json({ code: "MAX_IMAGES_EXCEED" }, { status: 400 }) : null;
      for (let i = 0; i < 6; i++) await w.foto(`foto${i}`);
      await w.audio("audio1");
      await w.listo();
      await w.pulsa(w.botones()[0]);
      await w.dice(/OCULTO[\s\S]*3 foto\(s\)/);
    }),

    caso("una descarga que falla a la primera no pierde ni desordena fotos", {}, async (w) => {
      let fallos = 0;
      w.alDescargar = (id) => id === "foto1" && fallos++ === 0 ? new Response("", { status: 500 }) : null;
      for (let i = 0; i < 3; i++) await w.foto(`foto${i}`);
      await w.audio("audio1");
      await w.listo();
      assert.match(w.dicho().at(-1), /3 fotos/);
    }),

    caso("si la IA se cae avisa, y al escribir de nuevo sigue con lo guardado", {}, async (w) => {
      w.alPedirIA = () => Response.json({ type: "error", error: { type: "invalid_request_error", message: "saldo" } }, { status: 400 });
      await w.foto("foto0");
      await w.audio("audio1");
      await w.dice(/Algo ha fallado/);
      w.alPedirIA = null;
      await w.texto("sigue");
      await w.listo();
      assert.match(w.peticionesIA.at(-1).messages[0].content, /audio1/);
    }),

    caso("IA gratuita de Cloudflare: responde y, si la retiran, sigue la reserva", { MODELO: "@cf/retirado", MODELO_RESERVA: "@cf/chat" }, async (w) => {
      await w.foto("foto0");
      await w.audio("audio1");
      await w.listo();
      assert.match(w.dicho().at(-1), /Volkswagen Polo 2012/);
      assert.equal(w.peticionesIA.length, 0, "no llama a Anthropic");
    }),

    caso("cancelar empieza de cero", {}, async (w) => {
      await w.foto("foto0");
      await w.audio("audio1");
      await w.listo();
      await w.pulsa(w.botones()[1]);
      await w.dice(/^Borrado/);
      await w.foto("foto9");
      await w.dice(/Tengo 1 foto\./);
      assert.equal(w.creados.length, 0);
    }),

    caso("modo auto: publica solo tras la espera", { MODO_PUBLICACION: "auto" }, async (w) => {
      await w.foto("foto0");
      await w.audio("audio1");
      await w.listo();
      assert.equal(w.creados.length, 0);
      await w.dice(/^Publicado/);
      assert.equal(w.creados.length, 1);
    }),

    caso("modo auto: cancelar a tiempo lo para, y con dudas pide confirmación", { MODO_PUBLICACION: "auto" }, async (w) => {
      await w.foto("foto0");
      await w.audio("audio1");
      await w.listo();
      await w.pulsa(w.botones()[1]);
      await w.dice(/^Borrado/);
      w.datos = { ...polo, dudas: ["¿El precio es 4.500 €?"] };
      await w.foto("foto1");
      await w.audio("audio2");
      await w.dice(/Revisa esto[\s\S]*¿Lo publico\?/);
      await espera(1600);
      assert.equal(w.creados.length, 0);
    }),

    caso("seguridad: firma, remitentes, verificación y rutas", {}, async (w) => {
      assert.equal((await w.webhook({}, `sha256=${"0".repeat(64)}`)).status, 401);
      assert.equal((await w.webhook({}, "nada")).status, 401);
      assert.equal((await w.manda({ type: "text", text: { body: "hola" } }, "34999999999")).status, 200);
      await espera(700);
      assert.equal(w.enviados.length, 0, "a un desconocido no se le contesta");
      const privacidad = await w.mf.dispatchFetch("https://asistente.test/privacidad");
      assert.equal(privacidad.status, 200);
      assert.match(privacidad.headers.get("content-type"), /text\/html/);
      assert.match(await privacidad.text(), /Privacidad del asistente/);

      const ver = (t) => w.mf.dispatchFetch(`https://asistente.test/webhook?hub.mode=subscribe&hub.verify_token=${t}&hub.challenge=42`);
      assert.equal(await (await ver("verifica")).text(), "42");
      assert.equal((await ver("otra")).status, 403);
      assert.equal((await w.mf.dispatchFetch("https://asistente.test/foto/00000000-0000-0000-0000-000000000000.jpg")).status, 404);
      await w.texto("hola");
      await w.dice(/Mándame las fotos/);
      assert.equal(w.enviados[0].to, YO);
    }),
  ]);
});
