import { CloudOff, Cloud, Eye, Loader2, TriangleAlert } from "lucide-react";
import type { Workspace } from "@/lib/workspaceApi";
import { canEdit, useWorkspacesStore } from "@/stores/workspaces";
import { useConflictsStore } from "@/stores/conflicts";
import { reopenConflict, syncWorkspace } from "@/lib/workspaceSync";
import { plural } from "./ui";

/** Pie de la barra lateral: si lo que se ve es lo que tiene el equipo. */
export function WorkspaceStatus({ ws }: { ws: Workspace }) {
  const status = useWorkspacesStore(s => s.status[ws.id]);
  const problem = useWorkspacesStore(s => s.problem[ws.id]);
  const conflicts = useConflictsStore(s => s.conflicts).filter(c => c.workspaceId === ws.id);

  const [Icon, color, text] =
    conflicts.length > 0 ? [TriangleAlert, "#F59E0B", `${plural(conflicts.length, "collection needs", "collections need")} your decision`] as const
    : status === "offline" ? [CloudOff, "#F59E0B", "Offline. Changes will sync later"] as const
    : status === "failed" ? [TriangleAlert, "#EF4444", problem || "Could not sync"] as const
    : !canEdit(ws) ? [Eye, "var(--color-fg-3)", ws.readOnly ? "Read-only: more members than the plan allows" : "You can view, not change"] as const
    : status === "syncing" ? [Loader2, "var(--color-fg-3)", "Syncing…"] as const
    : [Cloud, "#22C55E", `Up to date with ${ws.name}`] as const;

  return (
    <button title={text}
      onClick={() => conflicts.length > 0 ? reopenConflict(conflicts[0]) : void syncWorkspace(ws.id)}
      className="flex items-center gap-2 shrink-0 px-3 text-left"
      style={{ height: 34, borderTop: "1px solid var(--color-border)" }}>
      <Icon size={12} className={`shrink-0 ${status === "syncing" && Icon === Loader2 ? "animate-spin" : ""}`} style={{ color }} />
      <span className="text-[11px] truncate" style={{ color: "var(--color-fg-3)" }}>{text}</span>
    </button>
  );
}
