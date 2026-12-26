import { useCallback, useEffect, useRef, useState } from "react";
import Button from "@/components/Button.jsx";
import Field, { fieldAria } from "@/components/Field.jsx";
import { IconCamera, IconClose, IconMic, IconSend } from "@/components/Icons.jsx";
import { INPUT_CLS } from "@/lib/forms.js";
import {
  bajarFotos, conectarWallapop, entrar, enviarAudio, enviarFoto, enviarTexto, grabar,
  guardarSesion, leerMensajes, leerSesion, pulsarBoton, urlFoto,
} from "@/lib/asistente.js";

// 16 px: con menos, el iPhone hace zoom al tocar el campo.
const CAMPO = `${INPUT_CLS} text-base!`;

/**
 * Chat privado del vendedor: fotos + audio → anuncio redactado.
 * No está enlazado desde la web; se entra en /chat con contraseña.
 */
export default function Chat() {
  const [dentro, setDentro] = useState(null); // null: aún no se sabe (y en SSR)

  useEffect(() => {
    document.title = "Subir coche — Bill Garage";
    setDentro(Boolean(leerSesion()));
  }, []);

  const salir = useCallback(() => {
    guardarSesion(null);
    setDentro(false);
  }, []);

  return (
    <div className="mx-auto flex h-dvh max-w-2xl flex-col">
      <header className="flex items-center gap-3 border-b border-border px-4 py-2">
        <img src="/logo.png" alt="Bill Garage" className="h-10 w-auto" />
        <h1 className="flex-1 text-xl">Subir coche</h1>
        {dentro && <Button variant="ghost" size="sm" onClick={salir}>Salir</Button>}
      </header>
      {dentro === null ? <main id="main" className="flex-1" /> : dentro ? <Conversacion alCaducar={salir} /> : <Entrada alEntrar={() => setDentro(true)} />}
    </div>
  );
}

function Entrada({ alEntrar }) {
  const [clave, setClave] = useState("");
  const [error, setError] = useState("");
  const [cargando, setCargando] = useState(false);

  async function enviar(ev) {
    ev.preventDefault();
    setCargando(true);
    setError("");
    try {
      await entrar(clave);
      alEntrar();
    } catch (e) {
      setError(e.message);
      setCargando(false);
    }
  }

  return (
    <main id="main" className="flex flex-1 items-center px-4">
      <form onSubmit={enviar} className="mx-auto w-full max-w-sm space-y-4">
        <Field id="clave" label="Contraseña" error={error}>
          <input
            id="clave" type="password" autoComplete="current-password" required
            value={clave} onChange={(e) => setClave(e.target.value)}
            className={CAMPO} {...fieldAria("clave", error)}
          />
        </Field>
        <Button type="submit" size="lg" className="w-full" disabled={cargando}>
          {cargando ? "Entrando…" : "Entrar"}
        </Button>
      </form>
    </main>
  );
}

