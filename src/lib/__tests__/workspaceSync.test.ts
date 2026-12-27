import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Collection } from "@/lib/tauri";

/**
 * Dos personas en un workspace: "me" es la app de verdad, con un disco en
 * memoria; "ana" habla directamente con la API.
 *
 * Por defecto el servidor es el de abajo. Con FLUX_CLOUD_TEST_URL y los tokens
 * de las dos personas se usa uno real; ver el README de flux-cloud.
 */
const real = process.env.FLUX_CLOUD_TEST_URL;
const URL_ = real ?? "http://cloud.test";
const TOKENS = { me: process.env.FLUX_CLOUD_TEST_ME ?? "me", ana: process.env.FLUX_CLOUD_TEST_ANA ?? "ana" };

const h = vi.hoisted(() => ({
  disk: new Map<string, Map<string, unknown>>(),
  states: new Map<string, string>(),
  toasts: [] as string[],
  /** Se ejecuta justo antes de que una escritura llegue al disco. */
  beforeWrite: null as null | (() => void),
  token: "",
}));

vi.mock("sonner", () => ({
  toast: Object.assign((m: string) => h.toasts.push(m), {
    warning: (m: string) => h.toasts.push(m), error: (m: string) => h.toasts.push(m), success: () => {},
  }),
}));
vi.mock("@tauri-apps/api/path", () => ({
  appDataDir: async () => "/data", join: async (...p: string[]) => p.join("/"),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, a: { dir: string; name: string; content: string | null; collection: Collection }) => {
    await Promise.resolve();
    const dir = () => h.disk.get(a.dir) ?? h.disk.set(a.dir, new Map()).get(a.dir)!;
    if (cmd === "create_collections_dir") { dir(); return; }
    if (cmd === "load_collections") return structuredClone([...dir().values()]);
    if (cmd === "save_collection") {
      h.beforeWrite?.();
      const { rootDir: _, ...data } = a.collection;
      dir().set(a.collection.id, JSON.parse(JSON.stringify(data)));
      return;
    }
    if (cmd === "delete_yaml_file") {
      if (!dir().delete(a.name.replace(/\.yaml$/, ""))) throw new Error("not found");
      return;
    }
    if (cmd === "load_sync_state") return h.states.get(a.dir) ?? null;
    if (cmd === "save_sync_state") {
      if (a.content === null) h.states.delete(a.dir); else h.states.set(a.dir, a.content);
      return;
    }
    throw new Error(`unexpected ${cmd}`);
  },
}));
vi.mock("@/lib/supabase", () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: { access_token: h.token } } }) } },
}));

// ── Servidor simulado, con las mismas respuestas que flux-cloud ─────────────

interface Row { version: number; seq: number; data: unknown; by: string }
let rows: Map<string, Row>;
let seq = 0;
let role = "owner";
let member = true;
let offline = false;
/** Se ejecuta cuando el servidor ya ha atendido, antes de que llegue la respuesta. */
let afterServer: null | ((method: string, path: string) => void) = null;

function fakeServer(method: string, path: string, body: Record<string, unknown>, who: string): Response {
  const json = (status: number, v: unknown) => Response.json(v, { status });
  const show = (id: string, r: Row) => ({
    id, version: r.version, deleted: r.data === null, data: r.data, updatedAt: 1, updatedBy: r.by, updatedByName: r.by,
  });
  const ws = { id: "w1", name: "Acme", plan: "free", planStatus: null, role, members: 2, memberLimit: 3, readOnly: false };
  if (path === "/v1/workspaces") return json(200, { workspaces: member || who === "ana" ? [ws] : [] });
  if (!member && who === "me") return json(404, { error: "not_found", message: "Workspace not found" });
  const [, id, since] = path.match(/^\/v1\/workspaces\/w1\/collections(?:\/([^?]+))?(?:\?(?:since|base)=(\d+))?$/)!;
  if (method === "GET") {
    const list = [...rows].filter(([, r]) => r.seq > Number(since)).sort((a, b) => a[1].seq - b[1].seq);
    return json(200, { collections: list.map(([i, r]) => show(i, r)), cursor: list[list.length - 1]?.[1].seq ?? Number(since), more: false });
  }
  if (role === "viewer" && who === "me") return json(403, { error: "forbidden", message: "Viewers cannot change shared collections" });
  const row = rows.get(id);
  const base = method === "PUT" ? body.base : Number(since);
  if (base === null ? row : row?.version !== base) return json(409, { error: "conflict", remote: show(id, row!) });
  const version = (row?.version ?? 0) + 1;
  rows.set(id, { version, seq: ++seq, data: method === "PUT" ? body.data : null, by: who });
  return json(200, { id, version });
}

