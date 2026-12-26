/**
 * Una conversación por teléfono, más la del chat web (teléfono "web:…"), que
 * guarda aquí sus mensajes en vez de mandarlos a WhatsApp. `recibir` solo apunta el mensaje y programa
 * una alarma; todo el trabajo lo hace la alarma, que es la única que escribe
 * el estado. Así 30 fotos seguidas producen una sola respuesta.
 *
 * Fases: recogiendo → revision → publicando → (vuelta a empezar)
 */
import { DurableObject } from "cloudflare:workers";
import { atributos, descripcion, faltan, resumen, titulo } from "./anuncio.js";
import { extraer, transcribir } from "./ia.js";
import { descargar, enviarBotones, enviarTexto } from "./whatsapp.js";
import { crearAnuncio, ErrorWallapop, esquemaCoches, estaConectado, explicar, obtenerToken, subirFoto, verAnuncio } from "./wallapop.js";

const FOTOS_POR_PASO = 12; // el plan gratuito permite 50 peticiones por ejecución
const MAX_INTENTOS = 3;
const SIETE_DIAS = 7 * 24 * 3600;
const MAX_CHAT = 300; // mensajes del chat web que se conservan
const MAX_CLAVES = 10; // claves erróneas por IP…
const CUARTO_DE_HORA = 15 * 60 * 1000; // …en este tiempo
const AYUDA =
  "Mándame las fotos del coche y un audio con los datos: marca, modelo, motor, año, kilómetros, caballos, " +
  "combustible, cambio, precio, estado y equipamiento.\n\nLa primera foto será la portada. " +
  "Escribe *cancelar* para empezar de cero.";

const claveChat = (n) => `chat:${String(Math.max(0, n)).padStart(9, "0")}`;

const nuevo = () => ({
  id: crypto.randomUUID(), fase: "recogiendo", version: 0,
  medios: [], fotos: [], notas: [], avisos: [],
  datos: null, porExtraer: false, porResponder: false,
  autoEn: null, enviado: false, itemId: null, subidas: 0, fallidas: 0, intentos: 0,
});

export class Conversacion extends DurableObject {
  async recibir(m, origen) {
    const s = this.ctx.storage;
    if (await s.get(`visto:${m.id}`)) return; // Meta repite avisos
    const n = ((await s.get("contador")) ?? 0) + 1;
    s.put({
      contador: n, origen, telefono: m.de, [`visto:${m.id}`]: Date.now(),
      [`entrada:${String(m.ts).padStart(12, "0")}:${String(n).padStart(9, "0")}`]: m,
    });
    const web = m.de.startsWith("web:");
    if (web && m.tipo !== "boton") await this.#apuntar({ id: m.id, mio: true, texto: m.texto, voz: m.voz, foto: m.clave });
    const espera = m.tipo === "boton" ? 0 : Number(web ? this.env.ESPERA_WEB_SEGUNDOS : this.env.ESPERA_SEGUNDOS) * 1000;
    await s.setAlarm(Date.now() + espera);
  }

  /** Mensajes del chat web posteriores a `desde`. */
  async historial(desde) {
    const s = this.ctx.storage;
    const mensajes = [...(await s.list({ prefix: "chat:", startAfter: claveChat(desde) })).values()];
    // La cuenta atrás de la publicación automática no es estar trabajando.
    const esperando = (await s.get("estado"))?.autoEn && !(await s.list({ prefix: "entrada:", limit: 1 })).size;
    const ocupado = Boolean(this.trabajando) || (!esperando && (await s.getAlarm()) != null);
    return { mensajes, ocupado };
  }