function Conversacion({ alCaducar }) {
  const [mensajes, setMensajes] = useState([]);
  const [ocupado, setOcupado] = useState(false);
  const [cargado, setCargado] = useState(false);
  const [error, setError] = useState("");
  const [wallapop, setWallapop] = useState(null); // ¿hay cuenta conectada?
  const [cola, setCola] = useState([]); // envíos en marcha o fallidos
  const ultimo = useRef(0);
  const leyendo = useRef(null);
  const envios = useRef(Promise.resolve());
  const final = useRef(null);

  const fallo = useCallback((e) => {
    if (e.status === 401) alCaducar();
    else setError(e.message);
  }, [alCaducar]);

  const refrescar = useCallback(() => {
    leyendo.current ??= leerMensajes(ultimo.current)
      .then((r) => {
        const nuevos = r.mensajes.filter((m) => m.n > ultimo.current);
        if (nuevos.length) {
          ultimo.current = nuevos.at(-1).n;
          setMensajes((v) => [...v, ...nuevos]);
        }
        setOcupado(r.ocupado);
        setWallapop(r.wallapop);
        setCargado(true);
      })
      .finally(() => { leyendo.current = null; });
    return leyendo.current;
  }, []);

  // Pregunta por novedades: rápido si está trabajando, y nada con la pantalla apagada.
  const activo = ocupado || cola.some((c) => !c.fallo);
  useEffect(() => {
    const mirar = () => {
      if (!document.hidden) refrescar().then(() => setError((e) => (e.startsWith("Sin conexión") ? "" : e)), fallo);
    };
    mirar();
    const t = setInterval(mirar, activo ? 1500 : 15000);
    document.addEventListener("visibilitychange", mirar);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", mirar);
    };
  }, [activo, refrescar, fallo]);

  useEffect(() => {
    final.current?.scrollIntoView({ block: "end" });
  }, [mensajes, cola, ocupado]);

  /** Envía de uno en uno, para que las fotos lleguen en orden. */
  const mandar = useCallback((texto, hacer, id = crypto.randomUUID()) => {
    setError("");
    setCola((c) => [...c.filter((x) => x.id !== id), { id, texto }]);
    envios.current = envios.current.then(async () => {
      try {
        await hacer(id);
        setOcupado(true);
        await refrescar().catch(() => {});
        setCola((c) => c.filter((x) => x.id !== id));
      } catch (e) {
        if (e.status === 401) return alCaducar();
        setCola((c) => c.map((x) => (x.id === id ? { ...x, fallo: e.message, reintentar: () => mandar(texto, hacer, id) } : x)));
      }
    });
  }, [alCaducar, refrescar]);

  const ultimoBot = mensajes.findLast((m) => !m.mio)?.n;

  return (
    <>
      {wallapop === false && <ConectarWallapop alConectar={() => setWallapop(true)} />}
      <main id="main" className="flex-1 overflow-y-auto px-4 py-4">
        <div role="log" aria-label="Conversación" className="flex flex-col gap-2">
          {cargado && mensajes.length === 0 && cola.length === 0 && (
            <div className="py-10">
              <h2 className="text-2xl">Fotos y audio, y listo</h2>
              <p className="mt-2 text-text-muted">
                Sube las fotos del coche; la primera será la portada. Después graba un audio con la marca, el modelo,
                el motor, el año, los kilómetros, los caballos, el combustible, el cambio y el precio.
              </p>
            </div>
          )}
          {mensajes.map((m) => (
            <Mensaje
              key={m.n} m={m} actual={m.n === ultimoBot && !ocupado}
              alPulsar={(boton, texto) => mandar(texto, (id) => pulsarBoton(id, boton))} alFallar={fallo}
            />
          ))}
          {cola.map((c) => (
            <div key={c.id} className="flex max-w-[85%] flex-wrap items-center gap-x-3 self-end rounded-card border border-border px-3.5 py-2.5 text-sm text-text-muted">
              {c.fallo ? (
                <>
                  <span role="alert" className="text-danger">{c.fallo}</span>
                  <button type="button" className="min-h-9 font-semibold text-text underline" onClick={c.reintentar}>Reintentar</button>
                  <button type="button" className="min-h-9 underline" onClick={() => setCola((v) => v.filter((x) => x.id !== c.id))}>Quitar</button>
                </>
              ) : c.texto}
            </div>
          ))}
          {ocupado && <p className="px-1 text-sm text-text-muted" role="status">Preparando la respuesta…</p>}
          {error && <p className="text-sm text-danger" role="alert">{error}</p>}
          <div ref={final} />
        </div>
      </main>
      <Redactor mandar={mandar} alFallar={fallo} />
    </>
  );
}

const PORTAL = "https://iam.wallapop.com/realms/wallapop-connect/auth";

