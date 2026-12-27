import { useCollectionsStore } from "@/stores/collections";
import { useRequestStore } from "@/stores/request";
import { useGrpcStore, type GrpcMetadataEntry } from "@/stores/grpcStore";
import { toast } from "sonner";
import { useNavStore } from "@/stores/nav";
import { grpcLoadProtoById, saveCollection, type Collection, type CollectionRequest, type GrpcRequestFields } from "@/lib/tauri";
import { rootFor } from "@/lib/collectionRoots";
import { findRequest, replaceRequest } from "@/lib/collectionTree";
import {
  compactDisabled, disabledPairs, rows,
  findLiteralSecrets, fromCollectionRequest, toCollectionRequest, type LiteralSecret, type RequestSnapshot,
} from "@/lib/requestFidelity";
import { toRequestPath } from "@/lib/requestUrl";
import { sameContent } from "@/lib/canonical";
import { useOpenRequestStore, type OpenKind, type OpenRequest } from "@/stores/openRequest";

/**
 * Que peticion guardada esta abierta en cada panel, para que guardar la
 * actualice en vez de añadir otra.
 *
 * Junto a la peticion se recuerda como estaba al abrirla. Si lo guardado ha
 * cambiado desde entonces (alguien del workspace la edito), un panel sin tocar
 * se pone al dia solo, y con uno editado se pregunta antes de pisar nada.
 */

export interface Found { col: Collection; req: CollectionRequest; open: OpenRequest }

/** La abierta, tal como esta guardada ahora. `null` si se borro, se movio o es de otra carpeta. */
export function findOpen(kind: OpenKind): Found | null {
  const open = useOpenRequestStore.getState()[kind];
  if (!open) return null;
  const col = useCollectionsStore.getState().collections
    .find(c => c.id === open.collectionId && c.rootDir === open.rootDir);
  const req = col && findRequest(col, open.saved.id);
  return col && req ? { col, req, open } : null;
}

const DEFAULT_PAYLOAD = "{\n  \n}";

type GrpcPanel = {
  endpoint: string; selectedService: string | null; selectedMethod: string | null;
  payload: string; metadata: Pick<GrpcMetadataEntry, "key" | "value" | "enabled">[];
};

function fromGrpc(req: CollectionRequest) {
  const g: GrpcRequestFields = req.grpc ?? { metadata: {} };
  return {
    endpoint: g.endpoint ?? "",
    selectedService: g.service ?? null,
    selectedMethod: g.method ?? null,
    payload: g.payload || DEFAULT_PAYLOAD,
    metadata: rows(g.metadata, req.disabled?.metadata, "m"),
  };
}

/** Lo que el panel gRPC edita de una peticion. El proto se decide aparte. */
export function toGrpc(s: GrpcPanel): { grpc: GrpcRequestFields; disabled: CollectionRequest["disabled"] } {
  const metadata: Record<string, string> = {};
  for (const e of s.metadata) if (e.enabled && e.key) metadata[e.key] = e.value;
  return {
    grpc: {
      endpoint: s.endpoint, service: s.selectedService ?? undefined, method: s.selectedMethod ?? undefined,
      payload: s.payload, metadata,
    },
    disabled: compactDisabled({ metadata: disabledPairs(s.metadata) }),
  };
}

/** Lo que el panel edita de una peticion: sin nombre, tests ni proto. */
function panelPart(kind: OpenKind, panel: unknown, path: (url: string) => string): unknown {
  if (kind === "grpc") return toGrpc(panel as GrpcPanel);
  const { id: _i, name: _n, tests: _t, kind: _k, ...rest } =
    toCollectionRequest(panel as RequestSnapshot, { id: "", name: "" });
  return { ...rest, path: path(rest.path) };
}

const panelNow = (kind: OpenKind) => kind === "grpc" ? useGrpcStore.getState() : useRequestStore.getState();
const panelOf = (kind: OpenKind, req: CollectionRequest, baseUrl?: string) =>
  kind === "grpc" ? fromGrpc(req) : fromCollectionRequest(req, baseUrl);

/** Ida y vuelta por el panel: iguala lo guardado por versiones distintas de Flux. */
const storedPart = (kind: OpenKind, req: CollectionRequest) =>
  panelPart(kind, panelOf(kind, req), url => url);

const currentPart = (kind: OpenKind, open: OpenRequest) =>
  panelPart(kind, panelNow(kind), url => toRequestPath(open.baseUrl, open.saved.path, url));

function remember(kind: OpenKind, col: Collection, req: CollectionRequest, protoId: string | null) {
  useOpenRequestStore.getState().set(kind, {
    collectionId: col.id, rootDir: col.rootDir, baseUrl: col.baseUrl, saved: req, protoId,
  });
}

/** Carga una peticion guardada en su panel. */
export async function openRequest(col: Collection, req: CollectionRequest): Promise<void> {
  const kind: OpenKind = req.kind === "grpc" ? "grpc" : "http";
  if (kind === "grpc") {
    useGrpcStore.setState(fromGrpc(req));
  } else {
    // Primero a cero: lo que la coleccion no guarda vuelve a su valor por
    // defecto en vez de quedarse el de la peticion anterior.
    useRequestStore.getState().reset();
    useRequestStore.setState(fromCollectionRequest(req, col.baseUrl));
  }
  remember(kind, col, req, useGrpcStore.getState().protoId);
  useCollectionsStore.getState().setActiveRequest(req.id);
  if (kind === "http") return;

  useNavStore.getState().navigate("grpc");
  if (!req.grpc?.protoId) return;
  const open = useOpenRequestStore.getState().grpc;
  try {
    const info = await grpcLoadProtoById(req.grpc.protoId);
    if (useOpenRequestStore.getState().grpc !== open) return;
    useGrpcStore.setState({ protoId: info.id, services: info.services });
    remember(kind, col, req, info.id);
  } catch {
    // El proto no esta en este equipo: hay que volver a importarlo.
  }
}

