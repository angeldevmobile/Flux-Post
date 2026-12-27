import { create } from "zustand";
import type { Route } from "@/components/NavRail";

interface NavStore {
  pendingRoute: Route | null;
  navigate: (route: Route) => void;
  clearPending: () => void;
  /** Abre Settings directamente en AI & Claude, donde se pone la key. */
  pendingAiSettings: boolean;
  openAiSettings: () => void;
  clearAiSettings: () => void;
  /** Una invitacion a un workspace que espera a que haya sesion. */
  pendingInvite: string | null;
  openInvite: (token: string) => void;
  clearInvite: () => void;
  /** Abre Settings en Workspace o en Plan & billing. */
  pendingWorkspaceSettings: "workspace" | "billing" | null;
  openWorkspaceSettings: (section?: "workspace" | "billing") => void;
  clearWorkspaceSettings: () => void;
  /**
   * Un link compartido que llego por `flux://share/…` y espera a que la barra
   * lateral lo abra. Vive aqui porque el deep link llega en `App` y la barra
   * puede no estar montada todavia.
   */
  pendingShareId: string | null;
  openShare: (id: string) => void;
  clearShare: () => void;
}

const INVITE_KEY = "flux-pending-invite";

export const useNavStore = create<NavStore>((set) => ({
  pendingRoute: null,
  navigate: (route) => set({ pendingRoute: route }),
  clearPending: () => set({ pendingRoute: null }),
  pendingAiSettings: false,
  openAiSettings: () => set({ pendingAiSettings: true, pendingRoute: "settings" }),
  clearAiSettings: () => set({ pendingAiSettings: false }),
  // En sessionStorage: iniciar sesion para aceptarla recarga la ventana.
  pendingInvite: typeof sessionStorage === "undefined" ? null : sessionStorage.getItem(INVITE_KEY),
  openInvite: (token) => { sessionStorage.setItem(INVITE_KEY, token); set({ pendingInvite: token }); },
  clearInvite: () => { sessionStorage.removeItem(INVITE_KEY); set({ pendingInvite: null }); },
  pendingWorkspaceSettings: null,
  openWorkspaceSettings: (section = "workspace") => set({ pendingWorkspaceSettings: section, pendingRoute: "settings" }),
  clearWorkspaceSettings: () => set({ pendingWorkspaceSettings: null }),
  pendingShareId: null,
  openShare: (id) => set({ pendingShareId: id, pendingRoute: "collections" }),
  clearShare: () => set({ pendingShareId: null }),
}));