/** Une el chat con la cuenta de Wallapop (API oficial) para publicar solo. */
function ConectarWallapop({ alConectar }) {
  const [clave, setClave] = useState("");
  const [error, setError] = useState("");
  const [cargando, setCargando] = useState(false);

  async function enviar(ev) {
    ev.preventDefault();
    setCargando(true);
    setError("");
    try {
      await conectarWallapop(clave.trim());
      alConectar();
    } catch (e) {
      setError(e.message);
      setClave(""); // cada clave vale una vez: no sirve reintentar con la misma
      setCargando(false);
    }
  }

  return (
    <details className="border-b border-border px-4">
      <summary className="cursor-pointer py-3 text-sm font-semibold">Conecta Wallapop para que se publique solo</summary>
      <form onSubmit={enviar} className="space-y-4 pb-4">
        <ol className="list-decimal space-y-1 pl-5 text-sm text-text-muted">
          <li>
            Entra en el <a href={PORTAL} target="_blank" rel="noreferrer" className="text-text underline">portal de Wallapop</a> con
            el correo y la contraseña de la cuenta PRO.
          </li>
          <li>Copia la clave larga que aparece («refresh token»).</li>
          <li>Pégala aquí. No se la pases a nadie: da acceso a la cuenta.</li>
        </ol>
        <Field id="wallapop" label="Clave de Wallapop" error={error}>
          <input
            id="wallapop" type="password" autoComplete="off" required value={clave}
            onChange={(e) => setClave(e.target.value)} className={CAMPO} {...fieldAria("wallapop", error)}
          />
        </Field>
        <Button type="submit" disabled={cargando}>{cargando ? "Comprobando…" : "Conectar"}</Button>
      </form>
    </details>
  );
}

/** *texto* → negrita, como en WhatsApp. */
const conNegritas = (t) =>
  t.split(/\*([^*\n]+)\*/).map((x, i) => (i % 2 ? <strong key={i}>{x}</strong> : x));

function Foto({ id, alt, className }) {
  const [rota, setRota] = useState(false);
  return rota
    ? <span className={`${className} flex items-center justify-center bg-surface-2 p-2 text-center text-xs text-text-muted`}>Foto caducada</span>
    : <img src={urlFoto(id)} alt={alt} crossOrigin="anonymous" className={`${className} object-cover`} onError={() => setRota(true)} />;
}

function Mensaje({ m, actual, alPulsar, alFallar }) {
  if (m.foto) return <Foto id={m.foto} alt="Foto enviada" className="h-32 w-44 self-end rounded-card" />;
  const caja = m.mio ? "self-end bg-accent text-white" : "self-start bg-surface";
  return (
    <div className={`max-w-[85%] whitespace-pre-line rounded-card px-3.5 py-2.5 break-words ${caja}`}>
      {m.voz && <span className="mb-1 flex items-center gap-1 text-sm font-semibold"><IconMic className="h-4 w-4" />Audio</span>}
      {m.mio ? m.texto : conNegritas(m.texto)}
      {m.anuncio && <Anuncio a={m.anuncio} alFallar={alFallar} />}
      {actual && m.botones && (
        <div className="mt-3 flex flex-wrap gap-2">
          {m.botones.map(([id, texto], i) => (
            <Button key={id} variant={i ? "secondary" : "primary"} onClick={() => alPulsar(id, texto)}>{texto}</Button>
          ))}
        </div>
      )}
    </div>
  );
}

function Anuncio({ a, alFallar }) {
  const [hecho, setHecho] = useState("");
  const archivos = useRef(null);

  async function copiar(que, texto) {
    try {
      await navigator.clipboard.writeText(texto);
      setHecho(`${que}: copiado`);
    } catch {
      alFallar(new Error("No he podido copiarlo. Mantén pulsado el texto y cópialo a mano."));
    }
  }

  async function guardar() {
    try {
      setHecho("Preparando las fotos…");
      archivos.current ??= await bajarFotos(a.fotos, a.titulo.replace(/\W+/g, "-").toLowerCase());
      const files = archivos.current;
      // En el móvil, el menú de compartir deja guardarlas todas en la galería.
      if (matchMedia("(pointer: coarse)").matches && navigator.canShare?.({ files })) {
        await navigator.share({ files });
      } else {
        for (const f of files) {
          const url = URL.createObjectURL(f);
          Object.assign(document.createElement("a"), { href: url, download: f.name }).click();
          setTimeout(() => URL.revokeObjectURL(url), 10000);
        }
      }
      setHecho("Fotos listas");
    } catch (e) {
      if (e.name === "AbortError") return setHecho("");
      if (e.name === "NotAllowedError") return setHecho("Ya están listas: toca otra vez «Guardar fotos»");
      setHecho("");
      alFallar(e);
    }
  }

  return (
    <div className="mt-3 border-t border-border pt-3">
      <div className="grid grid-cols-4 gap-1">
        {a.fotos.map((id, i) => <Foto key={id} id={id} alt={i ? `Foto ${i + 1}` : "Portada"} className="aspect-square w-full rounded" />)}
      </div>
      <p className="mt-3 max-h-64 overflow-y-auto rounded bg-bg p-3 text-sm" tabIndex={0} aria-label="Descripción del anuncio">{a.descripcion}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button variant="secondary" size="sm" onClick={() => copiar("Título", a.titulo)}>Copiar título</Button>
        <Button variant="secondary" size="sm" onClick={() => copiar("Descripción", a.descripcion)}>Copiar descripción</Button>
        <Button variant="secondary" size="sm" onClick={guardar}>Guardar fotos</Button>
      </div>
      <p role="status" className="mt-2 min-h-5 text-sm text-text-muted">{hecho}</p>
    </div>
  );
}

