import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Link2, Plus, Settings, User, Users, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { WORKSPACES_ENABLED } from "@/lib/workspaceApi";
import { useWorkspacesStore } from "@/stores/workspaces";
import { switchWorkspace } from "@/lib/workspaceSync";
import { useNavStore } from "@/stores/nav";
import { NewWorkspaceDialog } from "./NewWorkspaceDialog";
import { message, plural } from "./ui";

function Item({ icon: Icon, label, hint, selected, onClick }: {
  icon: LucideIcon; label: string; hint?: string; selected?: boolean; onClick: () => void;
}) {
  return (
    <button onClick={onClick}
      className="flex items-center gap-2.5 w-full px-3 rounded-md text-left transition-colors hover:bg-[var(--color-border)]"
      style={{ minHeight: hint ? 44 : 34, background: selected ? "var(--color-accent-10)" : undefined }}>
      <Icon size={14} className="shrink-0" style={{ color: selected ? "var(--color-accent)" : "var(--color-fg-3)" }} />
      <span className="flex flex-col flex-1 min-w-0">
        <span className="text-[13px] truncate" style={{ color: "var(--color-fg)" }}>{label}</span>
        {hint && <span className="text-[11px] truncate" style={{ color: "var(--color-fg-3)" }}>{hint}</span>}
      </span>
      {selected && <Check size={13} className="shrink-0" style={{ color: "var(--color-accent)" }} />}
    </button>
  );
}

/** Personal o uno de los workspaces. Sin servidor o sin sesion no aparece. */
export function WorkspaceSwitcher() {
  const { userId, list, activeId } = useWorkspacesStore();
  const [open, setOpen] = useState(false);
  const [dialog, setDialog] = useState<"create" | "join" | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  if (!WORKSPACES_ENABLED || !userId) return null;
  const active = list.find(w => w.id === activeId);

  function choose(id: string | null) {
    setOpen(false);
    if (id !== activeId) switchWorkspace(id).catch(e => toast.error(message(e)));
  }

  return (
    <div ref={ref} className="relative">
      <button onClick={() => setOpen(v => !v)} title="Switch workspace"
        className="flex items-center gap-1.5 transition-opacity hover:opacity-80"
        style={{
          background: "var(--color-card)", borderRadius: 6, height: 28, padding: "0 10px",
          border: `1px solid ${open ? "var(--color-accent)" : "var(--color-border)"}`,
        }}>
        {active
          ? <Users size={12} style={{ color: "var(--color-accent)" }} />
          : <User size={12} style={{ color: "var(--color-fg-3)" }} />}
        <span className="text-[12px] truncate" style={{ color: "var(--color-fg)", maxWidth: 160 }}>{active?.name ?? "Personal"}</span>
        <ChevronDown size={12} style={{ color: "var(--color-fg-3)" }} />
      </button>

      {open && (
        <div className="absolute top-full left-0 mt-1 z-50 rounded-lg p-1.5 flex flex-col gap-0.5"
          style={{ width: 270, background: "var(--color-card)", border: "1px solid var(--color-border)", boxShadow: "0 8px 24px #00000060" }}>
          <Item icon={User} label="Personal" hint="Only yours" selected={!active} onClick={() => choose(null)} />
          {list.map(w => (
            <Item key={w.id} icon={Users} label={w.name} selected={w.id === activeId}
              hint={`${plural(w.members, "member")}, you are ${w.role}`} onClick={() => choose(w.id)} />
          ))}
          <div style={{ height: 1, background: "var(--color-border)", margin: "4px 0" }} />
          <Item icon={Plus} label="New workspace" onClick={() => { setOpen(false); setDialog("create"); }} />
          <Item icon={Link2} label="Join with a link" onClick={() => { setOpen(false); setDialog("join"); }} />
          {active && (
            <Item icon={Settings} label="Workspace settings"
              onClick={() => { setOpen(false); useNavStore.getState().openWorkspaceSettings(); }} />
          )}
        </div>
      )}
      {dialog && <NewWorkspaceDialog mode={dialog} onClose={() => setDialog(null)} />}
    </div>
  );
}
