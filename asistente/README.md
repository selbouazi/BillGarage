# Asistente de anuncios: chat → IA → Wallapop

El vendedor abre `/chat` en la web, entra con una contraseña, sube las fotos de
un coche y graba un audio con los datos. El asistente transcribe, redacta el
anuncio con la plantilla de siempre y se lo enseña.

- **Sin Wallapop conectado (ahora):** botones para copiar título y descripción y
  guardar las fotos. El anuncio se sube a mano y la web lo recoge con el sync.
- **Con Wallapop conectado:** se publica solo a los 2 minutos si nadie cancela y no
  hay dudas (`MODO_PUBLICACION`; con `"confirmar"` espera al botón). Se conecta desde
  el propio chat, pegando la clave del portal; al momento dice si el plan da acceso.

**Estado:** el chat web está probado en local con la IA real (fotos, grabación y
anuncio). La publicación en Wallapop solo se ha probado simulada. **WhatsApp está
aparcado**: el código funciona, pero Meta bloquea las respuestas hasta verificar
la empresa. Es un paquete aparte: no entra en el build de la web.

## Poner en marcha el chat web

```bash
cd asistente
npm install
npx wrangler login
npx wrangler deploy
npx wrangler secret put CHAT_CLAVE     # la contraseña de /chat
```

- Cambiar `CHAT_CLAVE` cierra todas las sesiones abiertas. Sin ella, el chat está
  cerrado. Una sesión dura 90 días; tras 10 contraseñas mal, 15 minutos de espera.
- `WEB_ORIGENES` (en `wrangler.toml`) son los dominios de la web que pueden
  usarlo. **Si la web cambia de dominio, hay que añadirlo aquí** y desplegar.
- La página es `src/pages/Chat.jsx`; la dirección del servidor, `ASISTENTE` en
  `src/lib/asistente.js` (o la variable `VITE_ASISTENTE_URL`).
- Hay una sola conversación: quien tenga la contraseña ve el mismo chat.
- Las fotos se borran a los 7 días.

**Qué plan hace falta.** La API oficial pide una "suscripción comercial". Wallapop
solo menciona API y multipublicador en *Coches Advanced* (más de 20 anuncios, precio
a medida), no en el de 65 €/mes. Sin confirmar para la cuenta del cliente: se sabe
al conectar. No se usan APIs no oficiales: exigen la sesión de la cuenta y arriesgan
que la cierren.

## Cómo se usa

1. Manda las fotos (la primera es la portada) y uno o varios audios.
2. Contesta con el anuncio redactado, o pide lo que falte.
3. Se corrige hablando: "el precio son 4.200", "quita lo del embrague".
4. **Publicar** o **Cancelar**. Escribir `cancelar` también empieza de cero.

Pide siempre marca, modelo, versión, año, km, precio, combustible, cambio y
caballos: sin ellos Wallapop rechaza el anuncio o la web no muestra el coche.

## Decisiones

