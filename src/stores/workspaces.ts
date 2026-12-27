import { create } from "zustand";
import type { Workspace } from "@/lib/workspaceApi";

export type SyncStatus = "syncing" | "synced" | "offline" | "failed";

interface WorkspacesStore {
  userId: string | null;
  list: Workspace[];
  /** `null` es Personal: las carpetas de siempre. */
  activeId: string | null;
  status: Record<string, SyncStatus>;
  /** Por que fallo la ultima vez, si no fue por falta de red. */
  problem: Record<string, string>;
}

/** Solo datos. Lo que se puede hacer con ellos esta en `workspaceSync.ts`. */
export const useWorkspacesStore = create<WorkspacesStore>(() => ({
  userId: null,
  list: [],
  activeId: null,
  status: {},
  problem: {},
}));

export const canEdit = (w: Workspace) => w.role !== "viewer" && !w.readOnly;

export function useActiveWorkspace(): Workspace | null {
  return useWorkspacesStore(s => s.list.find(w => w.id === s.activeId) ?? null);
}
