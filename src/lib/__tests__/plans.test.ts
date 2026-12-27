import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PLANS, planChangeText, planStatusText } from "@/lib/plans";
import type { Workspace } from "@/lib/workspaceApi";

const ws = (o: Partial<Workspace> = {}): Workspace => ({
  id: "w", name: "Acme", plan: "team", planStatus: "active", role: "owner",
  members: 4, memberLimit: 10, readOnly: false, ...o,
});
const at = Date.UTC(2027, 0, 27, 12);

describe("plans", () => {
  it("says what happens next with the plan", () => {
    expect(planStatusText(ws({ plan: "free", planStatus: null }), null)).toBe("No payments.");
    expect(planStatusText(ws(), { nextPaymentAt: at, endsAt: null })).toBe("Next payment on 27 January 2027.");
    expect(planStatusText(ws(), { nextPaymentAt: at, endsAt: at })).toContain("works until 27 January 2027");
    expect(planStatusText(ws({ planStatus: "past_due" }), { nextPaymentAt: at, endsAt: null })).toContain("failed");
    // Un miembro no recibe las fechas.
    expect(planStatusText(ws(), null)).toBe("");
  });

  it("warns before a change that charges today or leaves it read-only", () => {
    expect(planChangeText(ws(), "business").join()).toMatch(/Today you pay.*\$49/);
    const down = planChangeText(ws({ plan: "business", members: 12, memberLimit: 25 }), "team").join();
    expect(down).toMatch(/\$19/);
    expect(down).toMatch(/12 members and Team allows 10.*read-only/);
    expect(planChangeText(ws({ plan: "business" }), "team").join()).not.toContain("read-only");
  });

  it("matches the prices and limits of the website", () => {
    const html = readFileSync("docs/pricing.html", "utf8");
    const shown = [...html.matchAll(/<h2>(\w+)<\/h2>\s*<div class="plan-price">\$(\d+)[\s\S]*?Up to (\d+) members[\s\S]*?<li>(\d+ MB)/g)]
      .map(m => [m[1], Number(m[2]), Number(m[3]), m[4]]);
    expect(shown).toEqual(PLANS.map(p => [p.name, p.price, p.members, p.storage]));
  });
});
