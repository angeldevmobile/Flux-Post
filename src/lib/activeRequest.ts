import { resolveAncestorsAcross } from "@/lib/inheritance";
import { authToRequest } from "@/lib/authHeaders";
import { appendQuery } from "@/lib/requestUrl";
import { runPreRequestScript } from "@/lib/preRequest";
import { useCollectionsStore } from "@/stores/collections";
import { useEnvironmentStore } from "@/stores/environment";
import { useRequestStore } from "@/stores/request";
import type { HttpMethod, HttpRequest } from "@/lib/tauri";

export interface PreparedActiveRequest {
  request: HttpRequest;
  /** Script de post-response, con el heredado delante. */
  postScript: string;
  preScriptError?: string;
}

/** Se lee en cada uso: el script es asincrono y el entorno puede cambiar. */
function currentVars(): Record<string, string> {
  const { environments, activeId } = useEnvironmentStore.getState();
  return environments.find(e => e.id === activeId)?.variables ?? {};
}

/**
 * Convierte la peticion abierta en el panel en lo que se manda por el cable:
 * herencia, script de pre-request, variables y firma AWS.
 *
 * Vivia dentro del boton Send, y el load test, que no podia llamarlo, mandaba
 * solo metodo y url: contra un endpoint con auth media lo rapido que devuelve
 * un 401.
 */
export async function prepareActiveRequest(
  override?: { method?: HttpMethod; url?: string },
): Promise<PreparedActiveRequest> {
  const panel = useRequestStore.getState();
  const { resolveVariable } = useEnvironmentStore.getState();
  const req = panel.getRequest(override);

  // Fondo heredado de la carpeta y de la coleccion. Va debajo de lo que
  // tenga la request: lo propio siempre pisa a lo heredado, y el script de
  // pre-request pisa a los dos porque corre despues.
  const { collections, activeRequestId } = useCollectionsStore.getState();
  const inherited = activeRequestId ? resolveAncestorsAcross(collections, activeRequestId) : null;
  const inheritedAuth = panel.authType === "none"
    ? authToRequest(inherited?.auth)
    : { headers: {}, query: {} };
  if (inherited) {
    req.headers = { ...inherited.headers, ...inheritedAuth.headers, ...req.headers };
  }

  // El script de la coleccion y el de la carpeta corren antes que el de la
  // request, igual que en el collection runner y en `flux run`.
  const joinScripts = (outer: string | undefined, own: string) =>
    [outer, own].map(v => v?.trim()).filter(Boolean).join("\n");
  const preScript = joinScripts(inherited?.scripts?.preRequest, panel.preRequestScript);
  const postScript = joinScripts(inherited?.scripts?.postResponse, panel.postResponseScript);

  let preScriptError: string | undefined;
  if (preScript) {
    const { activeId, updateEnvironment } = useEnvironmentStore.getState();
    const mutations = await runPreRequestScript(preScript, currentVars());
    preScriptError = mutations.error;
    Object.assign(req.headers, mutations.headers);
    if (activeId && Object.keys(mutations.envVars).length > 0) {
      updateEnvironment(activeId, { variables: { ...currentVars(), ...mutations.envVars } });
    }
  }

  req.url = resolveVariable(req.url);
  // La query heredada se añade despues de interpolar: `encodeURIComponent`
  // sobre un `{{VAR}}` sin resolver lo dejaria como `%7B%7BVAR%7D%7D`.
  if (Object.keys(inheritedAuth.query).length > 0) {
    req.url = appendQuery(
      req.url,
      Object.fromEntries(
        Object.entries(inheritedAuth.query).map(([k, v]) => [k, resolveVariable(v)]),
      ),
    );
  }
  const request: HttpRequest = {
    ...req,
    headers: Object.fromEntries(
      Object.entries(req.headers).map(([k, v]) => [k, resolveVariable(v)]),
    ),
    body: req.body ? resolveVariable(req.body) : undefined,
  };

  // AWS SigV4 firma sobre url y cuerpo ya resueltos, asi que va al final.
  if (panel.authType === "awssigv4" && panel.authAwsAccessKeyId) {
    const { signAwsRequest } = await import("@/lib/awsSigV4");
    Object.assign(request.headers, await signAwsRequest(
      request.method,
      request.url,
      request.headers,
      request.body,
      {
        accessKeyId: panel.authAwsAccessKeyId,
        secretAccessKey: panel.authAwsSecretAccessKey,
        sessionToken: panel.authAwsSessionToken || undefined,
        region: panel.authAwsRegion,
        service: panel.authAwsService,
      },
    ));
  }

  return { request, postScript, preScriptError };
}

/** Si dos urls ya resueltas van al mismo esquema, host y puerto. */
export function sameOrigin(a: string, b: string): boolean {
  if (a === b) return true;
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}
