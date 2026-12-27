import { runScript, type ScriptJob } from "@/lib/scriptRuntime";

/**
 * Donde corren los scripts de las colecciones, que pueden venir de un tercero.
 *
 * Un Worker no tiene `window`, `document`, `localStorage` ni el puente de
 * Tauri, asi que un script no puede leer la key de Claude, el token de GitHub
 * ni llamar a comandos nativos. Lo que si trae y no hace falta (red y
 * almacenamiento del mismo origen) se quita antes de ejecutar nada.
 */
const BLOCKED = [
  "fetch", "XMLHttpRequest", "WebSocket", "WebSocketStream", "WebTransport", "EventSource",
  "importScripts", "Worker", "SharedWorker", "BroadcastChannel",
  "indexedDB", "caches", "cookieStore", "navigator", "postMessage", "close",
];

const reply = self.postMessage.bind(self);

for (const name of BLOCKED) {
  // Segun el motor, la propiedad vive en el global o en su prototipo.
  for (let o: object | null = self; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
    if (Object.prototype.hasOwnProperty.call(o, name)) {
      Object.defineProperty(o, name, { value: undefined, writable: false, configurable: false });
    }
  }
}

self.addEventListener("message", (e: MessageEvent<ScriptJob>) => {
  reply(runScript(e.data));
}, { once: true });
