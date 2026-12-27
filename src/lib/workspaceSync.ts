import { toast } from "sonner";
import {
  workspaceApi, WorkspaceError, WORKSPACES_ENABLED,
  type RemoteCollection, type Workspace,
} from "@/lib/workspaceApi";
import { canEdit, useWorkspacesStore, type SyncStatus } from "@/stores/workspaces";
import { useCollectionsStore } from "@/stores/collections";
import { useConflictsStore, type Conflict } from "@/stores/conflicts";
import {
  createCollectionsDir, deleteYamlFile, loadCollections, loadSyncState, saveCollection, saveSyncState,
  setSaveInterceptor,
  type Collection,
} from "@/lib/tauri";
import { loadAllRoots, setWorkspaceRoot } from "@/lib/collectionRoots";
import { fingerprint, sameContent } from "@/lib/canonical";
import { sanitizeForShare, toImportable } from "@/lib/share";

/**
 * Workspaces de equipo.
 *
 * Un workspace es una carpeta de colecciones que gestiona Flux
 * (`<datos de la app>/workspaces/<usuario>/<workspace>`), con lo que editar,
 * ejecutar y trabajar sin conexion funciona igual que con cualquier otra. Este
 * modulo mantiene esa carpeta igual que el servidor.
 *
 * Reglas que evitan perder trabajo:
 *  - Cada guardado marca la coleccion como pendiente ANTES de escribirla, y solo
 *    se desmarca cuando el servidor confirma.
 *  - La marca va en un fichero junto a las colecciones: localStorage llega al
 *    disco con segundos de retraso, y un cuelgue la perderia. Y aun asi manda la
 *    coleccion: si no es lo ultimo que se sincronizo, hay cambios.
 *  - Se sube declarando sobre que version se edito. Si el servidor va por otra,
 *    no se pisa nada: decide el usuario.
 *  - Lo remoto solo se escribe encima de algo sin cambios pendientes.
 */

// ─────────────────────────────────────
// Estado por workspace, en este equipo
// ─────────────────────────────────────

interface Entry {
  version: number | null;
  dirty: boolean;
  /** Huella del fichero tal como quedo al sincronizarlo. */
  hash?: string;
}
interface SyncState { cursor: number; entries: Record<string, Entry> }

const store = useWorkspacesStore;
let baseDir = "";
const sep = () => (baseDir.includes("\\") ? "\\" : "/");
export const workspaceDir = (wsId: string) => `${baseDir}${sep()}${wsId}`;

/** Por carpeta, que ya distingue a la persona. */
const states = new Map<string, { state: SyncState; saved: string }>();

/** Hay que esperarla antes de leer o cambiar el estado de un workspace. */
async function loadState(wsId: string): Promise<void> {
  const dir = workspaceDir(wsId);
  if (states.has(dir)) return;
  const saved = await loadSyncState(dir);
  if (states.has(dir)) return;
  let state: SyncState = { cursor: 0, entries: {} };
  try {
    const s = JSON.parse(saved ?? "") as SyncState;
    if (typeof s.cursor === "number" && s.entries) state = s;
  } catch { /* sin estado o corrupto: se empieza de cero, que solo cuesta volver a comparar */ }
  states.set(dir, { state, saved: saved ?? "" });
}

const readState = (wsId: string): SyncState =>
  states.get(workspaceDir(wsId))?.state ?? { cursor: 0, entries: {} };

/** El cambio se ve al momento; la promesa termina cuando esta en el disco. */
async function updateState(wsId: string, change: (s: SyncState) => void): Promise<void> {
  const dir = workspaceDir(wsId);
  const held = states.get(dir);
  if (!held) return; // ya no se tiene acceso: no queda nada que apuntar
  change(held.state);
  await serial(`state:${dir}`, async () => {
    if (states.get(dir) !== held) return;
    const next = JSON.stringify(held.state);
    if (next === held.saved) return;
    await saveSyncState(dir, next);
    held.saved = next;
  });
}
const setEntry = (wsId: string, id: string, entry: Entry | null) =>
  updateState(wsId, s => { if (entry) s.entries[id] = entry; else delete s.entries[id]; });

const hasPending = (wsId: string) => Object.values(readState(wsId).entries).some(e => e.dirty);