  async #apuntar(mensaje) {
    const s = this.ctx.storage;
    const n = ((await s.get("ultimoChat")) ?? 0) + 1;
    s.put({ ultimoChat: n, [claveChat(n)]: { n, ts: Date.now(), ...mensaje } });
    s.delete(claveChat(n - MAX_CHAT));
  }

  /** Freno a quien pruebe claves del chat web. */
  async puedeIntentar(ip) {
    const s = this.ctx.storage;
    const ahora = Date.now();
    let i = await s.get(`clave:${ip}`);
    if (!i || i.hasta < ahora) i = { veces: 0, hasta: ahora + CUARTO_DE_HORA };
    if (i.veces >= MAX_CLAVES) return false;
    i.veces += 1;
    await s.put(`clave:${ip}`, i);
    return true;
  }

  async olvidarIntentos(ip) {
    await this.ctx.storage.delete(`clave:${ip}`);
  }

  async alarm() {
    this.trabajando = true;
    try {
      await this.#trabajar();
    } finally {
      this.trabajando = false;
    }
  }

  async #trabajar() {
    const e = (await this.ctx.storage.get("estado")) ?? nuevo();
    this.telefono = await this.ctx.storage.get("telefono");
    try {
      await this.#paso(e);
      e.intentos = 0;
      if (e.autoEn) await this.#seguir(Math.max(0, e.autoEn - Date.now()));
    } catch (err) {
      console.error(`Fallo en fase ${e.fase}:`, err.message);
      e.intentos += 1;
      if (e.intentos < MAX_INTENTOS) await this.#seguir(5000 * e.intentos);
      else await this.#rendirse(e);
    }
    await this.#guardar(e);
  }

  #guardar(e) {
    return this.ctx.storage.put("estado", e);
  }

  /**
   * Programa otro paso sin retrasar uno que ya estuviera antes. Nunca para el
   * mismo milisegundo que la alarma en curso: al acabar esta, se borraría.
   */
  async #seguir(ms = 0) {
    const cuando = Date.now() + Math.max(ms, 25);
    const ya = await this.ctx.storage.getAlarm();
    if (ya == null || ya > cuando) await this.ctx.storage.setAlarm(cuando);
  }

  get #web() {
    return this.telefono.startsWith("web:");
  }

  #decir(texto) {
    return this.#web ? this.#apuntar({ texto }) : enviarTexto(this.env, this.telefono, texto);
  }

  /** anuncio: solo lo usa el chat web, para copiar el texto y guardar las fotos. */
  #preguntar(texto, botones, anuncio) {
    return this.#web
      ? this.#apuntar({ texto, botones, anuncio })
      : enviarBotones(this.env, this.telefono, texto.slice(0, 1024), botones);
  }

  async #paso(e) {
    if (e.fase === "publicando") return this.#publicar(e);

    const accion = await this.#leerEntrada(e);
    if (accion === "cancelar") {
      Object.assign(e, nuevo());
      return this.#decir("Borrado. Cuando quieras, mándame las fotos y el audio del siguiente coche.");
    }
    if (accion === "listo") {
      Object.assign(e, nuevo());
      return this.#decir("Vamos con el siguiente coche: mándame las fotos y el audio.\n\nEl anterior no se sube solo a Wallapop. Si aún no lo has pegado allí, tienes su anuncio más arriba.");
    }
    if (accion === "ayuda") return this.#decir(AYUDA);
    if (accion === "antiguo") return this.#decir("Ese botón es de un resumen antiguo. Usa el último que te he mandado.");

    if (e.medios.length) {
      await this.#procesarMedios(e);
      if (e.medios.length) return this.#seguir();
    }

    if (accion === "publicar" && !e.porExtraer && !e.porResponder) return this.#empezarAPublicar(e);

    if (e.porExtraer) {
      e.datos = await extraer(this.env, e.notas);
      e.porExtraer = false;
      e.porResponder = true;
      await this.#guardar(e);
    }
    if (e.porResponder) return this.#responder(e);

    // Con margen: una alarma que salta unos ms antes y se repite a la misma hora se pierde.
    if (e.autoEn && Date.now() >= e.autoEn - 100) return this.#empezarAPublicar(e);
  }

  /** Vacía la bandeja en el estado y devuelve la acción pedida, si la hay. */
  async #leerEntrada(e) {
    const s = this.ctx.storage;
    const entrada = await s.list({ prefix: "entrada:" });
    if (entrada.size === 0) return null;
    let accion = null;
    for (const m of entrada.values()) {
      const texto = m.texto?.trim();
      if (m.tipo === "boton") {
        const [que, id, version] = m.boton.split("|");
        accion = id === e.id && Number(version) === e.version ? que : "antiguo";
        if (accion === "cancelar" || accion === "listo") Object.assign(e, nuevo());
        continue;
      }
      if (m.tipo === "texto" && /^(cancelar|borrar|empezar de nuevo)[.!]?$/i.test(texto)) {
        Object.assign(e, nuevo()); // lo que venga después ya es del coche nuevo
        accion = "cancelar";
        continue;
      }
      if (m.tipo === "texto" && /^(hola|ayuda|buenas|buenos d[ií]as)[.!?]?$/i.test(texto)) {
        accion ??= "ayuda";
        continue;
      }
      if (m.tipo === "otro") {
        e.avisos.push("Solo entiendo fotos, audios y texto; lo demás lo he ignorado.");
        e.porResponder = true;
        continue;
      }
      accion = null; // tras un botón ha llegado algo más: manda lo último
      if (m.clave) {
        e.fotos.push(m.clave); // el chat web ya la ha guardado
        e.porResponder = true;
      } else if (m.tipo === "foto" || m.tipo === "audio") e.medios.push({ tipo: m.tipo, medio: m.medio, intentos: 0 });
      if (texto) {
        e.notas.push(texto);
        e.porExtraer = true;
      }
      e.autoEn = null;
    }
    // Estado y bandeja se guardan juntos: ni se pierde ni se repite un mensaje.
    s.put("estado", e);
    for (let claves = [...entrada.keys()]; claves.length; ) s.delete(claves.splice(0, 128));
    await this.#olvidarVistos();
    return accion;
  }

  async #olvidarVistos() {
    const s = this.ctx.storage;
    const limite = Date.now() - SIETE_DIAS * 1000;
    const viejos = [...(await s.list({ prefix: "visto:" }))].filter(([, t]) => t < limite).map(([k]) => k);
    while (viejos.length) s.delete(viejos.splice(0, 128));
  }

  async #procesarMedios(e) {
    for (const m of e.medios.slice(0, FOTOS_POR_PASO)) {
      try {
        const { bytes, tipo } = await descargar(this.env, m.medio);
        if (m.tipo === "audio") {
          const t = await transcribir(this.env, bytes);
          if (t) {
            e.notas.push(t);
            e.porExtraer = true;
          } else {
            e.avisos.push("No se oye nada en un audio. ¿Lo repites?");
          }
        } else if (tipo?.startsWith("image/jpeg")) {
          const clave = crypto.randomUUID();
          await this.env.FOTOS.put(clave, bytes, { expirationTtl: SIETE_DIAS });
          e.fotos.push(clave);
        } else {
          e.avisos.push("Una imagen no es JPG y Wallapop no la acepta. Mándala como foto normal.");
        }
        e.porResponder = true;
      } catch (err) {
        console.error(`Fallo con un medio (${m.tipo}):`, err.message);
        m.intentos += 1;
        if (m.intentos < MAX_INTENTOS) {
          await this.#guardar(e);
          throw err; // se reintenta desde este mismo, para no desordenar las fotos
        }
        e.avisos.push(m.tipo === "audio" ? "No he podido escuchar un audio. ¿Lo repites?" : "No he podido descargar una foto. ¿La mandas otra vez?");
        e.porResponder = true;
      }
      e.medios.shift();
      e.intentos = 0;
      await this.#guardar(e);
    }
  }

  async #responder(e) {
    // Si han llegado más mensajes mientras tanto, se contesta a todo junto.
    if ((await this.ctx.storage.list({ prefix: "entrada:", limit: 1 })).size) return;

    const avisos = [...new Set(e.avisos)].join("\n");
    const n = e.fotos.length;
    e.version += 1;
    e.autoEn = null;

    if (!e.datos) {
      await this.#decir([avisos, n ? `Tengo ${n} foto${n === 1 ? "" : "s"}. Ahora mándame un audio con los datos del coche.` : AYUDA].filter(Boolean).join("\n\n"));
    } else {
      const huecos = faltan(e.datos, n);
      if (huecos.length) {
        e.fase = "recogiendo";
        await this.#decir([avisos, `Me falta: ${huecos.join(", ")}.`, ...e.datos.dudas, huecos.length === 1 && !n ? "" : "Dímelo en un audio o por escrito."].filter(Boolean).join("\n\n"));
      } else {
        e.fase = "revision";
        const anuncio = { titulo: titulo(e.datos), precio: e.datos.precio, descripcion: descripcion(e.datos), fotos: e.fotos };
        const boton = (que, texto) => [`${que}|${e.id}|${e.version}`, texto];
        if (this.#web && !(await estaConectado(this.env))) {
          // Sin cuenta de Wallapop conectada: el anuncio se copia a mano.
          await this.#preguntar(
            [avisos, resumen(e.datos, n), "Todavía no está en Wallapop: copia el texto, guarda las fotos y súbelo allí. Para cambiar algo, dímelo en un audio o por escrito."].filter(Boolean).join("\n\n"),
            [boton("listo", "Siguiente coche"), boton("cancelar", "Borrar")], anuncio,
          );
          e.avisos = [];
          e.porResponder = false;
          return;
        }
        const auto = this.env.MODO_PUBLICACION === "auto" && e.datos.dudas.length === 0;
        const espera = Number(this.env.ESPERA_AUTO_SEGUNDOS);
        if (!this.#web) await this.#decir(anuncio.descripcion);
        await this.#preguntar(
          [avisos, resumen(e.datos, n), auto ? `Lo publico en ${espera} segundos si no me dices nada.` : "¿Lo publico? Para cambiar algo, dímelo en un audio o por escrito."].filter(Boolean).join("\n\n"),
          [boton("publicar", auto ? "Publicar ya" : "Publicar"), boton("cancelar", "Cancelar")], anuncio,
        );
        if (auto) e.autoEn = Date.now() + espera * 1000;
      }
    }
    e.avisos = [];
    e.porResponder = false;
  }

  async #empezarAPublicar(e) {
    e.autoEn = null;
    if (e.fase !== "revision") return;
    e.fase = "publicando";
    await this.#guardar(e);
    await this.#seguir();
  }

  async #publicar(e) {
    if (e.itemId) return this.#subirFotos(e);

    if (e.enviado) {
      // Se cortó justo al publicar: repetirlo podría duplicar el anuncio.
      return this.#dudoso(e);
    }
    let token, item;
    try {
      const { atributos: attributes, problemas } = atributos(e.datos, await esquemaCoches(this.env), e.id);
      if (problemas.length) return this.#volverARevision(e, `No puedo publicarlo todavía:\n${problemas.join("\n")}`);
      token = await obtenerToken(this.env);
      item = {
        category_leaf_id: this.env.CATEGORIA_COCHES,
        title: titulo(e.datos), description: descripcion(e.datos),
        price: { cash_amount: e.datos.precio, currency: "EUR" }, attributes,
      };
    } catch (err) {
      if (err.codigo === "SESION_CADUCADA") return this.#volverARevision(e, explicar(err));
      throw err; // aún no se ha enviado nada: se puede reintentar
    }

    e.enviado = true;
    await this.#guardar(e);
    await this.ctx.storage.sync();
    try {
      e.itemId = await crearAnuncio(token, item, await this.#urlFoto(e.fotos[0]));
      if (!e.itemId) return this.#dudoso(e);
    } catch (err) {
      const rechazado = err instanceof ErrorWallapop && err.status >= 400 && err.status < 500;
      if (!rechazado) return this.#dudoso(e);
      e.enviado = false;
      return this.#volverARevision(e, explicar(err));
    }
    await this.#guardar(e);
    await this.#seguir();
  }

  async #urlFoto(clave) {
    return `${await this.ctx.storage.get("origen")}/foto/${clave}.jpg`;
  }

  async #subirFotos(e) {
    const token = await obtenerToken(this.env);
    const resto = e.fotos.slice(1);
    for (let hechas = 0; e.subidas < resto.length && hechas < FOTOS_POR_PASO; hechas++) {
      try {
        await subirFoto(token, e.itemId, await this.#urlFoto(resto[e.subidas]), e.subidas - e.fallidas);
      } catch (err) {
        if (err.codigo === "MAX_IMAGES_EXCEED") {
          e.fallidas += resto.length - e.subidas;
          e.subidas = resto.length;
          break;
        }
        const pasajero = !err.status || err.status === 401 || err.status === 409 || err.status === 429 || err.status >= 500;
        if (pasajero) throw err;
        e.fallidas += 1;
      }
      e.subidas += 1;
      e.intentos = 0;
      await this.#guardar(e);
    }
    if (e.subidas < resto.length) return this.#seguir();
    return this.#terminar(e, await verAnuncio(token, e.itemId).catch(() => null));
  }

  async #terminar(e, anuncio) {
    const lineas = [
      anuncio?.inactive?.flag
        ? `*${titulo(e.datos)}* está subido pero OCULTO: tu plan de Wallapop está lleno. Marca un coche como vendido y actívalo en la app.`
        : `Publicado: *${titulo(e.datos)}* por ${e.datos.precio.toLocaleString("es-ES", { useGrouping: "always" })} €.\nEn la web saldrá con la próxima sincronización.`,
    ];
    if (e.fallidas) lineas.push(`Ojo: ${e.fallidas} foto(s) no se han podido subir. Añádelas desde la app.`);
    await this.#cerrar(e, lineas.join("\n\n"));
  }

  #dudoso(e) {
    return this.#cerrar(e,
      `Wallapop no me ha confirmado si *${titulo(e.datos)}* se ha publicado. Míralo en tu perfil antes de repetirlo, para no tenerlo duplicado.`);
  }

  /** Cierra este coche pase lo que pase con el aviso: nunca se republica. */
  async #cerrar(e, texto) {
    Object.assign(e, nuevo());
    await this.#guardar(e);
    await this.#seguir(); // por si ya han llegado mensajes del siguiente coche
    await this.#decir(texto).catch((err) => console.error("Aviso final no enviado:", err.message));
  }

  async #volverARevision(e, texto) {
    e.fase = "revision";
    e.version += 1;
    await this.#guardar(e);
    await this.#preguntar(texto, [
      [`publicar|${e.id}|${e.version}`, "Reintentar"], [`cancelar|${e.id}|${e.version}`, "Cancelar"],
    ]);
  }

  /** Agotados los reintentos. */
  async #rendirse(e) {
    e.intentos = 0;
    try {
      if (e.fase === "publicando" && e.itemId) {
        e.fallidas += e.fotos.length - 1 - e.subidas;
        e.subidas = e.fotos.length - 1;
        return await this.#terminar(e, null);
      }
      if (e.fase === "publicando") return await this.#volverARevision(e, "Wallapop no responde. No se ha publicado nada.");
      await this.#decir("Algo ha fallado preparando el anuncio. Lo que me has mandado está guardado: escribe *sigue* dentro de un rato y lo intento otra vez.");
    } catch (err) {
      console.error("No se pudo avisar del fallo:", err.message);
    }
  }
}
