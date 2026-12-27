import { APP_VERSION } from "@/lib/version";

export interface Release {
  version: string;
  date: string;
  title: string;
  points: string[];
  /** Muestra el panel de bienvenida al arrancar tras actualizar. */
  major?: boolean;
  /**
   * Botón principal del panel de bienvenida. Opcional: una versión cuyas
   * novedades no tienen una pantalla a la que ir solo muestra "Dismiss".
   */
  action?: { label: string; route: "settings" | "requests" };
}

// Más reciente primero. Viaja dentro del binario a propósito: Flux es
// offline-first y esto no debería depender de la red.
export const RELEASES: Release[] = [
  {
    version: "0.3.3",
    date: "2026-12-27",
    title: "Save updates the request you opened",
    major: true,
    action: { label: "Open requests", route: "requests" },
    points: [
      "Saving a request that came from a collection now updates it instead of adding another copy. Ctrl+S saves straight away, and the save menu also has \"Save as new\".",
      "Security: sharing a collection by link sent form fields such as `password` as they were written. They are now replaced by variables. If you shared a collection like that with 0.3.2, revoke the link and change the credential.",
      "Unticked headers, params, form fields, gRPC metadata and extractors are saved and come back unticked. Saving used to drop them.",
      "Ctrl+K opens saved requests complete, with auth, params and scripts, and finds the ones inside folders.",
      "Fixed: loading a request from history kept sending the auth and headers inherited by the one that was open before.",
    ],
  },
  {
    version: "0.3.2",
    date: "2026-12-27",
    title: "Security fixes, and share a collection with a link",
    major: true,
    action: { label: "Open AI settings", route: "settings" },
    points: [
      "Security: cookies could be sent to, or planted by, a site they did not belong to, and a crafted collection could write outside its folder. Both are fixed, along with dependencies that had known vulnerabilities.",
      "Pre and post-request scripts run isolated, without access to your keys, settings or the network. `pm`, `console` and `crypto` work as before; `window`, `document` and `fetch` do not.",
      "Share a collection with a link from its right-click menu. Anyone can open it without an account, and literal credentials are replaced by variables before it is uploaded.",
      "The free AI tier is paused. AI features work with your own Claude API key, going straight from your machine to Anthropic.",
      "Heads up: the load test now counts 4xx and 5xx as errors, sends the whole request (auth, headers, body) and measures until the body arrives, so results will differ from earlier versions.",
      "Fixed: GitHub sync, OAuth 2.0 with providers such as Google, signing in with GitHub, and imported collections that disappeared on the next launch.",
    ],
  },
  {
    version: "0.3.1",
    date: "2026-10-17",
    title: "Automatic updates actually work now",
    points: [
      "Flux never had permission to check for updates, and the failure was silent, so no installation ever updated itself. From this version on, new releases arrive on their own. If you know someone on an older Flux, they need to download this one by hand once.",
      "A collections folder that was moved or deleted no longer leaves just a red error: you can create it again or stop opening it.",
      "The What's new panel showed the 0.2.1 notes to everyone on 0.3.0.",
    ],
  },
  {
    version: "0.3.0",
    date: "2026-09-12",
    title: "No account needed, and collections that live in your repo",
    major: true,
    points: [
      "Flux opens without an account. Requests, collections, environments, scripts, tests, the mock server, load tests, gRPC, WebSocket and SSE are all local. Sign in later from Settings for cloud sync.",
      "Several collections folders can be open at once, so a collection can live inside the repository whose API it tests and be branched and reviewed with the code.",
      "Auth, headers and scripts can be set once on a collection or folder, and every request inside inherits them. Click the shield next to it in the sidebar.",
      "Right-click a collection, folder or request to rename, create, duplicate, move or delete it.",
      "Heads up: a variable in the active environment now overrides a global of the same name, and the Tests screen now runs the tests inside folders too, so a suite that passed may start failing.",
      "CLI: `--reporter junit`, `--env-file` and `--folder`, and chained collections (log in, capture the token, use it) now work in CI as they do in the app.",
    ],
  },
  {
    version: "0.2.1",
    date: "2026-09-05",
    title: "Fixes to what Flux sends, and what it never should have",
    major: true,
    points: [
      "Usage telemetry was sending the request URL after variable interpolation, so a request to `?api_key={{API_KEY}}` put the literal key in the analytics table. It now reports only the method, the scheme, and whether the host was localhost. Never the URL, and never the hostname.",
      "Crash reports are now redacted before they leave your machine: URLs, home-directory paths, e-mail addresses and credential-shaped strings are stripped.",
      "Anonymous usage analytics now actually works if you turn it on. It has been silently discarded for months for anyone not signed in, which is most people. It remains off by default. Settings → Data & Privacy.",
      "Update checks now go through Flux's own endpoint instead of GitHub, so we can tell how many installations are still active. It stores a salted hash of your IP, never the address, and the salt is thrown away after two days. GitHub stays configured as a fallback, so updates keep working if the service is down.",
      "The Data & Privacy page in the docs now lists exactly what is sent and what never is, with links to the code. The previous description was wrong.",
    ],
  },
  {
    version: "0.2.0",
    date: "2026-08-17",
    title: "Collections that keep everything, one assertion engine",
    major: true,
    action: { label: "Open AI settings", route: "settings" },
    points: [
      "The free AI tier introduced here is paused. AI features work with your own Claude API key, going straight from your machine to Anthropic.",
      "Collections now save the whole request: auth, query params, pre and post-request scripts, extractors, GraphQL and form bodies. Reopening a request gives back what you built.",
      "The app, the collection runner and the CLI now share one assertion engine, so the same assertion means the same thing everywhere.",
      "The CLI now runs pre and post-request scripts, so collections that authenticate through a script work in CI instead of being skipped.",
      "Heads up: an assertion with an unrecognised path used to resolve to null and pass. It now fails with `unknown path`. A CI pipeline that was silently green may start reporting real failures.",
      "Security: selecting a collection request or replaying from history carried the previous request's auth over to the new one. All entry points now reset the request first.",
      "Also: gRPC streaming, the QUERY method, nested collection folders, and a CLI that reports what it cannot run instead of running something subtly different.",
    ],
  },
];

function toParts(version: string): number[] {
  return version.split(".").map(n => parseInt(n, 10) || 0);
}

/** true si a es más nueva que b. */
export function isNewer(a: string, b: string): boolean {
  const pa = toParts(a);
  const pb = toParts(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da !== db) return da > db;
  }
  return false;
}

/** No se anuncia una versión más nueva que la que corre. */
export function unseenReleases(lastSeenVersion: string): Release[] {
  return RELEASES.filter(
    r => isNewer(r.version, lastSeenVersion) && !isNewer(r.version, APP_VERSION),
  );
}

/**
 * Entrada que merece el panel de bienvenida: marcada como major, no vista, y
 * que no sea más nueva que la versión instalada.
 */
export function pendingMajorRelease(lastSeenVersion: string): Release | null {
  return unseenReleases(lastSeenVersion).find(r => r.major) ?? null;
}