/** Cuenta los guardados: dice si algo cambio mientras se hablaba con el servidor. */
const edits = new Map<string, number>();
/** Ultima version que subio este equipo: un 409 contra ella es contra uno mismo. */
const pushed = new Map<string, number>();
const k = (wsId: string, id: string) => `${wsId}/${id}`;

/** Ejecuta de una en una las tareas que comparten clave. */
const chains = new Map<string, Promise<unknown>>();
function serial<T>(key: string, task: () => Promise<T>): Promise<T> {
  const run = (chains.get(key) ?? Promise.resolve()).then(task, task);
  chains.set(key, run.catch(() => {}));
  return run;
}
const disk = <T>(wsId: string, task: () => Promise<T>) => serial(`disk:${wsId}`, task);

/**
 * El id es el nombre del fichero y viene de otra persona. En minusculas, porque
 * `Api` y `api` son el mismo fichero en Windows y en macOS.
 */
const VALID_ID = /^[a-z0-9][a-z0-9-]{0,99}$/;

export function newWorkspaceCollectionId(name: string): string {
  const base = toImportable({ id: "", name, requests: [], folders: [], expanded: true }, []).id;
  // Al azar: dos personas pueden crear "untitled" a la vez sin conexion.
  return `${base}-${crypto.randomUUID().slice(0, 8)}`;
}

/** Copia lista para un workspace, con ids propios. */
export function forWorkspace(col: Collection): Collection {
  const id = newWorkspaceCollectionId(col.name);
  const copy = toImportable(col, []);
  const rename = (x: string) => x.replace(copy.id, id);
  const folder = (f: Collection["folders"][number]): Collection["folders"][number] => ({
    ...f, id: rename(f.id),
    requests: f.requests.map(r => ({ ...r, id: rename(r.id) })),
    folders: (f.folders ?? []).map(folder),
  });
  return {
    ...copy, id,
    requests: copy.requests.map(r => ({ ...r, id: rename(r.id) })),
    folders: copy.folders.map(folder),
  };
}

/** Lo que viaja: sin lo que solo tiene sentido en este equipo. */
function toCloud(col: Collection): Collection {
  const { rootDir: _r, group: _g, ...rest } = col;
  return { ...rest, expanded: false };
}

const byDir = (dir: string) => store.getState().list.find(w => workspaceDir(w.id) === dir);
export const isWorkspaceDir = (dir: string | undefined) => !!dir && !!baseDir && dir.startsWith(baseDir + sep());

// ─────────────────────────────────────
// Guardar
// ─────────────────────────────────────

const warned = new Set<string>();

/** Pasa por aqui todo guardado de la app, venga de la pantalla que venga. */
function interceptSave(dir: string, col: Collection, write: () => Promise<void>): Promise<void> | null {
  if (!isWorkspaceDir(dir)) return null;
  const ws = byDir(dir);
  if (!ws) return Promise.reject(new Error("You no longer have access to this workspace"));
  if (!canEdit(ws)) {
    return Promise.reject(new Error(ws.readOnly
      ? "This workspace has more members than its plan allows, so it is read-only"
      : "You can view this workspace, but not change it"));
  }
  // La version se anota ahora, no cuando toque escribir: es la que tenia
  // delante quien edito, y entre medias puede llegar un cambio de otra persona.
  const base = readState(ws.id).entries[col.id]?.version ?? null;
  return disk(ws.id, async () => {
    await loadState(ws.id);
    edits.set(k(ws.id, col.id), (edits.get(k(ws.id, col.id)) ?? 0) + 1);
    await setEntry(ws.id, col.id, { version: base, dirty: true });
    await write();
    warnAboutSecrets(ws, col);
    scheduleSync(ws.id);
  });
}

function warnAboutSecrets(ws: Workspace, col: Collection) {
  if (warned.has(k(ws.id, col.id))) return;
  const { redactions } = sanitizeForShare(col);
  if (redactions.length === 0) return;
  warned.add(k(ws.id, col.id));
  toast.warning(`${col.name} has ${redactions.length === 1 ? "a credential" : `${redactions.length} credentials`} in plain text`, {
    description: `Everyone in ${ws.name} can read them. Use {{VARIABLES}} instead: environments are never shared.`,
    duration: 10_000,
  });
}

const timers = new Map<string, ReturnType<typeof setTimeout>>();
function scheduleSync(wsId: string) {
  clearTimeout(timers.get(wsId));
  timers.set(wsId, setTimeout(() => void syncWorkspace(wsId), 400));
}

