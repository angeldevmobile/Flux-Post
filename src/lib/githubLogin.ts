import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { Session } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase";
import { startOAuthCallback } from "@/lib/tauri";

/** Retira el intento anterior cuando empieza otro. */
let supersede: (() => void) | null = null;

/**
 * Inicia sesion con GitHub en el navegador. Devuelve `null` si, mientras tanto,
 * se empezo otro intento: ese es el que manda y este no debe tocar la pantalla.
 */
export async function signInWithGitHub(): Promise<Session | null> {
  supersede?.();
  let replaced = false;
  let settle!: (code: string | null) => void;
  let fail!: (error: Error) => void;
  const code = new Promise<string | null>((resolve, reject) => { settle = resolve; fail = reject; });
  // Si algo falla antes del `await code`, su rechazo no debe quedar sin dueño.
  code.catch(() => {});
  const mine = () => { replaced = true; settle(null); };
  supersede = mine;

  const unlisten: UnlistenFn[] = [];
  try {
    // Corta en Rust el login anterior, asi que desde aqui los avisos son de este.
    const port = await startOAuthCallback();
    // Antes de abrir el navegador: con la sesion ya iniciada en GitHub la vuelta
    // es inmediata y el aviso se perdia.
    unlisten.push(await listen<string>("supabase-oauth-code", (e) => settle(e.payload)));
    unlisten.push(await listen<string>("supabase-oauth-error", (e) => fail(new Error(e.payload))));
    if (replaced) return null;

    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: "github",
      options: {
        redirectTo: `http://127.0.0.1:${port}`,
        skipBrowserRedirect: true,
        scopes: "user:email",
      },
    });
    if (replaced) return null;
    if (error || !data.url) throw new Error(error?.message ?? "Could not start the GitHub sign-in");
    await openUrl(data.url);

    const received = await code;
    if (received === null) return null;
    const exchanged = await supabase.auth.exchangeCodeForSession(received);
    if (replaced) return null;
    if (exchanged.error || !exchanged.data.session) {
      throw new Error(exchanged.error?.message ?? "Could not get the session");
    }
    return exchanged.data.session;
  } catch (e) {
    if (replaced) return null;
    throw e;
  } finally {
    unlisten.forEach((off) => off());
    if (supersede === mine) supersede = null;
  }
}
