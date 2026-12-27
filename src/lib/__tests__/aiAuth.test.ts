import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn(async () => ""));
const getSession = vi.hoisted(() =>
  vi.fn(async () => ({ data: { session: { access_token: "jwt" } } })));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@/lib/supabase", () => ({ supabase: { auth: { getSession } } }));

import { analyzeTestFailures, fetchAiQuota } from "@/lib/tauri";
import { useSettingsStore } from "@/stores/settings";

beforeEach(() => { invoke.mockClear(); getSession.mockClear(); });

describe("AI with the free tier paused", () => {
  it("sends the user's own key and no session token", async () => {
    useSettingsStore.setState({ claudeApiKey: "sk-ant-x", useOwnKey: true });
    await analyzeTestFailures("[]", "sk-ant-x", "m");
    expect(invoke).toHaveBeenCalledWith("analyze_test_failures",
      expect.objectContaining({ apiKey: "sk-ant-x", authToken: null }));
  });

  it("never falls back to the proxy for a signed-in user with the key off", async () => {
    useSettingsStore.setState({ claudeApiKey: "sk-ant-x", useOwnKey: false });
    await analyzeTestFailures("[]", "sk-ant-x", "m");
    expect(invoke).toHaveBeenCalledWith("analyze_test_failures",
      expect.objectContaining({ apiKey: "", authToken: null }));
    expect(getSession).not.toHaveBeenCalled();
  });

  it("does not ask the proxy for a quota", async () => {
    expect(await fetchAiQuota()).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });
});
