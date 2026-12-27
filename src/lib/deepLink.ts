import { getCurrent, onOpenUrl } from "@tauri-apps/plugin-deep-link";
import { parseShareId, SHARE_DEEP_LINK } from "@/lib/share";
import { useNavStore } from "@/stores/nav";
import { INVITE_DEEP_LINK, parseInviteToken, WORKSPACES_ENABLED } from "@/lib/workspaceApi";

/**
 * Enlaces `flux://` que abren la app.
 *
 * Hay dos: `flux://share/<id>`, el boton "Open in Flux" de la pagina de un link
 * compartido, y `flux://join/<token>`, el de una invitacion a un workspace.
 * Llegan por dos caminos: `getCurrent` si fue el enlace
 * el que arranco Flux, y `onOpenUrl` si Flux ya estaba abierto (en Windows y
 * Linux lo reenvia el plugin single-instance).
 */
function handle(urls: string[] | null) {
  for (const url of urls ?? []) {
    if (WORKSPACES_ENABLED && url.toLowerCase().startsWith(INVITE_DEEP_LINK)) {
      const token = parseInviteToken(url);
      if (token) useNavStore.getState().openInvite(token);
      continue;
    }
    if (!url.toLowerCase().startsWith(SHARE_DEEP_LINK)) continue;
    const id = parseShareId(url);
    if (id) useNavStore.getState().openShare(id);
  }
}

let started = false;

export async function initDeepLinks(): Promise<void> {
  if (started) return;
  started = true;
  try {
    handle(await getCurrent());
    await onOpenUrl(handle);
  } catch {
    // Fuera de Tauri (vite en el navegador, los tests) no hay plugin.
  }
}