// ─────────────────────────────────────
// Sincronizar
// ─────────────────────────────────────

const isActive = (wsId: string) => store.getState().activeId === wsId;

function showInStore(wsId: string, id: string, col: Collection | null) {
  if (!isActive(wsId)) return;
  const s = useCollectionsStore.getState();
  if (!col) {
    useCollectionsStore.setState({ collections: s.collections.filter(c => c.id !== id) });
  } else if (s.collections.some(c => c.id === id)) {
    s.replaceCollection({ ...col, rootDir: workspaceDir(wsId) });
  } else {
    s.addCollection({ ...col, rootDir: workspaceDir(wsId) });
  }
}

/** Escribe sin pasar por el interceptor: esto no es una edicion del usuario. */
async function writeRemote(wsId: string, remote: RemoteCollection) {
  const data = { ...remote.data!, id: remote.id, group: undefined };
  await saveCollection(workspaceDir(wsId), data, { raw: true });
  // La huella, de lo leido: al escribir se pierden los campos que esta version
  // de Flux no conoce, y si no pareceria editado.
  const written = (await loadCollections(workspaceDir(wsId))).find(c => c.id === remote.id);
  await setEntry(wsId, remote.id, { version: remote.version, dirty: false, hash: fingerprint(written) });
  showInStore(wsId, remote.id, data);
}

function raise(wsId: string, local: Collection, remote: RemoteCollection) {
  useConflictsStore.getState().raise({
    id: remote.id,
    name: local.name,
    local,
    remote: remote.data!,
    remoteVersion: remote.version,
    workspaceId: wsId,
    remoteBy: remote.updatedByName ?? undefined,
    remoteAt: remote.updatedAt,
  });
}
const inConflict = (wsId: string, id: string) =>
  useConflictsStore.getState().conflicts.some(c => c.workspaceId === wsId && c.id === id);

async function applyRemote(wsId: string, remote: RemoteCollection, locals: Map<string, Collection>) {
  if (!VALID_ID.test(remote.id)) return;
  await disk(wsId, async () => {
    const entry = readState(wsId).entries[remote.id];
    const local = locals.get(remote.id);

    if (remote.deleted) {
      if (!entry) return;
      if (entry.dirty) {
        // Aqui hay cambios sin enviar: se conserva y se vuelve a subir.
        await setEntry(wsId, remote.id, { version: remote.version, dirty: true });
        toast.warning(`${local?.name ?? remote.id} was deleted by ${remote.updatedByName ?? "someone else"}`, {
          description: "You had changes that were not sent yet, so it was kept.",
        });
        return;
      }
      if (local) await deleteYamlFile(workspaceDir(wsId), `${remote.id}.yaml`);
      await setEntry(wsId, remote.id, null);
      showInStore(wsId, remote.id, null);
      return;
    }

    if (entry?.version != null && remote.version <= entry.version && local) return;
    // Una version que subio este equipo no es un cambio de otra persona.
    if (entry?.dirty && remote.version === pushed.get(k(wsId, remote.id))) {
      await setEntry(wsId, remote.id, { version: remote.version, dirty: true });
      return;
    }
    if (!entry?.dirty) {
      await writeRemote(wsId, remote);
      return;
    }
    // Pendiente de subir. Puede ser lo mismo: un envio cuya respuesta se perdio.
    const current = (await loadCollections(workspaceDir(wsId))).find(c => c.id === remote.id);
    if (!current || sameContent(current, remote.data!)) await writeRemote(wsId, remote);
    else raise(wsId, current, remote);
  });
}

/** Pone el estado de acuerdo con los ficheros, que son los que mandan. */
const reconcile = (ws: Workspace) => disk(ws.id, async () => {
  await loadState(ws.id);
  // Dentro del turno de disco, para no confundirse con uno a medio guardar.
  const files = new Map((await loadCollections(workspaceDir(ws.id))).map(c => [c.id, c]));
  await updateState(ws.id, s => {
    // Uno borrado a mano se recupera: se olvida y se vuelve a pedir todo.
    for (const id of Object.keys(s.entries)) {
      if (!files.has(id)) { delete s.entries[id]; s.cursor = 0; }
    }
    // Quien no puede editar no tiene cambios que conservar.
    if (!canEdit(ws)) return;
    for (const [id, col] of files) {
      if (!VALID_ID.test(id)) continue;
      const entry = s.entries[id];
      if (!entry) s.entries[id] = { version: null, dirty: true };
      else if (!entry.dirty && entry.hash !== fingerprint(col)) entry.dirty = true;
    }
  });
});

