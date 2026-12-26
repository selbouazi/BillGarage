/**
 * API OFICIAL de Wallapop (Wallapop Connect, cuentas PRO), flujo de
 * "integrador directo": https://developers.wallapop.com
 */
import { DurableObject } from "cloudflare:workers";

const API = "https://connect.wallapop.com";
const TOKEN_URL = "https://iam.wallapop.com/realms/wallapop-connect/protocol/openid-connect/token";
const AGENTE = "asistente-anuncios/1.0";

/** Error con el código de Wallapop. status 0 = no hubo respuesta. */
export class ErrorWallapop extends Error {
  constructor(status, codigo, mensaje) {
    super(mensaje || codigo || `HTTP ${status}`);
    this.status = status;
    this.codigo = codigo;
  }
}

/**
 * Guarda la llave de Wallapop. Cada refresh token vale UNA vez, y repetir uno
 * usado anula la sesión entera. Por eso hay un único objeto que los
 * gasta de uno en uno y guarda el nuevo antes de devolver nada.
 */
export class TokenWallapop extends DurableObject {
  acceso() {
    this.enCurso ??= this.#acceso().finally(() => (this.enCurso = null));
    return this.enCurso;
  }

  /**
   * Clave pegada en el chat. Se prueba antes de guardarla: si no vale, sigue la
   * que hubiera. Nunca a la vez que otra renovación.
   */
  async conectar(refresh) {
    await this.enCurso;
    this.enCurso = this.#renovar({ semilla: this.env.WALLAPOP_REFRESH_TOKEN, refresh }, true).finally(() => (this.enCurso = null));
    return this.enCurso;
  }

  /** La cuenta entra pero no puede usar la API: se olvida. */
  async olvidar() {
    await this.ctx.storage.put("token", { semilla: this.env.WALLAPOP_REFRESH_TOKEN, caducado: true });
  }

  /** ¿Hay una clave guardada que no haya caducado? */
  async conectado() {
    const g = await this.ctx.storage.get("token");
    const semilla = this.env.WALLAPOP_REFRESH_TOKEN;
    return semilla && g?.semilla !== semilla ? true : Boolean(g && !g.caducado);
  }

  async #acceso() {
    const semilla = this.env.WALLAPOP_REFRESH_TOKEN;
    let g = await this.ctx.storage.get("token");
    // Un secreto distinto significa que alguien ha vuelto a entrar en el portal.
    if (semilla && g?.semilla !== semilla) g = { semilla, refresh: semilla };
    if (!g || g.caducado) return { caducado: true };
    if (g.acceso && g.caduca > Date.now() + 60_000) return { token: g.acceso };
    return this.#renovar(g);
  }

  async #renovar(g, nueva = false) {
    const r = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "User-Agent": AGENTE },
      body: new URLSearchParams({
        grant_type: "refresh_token", client_id: "DirectIntegration", refresh_token: g.refresh,
      }),
    });
    const j = await r.json().catch(() => ({}));
    if (r.ok && j.access_token && j.refresh_token) {
      await this.ctx.storage.put("token", {
        semilla: g.semilla, refresh: j.refresh_token,
        acceso: j.access_token, caduca: Date.now() + j.expires_in * 1000,
      });
      await this.ctx.storage.sync();
      return { token: j.access_token };
    }
    if (j.error === "invalid_grant") {
      if (!nueva) await this.ctx.storage.put("token", { ...g, caducado: true });
      return { caducado: true };
    }
    return { error: `Wallapop no renueva el acceso (HTTP ${r.status})` };
  }
}

const llavero = (env) => env.TOKEN_WALLAPOP.getByName("unico");

export const estaConectado = (env) => llavero(env).conectado();

/** Guarda la clave del portal y comprueba, solo leyendo, qué permite el plan. */
export async function conectar(env, clave) {
  const r = await llavero(env).conectar(clave);
  if (r.caducado) throw new ErrorWallapop(401, "CLAVE_NO_VALE");
  if (r.error) throw new ErrorWallapop(503, "", r.error);
  try {
    await pedir("/items/limits", { token: r.token });
  } catch (e) {
    if (e.status === 401 || e.status === 403) {
      await llavero(env).olvidar();
      throw new ErrorWallapop(e.status, "SIN_ACCESO");
    }
    throw e;
  }
}

export async function obtenerToken(env) {
  const r = await llavero(env).acceso();
  if (r.caducado) throw new ErrorWallapop(401, "SESION_CADUCADA");
  if (r.error) throw new ErrorWallapop(503, "", r.error);
  return r.token;
}

async function pedir(ruta, { token, metodo = "GET", cuerpo } = {}) {
  let r;
  try {
    r = await fetch(API + ruta, {
      method: metodo,
      headers: {
        "User-Agent": AGENTE, "Accept-Language": "es",
        ...(token && { Authorization: `Bearer ${token}` }),
        ...(cuerpo && { "Content-Type": "application/json" }),
      },
      body: cuerpo && JSON.stringify(cuerpo),
      signal: AbortSignal.timeout(60_000),
    });
  } catch (e) {
    throw new ErrorWallapop(0, "", `Wallapop no responde: ${e.message}`);
  }
  const t = await r.text();
  let j = {};
  try { j = t ? JSON.parse(t) : {}; } catch { /* respuesta que no es JSON */ }
  if (!r.ok) throw new ErrorWallapop(r.status, j.code, j.message);
  return j;
}

export const esquemaCoches = async (env) =>
  (await pedir(`/items/categories/${env.CATEGORIA_COCHES}/attributes`)).attributes;

export const crearAnuncio = async (token, item, fotoUrl) =>
  (await pedir("/items", { token, metodo: "POST", cuerpo: { item, main_image: { url: fotoUrl } } })).id;

export const subirFoto = (token, itemId, url, order) =>
  pedir(`/items/${itemId}/images`, { token, metodo: "POST", cuerpo: { url, order } });

export const verAnuncio = (token, itemId) => pedir(`/items/${itemId}`, { token });

/** Error de Wallapop → frase para el vendedor. */
export function explicar(e) {
  const frases = {
    SESION_CADUCADA:
      "La conexión con Wallapop ha caducado. Hay que volver a entrar en el portal de Wallapop y renovar la clave.",
    SIN_ACCESO:
      "La cuenta ha entrado, pero Wallapop no le deja usar la API. Hay que pedirles una suscripción comercial.",
    CLAVE_NO_VALE:
      "Wallapop no acepta esa clave. Cada una vale una sola vez: vuelve a entrar en el portal y copia la nueva entera.",
    USER_LOCATION_MISSING: "Tu perfil de Wallapop no tiene ubicación. Ponla en la app.",
    USER_UNAUTHORIZED: "Wallapop dice que esta cuenta no tiene permiso para publicar por aquí.",
    INVALID_IMAGE: "Wallapop no acepta la primera foto. Empieza de nuevo con otra.",
  };
  return frases[e.codigo] ?? `Wallapop ha rechazado el anuncio: ${e.message}`;
}