/** Otro cambio la peticion guardada desde que se abrio, y no es lo mismo que hay en el panel. */
export function changedSinceOpened(kind: OpenKind): boolean {
  const f = findOpen(kind);
  if (!f) return false;
  const stored = storedPart(kind, f.req);
  return !sameContent(stored, storedPart(kind, f.open.saved)) && !sameContent(stored, currentPart(kind, f.open));
}

/** Pone en el panel lo que hay guardado, sin borrar la respuesta que se esta viendo. */
export function reloadOpen(kind: OpenKind): void {
  const f = findOpen(kind);
  if (!f) return;
  if (kind === "grpc") useGrpcStore.setState(fromGrpc(f.req));
  else useRequestStore.setState(fromCollectionRequest(f.req, f.col.baseUrl));
  remember(kind, f.col, f.req, f.open.protoId);
}

/** Si la peticion guardada cambio y el panel esta sin tocar, lo pone al dia. */
export function refreshOpen(kind: OpenKind): void {
  const f = findOpen(kind);
  if (!f) return;
  const before = storedPart(kind, f.open.saved);
  const same = f.col.baseUrl === f.open.baseUrl && sameContent(before, storedPart(kind, f.req));
  if (!same && sameContent(before, currentPart(kind, f.open))) reloadOpen(kind);
}

/** Escribe una coleccion en disco, en el store y en la nube. */
async function persist(updated: Collection): Promise<void> {
  const dir = rootFor(updated, useCollectionsStore.getState().collections);
  if (!dir) throw new Error("No collections folder open");
  await saveCollection(dir, updated);
  useCollectionsStore.setState(s => ({ collections: s.collections.map(c => c.id === updated.id ? updated : c) }));
  const { pushCollection } = await import("@/lib/sync");
  const { useUserStore } = await import("@/stores/user");
  if (useUserStore.getState().user?.id) void pushCollection(updated);
}

/**
 * Guarda el panel encima de la peticion abierta y devuelve su nombre.
 *
 * Solo cambia lo que el panel edita: el nombre, los tests y la carpeta se
 * quedan como esten guardados ahora. Comprobar antes `changedSinceOpened`.
 */
export async function saveOpen(kind: OpenKind, protoName?: string): Promise<string> {
  const f = findOpen(kind);
  if (!f) throw new Error("This request is no longer in its collection");
  const part = currentPart(kind, f.open);
  let next: CollectionRequest;
  const protoId = useGrpcStore.getState().protoId;
  if (kind === "grpc") {
    // El id del proto es de cada equipo: solo se cambia si se eligio otro de la
    // biblioteca, no porque aqui falte o se haya vuelto a importar.
    const chosen = protoName !== undefined && protoId !== null && protoId !== f.open.protoId;
    const old = f.req.grpc;
    const { grpc, disabled } = part as ReturnType<typeof toGrpc>;
    next = {
      ...f.req,
      disabled,
      grpc: {
        ...grpc,
        protoId: chosen ? protoId : old?.protoId, protoName: chosen ? protoName : old?.protoName,
      },
    };
  } else {
    next = { ...f.req, ...(part as Partial<CollectionRequest>) };
  }
  const updated = replaceRequest(f.col, next);
  // Sin cambios no se escribe: en un workspace seria una version nueva para todos.
  if (!sameContent(next, f.req)) await persist(updated);
  // Mientras se escribia se pudo abrir otra.
  // Se conserva el baseUrl con el que se formo la url del panel: si el de la
  // coleccion es otro, `refreshOpen` la vuelve a cargar.
  if (useOpenRequestStore.getState()[kind] === f.open) {
    remember(kind, { ...updated, baseUrl: f.open.baseUrl }, next, protoId);
  }
  return next.name;
}

/** Credenciales literales del panel que no estaban ya en la peticion guardada. */
export function newSecrets(): LiteralSecret[] {
  const f = findOpen("http");
  if (!f) return [];
  const saved = fromCollectionRequest(f.req) as unknown as RequestSnapshot;
  return findLiteralSecrets(useRequestStore.getState(), f.req.name).filter(s => saved[s.field] !== s.value);
}

let saving = false;

/** Ctrl+S. `false` si hace falta el menu: no hay ninguna abierta, o hay algo que decidir. */
export function quickSave(kind: OpenKind, protoName?: string): boolean {
  if (!findOpen(kind) || changedSinceOpened(kind)) return false;
  if (kind === "http" && newSecrets().length > 0) return false;
  if (saving) return true;
  saving = true;
  saveOpen(kind, protoName)
    .then(name => toast.success(`Saved ${name}`))
    .catch(e => toast.error(e instanceof Error ? e.message : String(e)))
    .finally(() => { saving = false; });
  return true;
}

/** Añade una peticion nueva, que pasa a ser la abierta: el siguiente guardado la actualiza. */
export async function saveAsNew(kind: OpenKind, collectionId: string, req: CollectionRequest): Promise<string> {
  const col = useCollectionsStore.getState().collections.find(c => c.id === collectionId);
  if (!col) throw new Error("That collection is no longer open");
  const before = useOpenRequestStore.getState()[kind];
  const next = kind === "http" ? { ...req, path: toRequestPath(col.baseUrl, "/", req.path) } : req;
  const updated = { ...col, requests: [...col.requests, next] };
  await persist(updated);
  if (useOpenRequestStore.getState()[kind] === before) {
    remember(kind, updated, next, useGrpcStore.getState().protoId);
    useCollectionsStore.getState().setActiveRequest(req.id);
  }
  return col.name;
}