const ICONO = "flex h-11 w-11 shrink-0 items-center justify-center rounded-card transition-colors";

function Redactor({ mandar, alFallar }) {
  const [texto, setTexto] = useState("");
  const [grabacion, setGrabacion] = useState(null);
  const [segundos, setSegundos] = useState(0);
  const pidiendo = useRef(false);
  const fotos = useRef(null);

  useEffect(() => {
    if (!grabacion) return;
    const inicio = Date.now();
    setSegundos(0);
    const t = setInterval(() => setSegundos(Math.floor((Date.now() - inicio) / 1000)), 500);
    return () => {
      clearInterval(t);
      grabacion.cancelar(); // si se sale a medias, suelta el micro
    };
  }, [grabacion]);

  async function empezar() {
    if (pidiendo.current) return;
    pidiendo.current = true;
    try {
      setGrabacion(await grabar());
    } catch (e) {
      alFallar(e);
    } finally {
      pidiendo.current = false;
    }
  }

  async function mandarAudio() {
    const g = grabacion;
    setGrabacion(null);
    const audio = await g.parar();
    mandar("Escuchando el audio…", (id) => enviarAudio(id, audio));
  }

  function mandarTexto(ev) {
    ev.preventDefault();
    const t = texto.trim();
    if (!t) return;
    setTexto("");
    mandar(t, (id) => enviarTexto(id, t));
  }

  function mandarFotos(ev) {
    const lista = [...ev.target.files];
    ev.target.value = "";
    lista.forEach((f, i) => mandar(`Subiendo foto ${i + 1} de ${lista.length}…`, (id) => enviarFoto(id, f)));
  }

  const barra = "flex items-end gap-2 border-t border-border px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]";

  if (grabacion) {
    return (
      <div className={`${barra} items-center`}>
        <button type="button" aria-label="Cancelar el audio" className={`${ICONO} bg-surface-2`} onClick={() => { grabacion.cancelar(); setGrabacion(null); }}>
          <IconClose className="h-5 w-5" />
        </button>
        <p className="flex-1" role="timer">
          Grabando <span className="tabular-nums">{Math.floor(segundos / 60)}:{String(segundos % 60).padStart(2, "0")}</span>
        </p>
        <button type="button" aria-label="Enviar el audio" className={`${ICONO} bg-accent text-white hover:bg-accent-hover`} onClick={mandarAudio}>
          <IconSend className="h-5 w-5" />
        </button>
      </div>
    );
  }

  return (
    <form className={barra} onSubmit={mandarTexto}>
      <input ref={fotos} type="file" accept="image/*" multiple hidden onChange={mandarFotos} />
      <button type="button" aria-label="Añadir fotos" className={`${ICONO} bg-surface-2 hover:text-accent-soft`} onClick={() => fotos.current.click()}>
        <IconCamera className="h-6 w-6" />
      </button>
      <textarea
        rows={1} value={texto} aria-label="Mensaje" placeholder="Escribe o graba un audio"
        className={`${CAMPO} field-sizing-content max-h-32 min-h-11 flex-1 resize-none`}
        onChange={(e) => setTexto(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && matchMedia("(pointer: fine)").matches) mandarTexto(e); }}
      />
      {texto.trim() ? (
        <button type="submit" aria-label="Enviar" className={`${ICONO} bg-accent text-white hover:bg-accent-hover`}><IconSend className="h-5 w-5" /></button>
      ) : (
        <button type="button" aria-label="Grabar un audio" className={`${ICONO} bg-accent text-white hover:bg-accent-hover`} onClick={empezar}><IconMic className="h-6 w-6" /></button>
      )}
    </form>
  );
}
