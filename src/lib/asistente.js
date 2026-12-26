/**
 * Cliente del asistente de anuncios (asistente/src/chat.js, en Cloudflare).
 * La contraseña no está aquí: la comprueba el servidor y devuelve una sesión.
 */
export const ASISTENTE =
  import.meta.env?.VITE_ASISTENTE_URL ?? "https://billgarage-asistente.selbouazi.workers.dev";

const CLAVE_SESION = "billgarage-chat";

export const leerSesion = () => localStorage.getItem(CLAVE_SESION);
export const guardarSesion = (s) =>
  s ? localStorage.setItem(CLAVE_SESION, s) : localStorage.removeItem(CLAVE_SESION);

export class ErrorAsistente extends Error {
  constructor(mensaje, status) {
    super(mensaje);
    this.status = status;
  }
}

async function pedir(ruta, opciones = {}) {
  let r;
  try {
    r = await fetch(`${ASISTENTE}/chat/api/${ruta}`, {
      ...opciones,
      headers: { Authorization: `Bearer ${leerSesion() ?? ""}`, ...opciones.headers },
    });
  } catch {
    throw new ErrorAsistente("Sin conexión. Inténtalo otra vez.", 0);
  }
  const cuerpo = await r.json().catch(() => ({}));
  if (!r.ok) throw new ErrorAsistente(cuerpo.error ?? "Algo ha fallado. Inténtalo otra vez.", r.status);
  return cuerpo;
}

const enviarJson = (ruta, datos) =>
  pedir(ruta, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(datos) });

export async function entrar(clave) {
  guardarSesion((await enviarJson("entrar", { clave })).sesion);
}

export const leerMensajes = (desde) => pedir(`mensajes?desde=${desde}`);
export const enviarTexto = (id, texto) => enviarJson(`texto?id=${id}`, { texto });
export const pulsarBoton = (id, boton) => enviarJson(`boton?id=${id}`, { boton });
export const conectarWallapop = (clave) => enviarJson("wallapop", { clave });
export const enviarAudio = (id, audio) => pedir(`audio?id=${id}`, { method: "POST", body: audio });
export const enviarFoto = async (id, archivo) =>
  pedir(`foto?id=${id}`, { method: "POST", body: await aJpeg(archivo) });

export const urlFoto = (id) => `${ASISTENTE}/foto/${id}.jpg`;

/** Cualquier foto del móvil → JPEG de 1600 px como mucho, ya girada. */
async function aJpeg(archivo) {
  const LADO = 1600;
  let img;
  try {
    img = await createImageBitmap(archivo, { imageOrientation: "from-image" });
  } catch {
    throw new ErrorAsistente("No puedo abrir esa foto. Prueba con otra.", 415);
  }
  const escala = Math.min(1, LADO / Math.max(img.width, img.height));
  const lienzo = document.createElement("canvas");
  lienzo.width = Math.round(img.width * escala);
  lienzo.height = Math.round(img.height * escala);
  lienzo.getContext("2d").drawImage(img, 0, 0, lienzo.width, lienzo.height);
  img.close();
  return new Promise((ok, mal) =>
    lienzo.toBlob((b) => (b ? ok(b) : mal(new ErrorAsistente("No puedo preparar esa foto.", 415))), "image/jpeg", 0.85)
  );
}

/** Empieza a grabar. Devuelve parar() → Blob, y cancelar(). */
export async function grabar() {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    throw new ErrorAsistente("Este navegador no puede grabar. Escríbelo o usa el micro del teclado.", 0);
  }
  let micro;
  try {
    micro = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    throw new ErrorAsistente("No tengo permiso para usar el micro. Actívalo en los ajustes del navegador.", 0);
  }
  const grabadora = new MediaRecorder(micro, { audioBitsPerSecond: 32000 });
  const trozos = [];
  grabadora.ondataavailable = (e) => e.data.size && trozos.push(e.data);
  const fin = new Promise((ok) => {
    grabadora.onstop = () => {
      micro.getTracks().forEach((p) => p.stop());
      ok(new Blob(trozos, { type: grabadora.mimeType }));
    };
  });
  grabadora.start();
  const parar = () => {
    if (grabadora.state !== "inactive") grabadora.stop();
    return fin;
  };
  return { parar, cancelar: parar };
}

/** Descarga las fotos como archivos, para compartirlas o guardarlas. */
export const bajarFotos = (ids, nombre) =>
  Promise.all(ids.map(async (id, i) => {
    const r = await fetch(urlFoto(id)).catch(() => null);
    if (!r?.ok) throw new ErrorAsistente("Alguna foto ya no está: se guardan 7 días.", 404);
    return new File([await r.blob()], `${nombre}-${i + 1}.jpg`, { type: "image/jpeg" });
  }));
