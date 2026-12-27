import { useState } from "react";
import { DiffEditor } from "@monaco-editor/react";
import { GitMerge, X } from "lucide-react";
import { defineThemes } from "@/components/CodeEditor";
import { useSettingsStore } from "@/stores/settings";
import { useConflictsStore, type Conflict } from "@/stores/conflicts";
import { keepLocalCollection, keepRemoteCollection } from "@/lib/sync";
import { keepBothVersions } from "@/lib/workspaceSync";
import { canonicalJson } from "@/lib/canonical";
import { toast } from "sonner";

const ago = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
const QUIET = { height: 30, fontSize: 12, background: "var(--color-input)", color: "var(--color-fg-2)", border: "1px solid var(--color-border)" };
/** La opcion recomendada. En un workspace es quedarse con las dos: ninguna borra lo de nadie. */
const LOUD = { height: 30, fontSize: 12, background: "var(--color-accent)", color: "#fff", border: "1px solid var(--color-accent)" };

function timeAgo(at: number): string {
  const min = Math.round((at - Date.now()) / 60_000);
  if (Math.abs(min) < 60) return ago.format(min, "minute");
  if (Math.abs(min) < 60 * 24) return ago.format(Math.round(min / 60), "hour");
  return ago.format(Math.round(min / (60 * 24)), "day");
}

function ConflictBody({ conflict, onDone, onLater }: {
  conflict: Conflict; onDone: () => void; onLater: () => void;
}) {
  const theme = useSettingsStore((s) => s.theme);
  const [busy, setBusy] = useState<"local" | "remote" | "both" | null>(null);
  const isDark =
    theme === "dark" ||
    (theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);

  const other = conflict.remoteBy ? `${conflict.remoteBy}'s` : "the cloud";

  async function choose(side: "local" | "remote" | "both") {
    setBusy(side);
    try {
      if (side === "local") await keepLocalCollection(conflict);
      else if (side === "remote") await keepRemoteCollection(conflict);
      else await keepBothVersions(conflict);
      onDone();
    } catch (e) {
      toast.error(String(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div
      className="rounded-xl overflow-hidden flex flex-col"
      style={{
        width: "min(1040px, 92vw)",
        height: "min(680px, 88vh)",
        background: "var(--color-card)",
        border: "1px solid var(--color-border)",
        boxShadow: "0 16px 48px #00000080",
      }}
    >
      <div className="flex items-start gap-3 px-5 pt-5 pb-4">
        <div
          className="flex items-center justify-center rounded-lg shrink-0"
          style={{ width: 34, height: 34, background: "var(--color-accent-10)" }}
        >
          <GitMerge size={17} style={{ color: "var(--color-accent)" }} />
        </div>
        <div className="flex flex-col gap-0.5 flex-1 min-w-0">
          <span className="text-[15px] font-semibold truncate" style={{ color: "var(--color-fg)", letterSpacing: "-0.2px" }}>
            {conflict.workspaceId
              ? `${conflict.name} was changed by someone else`
              : `${conflict.name} changed in two places`}
          </span>
          <span className="text-[12px]" style={{ color: "var(--color-fg-3)" }}>
            {conflict.workspaceId
              ? `${conflict.remoteBy ?? "Someone"} saved this collection ${conflict.remoteAt ? timeAgo(conflict.remoteAt) : "recently"}, while you had changes of your own. Nothing is replaced until you choose.`
              : "Nothing has been overwritten. Pick which version to keep. The other one is lost."}
          </span>
        </div>
        <button onClick={onLater} className="shrink-0 hover:opacity-70 transition-opacity" title="Decide later">
          <X size={16} style={{ color: "var(--color-fg-4)" }} />
        </button>
      </div>

      <div className="flex items-center gap-2 px-5 pb-2">
        <span className="text-[10px] font-semibold uppercase tracking-wide flex-1" style={{ color: "var(--color-fg-4)" }}>
          {conflict.workspaceId ? "Your version" : "This machine"}
        </span>
        <span className="text-[10px] font-semibold uppercase tracking-wide flex-1" style={{ color: "var(--color-fg-4)" }}>
          {conflict.workspaceId ? `${other} version` : <>Cloud &middot; version {conflict.remoteVersion}</>}
        </span>
      </div>

      <div className="flex-1 min-h-0" style={{ borderTop: "1px solid var(--color-border)" }}>
        <DiffEditor
          original={canonicalJson(conflict.local)}
          modified={canonicalJson(conflict.remote)}
          language="json"
          theme={isDark ? "flux-dark" : "flux-light"}
          beforeMount={defineThemes}
          // Al cerrar el dialogo, Monaco desecha sus modelos antes de que el
          // widget del diff se entere y lanza un error sin capturar. Como
          // `initCrashReporting` engancha `window.onerror`, cada conflicto
          // resuelto acababa escribiendo un informe de crash falso en
          // `crash_reports`. Reteniendo los modelos no hay carrera que perder.
          keepCurrentOriginalModel
          keepCurrentModifiedModel
          options={{
            readOnly: true,
            renderSideBySide: true,
            minimap: { enabled: false },
            scrollBeyondLastLine: false,
            fontSize: 12,
          }}
        />
      </div>

      <div
        className="flex items-center justify-end gap-2 px-5 py-3.5"
        style={{ borderTop: "1px solid var(--color-border)", background: "var(--color-topbar)" }}
      >
        {conflict.workspaceId && (
          <button
            onClick={() => choose("both")}
            disabled={busy !== null}
            className="px-3 rounded transition-opacity hover:opacity-80 disabled:opacity-50"
            style={LOUD}
          >
            {busy === "both" ? "Applying…" : "Keep both as copies"}
          </button>
        )}
        <button
          onClick={() => choose("remote")}
          disabled={busy !== null}
          className="px-3 rounded transition-opacity hover:opacity-80 disabled:opacity-50"
          style={QUIET}
        >
          {busy === "remote" ? "Applying…" : conflict.workspaceId ? `Use ${other} version` : "Keep the cloud version"}
        </button>
        <button
          onClick={() => choose("local")}
          disabled={busy !== null}
          className="px-3 rounded transition-opacity hover:opacity-80 disabled:opacity-50"
          style={conflict.workspaceId ? QUIET : LOUD}
        >
          {busy === "local" ? "Applying…" : conflict.workspaceId ? "Keep mine" : "Keep this machine's version"}
        </button>
      </div>
    </div>
  );
}

/**
 * Se resuelve de uno en uno. Con varios conflictos a la vez, una pila de
 * dialogos es peor que una cola: cada decision es independiente y conviene
 * verla sola.
 */
export function ConflictDialog() {
  const conflicts = useConflictsStore((s) => s.conflicts);
  const clear = useConflictsStore((s) => s.clear);
  const update = useConflictsStore((s) => s.update);
  const current = conflicts.find((c) => !c.postponed);
  if (!current) return null;

  return (
    <div className="fixed inset-0 z-[110] flex items-center justify-center" style={{ background: "#00000090" }}>
      <ConflictBody key={current.id} conflict={current} onDone={() => clear(current.id)}
        // En un workspace sigue pendiente, y la barra lateral lo recuerda.
        onLater={() => current.workspaceId ? update(current.id, { postponed: true }) : clear(current.id)} />
    </div>
  );
}
