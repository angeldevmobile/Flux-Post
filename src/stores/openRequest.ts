import { create } from "zustand";
import type { CollectionRequest } from "@/lib/tauri";

/** HTTP y gRPC son dos paneles: cada uno puede tener la suya abierta. */
export type OpenKind = "http" | "grpc";

export interface OpenRequest {
  collectionId: string;
  rootDir?: string;
  /** El de la coleccion al abrirla: con el se formo la url del panel. */
  baseUrl?: string;
  /** Como estaba guardada al abrirla. */
  saved: CollectionRequest;
  /** El proto que tenia el panel gRPC al abrirla. */
  protoId: string | null;
}

interface OpenRequestStore {
  http: OpenRequest | null;
  grpc: OpenRequest | null;
  set: (kind: OpenKind, open: OpenRequest | null) => void;
}

/** La logica esta en `lib/openRequest.ts`. */
export const useOpenRequestStore = create<OpenRequestStore>((set) => ({
  http: null,
  grpc: null,
  set: (kind, open) => set(kind === "http" ? { http: open } : { grpc: open }),
}));