const netFetch = globalThis.fetch;
async function wire(input: string, init: RequestInit): Promise<Response> {
  const who = (init.headers as Record<string, string>).Authorization.slice(7) === TOKENS.ana ? "ana" : "me";
  if (offline && who === "me") throw new TypeError("fetch failed");
  const path = input.slice(URL_.length);
  const res = real
    ? await netFetch(input, init)
    : fakeServer(init.method!, path, init.body ? JSON.parse(init.body as string) : {}, who);
  if (who === "me") afterServer?.(init.method!, path);
  return res;
}

// ── La app ──────────────────────────────────────────────────────────────────

let sync: typeof import("@/lib/workspaceSync");
let api: typeof import("@/lib/workspaceApi").workspaceApi;
let tauri: typeof import("@/lib/tauri");
let ws: typeof import("@/stores/workspaces").useWorkspacesStore;
let cols: typeof import("@/stores/collections").useCollectionsStore;
let conflicts: typeof import("@/stores/conflicts").useConflictsStore;
let W = "w1";

const col = (id: string, name: string): Collection => ({ id, name, requests: [], folders: [], expanded: false });
const files = () => h.disk.get(sync.workspaceDir(W))! as Map<string, Collection>;
const names = () => Object.fromEntries([...files()].map(([id, c]) => [id, c.name]));
const shown = () => Object.fromEntries(cols.getState().collections.map(c => [c.id, c.name]));
/** Guardar como lo hace la app: a partir de lo que hay en el store. */
const edit = (id: string, name: string) => tauri.saveCollection(sync.workspaceDir(W), { ...col(id, name) });
const go = () => sync.syncWorkspace(W);

async function as<T>(who: "ana", task: () => Promise<T>): Promise<T> {
  h.token = TOKENS[who];
  try { return await task(); } finally { h.token = TOKENS.me; }
}
const ana = {
  put: (id: string, name: string, base: number | null) => as("ana", () => api.put(W, col(id, name), base)),
  remove: (id: string, base: number) => as("ana", () => api.removeCollection(W, id, base)),
  sees: () => as("ana", async () =>
    Object.fromEntries((await api.changes(W, 0)).collections.filter(c => !c.deleted).map(c => [c.id, c.data!.name]))),
};

async function boot() {
  vi.resetModules();
  vi.stubEnv("VITE_WORKSPACES_URL", URL_);
  sync = await import("@/lib/workspaceSync");
  api = (await import("@/lib/workspaceApi")).workspaceApi;
  tauri = await import("@/lib/tauri");
  ws = (await import("@/stores/workspaces")).useWorkspacesStore;
  cols = (await import("@/stores/collections")).useCollectionsStore;
  conflicts = (await import("@/stores/conflicts")).useConflictsStore;
  await sync.startWorkspaces("me");
  await sync.switchWorkspace(W);
}