- **API oficial de Wallapop** ([Wallapop Connect](https://developers.wallapop.com)),
  no un robot que maneje la app. Requiere cuenta PRO; el perfil del cliente
  figura como PRO.
- **No sirve el chat "contigo mismo".** La API de WhatsApp solo ve lo que llega
  al número del asistente. Las librerías que leen el chat propio incumplen las
  condiciones de WhatsApp y arriesgan el número del negocio. Hace falta **otro
  número**, que el cliente guarda como contacto.
- **Publica solo, con 2 minutos para cancelar.** Wallapop no tiene entorno de
  pruebas y un precio mal oído saldría en público: si hay dudas, espera al botón.
- **No repite una publicación dudosa.** Si Wallapop no confirma, avisa.
- **Solo obedece a `TELEFONOS_AUTORIZADOS`.**

## Puesta en marcha con WhatsApp y Wallapop

Los pasos 1 y 3 necesitan iniciar sesión: los hace el titular de cada cuenta.

### 1. WhatsApp (Meta)

1. En <https://developers.facebook.com>, crear una app con el caso de uso
   WhatsApp y añadir el número del asistente (o usar el de prueba de Meta).
2. Apuntar el *Phone number ID* y, en Configuración → Básica, el *App secret*.
3. Crear un usuario del sistema y su token con `whatsapp_business_messaging` y
   `whatsapp_business_management`. Apuntar su caducidad: al vencer hay que
   cambiarlo.

### 2. La IA

Nada que hacer: por defecto usa las gratuitas de Cloudflare. `MODELO`
(Mistral Small) saca los datos y, si falla o lo retiran, entra `MODELO_RESERVA`
(GPT-OSS). El cupo gratis es de 10.000 unidades al día. Cada coche gasta unas
100–200 contando el audio (estimado): dan para decenas de coches diarios. Si se
agota, avisa y sigue al día siguiente con lo guardado.

Para usar Claude, de pago: `MODELO = "claude-opus-5-6"` en `wrangler.toml`,
desplegar y guardar una clave de <https://platform.claude.com> con saldo en
`ANTHROPIC_API_KEY`. Anthropic conserva los datos 30 días con ese modelo.

### 3. Wallapop

Entrar con la cuenta PRO en
<https://iam.wallapop.com/realms/wallapop-connect/auth> y copiar el *refresh
token*. Es como una contraseña y **vale una sola vez**: no probarlo en otro sitio,
o se anula la sesión. El asistente lo renueva lunes y jueves.

### 4. Desplegar

```bash
cd asistente
npm install
npx wrangler login
npx wrangler deploy
npx wrangler secret put WHATSAPP_TOKEN
npx wrangler secret put WHATSAPP_PHONE_ID
npx wrangler secret put WHATSAPP_APP_SECRET
npx wrangler secret put WHATSAPP_VERIFY_TOKEN     # una frase inventada
npx wrangler secret put TELEFONOS_AUTORIZADOS     # 34600000000,34600000001
npx wrangler secret put WALLAPOP_REFRESH_TOKEN
```

### 5. Conectar el webhook

En la app de Meta → WhatsApp → Configuración: URL
`https://billgarage-asistente.<cuenta>.workers.dev/webhook`, la misma frase de
`WHATSAPP_VERIFY_TOKEN`, y suscribirse al campo **messages**.

Dos cosas que el panel no hace solo y sin las que **no llega ningún mensaje**
(aunque el botón *Test* sí funcione):

- **Publicar la app.** Pide una política de privacidad: usar `/privacidad`.
- **Suscribir la cuenta de WhatsApp a la app**, con el token de WhatsApp:
  `POST https://graph.facebook.com/v27.0/<id de la cuenta de WhatsApp>/subscribed_apps`.
  Con `GET` se ve la lista; tiene que salir "Asistente Bill Garage".

Con el número de prueba hay que añadir además cada móvil en *Destinatario*.

### 6. Primera prueba

Escribir `hola`: debe contestar con la ayuda. Después, un coche real de
principio a fin. Al pulsar **Publicar** el anuncio sale de verdad.

## Sin comprobar todavía

- Que la cuenta pueda usar el acceso de integrador directo. Wallapop pide
  "suscripción comercial"; se sabe al hacer el paso 3.
- La voz real del cliente, con ruido de taller. La extracción se probó con tres
  notas escritas a propósito desordenadas, no con audios suyos.
- Cuántas fotos admite la API. Si se pasa del tope, avisa de las que faltan.
- La caducidad del refresh token: la documentación dice 14 días en un sitio y
  180 en otro. Se renueva como si fueran 14.

## Coste

- Cloudflare: cabe en el plan gratuito para este uso.
- IA: 0 € con las de Cloudflare.
- WhatsApp: 1.000 respuestas al mes gratis por número; cada coche usa 3 o 4.
- Wallapop: la suscripción PRO que ya se paga.

## Si algo falla

| Síntoma | Qué mirar |
|---|---|
| No contesta | Teléfono en `TELEFONOS_AUTORIZADOS`; webhook suscrito a *messages*; token de WhatsApp caducado |
| "La conexión con Wallapop ha caducado" | Repetir el paso 3 y volver a guardar `WALLAPOP_REFRESH_TOKEN` |
| "Está subido pero OCULTO" | Plan lleno: marcar un coche como vendido |
| Publicado pero no sale en la web | Esperar al sync o lanzarlo a mano |

Registros en directo: `npx wrangler tail`.

## Código

| Archivo | Qué hace |
|---|---|
| `src/chat.js` | API del chat web: contraseña, fotos y audio |
| `src/index.js` | Rutas, firma de Meta, teléfonos autorizados |
| `src/conversacion.js` | Estado de cada chat y pasos hasta publicar |
| `src/anuncio.js` | Campos, plantilla del texto y validación |
| `src/ia.js` | Transcripción (Whisper) y extracción de datos (Mistral o Claude) |
| `src/wallapop.js` | API de Wallapop y renovación de la clave |
| `src/whatsapp.js` | Leer y enviar mensajes |

`npm test` ejecuta el Worker en el motor de Cloudflare con WhatsApp, la IA y
Wallapop simulados. Si cambia la plantilla del texto, comprueba también que
`scripts/sync-wallapop.mjs` la sigue entendiendo.
