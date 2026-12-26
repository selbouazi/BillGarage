/** Worker real en workerd (Miniflare) con WhatsApp, IA y Wallapop simulados. */
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { convertV4MiniflareOptions, Miniflare, Response } from "miniflare";
import { polo } from "./fixtures/polo.mjs";

const leer = (r) => readFileSync(new URL(r, import.meta.url), "utf8");
const esquema = leer("./fixtures/atributos-coches.json");
export const YO = "34600000001";

export async function mundo(opciones = {}) {
  const w = {
    enviados: [], creados: [], fotos: [], refrescos: [], peticionesIA: [],
    datos: polo, refresh: "R0", tokenFalla: false,
    alCrear: null, alSubir: null, alDescargar: null, alPedirIA: null, inactivo: false,
  };
  const json = (x, status = 200) => Response.json(x, { status });

  async function fuera(req) {
    const u = new URL(req.url);
    const auth = req.headers.get("authorization");
    if (u.host === "graph.facebook.com" && u.pathname.endsWith("/messages")) {
      w.enviados.push(await req.json());
      return json({});
    }
    if (u.host === "graph.facebook.com") {
      const id = u.pathname.split("/").pop();
      return json({ url: `https://lookaside.fbsbx.com/${id}`, mime_type: id.startsWith("audio") ? "audio/ogg; codecs=opus" : id.startsWith("png") ? "image/png" : "image/jpeg" });
    }
    if (u.host === "lookaside.fbsbx.com") {
      if (auth !== "Bearer wa") return json({}, 401);
      return w.alDescargar?.(u.pathname.slice(1)) ?? new Response(u.pathname.slice(1));
    }
    if (u.host === "api.anthropic.com") {
      w.peticionesIA.push(await req.json());
      const especial = w.alPedirIA?.();
      if (especial) return especial;
      return json({ id: "m", type: "message", role: "assistant", model: "x", stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(w.datos) }], usage: {} });
    }
    if (u.host === "iam.wallapop.com") {
      const usado = new URLSearchParams(await req.text()).get("refresh_token");
      w.refrescos.push(usado);
      if (w.tokenFalla || usado !== w.refresh) return json({ error: "invalid_grant" }, 400);
      w.refresh = `R${w.refrescos.length}`;
      return json({ access_token: "acceso", refresh_token: w.refresh, expires_in: 300 });
    }
    if (u.host === "connect.wallapop.com") {
      if (u.pathname.endsWith("/attributes")) return new Response(esquema);
      if (auth !== "Bearer acceso") return json({ code: "USER_UNAUTHORIZED" }, 401);
      if (u.pathname === "/items/limits") return w.sinPlan ? json({ code: "FORBIDDEN" }, 403) : json([]);
      if (u.pathname === "/items") {
        w.creados.push(await req.json());
        return w.alCrear?.() ?? json({ id: "item1" }, 201);
      }
      if (u.pathname === "/items/item1/images") {
        const cuerpo = await req.json();
        const especial = w.alSubir?.(cuerpo);
        if (especial) return especial;
        w.fotos.push(cuerpo);
        return json({ id: "f" }, 201);
      }
      if (u.pathname === "/items/item1") return json({ id: "item1", ...(w.inactivo && { inactive: { flag: true } }) });
    }
    throw new Error(`Petición inesperada: ${req.url}`);
  }

  const mf = new Miniflare(convertV4MiniflareOptions({
    workers: [
      {
        name: "asistente", modules: [{ type: "ESModule", path: "index.js", contents: leer("../.build/index.js") }],
        compatibilityDate: "2026-12-01", compatibilityFlags: ["nodejs_compat"],
        bindings: {
          MODO_PUBLICACION: "confirmar", ESPERA_SEGUNDOS: "0.3", ESPERA_WEB_SEGUNDOS: "0.3", CHAT_CLAVE: "clave de prueba", WEB_ORIGENES: "https://web.test", ESPERA_AUTO_SEGUNDOS: "1", MODELO: "claude-opus-5-6",
          GRAPH_VERSION: "v27.0", CATEGORIA_COCHES: "100", WHATSAPP_TOKEN: "wa", WHATSAPP_PHONE_ID: "123",
          WHATSAPP_APP_SECRET: "secreto", WHATSAPP_VERIFY_TOKEN: "verifica", TELEFONOS_AUTORIZADOS: `+${YO}, 34600000002`,
          ANTHROPIC_API_KEY: "k", WALLAPOP_REFRESH_TOKEN: "R0", ...opciones,
        },
        kvNamespaces: ["FOTOS"],
        durableObjects: {
          CONVERSACION: { className: "Conversacion", useSQLite: true },
          TOKEN_WALLAPOP: { className: "TokenWallapop", useSQLite: true },
        },
        serviceBindings: { AI: { name: "ia", entrypoint: "IA" } },
        outboundService: fuera,
      },
      {
        name: "ia", modules: true, compatibilityDate: "2026-12-01",
        script: `import { WorkerEntrypoint } from "cloudflare:workers";
          export class IA extends WorkerEntrypoint { run(modelo, { audio }) {
            if (audio) return { text: "transcrito " + atob(audio) + " gasolina, cinco puertas, garantia, pegatina" };
            if (modelo.includes("retirado")) throw new Error("5028: deprecated");
            const json = ${JSON.stringify(JSON.stringify(polo))};
            return modelo.includes("chat") ? { choices: [{ finish_reason: "stop", message: { content: "Aquí va:\\n" + json } }] } : { response: JSON.parse(json) };
          } }
          export default {};`,
      },
    ],
  }));

  let n = 0;
  w.mf = mf;
  w.webhook = (cuerpo, firma) => {
    const body = JSON.stringify(cuerpo);
    return mf.dispatchFetch("https://asistente.test/webhook", {
      method: "POST", body,
      headers: { "X-Hub-Signature-256": firma ?? `sha256=${createHmac("sha256", "secreto").update(body).digest("hex")}` },
    });
  };
  const sobre = (messages) => ({ entry: [{ changes: [{ value: { messages } }] }] });
  w.manda = (m, de = YO) => w.webhook(sobre([{ from: de, id: m.id ?? `wamid.${++n}`, timestamp: String(1000 + n), ...m }]));
  w.foto = (id) => w.manda({ type: "image", image: { id } });
  w.audio = (id) => w.manda({ type: "audio", audio: { id } });
  w.texto = (body) => w.manda({ type: "text", text: { body } });
  w.pulsa = (id) => w.manda({ type: "interactive", interactive: { button_reply: { id } } });
  w.botones = () => w.enviados.filter((m) => m.type === "interactive").at(-1)?.interactive.action.buttons.map((b) => b.reply.id);
  w.dicho = () => w.enviados.map((m) => m.text?.body ?? m.interactive.body.text);
  w.hasta = async (cond, que) => {
    for (let i = 0; i < 400; i++) {
      if (cond()) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`No ha pasado: ${que}\n${JSON.stringify(w.dicho(), null, 1)}`);
  };
  w.listo = () => w.hasta(() => w.botones(), "resumen con botones");
  w.dice = (re) => w.hasta(() => w.dicho().some((t) => re.test(t)), `mensaje ${re}`);
  return w;
}