beforeEach(async () => {
  Object.assign(h, { beforeWrite: null, token: TOKENS.me });
  h.disk.clear(); h.states.clear(); h.toasts.length = 0; localStorage.clear();
  rows = new Map(); seq = 0; role = "owner"; member = true; offline = false; afterServer = null;
  vi.stubGlobal("fetch", wire);
  vi.stubGlobal("window", { addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal("document", { hidden: true });
  if (real) {
    // Uno nuevo por prueba, con ana dentro como editora.
    vi.resetModules();
    vi.stubEnv("VITE_WORKSPACES_URL", URL_);
    const { workspaceApi } = await import("@/lib/workspaceApi");
    for (const w of await workspaceApi.list()) await workspaceApi.remove(w.id);
    W = (await workspaceApi.create("Acme")).id;
    const { token } = await workspaceApi.invite(W, "editor");
    await as("ana", () => workspaceApi.acceptInvite(token));
  }
  await boot();
});
afterEach(() => { sync.stopWorkspaces(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("workspace sync", () => {
  it("sends my changes and brings the others'", async () => {
    await edit("a", "mine");
    await ana.put("b", "hers", null);
    await go();
    expect(names()).toEqual({ a: "mine", b: "hers" });
    expect(await ana.sees()).toEqual({ a: "mine", b: "hers" });
    expect(shown()).toMatchObject({ b: "hers" });
    await ana.put("a", "hers now", 1);
    await go();
    expect(names().a).toBe("hers now");
    expect(ws.getState().status[W]).toBe("synced");
  });

  it("keeps working offline and sends everything later", async () => {
    offline = true;
    await edit("a", "one");
    await go();
    expect(ws.getState().status[W]).toBe("offline");
    await edit("a", "two");
    offline = false;
    await go();
    expect(await ana.sees()).toEqual({ a: "two" });
  });

  it("sends pending changes after a restart", async () => {
    offline = true;
    await edit("a", "offline");
    await go();
    sync.stopWorkspaces();
    offline = false;
    await boot();
    expect(await ana.sees()).toEqual({ a: "offline" });
  });

  describe("after a crash", () => {
    /** El webview graba localStorage con retraso: se pierde. El disco queda como estaba. */
    async function crash(notes = new Map(h.states)) {
      sync.stopWorkspaces();
      localStorage.clear();
      h.states = notes;
      offline = false;
      await boot();
    }
    /** Para volver a un estado mas viejo que las colecciones. */
    const notes = () => new Map(h.states);

    it("sends what was saved offline, without taking my own version for someone else's", async () => {
      await edit("a", "v1");
      await go();
      await edit("a", "v2");
      await go();
      offline = true;
      await edit("a", "offline");
      await crash();
      expect(conflicts.getState().conflicts).toHaveLength(0);
      expect(await ana.sees()).toEqual({ a: "offline" });
    });

    it("notes the change on disk before writing the collection", async () => {
      await edit("a", "v1");
      await go();
      let noted = "";
      h.beforeWrite = () => { noted = h.states.get(sync.workspaceDir(W))!; };
      await edit("a", "v2");
      expect(JSON.parse(noted).entries.a).toEqual({ version: 1, dirty: true });
    });

    it("still sends an edit saved offline", async () => {
      await edit("a", "v1");
      await go();
      const before = notes();
      offline = true;
      await edit("a", "offline");
      await crash(before);
      expect(names()).toEqual({ a: "offline" });
      expect(await ana.sees()).toEqual({ a: "offline" });
    });

    it("still sends a collection created offline", async () => {
      const before = notes();
      offline = true;
      await edit("n", "new");
      await crash(before);
      expect(await ana.sees()).toEqual({ n: "new" });
    });

    it("asks if someone else changed it meanwhile", async () => {
      await edit("a", "v1");
      await go();
      const before = notes();
      offline = true;
      await edit("a", "mine");
      await ana.put("a", "hers", 1);
      await crash(before);
      expect(names()).toEqual({ a: "mine" });
      expect(conflicts.getState().conflicts).toHaveLength(1);
    });

    it("does not invent changes when everything had been sent", async () => {
      const before = notes();
      await edit("a", "v1");
      await go();
      await edit("a", "v2");
      await go();
      await crash(before);
      expect(conflicts.getState().conflicts).toHaveLength(0);
      const { cursor } = await as("ana", () => api.changes(W, 0));
      await go();
      expect((await as("ana", () => api.changes(W, 0))).cursor).toBe(cursor);
    });
  });

  describe("when two people change the same collection", () => {
    beforeEach(async () => {
      await edit("a", "v1");
      await go();
      await ana.put("a", "hers", 1);
      await edit("a", "mine");
      await go();
    });

    it("overwrites nothing and asks", async () => {
      expect(conflicts.getState().conflicts).toHaveLength(1);
      expect(names()).toEqual({ a: "mine" });
      expect(await ana.sees()).toEqual({ a: "hers" });
      // Insistir no lo resuelve solo.
      await go();
      expect(await ana.sees()).toEqual({ a: "hers" });
    });

    it("keeps mine, with what was edited after the notice", async () => {
      await edit("a", "mine, later");
      await sync.resolveWorkspaceConflict(conflicts.getState().conflicts[0], "local");
      expect(await ana.sees()).toEqual({ a: "mine, later" });
      expect(conflicts.getState().conflicts).toHaveLength(0);
    });

    it("keeps theirs", async () => {
      await sync.resolveWorkspaceConflict(conflicts.getState().conflicts[0], "remote");
      expect(names()).toEqual({ a: "hers" });
      expect(await ana.sees()).toEqual({ a: "hers" });
    });

    it("keeps both", async () => {
      await sync.keepBothVersions(conflicts.getState().conflicts[0]);
      expect(Object.values(await ana.sees()).sort()).toEqual(["hers", "mine (my copy)"]);
      expect(names()).toEqual(await ana.sees());
    });
  });

  it("does not see a conflict when both made the same change", async () => {
    await edit("a", "v1");
    await go();
    await ana.put("a", "same", 1);
    await edit("a", "same");
    await go();
    expect(conflicts.getState().conflicts).toHaveLength(0);
    await edit("a", "next");
    await go();
    expect(await ana.sees()).toEqual({ a: "next" });
  });

  it("recovers from a save whose answer was lost", async () => {
    await edit("a", "v1");
    afterServer = (m) => { if (m === "PUT") { afterServer = null; throw new TypeError("connection reset"); } };
    await go();
    expect(ws.getState().status[W]).toBe("offline");
    await go();
    expect(conflicts.getState().conflicts).toHaveLength(0);
    await edit("a", "v2");
    await go();
    expect(await ana.sees()).toEqual({ a: "v2" });
  });

  it("does not lose an edit made while the previous one is being sent", async () => {
    await edit("a", "v1");
    let second: Promise<void> | undefined;
    afterServer = (m) => { if (m === "PUT") { afterServer = null; second = edit("a", "v2"); } };
    await go();
    await second;
    await go();
    expect(conflicts.getState().conflicts).toHaveLength(0);
    expect(names()).toEqual({ a: "v2" });
    expect(await ana.sees()).toEqual({ a: "v2" });
  });

  it("does not overwrite a change that arrives while I am saving", async () => {
    await edit("a", "v1");
    await go();
    await ana.put("a", "hers", 1);
    // Mi guardado se pide justo cuando lo suyo se esta escribiendo en disco.
    let mine: Promise<void> | undefined;
    h.beforeWrite = () => { h.beforeWrite = null; mine = edit("a", "mine"); };
    await go();
    await mine;
    await go();
    expect(names()).toEqual({ a: "mine" });
    expect(await ana.sees()).toEqual({ a: "hers" });
    expect(conflicts.getState().conflicts).toHaveLength(1);
  });

  describe("deleting", () => {
    beforeEach(async () => { await edit("a", "v1"); await go(); });

    it("removes what someone else deleted", async () => {
      await ana.remove("a", 1);
      await go();
      expect(names()).toEqual({});
      expect(shown()).toEqual({});
    });

    it("keeps it if I had changes that were not sent", async () => {
      await ana.remove("a", 1);
      await edit("a", "mine");
      await go();
      expect(await ana.sees()).toEqual({ a: "mine" });
      expect(h.toasts.some(t => t.includes("was deleted by"))).toBe(true);
    });

    it("deletes for everyone", async () => {
      await sync.deleteWorkspaceCollection({ ...col("a", "v1"), rootDir: sync.workspaceDir(W) });
      expect(names()).toEqual({});
      expect(await ana.sees()).toEqual({});
      await go();
      expect(names()).toEqual({});
    });

    it("refuses if someone has just changed it, or offline", async () => {
      const target = { ...col("a", "v1"), rootDir: sync.workspaceDir(W) };
      offline = true;
      await expect(sync.deleteWorkspaceCollection(target)).rejects.toThrow("reach");
      offline = false;
      await ana.put("a", "hers", 1);
      await expect(sync.deleteWorkspaceCollection(target)).rejects.toThrow("just changed");
      expect(await ana.sees()).toEqual({ a: "hers" });
    });
  });

  it("restores a file deleted by hand", async () => {
    await edit("a", "v1");
    await go();
    files().delete("a");
    await go();
    expect(names()).toEqual({ a: "v1" });
  });

  it("asks when this computer forgot which version it had", async () => {
    await edit("a", "v1");
    await go();
    await ana.put("a", "hers", 1);
    sync.stopWorkspaces();
    h.states.clear();
    await boot();
    expect(names()).toEqual({ a: "v1" });
    expect(conflicts.getState().conflicts).toHaveLength(1);
  });

  it("copies a personal collection without its literal credentials", async () => {
    const mine = { ...col("api", "My API"), auth: { type: "bearer", token: "sk-secret" } } as Collection;
    expect(await sync.copyToWorkspace(mine, ws.getState().list[0])).toBe(1);
    await go();
    const [saved] = [...files().values()];
    expect(saved.id).toMatch(/^my-api-[0-9a-f]{8}$/);
    expect(JSON.stringify((await as("ana", () => api.changes(W, 0))).collections)).not.toContain("sk-secret");
  });

  it("removes the copy when access is lost, but not unsent work", async () => {
    await edit("a", "v1");
    await go();
    if (real) return; // quitar a la duena de su propio workspace no se puede
    member = false;
    await sync.refreshWorkspaces();
    expect(files().size).toBe(0);
    expect(ws.getState().activeId).toBeNull();
    expect(h.toasts).toContain("You are no longer in Acme");
    await expect(edit("a", "late")).rejects.toThrow("no longer have access");

    member = true;
    await sync.refreshWorkspaces();
    await sync.switchWorkspace(W);
    offline = true;
    await edit("a", "unsent");
    offline = false;
    member = false;
    await sync.refreshWorkspaces();
    expect(names()).toEqual({ a: "unsent" });
    expect(h.toasts.some(t => t.includes("no longer have access"))).toBe(true);
  });

  it.skipIf(!!real)("does not let a viewer save, not even on disk", async () => {
    role = "viewer";
    await sync.refreshWorkspaces();
    await expect(edit("a", "x")).rejects.toThrow("not change it");
    expect(names()).toEqual({});
  });

  it.skipIf(!!real)("ignores a name that is not a plain file name", async () => {
    for (const id of ["../evil", "..", "a/b", "Con Espacios", "a.yaml", ""]) {
      rows.set(id, { version: 1, seq: ++seq, data: col(id, "x"), by: "ana" });
    }
    await go();
    expect(names()).toEqual({});
  });
});

describe("parseInviteToken", () => {
  it("accepts the link, the deep link and the token", async () => {
    const { parseInviteToken, inviteUrl } = await import("@/lib/workspaceApi");
    const token = "Ab-_".repeat(8);
    for (const x of [token, ` ${inviteUrl(token)} `, `flux://join/${token}`]) expect(parseInviteToken(x)).toBe(token);
    for (const x of ["", "hello", `${inviteUrl(token)}x`, `flux://share/${token}`]) expect(parseInviteToken(x)).toBeNull();
  });
});
