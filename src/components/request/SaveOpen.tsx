import { useEffect } from "react";
import { TriangleAlert } from "lucide-react";
import { useCollectionsStore } from "@/stores/collections";
import { useOpenRequestStore, type OpenKind } from "@/stores/openRequest";
import { changedSinceOpened, findOpen, refreshOpen, reloadOpen } from "@/lib/openRequest";

/** Mantiene al dia el panel si la peticion abierta cambia por fuera y aqui no se ha tocado. */
export function useFreshOpenRequest(kind: OpenKind) {
  const collections = useCollectionsStore(s => s.collections);
  const open = useOpenRequestStore(s => s[kind]);
  useEffect(() => refreshOpen(kind), [kind, collections, open]);
}

/** Parte de arriba del menu de guardar: actualizar la peticion abierta. */
export function SaveOpen({ kind, busy, onSave, onClose }: {
  kind: OpenKind; busy: boolean; onSave: () => void; onClose: () => void;
}) {
  // Para volver a pintarse si llega un cambio con el menu abierto.
  useCollectionsStore(s => s.collections);
  useOpenRequestStore(s => s[kind]);
  const found = findOpen(kind);
  if (!found) return null;
  const changed = changedSinceOpened(kind);

  return (
    <>
      <span className="text-[12px] font-semibold truncate" style={{ color: "var(--color-fg)" }} title={found.req.name}>
        {found.req.name}
      </span>
      {changed && (
        <div className="flex items-start gap-1.5 rounded p-2" style={{ background: "#F59E0B18", border: "1px solid #F59E0B50" }}>
          <TriangleAlert size={12} style={{ color: "#F59E0B", flexShrink: 0, marginTop: 1 }} />
          <span className="text-[11px]" style={{ color: "var(--color-fg-2)", lineHeight: 1.5 }}>
            This request changed after you opened it. Saving replaces those changes with yours.
          </span>
        </div>
      )}
      {changed && (
        <button onClick={() => { reloadOpen(kind); onClose(); }}
          className="w-full rounded-md transition-opacity hover:opacity-80"
          style={{ height: 28, fontSize: 12, background: "var(--color-input)", color: "var(--color-fg)", border: "1px solid var(--color-border)" }}>
          Discard mine and load the new version
        </button>
      )}
      <button onClick={onSave} disabled={busy}
        className="w-full rounded-md font-semibold transition-opacity hover:opacity-90 disabled:opacity-40"
        style={changed
          ? { height: 28, fontSize: 12, background: "var(--color-input)", color: "var(--color-fg)", border: "1px solid var(--color-border)" }
          : { height: 28, fontSize: 12, background: "var(--color-accent)", color: "#fff" }}>
        {busy ? "Saving…" : changed ? "Replace with mine" : "Save changes"}
      </button>
      <div style={{ height: 1, background: "var(--color-border)", margin: "4px 0" }} />
      <span className="text-[12px] font-semibold" style={{ color: "var(--color-fg)" }}>Or save as a new request</span>
    </>
  );
}
