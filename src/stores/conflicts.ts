import { create } from "zustand";
import type { Collection } from "@/stores/collections";

/**
 * Una coleccion que cambio en los dos sitios y necesita que alguien decida.
 *
 * Se levanta desde dos puntos: al guardar, cuando el servidor rechaza la base
 * (`pushCollection`), y al sincronizar, cuando el remoto ha avanzado y aqui
 * hay cambios sin confirmar (`pullCollections`).
 */
export interface Conflict {
  id: string;
  name: string;
  /** Lo que hay en esta maquina. */
  local: Collection;
  /** Lo que hay en el servidor ahora mismo. */
  remote: Collection;
  /** La version del servidor: es la base que hay que declarar para pisarla. */
  remoteVersion: number;
  /** Solo en un workspace: cual, y quien y cuando guardo la otra version. */
  workspaceId?: string;
  remoteBy?: string;
  remoteAt?: number;
  /** Aplazado: sigue sin resolver, pero no se enseña hasta que se pida. */
  postponed?: boolean;
}

interface ConflictsStore {
  conflicts: Conflict[];
  raise: (conflict: Conflict) => void;
  clear: (id: string) => void;
  /** Cambia un conflicto sin resolverlo: aplazarlo, o volver a enseñarlo. */
  update: (id: string, change: Partial<Conflict>) => void;
}

export const useConflictsStore = create<ConflictsStore>((set) => ({
  conflicts: [],

  raise: (conflict) =>
    set((s) => ({
      // Un solo conflicto por coleccion: el ultimo trae el estado mas reciente
      // del servidor, y resolver contra una foto vieja volveria a chocar.
      conflicts: [...s.conflicts.filter((c) => c.id !== conflict.id), conflict],
    })),

  update: (id, change) =>
    set((s) => ({ conflicts: s.conflicts.map((c) => (c.id === id ? { ...c, ...change } : c)) })),

  clear: (id) =>
    set((s) => ({ conflicts: s.conflicts.filter((c) => c.id !== id) })),
}));