async function pull(ws: Workspace) {
  const wsId = ws.id;
  await reconcile(ws);
  const locals = new Map((await loadCollections(workspaceDir(wsId))).map(c => [c.id, c]));
  // Una que no se pueda escribir no frena a las demas, pero tampoco se da por
  // recibida: el cursor se queda donde estaba y se vuelve a intentar.
  let failure: unknown = null;
  let cursor = readState(wsId).cursor;
  for (;;) {
    const page = await workspaceApi.changes(wsId, cursor);
    for (const remote of page.collections) {
      try { await applyRemote(wsId, remote, locals); } catch (e) { failure ??= e; }
    }
    cursor = page.cursor;
    if (!failure) await updateState(wsId, s => { s.cursor = page.cursor; });
    if (!page.more) break;
  }
  if (failure) throw failure;
}

async function pushOne(wsId: string, id: string): Promise<void> {
  // El fichero y su version se leen juntos, en el turno de disco.
  const read = () => disk(wsId, async () => ({
    col: (await loadCollections(workspaceDir(wsId))).find(c => c.id === id),
    entry: readState(wsId).entries[id],
    edit: edits.get(k(wsId, id)),
  }));

  let { col, entry, edit } = await read();
  // Tres intentos: de sobra para una carrera contra uno mismo o un borrado.
  for (let attempt = 0; attempt < 3; attempt++) {
    if (!col || !entry?.dirty) return;
    const data = toCloud(col);
    const base = entry.version;
    const res = await workspaceApi.put(wsId, data, base);

    if (res.ok || (!res.remote.deleted && sameContent(data, res.remote.data!))) {
      const version = res.ok ? res.version : res.remote.version;
      const hash = fingerprint(col);
      pushed.set(k(wsId, id), version);
      // Si se guardo otra vez mientras tanto, sigue pendiente, pero sobre esta.
      await disk(wsId, async () => setEntry(wsId, id, { version, dirty: edits.get(k(wsId, id)) !== edit, hash }));
      return;
    }
    if (res.remote.deleted || res.remote.version === pushed.get(k(wsId, id))) {
      await disk(wsId, async () => setEntry(wsId, id, { version: res.remote.version, dirty: true }));
      ({ col, entry, edit } = await read());
      continue;
    }
    raise(wsId, col, res.remote);
    return;
  }
}

function setStatus(wsId: string, status: SyncStatus, problem = "") {
  store.setState(s => ({
    status: { ...s.status, [wsId]: status },
    problem: { ...s.problem, [wsId]: problem },
  }));
}

/** Trae lo de los demas y sube lo propio. Nunca lanza: deja el resultado en el store. */
export function syncWorkspace(wsId: string): Promise<void> {
  return serial(`sync:${wsId}`, async () => {
    const userId = store.getState().userId;
    const ws = store.getState().list.find(w => w.id === wsId);
    if (!ws || !userId) return;
    setStatus(wsId, "syncing");
    try {
      await createCollectionsDir(workspaceDir(wsId));
      await pull(ws);
      if (canEdit(ws)) {
        const pending = Object.entries(readState(wsId).entries).filter(([, e]) => e.dirty).map(([id]) => id);
        for (const id of pending) if (!inConflict(wsId, id)) await pushOne(wsId, id);
      }
      setStatus(wsId, "synced");
      // Lo guardado mientras se sincronizaba ya tiene su propio aviso pendiente.
    } catch (e) {
      if (store.getState().userId !== userId) return;
      const err = e instanceof WorkspaceError ? e : new WorkspaceError("local", String(e));
      if (err.code === "network") { setStatus(wsId, "offline"); return; }
      setStatus(wsId, "failed", err.message);
      // Rol, plan o acceso distintos de los que se conocian aqui.
      if (["not_found", "forbidden", "read_only"].includes(err.code)) await refreshWorkspaces().catch(() => {});
    }
  });
}

// ─────────────────────────────────────
// Borrar y copiar colecciones
// ─────────────────────────────────────

