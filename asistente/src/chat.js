/**
 * Chat propio (sin WhatsApp). La página es /chat de la web (src/pages/Chat.jsx)
 * y habla con esta API desde los dominios de WEB_ORIGENES:
 *
 *   POST /chat/api/entrar             { clave } → { sesion }, que va en Authorization
 *   GET  /chat/api/mensajes?desde=N   mensajes nuevos y si está trabajando
 *   POST /chat/api/texto?id=UUID      { texto }
 *   POST /chat/api/boton?id=UUID      { boton }
 *   POST /chat/api/foto?id=UUID       JPEG
 *   POST /chat/api/audio?id=UUID      grabación del navegador
 *   POST /chat/api/wallapop           { clave } del portal de Wallapop
 *
 * El id lo pone el navegador: reintentar un envío no lo duplica.
 */
import { transcribir } from "./ia.js";
import { conectar, ErrorWallapop, estaConectado, explicar } from "./wallapop.js";

const CONVERSACION = "web:principal";
const DIAS_SESION = 90;
const MB = 1024 * 1024;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const json = (cuerpo, status = 200) => Response.json(cuerpo, { status, headers: { "Cache-Control": "no-store" } });
const error = (texto, status) => json({ error: texto }, status);

const bytes = (t) => new TextEncoder().encode(t);

async function firmar(env, texto) {
  const clave = await crypto.subtle.importKey("raw", bytes(env.CHAT_CLAVE), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", clave, bytes(texto)));
}

const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

/** Compara firmas, que siempre miden lo mismo, sin dar pistas por el tiempo. */
async function iguales(env, a, b) {
  return crypto.subtle.timingSafeEqual(await firmar(env, a), await firmar(env, b));
}

/** La sesión caduca sola y deja de valer si se cambia CHAT_CLAVE. */
async function sesionValida(env, req) {
  const [caduca, firma] = (req.headers.get("Authorization") ?? "").replace(/^Bearer /, "").split(".");
  if (!firma || !(Number(caduca) > Date.now())) return false;
  return iguales(env, firma, hex(await firmar(env, `sesion:${caduca}`)));
}

/** Lee el cuerpo sin pasar del límite. null si se pasa o está vacío. */
async function leerCuerpo(req, limite) {
  if (Number(req.headers.get("Content-Length")) > limite) return null;
  const b = await req.arrayBuffer();
  return b.byteLength && b.byteLength <= limite ? b : null;
}

const leerJson = (req) => req.json().then((x) => x ?? {}, () => ({}));

/** Permiso para que la web lea las respuestas desde su dominio. */
export function conCors(env, req, r) {
  const origen = req.headers.get("Origin");
  if (origen && (env.WEB_ORIGENES ?? "").split(",").includes(origen)) {
    r.headers.set("Access-Control-Allow-Origin", origen);
    r.headers.set("Access-Control-Allow-Headers", "Authorization, Content-Type");
    r.headers.set("Access-Control-Max-Age", "86400");
  }
  r.headers.append("Vary", "Origin");
  return r;
}

export async function chat(req, env, url) {
  if (req.method === "OPTIONS") return new Response(null, { status: 204 });
  if (!env.CHAT_CLAVE) return error("El chat aún no tiene contraseña (CHAT_CLAVE).", 503);
  const ruta = url.pathname.slice("/chat/api/".length);
  const conversacion = env.CONVERSACION.getByName(CONVERSACION);

  if (ruta === "entrar" && req.method === "POST") {
    const ip = req.headers.get("CF-Connecting-IP") ?? "local";
    if (!(await conversacion.puedeIntentar(ip))) return error("Demasiados intentos. Espera 15 minutos.", 429);
    const { clave } = await leerJson(req);
    if (!(await iguales(env, String(clave ?? ""), env.CHAT_CLAVE))) return error("Contraseña incorrecta.", 401);
    await conversacion.olvidarIntentos(ip);
    const caduca = Date.now() + DIAS_SESION * 24 * 3600 * 1000;
    return json({ sesion: `${caduca}.${hex(await firmar(env, `sesion:${caduca}`))}` });
  }

  if (!(await sesionValida(env, req))) return error("Entra con tu contraseña.", 401);

  if (ruta === "mensajes" && req.method === "GET") {
    const [historial, wallapop] = await Promise.all([
      conversacion.historial(Number(url.searchParams.get("desde")) || 0), estaConectado(env),
    ]);
    return json({ ...historial, wallapop });
  }
  if (req.method !== "POST") return error("No existe", 404);

  if (ruta === "wallapop") {
    const clave = String((await leerJson(req)).clave ?? "").trim();
    if (!/^[\w.-]{20,8000}$/.test(clave)) return error("Eso no parece la clave de Wallapop. Cópiala entera del portal.", 400);
    try {
      await conectar(env, clave);
      return json({ ok: true });
    } catch (e) {
      if (!(e instanceof ErrorWallapop)) throw e;
      console.error("No se pudo conectar Wallapop:", e.status, e.codigo);
      return error(explicar(e), 422);
    }
  }

  const id = url.searchParams.get("id") ?? "";
  if (!UUID.test(id)) return error("Falta el identificador", 400);
  const recibir = async (m) => {
    await conversacion.recibir({ id, de: CONVERSACION, ts: Math.floor(Date.now() / 1000), ...m }, url.origin);
    return json({ ok: true });
  };

  if (ruta === "texto") {
    const texto = String((await leerJson(req)).texto ?? "").trim().slice(0, 4000);
    return texto ? recibir({ tipo: "texto", texto }) : error("El mensaje está vacío", 400);
  }

  if (ruta === "boton") return recibir({ tipo: "boton", boton: String((await leerJson(req)).boton ?? "").slice(0, 100) });

  if (ruta === "foto") {
    const foto = await leerCuerpo(req, 8 * MB);
    if (!foto) return error("La foto está vacía o pesa demasiado", 413);
    const [a, b, c] = new Uint8Array(foto);
    if (a !== 0xff || b !== 0xd8 || c !== 0xff) return error("La foto no es JPG", 415);
    await env.FOTOS.put(id, foto, { expirationTtl: 7 * 24 * 3600 });
    return recibir({ tipo: "foto", clave: id });
  }

  if (ruta === "audio") {
    const audio = await leerCuerpo(req, 10 * MB);
    if (!audio) return error("El audio está vacío o es demasiado largo", 413);
    let texto;
    try {
      texto = await transcribir(env, audio);
    } catch (e) {
      console.error("No se pudo transcribir:", e.message);
      return error("No he podido escuchar el audio. Prueba otra vez o escríbelo.", 502);
    }
    if (!texto) return error("No se oye nada en el audio. ¿Lo repites?", 422);
    return recibir({ tipo: "texto", texto, voz: true });
  }

  return error("No existe", 404);
}
