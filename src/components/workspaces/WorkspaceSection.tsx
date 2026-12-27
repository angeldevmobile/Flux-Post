import { useCallback, useEffect, useState } from "react";
import { Link2, UserPlus, Users } from "lucide-react";
import { toast } from "sonner";
import { Card, SettingRow } from "@/components/settings/parts";
import { workspaceApi, type Invite, type InviteRole, type Member, type Workspace } from "@/lib/workspaceApi";
import { planOf } from "@/lib/plans";
import { refreshWorkspaces } from "@/lib/workspaceSync";
import { useNavStore } from "@/stores/nav";
import { useActiveWorkspace, useWorkspacesStore } from "@/stores/workspaces";
import { InviteDialog } from "./InviteDialog";
import { NewWorkspaceDialog } from "./NewWorkspaceDialog";
import { Button, Dialog, TextInput, message, plural } from "./ui";

const COLORS = ["#A855F7", "#2563EB", "#15803D", "#C2410C", "#BE185D", "#0E7490"];

type Pending =
  | { kind: "remove"; member: Member }
  | { kind: "leave" }
  | { kind: "delete" };

export function WorkspaceSection() {
  const ws = useActiveWorkspace();
  const signedIn = useWorkspacesStore(s => s.userId !== null);
  const [creating, setCreating] = useState(false);

  if (ws) return <Details key={ws.id} ws={ws} />;
  return (
    <Card title="Workspace">
      <div className="flex flex-col items-start gap-3 p-4">
        <p className="text-[12px] leading-relaxed" style={{ color: "var(--color-fg-3)" }}>
          {signedIn
            ? "You are in Personal. Choose a workspace at the top to manage it, or create one to share collections with your team."
            : "Sign in to share collections with your team."}
        </p>
        {signedIn && <Button kind="primary" onClick={() => setCreating(true)}><Users size={12} />New workspace</Button>}
      </div>
      {creating && <NewWorkspaceDialog mode="create" onClose={() => setCreating(false)} />}
    </Card>
  );
}