/** Borrar necesita conexion: sin ella no se sabria si alguien la acaba de cambiar. */
export async function deleteWorkspaceCollection(col: Collection): Promise<void> {
  const ws = byDir(col.rootDir ?? "");
  if (!ws) throw new Error("You no longer have access to this workspace");
  if (!canEdit(ws)) throw new Error("You can view this workspace, but not change it");
  await serial(`sync:${ws.id}`, async () => {
    const version = readState(ws.id).entries[col.id]?.version;
    if (version != null) {
      const res = await workspaceApi.removeCollection(ws.id, col.id, version);
      if (!res.ok && !res.remote.deleted) {
        scheduleSync(ws.id);
        throw new Error(`${col.name} was just changed by ${res.remote.updatedByName ?? "someone else"}. Check it before deleting it`);
      }
    }
    await disk(ws.id, async () => {
      await deleteYamlFile(workspaceDir(ws.id), `${col.id}.yaml`).catch(() => {});
      await setEntry(ws.id, col.id, null);
      showInStore(ws.id, col.id, null);
    });
  });
}

/** Copia una coleccion personal. Las credenciales literales salen como variables. */
export async function copyToWorkspace(col: Collection, ws: Workspace): Promise<number> {
  const { collection, redactions } = sanitizeForShare(col);
  await createCollectionsDir(workspaceDir(ws.id));
  await saveCollection(workspaceDir(ws.id), forWorkspace(collection));
  return redactions.length;
}

// ─────────────────────────────────────
// Conflictos
// ─────────────────────────────────────

export async function resolveWorkspaceConflict(c: Conflict, side: "local" | "remote"): Promise<void> {
  const wsId = c.workspaceId!;
  await disk(wsId, async () => {
    if (side === "remote") {
      await writeRemote(wsId, {
        id: c.id, version: c.remoteVersion, deleted: false, data: c.remote,
        updatedAt: 0, updatedBy: "", updatedByName: null,
      });
    } else {
      // Declara que se ha visto lo del servidor: con esa base ya no es conflicto.
      // El fichero no se toca: puede tener cambios posteriores al aviso.
      await setEntry(wsId, c.id, { version: c.remoteVersion, dirty: true });
    }
    useConflictsStore.getState().clear(c.id);
  });
  await syncWorkspace(wsId);
}

/** Vuelve a enseñar uno aplazado, con lo que haya ahora en este equipo. */
export function reopenConflict(c: Conflict): void {
  const local = useCollectionsStore.getState().collections.find(x => x.id === c.id) ?? c.local;
  useConflictsStore.getState().update(c.id, { local, postponed: false });
}

/** Lo del servidor se queda con el nombre; lo de aqui pasa a una copia nueva. */
export async function keepBothVersions(c: Conflict): Promise<void> {
  const wsId = c.workspaceId!;
  const mine = (await loadCollections(workspaceDir(wsId))).find(x => x.id === c.id) ?? c.local;
  const copy = forWorkspace({ ...mine, name: `${mine.name} (my copy)` });
  // La copia primero: si falla, no se ha perdido nada.
  await saveCollection(workspaceDir(wsId), copy);
  showInStore(wsId, copy.id, copy);
  await resolveWorkspaceConflict(c, "remote");
}

// ─────────────────────────────────────
// Lista, cambio de workspace y arranque
// ─────────────────────────────────────

const listKey = () => `flux-workspaces:${store.getState().userId}`;
const activeKey = () => `flux-workspace-active:${store.getState().userId}`;

/** Ya no se tiene acceso: se quita la copia, salvo que haya cambios sin enviar. */
async function dropLocalCopy(ws: Workspace) {
  await reconcile(ws).catch(() => {});
  if (hasPending(ws.id)) {
    toast.warning(`You no longer have access to ${ws.name}`, {
      description: `You had changes that were not sent. Your copy is still in ${workspaceDir(ws.id)}`,
      duration: 20_000,
    });
  } else {
    for (const col of await loadCollections(workspaceDir(ws.id)).catch(() => [])) {
      await deleteYamlFile(workspaceDir(ws.id), `${col.id}.yaml`).catch(() => {});
    }
    // Vale igual para quien se sale, para quien lo borra y para quien lo quitan.
    toast(`You are no longer in ${ws.name}`, { description: "Its collections were removed from this computer." });
  }
  const dir = workspaceDir(ws.id);
  states.delete(dir);
  await serial(`state:${dir}`, () => saveSyncState(dir, null)).catch(() => {});
}

