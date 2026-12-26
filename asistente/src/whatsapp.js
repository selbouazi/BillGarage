import { Buffer } from "node:buffer";

const LIMITE_TEXTO = 4000; // WhatsApp corta en 4096

/** Comprueba que el aviso lo firma Meta (cabecera X-Hub-Signature-256). */
export async function firmaValida(env, cuerpo, cabecera) {
  if (!env.WHATSAPP_APP_SECRET || !/^sha256=[0-9a-f]{64}$/.test(cabecera ?? "")) return false;
  const clave = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(env.WHATSAPP_APP_SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["verify"],
  );
  return crypto.subtle.verify("HMAC", clave, Buffer.from(cabecera.slice(7), "hex"), cuerpo);
}

/** Aviso de Meta → mensajes con solo lo que usamos. */
export function leerMensajes(aviso) {
  const crudos = (aviso.entry ?? []).flatMap((e) => (e.changes ?? []).flatMap((c) => c.value?.messages ?? []));
  return crudos.map((m) => {
    const base = { id: m.id, de: m.from, ts: Number(m.timestamp) || 0 };
    if (m.type === "text") return { ...base, tipo: "texto", texto: m.text.body };
    if (m.type === "audio") return { ...base, tipo: "audio", medio: m.audio.id };
    if (m.type === "image") return { ...base, tipo: "foto", medio: m.image.id, texto: m.image.caption };
    if (m.type === "document" && /^image\//.test(m.document.mime_type ?? "")) {
      return { ...base, tipo: "foto", medio: m.document.id, texto: m.document.caption };
    }
    if (m.type === "interactive") return { ...base, tipo: "boton", boton: m.interactive.button_reply?.id ?? "" };
    return { ...base, tipo: "otro" };
  });
}

async function graph(env, ruta, opciones) {
  const url = ruta.startsWith("https://") ? ruta : `https://graph.facebook.com/${env.GRAPH_VERSION}/${ruta}`;
  const r = await fetch(url, {
    ...opciones,
    headers: { Authorization: `Bearer ${env.WHATSAPP_TOKEN}`, "User-Agent": "asistente-anuncios/1.0", ...opciones?.headers },
  });
  if (!r.ok) throw new Error(`WhatsApp HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return r;
}

export async function descargar(env, medio) {
  const { url, mime_type } = await (await graph(env, medio)).json();
  return { bytes: await (await graph(env, url)).arrayBuffer(), tipo: mime_type };
}

const enviar = (env, para, mensaje) =>
  graph(env, `${env.WHATSAPP_PHONE_ID}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", to: para, ...mensaje }),
  });

export async function enviarTexto(env, para, texto) {
  for (let i = 0; i < texto.length; i += LIMITE_TEXTO) {
    await enviar(env, para, { type: "text", text: { body: texto.slice(i, i + LIMITE_TEXTO), preview_url: false } });
  }
}

/** botones: [[id, título de 20 caracteres como mucho], …] */
export const enviarBotones = (env, para, texto, botones) =>
  enviar(env, para, {
    type: "interactive",
    interactive: {
      type: "button",
      body: { text: texto },
      action: { buttons: botones.map(([id, title]) => ({ type: "reply", reply: { id, title } })) },
    },
  });
