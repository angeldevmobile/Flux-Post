import { useCallback, useEffect, useState } from "react";
import { Check, ExternalLink, Info, TriangleAlert } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { toast } from "sonner";
import { Card } from "@/components/settings/parts";
import { PLANS, planChangeText, planOf, planStatusText, readOnlyWarning } from "@/lib/plans";
import { workspaceApi, type Billing, type Plan, type Workspace } from "@/lib/workspaceApi";
import { refreshWorkspaces } from "@/lib/workspaceSync";
import { useActiveWorkspace, useWorkspacesStore } from "@/stores/workspaces";
import { Button, Dialog, message, plural } from "./ui";

export function PlanSection() {
  const ws = useActiveWorkspace();
  const signedIn = useWorkspacesStore(s => s.userId !== null);
  if (ws) return <Plans key={ws.id} ws={ws} />;
  return (
    <Card title="Plan & billing">
      <p className="p-4 text-[12px] leading-relaxed" style={{ color: "var(--color-fg-3)" }}>
        {signedIn
          ? "Everything in Personal is free. Plans are for team workspaces: choose one at the top to see its plan."
          : "Flux is free. Plans are only for team workspaces: sign in to create one."}
      </p>
    </Card>
  );
}

function Plans({ ws }: { ws: Workspace }) {
  const owner = ws.role === "owner";
  // undefined: todavia no se sabe. null: el servidor aun no cobra.
  const [billing, setBilling] = useState<Billing | null | undefined>(owner ? undefined : null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [changing, setChanging] = useState<Plan | null>(null);

  const load = useCallback(async () => {
    if (!owner) return;
    try {
      setBilling(await workspaceApi.billing(ws.id));
      setError(null);
    } catch (e) {
      setError(message(e));
    }
  }, [ws.id, owner]);

  // El pago ocurre en el navegador: al volver a Flux se pregunta otra vez.
  // `ws.plan` cambia solo, con la lista de workspaces.
  useEffect(() => {
    void load();
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, [load, ws.plan, ws.planStatus]);
  useEffect(() => { setWaiting(false); }, [ws.plan, ws.planStatus, billing?.endsAt]);

  /** Lo de pagar se hace siempre en la pagina de Paddle, nunca dentro de Flux. */
  async function go(task: () => Promise<{ url: string | null }>): Promise<void> {
    setBusy(true);
    try {
      const { url } = await task();
      if (url) {
        if (!url.startsWith("https://")) throw new Error("The payment page address is not valid");
        await openUrl(url);
        setWaiting(true);
      } else {
        await refreshWorkspaces();
        await load();
        toast.success("Plan changed");
      }
      setChanging(null);
    } catch (e) {
      toast.error(message(e));
    } finally {
      setBusy(false);
    }
  }

  function choose(to: Plan) {
    // Contratar por primera vez ya se confirma en la pagina de pago.
    if (ws.plan === "free") void go(() => workspaceApi.changePlan(ws.id, to));
    else setChanging(to);
  }

  const plan = planOf(ws.plan);
  const paid = ws.plan !== "free";
  const status = [`${ws.members} of ${ws.memberLimit} members.`, planStatusText(ws, billing ?? null)].filter(Boolean).join(" ");
  const canManage = owner && !!billing && !busy;

  return (
    <div className="flex flex-col gap-5" style={{ maxWidth: 1100 }}>
      {ws.planStatus === "past_due" && (
        <div role="alert" className="flex items-center gap-3 px-4 py-3 rounded-lg" style={{ background: "#D9770615", border: "1px solid #D9770660" }}>
          <TriangleAlert size={15} className="shrink-0" style={{ color: "#F59E0B" }} />
          <span className="text-[12px] leading-relaxed" style={{ color: "var(--color-fg)" }}>
            {owner
              ? `The last payment failed. Update the payment method to keep the ${plan.name} plan.`
              : `The last payment failed. Tell the owner, or ${ws.name} will lose the ${plan.name} plan.`}
          </span>
        </div>
      )}

      <Card title="Current plan">
        <div className="flex flex-wrap items-center gap-4 px-4 py-3" style={{ minHeight: 64 }}>
          <div className="flex flex-col gap-0.5 flex-1" style={{ minWidth: 220 }}>
            <span className="text-[13px] font-medium" style={{ color: "var(--color-fg)" }}>
              {plan.name}{paid ? `, $${plan.price} per month` : ""}
            </span>
            <span className="text-[11px]" style={{ color: "var(--color-fg-3)" }}>{status}</span>
          </div>
          {paid && canManage && (
            <div className="flex gap-3">
              <Button onClick={() => void go(() => workspaceApi.billingPage(ws.id, "payment"))}>Update payment method</Button>
              {!billing.endsAt && <Button kind="danger" onClick={() => setChanging("free")}>Cancel plan</Button>}
            </div>
          )}
        </div>
      </Card>

      {error && <p className="text-[12px]" style={{ color: "#EF4444" }}>{error}</p>}
      {waiting && (
        <p role="status" className="flex items-center gap-2 text-[12px]" style={{ color: "var(--color-fg-2)" }}>
          <ExternalLink size={13} style={{ color: "var(--color-accent)" }} />
          Finish in your browser. When you are done, come back here: the plan updates by itself.
        </p>
      )}
      {!owner && <p className="text-[12px]" style={{ color: "var(--color-fg-3)" }}>Only the owner of {ws.name} can change the plan.</p>}
      {owner && billing === null && !error && (
        <p className="text-[12px]" style={{ color: "var(--color-fg-3)" }}>Paid plans are not open yet. {ws.name} stays on {plan.name} for now.</p>
      )}

      <div className="grid gap-5" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))" }}>
        {PLANS.map(p => {
          const current = p.id === ws.plan;
          const up = p.price > plan.price;
          return (
            <section key={p.id} aria-label={`${p.name} plan`} className="flex flex-col gap-4 p-6 rounded-lg"
              style={{ background: "var(--color-elevated)", border: `1px solid ${current ? "var(--color-accent)" : "var(--color-border)"}` }}>
              <span className="text-[14px] font-semibold" style={{ color: "var(--color-fg)" }}>{p.name}</span>
              <div className="flex flex-col gap-1">
                <span className="text-[32px] font-bold leading-tight" style={{ color: "var(--color-fg)", letterSpacing: "-0.8px" }}>${p.price}</span>
                <span className="text-[12px]" style={{ color: "var(--color-fg-3)" }}>
                  {p.price ? "per month for the whole workspace" : "For trying it with a couple of people"}
                </span>
              </div>
              <ul className="flex flex-col gap-2.5 flex-1">
                {[`Up to ${p.members} members`, `${p.storage} of shared collections`, "Roles and invite links", "Conflict notices"].map(f => (
                  <li key={f} className="flex items-center gap-2 text-[12px]" style={{ color: "var(--color-fg-2)" }}>
                    <Check size={13} className="shrink-0" style={{ color: "var(--color-accent)" }} />{f}
                  </li>
                ))}
              </ul>
              {current
                ? <Button disabled style={{ height: 36 }}>Current plan</Button>
                : owner && (
                  <Button kind={up ? "primary" : "secondary"} style={{ height: 36 }}
                    // Con una cancelacion o un pago pendiente, Paddle no admite cambios.
                    disabled={!canManage || ws.planStatus === "past_due" || !!billing?.endsAt}
                    onClick={() => choose(p.id)}>
                    {up ? "Upgrade" : "Switch"} to {p.name}
                  </Button>
                )}
            </section>
          );
        })}
      </div>

      <div className="flex gap-3 px-4 py-3.5 rounded-lg" style={{ background: "var(--color-elevated)" }}>
        <Info size={14} className="shrink-0 mt-0.5" style={{ color: "var(--color-fg-3)" }} />
        <p className="text-[12px] leading-relaxed" style={{ color: "var(--color-fg-3)" }}>
          One price per workspace, not per person. Prices in US dollars; tax may be added at checkout.
          If a plan ends with too many members, nobody is removed: the workspace becomes read-only until it fits.{" "}
          <button className="underline" style={{ color: "var(--color-fg-2)" }}
            onClick={() => void openUrl("https://fluxapi.dev/refunds.html").catch(e => toast.error(message(e)))}>Refund policy</button>
        </p>
      </div>

      {changing && (
        <Dialog onClose={() => setChanging(null)}
          title={changing === "free" ? `Cancel the ${plan.name} plan?` : `Switch ${ws.name} to ${planOf(changing).name}?`}>
          <div className="flex flex-col gap-2 text-[12px] leading-relaxed" style={{ color: "var(--color-fg-2)" }}>
            {(changing === "free"
              ? [
                "You confirm it on the payment page. The plan keeps working until the end of the month you already paid, and then goes back to Free.",
                ...(ws.members > planOf("free").members ? [readOnlyWarning(ws, "free")] : [`${plural(ws.members, "member keeps", "members keep")} access.`]),
              ]
              : planChangeText(ws, changing)).map(t => <p key={t}>{t}</p>)}
          </div>
          <div className="flex justify-end gap-2">
            <Button onClick={() => setChanging(null)}>{changing === "free" ? "Keep plan" : "Not now"}</Button>
            {changing === "free"
              ? <Button kind="danger" disabled={busy} onClick={() => void go(() => workspaceApi.billingPage(ws.id, "cancel"))}>Continue to cancel</Button>
              : <Button kind="primary" disabled={busy} onClick={() => void go(() => workspaceApi.changePlan(ws.id, changing))}>
                {busy ? "Changing…" : `Switch to ${planOf(changing).name}`}
              </Button>}
          </div>
        </Dialog>
      )}
    </div>
  );
}