function setList(list: Workspace[]) {
  store.setState({ list });
  localStorage.setItem(listKey(), JSON.stringify(list));
}

/** De una en una: una lista pedida antes de crear un workspace no lo incluye. */
const listTurn = <T>(task: () => Promise<T>) => serial("list", task);

export const refreshWorkspaces = (): Promise<void> => listTurn(async () => {
  const userId = store.getState().userId;
  if (!userId) return;
  const list = await workspaceApi.list();
  if (store.getState().userId !== userId) return;
  const gone = store.getState().list.filter(w => !list.some(x => x.id === w.id));
  setList(list);
  if (gone.some(w => w.id === store.getState().activeId)) await switchWorkspace(null);
  for (const ws of gone) await dropLocalCopy(ws);
});

/** `null` vuelve a Personal. */
export async function switchWorkspace(id: string | null): Promise<void> {
  if (id) {
    await createCollectionsDir(workspaceDir(id));
    await loadState(id);
  }
  store.setState({ activeId: id });
  setWorkspaceRoot(id ? workspaceDir(id) : null);
  if (store.getState().userId) localStorage.setItem(activeKey(), id ?? "");
  const { collections } = await loadAllRoots();
  if (store.getState().activeId !== id) return;
  useCollectionsStore.setState({ collections, activeRequestId: null });
  if (id) await syncWorkspace(id);
  else await (await import("@/lib/sync")).resumeCollectionsPull();
}

export async function createWorkspace(name: string): Promise<void> {
  const ws = await listTurn(async () => {
    const created = await workspaceApi.create(name);
    setList([...store.getState().list, created]);
    return created;
  });
  await switchWorkspace(ws.id);
}

export async function joinWorkspace(token: string): Promise<Workspace> {
  const ws = await listTurn(async () => {
    const joined = await workspaceApi.acceptInvite(token);
    setList([...store.getState().list.filter(w => w.id !== joined.id), joined]);
    return joined;
  });
  await switchWorkspace(ws.id);
  return ws;
}

const POLL_MS = 60_000;
let poll: ReturnType<typeof setInterval> | null = null;

async function tick() {
  if (document.hidden) return;
  await refreshWorkspaces().catch(() => {});
  const { list, activeId } = store.getState();
  for (const w of list) if (w.id === activeId || hasPending(w.id)) await syncWorkspace(w.id);
}

/** Se llama al terminar la sincronizacion personal, y puede llegar repetido. */
export async function startWorkspaces(userId: string): Promise<void> {
  if (!WORKSPACES_ENABLED || store.getState().userId === userId) return;
  if (store.getState().userId) stopWorkspaces();
  const { appDataDir, join } = await import("@tauri-apps/api/path");
  baseDir = await join(await appDataDir(), "workspaces", userId);
  store.setState({ userId });
  setSaveInterceptor(interceptSave);

  try {
    const cached = JSON.parse(localStorage.getItem(listKey()) ?? "[]") as Workspace[];
    if (Array.isArray(cached)) store.setState({ list: cached });
  } catch { /* se pide al servidor */ }
  await refreshWorkspaces().catch(() => {});

  // Solo se sincroniza el abierto y los que tengan algo pendiente: hay que saber
  // cuales son tambien despues de un cierre brusco.
  for (const ws of store.getState().list) await reconcile(ws).catch(() => {});

  const last = localStorage.getItem(activeKey());
  if (last && store.getState().list.some(w => w.id === last)) await switchWorkspace(last);
  if (store.getState().userId !== userId) return;
  poll = setInterval(() => void tick(), POLL_MS);
  window.addEventListener("focus", tick);
  void tick();
}

export function stopWorkspaces(): void {
  if (poll) clearInterval(poll);
  poll = null;
  if (typeof window !== "undefined") window.removeEventListener("focus", tick);
  timers.forEach(t => clearTimeout(t));
  timers.clear();
  edits.clear();
  pushed.clear();
  const wasActive = store.getState().activeId !== null;
  store.setState({ userId: null, list: [], activeId: null, status: {}, problem: {} });
  setWorkspaceRoot(null);
  if (wasActive) {
    useCollectionsStore.setState({ collections: [], activeRequestId: null });
    void loadAllRoots().then(({ collections }) => useCollectionsStore.setState({ collections }));
  }
  for (const c of useConflictsStore.getState().conflicts) {
    if (c.workspaceId) useConflictsStore.getState().clear(c.id);
  }
}
