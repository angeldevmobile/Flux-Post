import { useState } from "react";
import { createWorkspace } from "@/lib/workspaceSync";
import { parseInviteToken } from "@/lib/workspaceApi";
import { useNavStore } from "@/stores/nav";
import { Button, Dialog, TextInput, message } from "./ui";

/** Crear uno, o pegar el link de una invitacion si no se abrio solo. */
export function NewWorkspaceDialog({ mode, onClose }: { mode: "create" | "join"; onClose: () => void }) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (!value.trim() || busy) return;
    setError(null);
    if (mode === "join") {
      const token = parseInviteToken(value);
      if (!token) { setError("This is not an invite link"); return; }
      useNavStore.getState().openInvite(token);
      onClose();
      return;
    }
    setBusy(true);
    try {
      await createWorkspace(value.trim());
      onClose();
    } catch (e) {
      setError(message(e));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={mode === "create" ? "New workspace" : "Join a workspace"}
      description={mode === "create"
        ? "A place for collections you share with your team. Your personal ones stay as they are."
        : "Paste the invite link you were sent."}
      onClose={onClose}>
      <TextInput autoFocus value={value} maxLength={mode === "create" ? 80 : 300}
        placeholder={mode === "create" ? "Acme API" : "https://fluxapi.dev/join.html#…"}
        onChange={e => setValue(e.target.value)}
        onKeyDown={e => { if (e.key === "Enter") void submit(); }} />
      {error && <p className="text-[12px]" style={{ color: "#EF4444" }}>{error}</p>}
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button kind="primary" disabled={!value.trim() || busy} onClick={() => void submit()}>
          {mode === "join" ? "Continue" : busy ? "Creating…" : "Create workspace"}
        </Button>
      </div>
    </Dialog>
  );
}
