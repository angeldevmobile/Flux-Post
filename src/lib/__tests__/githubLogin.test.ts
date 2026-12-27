import { beforeEach, describe, expect, it, vi } from "vitest";
import conf from "../../../src-tauri/tauri.conf.json";

const h = vi.hoisted(() => ({
  handlers: new Map<string, Set<(e: { payload: string }) => void>>(),
  openUrl: vi.fn(),
  exchange: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, fn: (e: { payload: string }) => void) => {
    if (!h.handlers.has(name)) h.handlers.set(name, new Set());
    h.handlers.get(name)!.add(fn);
    return () => h.handlers.get(name)!.delete(fn);
  },
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: h.openUrl }));
vi.mock("@/lib/tauri", () => ({ startOAuthCallback: async () => 42813 }));
vi.mock("@/lib/supabase", () => ({
  supabase: {
    auth: {
      signInWithOAuth: async () => ({ data: { url: "https://github.test/login" }, error: null }),
      exchangeCodeForSession: h.exchange,
    },
  },
}));

import { signInWithGitHub } from "@/lib/githubLogin";

const emit = (name: string, payload: string) => [...(h.handlers.get(name) ?? [])].forEach((f) => f({ payload }));
const listeners = () => [...h.handlers.values()].reduce((n, set) => n + set.size, 0);

beforeEach(() => {
  h.handlers.clear();
  h.openUrl.mockReset().mockResolvedValue(undefined);
  h.exchange.mockReset().mockImplementation(async (code: string) => ({ data: { session: { access_token: code } }, error: null }));
});

describe("signInWithGitHub", () => {
  it("does not miss a code that arrives while the browser is opening", async () => {
    h.openUrl.mockImplementation(async () => emit("supabase-oauth-code", "fast"));
    expect(await signInWithGitHub()).toEqual({ access_token: "fast" });
    expect(listeners()).toBe(0);
  });

  it("reports the error and leaves no listeners behind", async () => {
    h.openUrl.mockImplementation(async () => emit("supabase-oauth-error", "access_denied"));
    await expect(signInWithGitHub()).rejects.toThrow("access_denied");
    expect(listeners()).toBe(0);
  });

  it("a second attempt replaces the first", async () => {
    const first = signInWithGitHub();
    await vi.waitFor(() => expect(h.openUrl).toHaveBeenCalledTimes(1));
    const second = signInWithGitHub();
    expect(await first).toBeNull();
    await vi.waitFor(() => expect(h.openUrl).toHaveBeenCalledTimes(2));
    emit("supabase-oauth-code", "again");
    expect(await second).toEqual({ access_token: "again" });
    expect(h.exchange).toHaveBeenCalledTimes(1);
    expect(listeners()).toBe(0);
  });
});

describe("content security policy", () => {
  it.each(["csp", "devCsp"] as const)("%s allows the hosts GitHub sync talks to", (key) => {
    const connect = conf.app.security[key].split(";").find((d) => d.trim().startsWith("connect-src"))!;
    expect(connect).toContain("https://api.github.com");
    expect(connect).toContain("https://raw.githubusercontent.com");
  });
});