function Details({ ws }: { ws: Workspace }) {
  const me = useWorkspacesStore(s => s.userId);
  const owner = ws.role === "owner";
  const [people, setPeople] = useState<Member[] | null>(null);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [inviting, setInviting] = useState(false);
  const [name, setName] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [detail, links] = await Promise.all([
        workspaceApi.detail(ws.id), owner ? workspaceApi.invites(ws.id) : [],
      ]);
      setPeople(detail.people);
      setInvites(links);
      setError(null);
    } catch (e) {
      setError(message(e));
    }
  }, [ws.id, owner]);
  useEffect(() => { void load(); }, [load]);

  /** Hace el cambio y vuelve a pedirlo todo: lo que se ve es lo del servidor. */
  async function run(task: () => Promise<unknown>, done?: string): Promise<boolean> {
    setBusy(true);
    try {
      await task();
      if (done) toast.success(done);
      await refreshWorkspaces();
      // Al salirse o borrarlo ya no hay nada que pedir.
      if (useWorkspacesStore.getState().activeId === ws.id) await load();
      return true;
    } catch (e) {
      toast.error(message(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const free = Math.max(0, ws.memberLimit - ws.members);
  const plan = planOf(ws.plan).name;

  return (
    <div className="flex flex-col gap-6">
      <Card title="General">
        <SettingRow label={ws.name} description={`You are ${ws.role}`}>
          {owner && <Button onClick={() => setName(ws.name)}>Rename</Button>}
        </SettingRow>
        <SettingRow last label={`${ws.members} of ${ws.memberLimit} members`}
          description={ws.readOnly
            ? `More than the ${plan} plan allows. The workspace is read-only until it fits`
            : free === 0 ? `The ${plan} plan is full` : `${plural(free, "place")} left on the ${plan} plan`}>
          <div className="flex items-center gap-4">
            <div className="rounded-full overflow-hidden" style={{ width: 160, height: 6, background: "var(--color-border)" }}>
              <div style={{
                height: "100%", width: `${Math.min(100, (ws.members / ws.memberLimit) * 100)}%`,
                background: free === 0 ? "#D97706" : "var(--color-accent)",
              }} />
            </div>
            {owner && <Button onClick={() => useNavStore.getState().openWorkspaceSettings("billing")}>See plans</Button>}
            {owner && <Button kind="primary" onClick={() => setInviting(true)}><UserPlus size={12} />Invite people</Button>}
          </div>
        </SettingRow>
      </Card>

      <Card title="Members">
        {error && <p className="p-4 text-[12px]" style={{ color: "#EF4444" }}>{error}</p>}
        {!people && !error && <p className="p-4 text-[12px]" style={{ color: "var(--color-fg-3)" }}>Loading…</p>}
        {people?.map((m, i) => (
          <div key={m.userId} className="flex items-center gap-3 px-4"
            style={{ height: 56, borderBottom: i === people.length - 1 ? "none" : "1px solid var(--color-border)" }}>
            <span className="flex items-center justify-center rounded-full text-[11px] font-semibold text-white shrink-0"
              style={{ width: 28, height: 28, background: COLORS[i % COLORS.length] }}>
              {(m.name || m.email).charAt(0).toUpperCase()}
            </span>
            <div className="flex flex-col gap-0.5 flex-1 min-w-0">
              <span className="text-[13px] truncate" style={{ color: "var(--color-fg)" }}>{m.name}{m.userId === me ? " (you)" : ""}</span>
              <span className="text-[11px] truncate" style={{ color: "var(--color-fg-3)" }}>{m.email}</span>
            </div>
            {owner && m.role !== "owner" ? (
              <>
                <select value={m.role} disabled={busy} aria-label={`Role of ${m.name}`}
                  onChange={e => void run(() => workspaceApi.setRole(ws.id, m.userId, e.target.value as InviteRole))}
                  className="px-2 rounded-md text-[12px]"
                  style={{ height: 30, width: 110, background: "var(--color-input)", border: "1px solid var(--color-border)", color: "var(--color-fg)" }}>
                  <option value="editor">Editor</option>
                  <option value="viewer">Viewer</option>
                </select>
                <Button disabled={busy} onClick={() => setPending({ kind: "remove", member: m })}>Remove</Button>
              </>
            ) : (
              <span className="text-[12px] capitalize" style={{ color: "var(--color-fg-2)" }}>{m.role}</span>
            )}
          </div>
        ))}
      </Card>

      {owner && invites.length > 0 && (
        <Card title="Invite links">
          {invites.map((inv, i) => (
            <div key={inv.id} className="flex items-center gap-3 px-4"
              style={{ height: 56, borderBottom: i === invites.length - 1 ? "none" : "1px solid var(--color-border)" }}>
              <Link2 size={14} style={{ color: "var(--color-fg-3)" }} />
              <div className="flex flex-col gap-0.5 flex-1">
                <span className="text-[13px]" style={{ color: "var(--color-fg)" }}>{inv.role === "editor" ? "Editor link" : "Viewer link"}</span>
                <span className="text-[11px]" style={{ color: "var(--color-fg-3)" }}>
                  Used {plural(inv.uses, "time")}, expires in {plural(Math.max(1, Math.ceil((inv.expiresAt - Date.now()) / 86_400_000)), "day")}
                </span>
              </div>
              <Button kind="danger" disabled={busy}
                onClick={() => void run(() => workspaceApi.revokeInvite(ws.id, inv.id), "Link revoked. It no longer works.")}>Revoke</Button>
            </div>
          ))}
        </Card>
      )}

      <Card title={owner ? "Delete workspace" : "Leave workspace"}>
        <SettingRow last label={owner ? "Delete this workspace" : `Leave ${ws.name}`}
          description={owner ? "Its shared collections are deleted for everyone" : "Its collections are removed from this computer"}>
          <Button kind="danger" onClick={() => setPending({ kind: owner ? "delete" : "leave" })}>{owner ? "Delete…" : "Leave…"}</Button>
        </SettingRow>
      </Card>

      {inviting && <InviteDialog ws={ws} onClose={() => { setInviting(false); void load(); }} />}

      {name !== null && (
        <Dialog title="Rename workspace" onClose={() => setName(null)}>
          <TextInput autoFocus value={name} maxLength={80} onChange={e => setName(e.target.value)} />
          <div className="flex justify-end gap-2">
            <Button onClick={() => setName(null)}>Cancel</Button>
            <Button kind="primary" disabled={busy || !name.trim()}
              onClick={async () => { if (await run(() => workspaceApi.rename(ws.id, name.trim()))) setName(null); }}>Rename</Button>
          </div>
        </Dialog>
      )}

      {pending && (
        <Dialog onClose={() => setPending(null)}
          title={pending.kind === "remove" ? `Remove ${pending.member.name}?` : pending.kind === "leave" ? `Leave ${ws.name}?` : `Delete ${ws.name}?`}
          description={pending.kind === "remove"
            ? "They lose access to the shared collections."
            : pending.kind === "leave"
              ? "You will need a new invite to come back."
              : "The workspace and its shared collections are deleted for every member. This cannot be undone."}>
          <div className="flex justify-end gap-2">
            <Button onClick={() => setPending(null)}>Cancel</Button>
            <Button kind="danger" disabled={busy} onClick={async () => {
              const p = pending;
              const ok = await run(() =>
                p.kind === "remove" ? workspaceApi.removeMember(ws.id, p.member.userId)
                  : p.kind === "leave" ? workspaceApi.removeMember(ws.id, me!)
                    : workspaceApi.remove(ws.id));
              if (ok) setPending(null);
            }}>{pending.kind === "remove" ? "Remove" : pending.kind === "leave" ? "Leave" : "Delete workspace"}</Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
