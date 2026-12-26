import Anthropic from "@anthropic-ai/sdk";
import { Buffer } from "node:buffer";
import { dudasSeguras, ESQUEMA, normalizar, quitarSupuestos } from "./anuncio.js";

const INSTRUCCIONES = `Preparas anuncios de coches de ocasión para Bill Garage, un compraventa de El Vendrell. Recibes, en orden, las notas de voz transcritas y los textos que manda el vendedor sobre UN coche, y extraes sus datos.

- Usa solo lo que dice el vendedor. Si un dato no se menciona, omítelo: el programa se lo pedirá. La única deducción permitida es la carrocería a partir del modelo.
- Las notas posteriores corrigen a las anteriores: si cambia el precio, vale el último; si pide quitar algo, quítalo.
- La transcripción puede tener errores. Corrige los evidentes por contexto (marcas, modelos, motores: "polo uno cuatro" es Polo 1.4). Si una cifra importante como el precio, los kilómetros o el año queda ambigua o es poco creíble, pon lo más probable y añade una pregunta en "dudas".
- "puntos" y "equipamiento" son frases cortas sin punto final, como "Único propietario", "Revisión recién hecha", "Volante multifunción". La ITV se escribe "ITV Mayo 2027", con mes en letra y año. Los dueños, "Único propietario" o "2 propietarios".
- La etiqueta ambiental, la garantía y "no negociable" van en su campo, no en "puntos".
- No adornes: nada de "impecable" o "como nuevo" si no lo ha dicho.`;

/** Nota de voz → texto (Whisper en Workers AI). */
export async function transcribir(env, bytes) {
  const r = await env.AI.run("@cf/openai/whisper-large-v3-turbo", {
    audio: Buffer.from(bytes).toString("base64"),
    language: "es",
    vad_filter: true,
    initial_prompt:
      "Anuncio de un coche de ocasión: marca, modelo, año, kilómetros, caballos, TDI, HDi, ITV, embrague, distribución, etiqueta C, precio en euros.",
  });
  return (r.text ?? r.transcription_info?.text ?? "").trim();
}

/**
 * Notas del vendedor → datos del coche. MODELO decide quién lo hace:
 * "@cf/…" es una IA gratuita de Cloudflare; "claude-…", la API de Anthropic.
 */
export async function extraer(env, notas) {
  const texto = notas.map((n, i) => `<nota n="${i + 1}">\n${n}\n</nota>`).join("\n");
  const con = async (modelo) => {
    const json = await (modelo.startsWith("@cf/") ? conCloudflare : conClaude)(env, modelo, texto);
    const datos = normalizar(typeof json === "string" ? JSON.parse(json) : json);
    return dudasSeguras(quitarSupuestos(datos, texto), notas);
  };
  try {
    return await con(env.MODELO);
  } catch (e) {
    if (!env.MODELO_RESERVA) throw e;
    // Cloudflare retira modelos de vez en cuando: el asistente sigue con el otro.
    console.error(`${env.MODELO} ha fallado, uso la reserva:`, e.message);
    return con(env.MODELO_RESERVA);
  }
}

async function conCloudflare(env, modelo, texto) {
  const r = await env.AI.run(modelo, {
    messages: [
      {
        role: "system",
        content: `${INSTRUCCIONES}\n\nResponde solo con un objeto JSON que cumpla este esquema:\n${JSON.stringify(ESQUEMA)}`,
      },
      { role: "user", content: texto },
    ],
    response_format: { type: "json_schema", json_schema: ESQUEMA },
    max_tokens: 6000,
  });
  const opcion = r.choices?.[0];
  if (opcion?.finish_reason === "length") throw new Error("La IA se ha quedado a medias");
  const salida = r.response ?? opcion?.message?.content;
  // Algunos modelos envuelven el JSON en texto o en un bloque de código.
  return typeof salida === "string" ? salida.slice(salida.indexOf("{"), salida.lastIndexOf("}") + 1) : salida;
}

async function conClaude(env, modelo, texto) {
  const cliente = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
  const r = await cliente.beta.messages.create({
    model: modelo,
    max_tokens: 16000,
    system: INSTRUCCIONES,
    output_config: { effort: "medium", format: { type: "json_schema", schema: ESQUEMA } },
    // Si el modelo rechaza la petición por error, la API prueba con otro.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    messages: [
      { role: "user", content: texto },
    ],
  });
  if (r.stop_reason !== "end_turn") throw new Error(`IA sin respuesta útil: ${r.stop_reason}`);
  return r.content.findLast((b) => b.type === "text")?.text ?? "null";
}
