import { supabase } from "@/lib/supabase";
import type { Collection } from "@/lib/tauri";

/**
 * El servidor de workspaces (Cloudflare). Sin direccion configurada, Flux se
 * comporta como si los workspaces no existieran. En desarrollo se pone en
 * `.env.local`; ver el README de flux-cloud.
 */
export const WORKSPACES_URL: string = (import.meta.env.VITE_WORKSPACES_URL ?? "").replace(/\/+$/, "");
export const WORKSPACES_ENABLED = WORKSPACES_URL !== "";

export type Plan = "free" | "team" | "business";
export type Role = "owner" | "editor" | "viewer";
export type InviteRole = "editor" | "viewer";

export interface Workspace {
  id: string;
  name: string;
  plan: Plan;
  planStatus: string | null;
  role: Role;
  members: number;
  memberLimit: number;
  /** Tiene mas miembros de los que admite su plan. */
  readOnly: boolean;
}

export interface Member { userId: string; email: string; name: string; role: Role; joinedAt: number }
export interface Invite { id: string; role: InviteRole; uses: number; createdAt: number; expiresAt: number }
export interface NewInvite { id: string; role: InviteRole; token: string; expiresAt: number }
export interface InvitePreview {
  workspaceId: string; workspace: string; role: InviteRole;
  invitedBy: string | null; members: number; collections: number;
}

/** Fechas del plan de pago. El plan en si va en `Workspace`. */
export interface Billing { nextPaymentAt: number | null; endsAt: number | null }

export interface RemoteCollection {
  id: string;
  version: number;
  deleted: boolean;
  data: Collection | null;
  updatedAt: number;
  updatedBy: string;
  updatedByName: string | null;
}
export interface ChangesPage { collections: RemoteCollection[]; cursor: number; more: boolean }
export type PutResult = { ok: true; version: number } | { ok: false; remote: RemoteCollection };

/** `code` es estable; `network` significa que no se llego a hablar con el servidor. */
export class WorkspaceError extends Error {
  constructor(readonly code: string, message: string, readonly status = 0) {
    super(message);
  }
}

async function call(method: string, path: string, body?: unknown): Promise<{ status: number; json: unknown }> {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) throw new WorkspaceError("unauthorized", "Sign in to use workspaces", 401);

  let status: number;
  let text: string;
  try {
    const res = await fetch(`${WORKSPACES_URL}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${session.access_token}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    status = res.status;
    text = await res.text();
  } catch {
    throw new WorkspaceError("network", "Could not reach the workspace server");
  }

  let json: unknown = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* se trata abajo */ }
  // El conflicto lleva la version del servidor: lo resuelve quien llama.
  if ((status >= 200 && status < 300) || (status === 409 && (json as { remote?: unknown } | null)?.remote)) {
    return { status, json };
  }
  const e = (json ?? {}) as { error?: string; message?: string };
  throw new WorkspaceError(e.error ?? "internal", e.message ?? `The workspace server answered ${status}`, status);
}

const get = async <T>(path: string) => (await call("GET", path)).json as T;
const send = async <T>(method: string, path: string, body?: unknown) => (await call(method, path, body)).json as T;
const ws = (id: string) => `/v1/workspaces/${encodeURIComponent(id)}`;

function asPut({ status, json }: { status: number; json: unknown }): PutResult {
  return status === 409
    ? { ok: false, remote: (json as { remote: RemoteCollection }).remote }
    : { ok: true, version: (json as { version: number }).version };
}

export const workspaceApi = {
  list: async () => (await get<{ workspaces: Workspace[] }>("/v1/workspaces")).workspaces,
  create: (name: string) => send<Workspace>("POST", "/v1/workspaces", { name }),
  detail: (id: string) => get<Workspace & { people: Member[] }>(ws(id)),
  rename: (id: string, name: string) => send<Workspace>("PATCH", ws(id), { name }),
  remove: (id: string) => send<null>("DELETE", ws(id)),

  setRole: (id: string, userId: string, role: InviteRole) =>
    send<null>("PATCH", `${ws(id)}/members/${encodeURIComponent(userId)}`, { role }),
  removeMember: (id: string, userId: string) =>
    send<null>("DELETE", `${ws(id)}/members/${encodeURIComponent(userId)}`),

  /** `null` mientras el servidor no tenga los cobros abiertos. */
  billing: async (id: string): Promise<Billing | null> => {
    try {
      return await get<Billing>(`${ws(id)}/billing`);
    } catch (e) {
      if (e instanceof WorkspaceError && e.status === 404) return null;
      throw e;
    }
  },
  /** Con `url` hay que pagar en el navegador; sin ella, el cambio ya esta hecho. */
  changePlan: (id: string, plan: Plan) => send<{ url: string | null }>("POST", `${ws(id)}/billing/plan`, { plan }),
  /** Pagina de Paddle, de un solo uso, para cambiar la tarjeta o cancelar. */
  billingPage: (id: string, action: "payment" | "cancel") => send<{ url: string }>("POST", `${ws(id)}/billing/portal`, { action }),

  invites: async (id: string) => (await get<{ invites: Invite[] }>(`${ws(id)}/invites`)).invites,
  invite: (id: string, role: InviteRole) => send<NewInvite>("POST", `${ws(id)}/invites`, { role }),
  revokeInvite: (id: string, invite: string) =>
    send<null>("DELETE", `${ws(id)}/invites/${encodeURIComponent(invite)}`),
  previewInvite: (token: string) => send<InvitePreview>("POST", "/v1/invites/preview", { token }),
  acceptInvite: (token: string) => send<Workspace>("POST", "/v1/invites/accept", { token }),

  changes: (id: string, since: number) => get<ChangesPage>(`${ws(id)}/collections?since=${since}`),
  put: async (id: string, collection: Collection, base: number | null) =>
    asPut(await call("PUT", `${ws(id)}/collections/${encodeURIComponent(collection.id)}`, { base, data: collection })),
  removeCollection: async (id: string, collection: string, base: number) =>
    asPut(await call("DELETE", `${ws(id)}/collections/${encodeURIComponent(collection)}?base=${base}`)),
};

// ── Links de invitacion ─────────────────────────────────────

const INVITE_PAGE_URL = "https://fluxapi.dev/join.html";
export const INVITE_DEEP_LINK = "flux://join/";

/** En el fragmento: no llega al servidor de la pagina ni a los logs. */
export const inviteUrl = (token: string) => `${INVITE_PAGE_URL}#${token}`;

/** 24 bytes en base64url: siempre 32 caracteres. */
export function parseInviteToken(input: string): string | null {
  const text = input.trim();
  if (/^[\w-]{32}$/.test(text)) return text;
  return text.match(/(?:join(?:\.html)?#|flux:\/\/join\/)([\w-]{32})(?![\w-])/i)?.[1] ?? null;
}
