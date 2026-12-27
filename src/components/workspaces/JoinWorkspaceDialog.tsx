import { useEffect, useState } from "react";
import { Folder, HardDrive, Users } from "lucide-react";
import { toast } from "sonner";
import { workspaceApi, WORKSPACES_ENABLED, type InvitePreview } from "@/lib/workspaceApi";
import { joinWorkspace } from "@/lib/workspaceSync";
import { useWorkspacesStore } from "@/stores/workspaces";
import { useUserStore } from "@/stores/user";
import { useNavStore } from "@/stores/nav";
import { Button, Dialog, message, plural } from "./ui";

/** Aceptar una invitacion que llego por `flux://join/…` o pegada a mano. */
export function JoinWorkspaceDialog() {
  const token = useNavStore(s => s.pendingInvite);
  const clear = useNavStore(s => s.clearInvite);
  const user = useUserStore(s => s.user);
  const ready = useWorkspacesStore(s => s.userId !== null);
  const [preview, setPreview] = useState<InvitePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setPreview(null);
    setError(null);
    if (!token || !ready) return;
    let stale = false;
    workspaceApi.previewInvite(token)
      .then(p => { if (!stale) setPreview(p); })
      .catch(e => { if (!stale) setError(message(e)); });
    return () => { stale = true; };
  }, [token, ready]);

  if (!WORKSPACES_ENABLED || !token) return null;

  if (!user) {
    return (
      <Dialog title="Sign in to join" description="You need a Flux account to join a workspace. The invite will still be here after you sign in." onClose={clear}>
        <div className="flex justify-end gap-2">
          <Button onClick={clear}>Not now</Button>
          <Button kind="primary" onClick={async () => {
            (await import("@/lib/localMode")).setLocalMode(false);
            window.location.reload();
          }}>Sign in</Button>
        </div>
      </Dialog>
    );
  }

  if (!preview) {
    return (
      <Dialog title={error ? "This invite does not work" : "Opening the invite…"} description={error} onClose={clear}>
        <div className="flex justify-end"><Button onClick={clear}>{error ? "Close" : "Cancel"}</Button></div>
      </Dialog>
    );
  }

  async function join() {
    setBusy(true);
    setError(null);
    try {
      const ws = await joinWorkspace(token!);
      clear();
      toast.success(`You are now in ${ws.name}`);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }

  const facts = [
    { icon: Folder, text: plural(preview.collections, "shared collection") },
    { icon: Users, text: plural(preview.members, "member") },
    { icon: HardDrive, text: "A copy is saved on this computer" },
  ];

  return (
    <Dialog title={`Join ${preview.workspace}`} width={400} onClose={clear}
      description={`${preview.invitedBy ?? "The owner"} invited you as ${preview.role === "editor" ? "an editor" : "a viewer"}.`}>
      <div className="flex flex-col gap-3">
        {facts.map(({ icon: Icon, text }) => (
          <div key={text} className="flex items-center gap-2.5">
            <Icon size={14} style={{ color: "var(--color-accent)" }} />
            <span className="text-[13px]" style={{ color: "var(--color-fg-2)" }}>{text}</span>
          </div>
        ))}
      </div>
      {error && <p className="text-[12px]" style={{ color: "#EF4444" }}>{error}</p>}
      <div className="flex flex-col gap-2">
        <Button kind="primary" disabled={busy} onClick={() => void join()}>{busy ? "Joining…" : "Join workspace"}</Button>
        <Button onClick={clear}>Not now</Button>
      </div>
      <p className="text-[11px] text-center leading-relaxed" style={{ color: "var(--color-fg-3)" }}>
        Members will see your name and email. Your personal collections stay private.
      </p>
    </Dialog>
  );
}
