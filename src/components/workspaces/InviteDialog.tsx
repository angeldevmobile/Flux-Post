import { useState } from "react";
import { Copy } from "lucide-react";
import { toast } from "sonner";
import { inviteUrl, workspaceApi, type InviteRole, type NewInvite, type Workspace } from "@/lib/workspaceApi";
import { PLANS, planOf } from "@/lib/plans";
import { useNavStore } from "@/stores/nav";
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
    const next = PLANS.find(p => p.members > ws.members);
    return (
      <Dialog title={`The ${planOf(ws.plan).name} plan is full`} onClose={onClose}
        description={`${ws.name} has ${ws.members} of ${ws.memberLimit} members. To invite someone else, ${next ? "move it to a larger plan or remove someone" : "remove someone first"}.`}>
        {next && (
          <div className="flex items-center justify-between px-3.5 py-3 rounded-md"
            style={{ background: "var(--color-accent-10)", border: "1px solid var(--color-accent)" }}>
            <span className="flex flex-col gap-0.5">
              <span className="text-[13px]" style={{ color: "var(--color-fg)" }}>{next.name}, up to {next.members} members</span>
              <span className="text-[11px]" style={{ color: "var(--color-fg-3)" }}>One price for the whole workspace</span>
            </span>
            <span className="text-[14px] font-semibold" style={{ color: "var(--color-fg)" }}>${next.price}/month</span>
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>{next ? "Not now" : "Close"}</Button>
          {next && <Button kind="primary" onClick={() => { onClose(); useNavStore.getState().openWorkspaceSettings("billing"); }}>See plans</Button>}
        </div>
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
