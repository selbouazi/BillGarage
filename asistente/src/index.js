/**
 * Asistente de anuncios de Bill Garage.
 * WhatsApp (audio + fotos) → transcripción → datos → anuncio en Wallapop.
 *
 *   GET  /webhook          verificación de Meta
 *   POST /webhook          mensajes de WhatsApp (firmados)
 *   GET  /foto/<id>.jpg    fotos temporales que descarga Wallapop
 *   /chat/api/*            API del chat privado de la web (chat.js)
 *   GET  /privacidad       política de privacidad que exige Meta
 */
import { chat, conCors } from "./chat.js";
import { firmaValida, leerMensajes } from "./whatsapp.js";
import { PRIVACIDAD } from "./privacidad.js";
import { estaConectado, obtenerToken } from "./wallapop.js";

export { Conversacion } from "./conversacion.js";
export { TokenWallapop } from "./wallapop.js";

const autorizado = (env, tel) =>
  Boolean(tel) && (env.TELEFONOS_AUTORIZADOS ?? "").split(",").map((t) => t.replace(/\D/g, "")).includes(tel);

export default {
  async fetch(req, env) {
    const url = new URL(req.url);

    const foto = url.pathname.match(/^\/foto\/([0-9a-f-]{36})\.jpg$/);
    if (foto && (req.method === "GET" || req.method === "HEAD")) {
      const datos = await env.FOTOS.get(foto[1], "arrayBuffer");
      if (!datos) return new Response("No existe", { status: 404 });
      return conCors(env, req, new Response(datos, { headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=86400", "X-Robots-Tag": "noindex" } }));
    }

    if (url.pathname.startsWith("/chat/api/")) return conCors(env, req, await chat(req, env, url));

    if (url.pathname === "/privacidad") {
      return new Response(PRIVACIDAD, { headers: { "Content-Type": "text/html; charset=utf-8" } });
    }

    if (url.pathname !== "/webhook") return new Response("No existe", { status: 404 });

    if (req.method === "GET") {
      const ok = env.WHATSAPP_VERIFY_TOKEN &&
        url.searchParams.get("hub.mode") === "subscribe" &&
        url.searchParams.get("hub.verify_token") === env.WHATSAPP_VERIFY_TOKEN;
      return ok ? new Response(url.searchParams.get("hub.challenge")) : new Response("No", { status: 403 });
    }

    const cuerpo = await req.arrayBuffer();
    if (!(await firmaValida(env, cuerpo, req.headers.get("X-Hub-Signature-256")))) {
      return new Response("Firma no válida", { status: 401 });
    }
    for (const m of leerMensajes(JSON.parse(new TextDecoder().decode(cuerpo)))) {
      // Cualquiera puede escribir al número; solo los autorizados publican.
      if (!autorizado(env, m.de)) {
        console.warn("Mensaje ignorado: remitente no autorizado");
        continue;
      }
      await env.CONVERSACION.getByName(m.de).recibir(m, url.origin);
    }
    return new Response("ok");
  },

  async scheduled(_evento, env) {
    if (!(await estaConectado(env))) return; // aún sin cuenta conectada
    await obtenerToken(env); // si falla, el cron sale en rojo en Cloudflare
  },
};
