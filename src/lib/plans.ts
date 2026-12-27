import type { Billing, Plan, Workspace } from "@/lib/workspaceApi";

/**
 * Lo que se enseña de cada plan. Quien los hace cumplir es el servidor
 * (`plans.ts` de flux-cloud) y quien cobra es Paddle: si cambia algo aqui, hay
 * que cambiarlo tambien alli y en `docs/pricing.html`.
 */
export const PLANS: { id: Plan; name: string; price: number; members: number; storage: string }[] = [
  { id: "free", name: "Free", price: 0, members: 3, storage: "10 MB" },
  { id: "team", name: "Team", price: 19, members: 10, storage: "100 MB" },
  { id: "business", name: "Business", price: 49, members: 25, storage: "250 MB" },
];
export const planOf = (id: Plan) => PLANS.find(p => p.id === id)!;

const day = (at: number) => new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

/** Que pasa con el plan a partir de ahora, en una frase. */
export function planStatusText(ws: Workspace, billing: Billing | null): string {
  if (ws.plan === "free") return "No payments.";
  if (ws.planStatus === "past_due") return "The last payment failed.";
  if (billing?.endsAt) return `Cancelled. It works until ${day(billing.endsAt)} and then goes back to Free.`;
  if (billing?.nextPaymentAt) return `Next payment on ${day(billing.nextPaymentAt)}.`;
  return "";
}

/** Lo que hay que saber antes de aceptar un cambio de plan ya pagado. */
export function planChangeText(ws: Workspace, to: Plan): string[] {
  const target = planOf(to);
  const lines = target.price > planOf(ws.plan).price
    ? [`Today you pay the difference for the rest of this month. After that, $${target.price} per month, plus tax if it applies.`]
    : [`From now on it is $${target.price} per month, plus tax if it applies. What is left of this month's ${planOf(ws.plan).name} plan is taken off your next payments.`];
  if (ws.members > target.members) lines.push(readOnlyWarning(ws, to));
  return lines;
}

export function readOnlyWarning(ws: Workspace, to: Plan): string {
  const { name, members } = planOf(to);
  return `${ws.name} has ${ws.members} members and ${name} allows ${members}. Nobody is removed, but it becomes read-only until it fits.`;
}
