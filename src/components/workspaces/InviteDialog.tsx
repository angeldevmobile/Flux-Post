import { useState } from "react";
import { Copy } from "lucide-react";
import { toast } from "sonner";
import { inviteUrl, workspaceApi, type InviteRole, type NewInvite, type Workspace } from "@/lib/workspaceApi";
import { Button, Dialog, TextInput, message, plural } from "./ui";

const ROLES: { role: InviteRole; label: string; hint: string }[] = [
  { role: "editor", label: "Editor", hint: "Can view, run and change shared collections" },
  { role: "viewer", label: "Viewer", hint: "Can view and run them, but not change them" },
];

export function InviteDialog({ ws, onClose }: { ws: Workspace; onClose: () => void }) {
  const [role, setRole] = useState<InviteRole>("editor");
  const [invite, setInvite] = useState<NewInvite | null>(null);
  const [busy, setBusy] = useState(false);
  const free = ws.memberLimit - ws.members;

  async function create() {
    setBusy(true);
    try {
      setInvite(await workspaceApi.invite(ws.id, role));
    } catch (e) {
      toast.error(message(e));
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(inviteUrl(invite!.token));
      toast.success("Link copied");
    } catch {
      toast.error("Could not copy. Select the link and copy it by hand.");
    }
  }

  if (free <= 0) {
    return (
      <Dialog title="This workspace is full" onClose={onClose}
        description={`${ws.name} has ${ws.members} of ${ws.memberLimit} members. Larger plans are not open yet: remove someone to invite another person.`}>
        <div className="flex justify-end"><Button onClick={onClose}>Close</Button></div>
      </Dialog>
    );
  }

  return (
    <Dialog title={`Invite to ${ws.name}`} width={480} onClose={onClose}
      description="Anyone with the link and a Flux account can join until it expires.">
      <div className="flex flex-col gap-2" role="radiogroup" aria-label="Role">
        {ROLES.map(r => {
          const on = r.role === role;
          return (
            <button key={r.role} role="radio" aria-checked={on} disabled={!!invite} onClick={() => setRole(r.role)}
              className="flex items-center gap-3 px-3.5 rounded-md text-left disabled:opacity-60"
              style={{
                height: 56, background: on ? "var(--color-accent-10)" : "transparent",
                border: `1px solid ${on ? "var(--color-accent)" : "var(--color-border)"}`,
              }}>
              <span className="shrink-0 rounded-full flex items-center justify-center"
                style={{ width: 14, height: 14, border: `1.5px solid ${on ? "var(--color-accent)" : "var(--color-fg-4)"}` }}>
                {on && <span className="rounded-full" style={{ width: 6, height: 6, background: "var(--color-accent)" }} />}
              </span>
              <span className="flex flex-col gap-0.5">
                <span className="text-[13px]" style={{ color: "var(--color-fg)" }}>{r.label}</span>
                <span className="text-[11px]" style={{ color: "var(--color-fg-3)" }}>{r.hint}</span>
              </span>
            </button>
          );
        })}
      </div>

      {invite ? (
        <>
          <div className="flex gap-2">
            <TextInput readOnly value={inviteUrl(invite.token)} onFocus={e => e.target.select()}
              style={{ fontFamily: "Geist Mono, monospace", fontSize: 11 }} />
            <Button kind="primary" className="shrink-0" style={{ height: 34 }} onClick={() => void copy()}><Copy size={12} />Copy link</Button>
          </div>
          <p className="text-[12px] leading-relaxed" style={{ color: "var(--color-fg-3)" }}>
            Expires in 7 days. We show the link once: Flux only stores a fingerprint of it. {plural(free, "place")} left.
          </p>
          <div className="flex justify-end"><Button onClick={onClose}>Done</Button></div>
        </>
      ) : (
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button kind="primary" disabled={busy} onClick={() => void create()}>{busy ? "Creating…" : "Create link"}</Button>
        </div>
      )}
    </Dialog>
  );
}
