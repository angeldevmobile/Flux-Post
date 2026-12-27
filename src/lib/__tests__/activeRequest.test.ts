import { beforeEach, describe, expect, it } from "vitest";
import { prepareActiveRequest, sameOrigin } from "@/lib/activeRequest";
import { useCollectionsStore } from "@/stores/collections";
import { useEnvironmentStore } from "@/stores/environment";
import { useRequestStore } from "@/stores/request";

const kv = (key: string, value: string) => ({ id: key, key, value, enabled: true });

beforeEach(() => {
  useRequestStore.getState().reset();
  useCollectionsStore.setState({ collections: [], activeRequestId: null });
  useEnvironmentStore.setState({
    environments: [{ id: "e", name: "e", variables: { HOST: "https://api.test", TOKEN: "abc" } }],
    activeId: "e",
    globalVariables: {},
  });
});

describe("prepareActiveRequest", () => {
  it("carries params, headers, auth and body with variables resolved", async () => {
    useRequestStore.setState({
      method: "POST", url: "{{HOST}}/users", bodyType: "json", body: '{"t":"{{TOKEN}}"}',
      headers: [kv("X-Id", "{{TOKEN}}")], params: [kv("page", "2")],
      authType: "bearer", authBearer: "{{TOKEN}}",
    });
    const { request } = await prepareActiveRequest();
    expect(request.method).toBe("POST");
    expect(request.url).toBe("https://api.test/users?page=2");
    expect(request.body).toBe('{"t":"abc"}');
    expect(request.headers).toEqual({
      "X-Id": "abc", Authorization: "Bearer abc", "Content-Type": "application/json",
    });
  });

  it("overrides method and url without touching the panel", async () => {
    useRequestStore.setState({ url: "{{HOST}}/a", authType: "bearer", authBearer: "t" });
    const { request } = await prepareActiveRequest({ method: "PUT", url: "{{HOST}}/b" });
    expect(request).toMatchObject({ method: "PUT", url: "https://api.test/b" });
    expect(request.headers.Authorization).toBe("Bearer t");
    expect(useRequestStore.getState()).toMatchObject({ method: "GET", url: "{{HOST}}/a" });
  });

  it("applies auth inherited from the collection", async () => {
    useCollectionsStore.setState({
      collections: [{
        id: "c", name: "c", auth: { type: "bearer", token: "{{TOKEN}}" }, folders: [],
        requests: [{ id: "r", name: "r", method: "GET", path: "/x" }],
      }] as never,
      activeRequestId: "r",
    });
    useRequestStore.setState({ url: "{{HOST}}/x" });
    expect((await prepareActiveRequest()).request.headers.Authorization).toBe("Bearer abc");
  });

  it("uses variables the pre-request script has just set", async () => {
    useRequestStore.setState({
      url: "{{HOST}}/x", authType: "bearer", authBearer: "{{TOKEN}}",
      preRequestScript: 'pm.environment.set("TOKEN", "fresh")',
    });
    expect((await prepareActiveRequest()).request.headers.Authorization).toBe("Bearer fresh");
  });

  it("reports a broken pre-request script", async () => {
    useRequestStore.setState({ url: "{{HOST}}/x", preRequestScript: 'throw new Error("boom")' });
    expect((await prepareActiveRequest()).preScriptError).toContain("boom");
  });
});

describe("sameOrigin", () => {
  it("compares scheme, host and port, not the path", () => {
    expect(sameOrigin("https://a.com/x", "https://a.com/y?z=1")).toBe(true);
    expect(sameOrigin("https://a.com/x", "https://b.com/x")).toBe(false);
    expect(sameOrigin("http://a.com", "https://a.com")).toBe(false);
    expect(sameOrigin("https://a.com:8443", "https://a.com")).toBe(false);
  });

  it("does not trust an unparsable url", () => {
    expect(sameOrigin("a.com/x", "https://a.com/x")).toBe(false);
  });
});
