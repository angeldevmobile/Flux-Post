import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Collection, CollectionRequest } from "@/lib/tauri";

const h = vi.hoisted(() => ({ saved: [] as unknown[], toasts: [] as string[], proto: null as null | { id: string; services: unknown[] } }));
vi.mock("sonner", () => ({ toast: { success: (m: string) => h.toasts.push(m), error: (m: string) => h.toasts.push(m) } }));
vi.mock("@/lib/sync", () => ({ pushCollection: async () => {} }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, a: { collection: unknown }) => {
    if (cmd === "save_collection") h.saved.push(structuredClone(a.collection));
    if (cmd === "grpc_load_proto_by_id") { if (!h.proto) throw new Error("not found"); return h.proto; }
  },
}));

import { useCollectionsStore } from "@/stores/collections";
import { useRequestStore } from "@/stores/request";
import { useGrpcStore } from "@/stores/grpcStore";
import {
  changedSinceOpened, findOpen, newSecrets, openRequest, quickSave, refreshOpen, reloadOpen, saveAsNew, saveOpen,
} from "../openRequest";
import { allRequests } from "../collectionTree";

const req = (id: string, extra: Partial<CollectionRequest> = {}): CollectionRequest =>
  ({ id, name: id, method: "GET", path: `/${id}`, headers: {}, tests: [{ assert: "status == 200" }], ...extra });
const make = (): Collection => ({
  id: "api", name: "API", baseUrl: "https://api.dev/v1/", rootDir: "/a", expanded: true,
  requests: [req("one", { auth: { type: "bearer", token: "{{T}}" } }), req("two")],
  folders: [{ id: "f", name: "F", expanded: true, requests: [], folders: [{ id: "g", name: "G", expanded: true, requests: [req("deep")], folders: [] }] }],
});

const col = () => useCollectionsStore.getState().collections[0];
const stored = (id: string) => allRequests(col()).find(r => r.id === id)!;
const open = (id: string) => openRequest(col(), stored(id));
const panel = () => useRequestStore.getState();
/** Un cambio que llega de otra persona. */
const remote = (id: string, patch: Partial<CollectionRequest>) => useCollectionsStore.setState({
  collections: [{ ...col(), requests: col().requests.map(r => (r.id === id ? { ...r, ...patch } : r)) }],
});

beforeEach(() => {
  h.saved = []; h.toasts = []; h.proto = null;
  panel().reset();
  useGrpcStore.setState({ protoId: null, services: [] });
  useCollectionsStore.setState({ collections: [make()], activeRequestId: null });
});

describe("saving an open request", () => {
  it("updates it in place, keeping its name, tests and relative path", async () => {
    await open("one");
    panel().setMethod("POST");
    await saveOpen("http");
    expect(col().requests.map(r => r.id)).toEqual(["one", "two"]);
    expect(stored("one")).toMatchObject({ method: "POST", path: "/one", name: "one", tests: [{ assert: "status == 200" }], auth: { token: "{{T}}" } });
    expect(h.saved).toHaveLength(1);
  });

  it("reaches nested folders", async () => {
    await open("deep");
    panel().setUrl("https://api.dev/v1/deeper?x=1");
    await saveOpen("http");
    expect(stored("deep").path).toBe("/deeper?x=1");
    expect(allRequests(col())).toHaveLength(3);
  });

  it("can remove what the request had", async () => {
    await open("one");
    panel().setAuthType("none");
    await saveOpen("http");
    expect(stored("one").auth).toBeUndefined();
  });

  it("keeps a rename made while it was open", async () => {
    await open("one");
    remote("one", { name: "renamed" });
    panel().setMethod("PUT");
    expect(changedSinceOpened("http")).toBe(false);
    expect(await saveOpen("http")).toBe("renamed");
    expect(stored("one")).toMatchObject({ name: "renamed", method: "PUT" });
  });

  it("writes nothing when nothing changed", async () => {
    await open("one");
    await saveOpen("http");
    expect(h.saved).toHaveLength(0);
  });

  it("updates the new one after saving it for the first time", async () => {
    panel().setUrl("https://api.dev/v1/new");
    expect(quickSave("http")).toBe(false);
    await saveAsNew("http", "api", req("new", { path: panel().url }));
    expect(stored("new").path).toBe("/new");
    panel().setMethod("DELETE");
    expect(quickSave("http")).toBe(true);
    await vi.waitFor(() => expect(h.toasts).toEqual(["Saved new"]));
    expect(col().requests).toHaveLength(3);
    expect(stored("new").method).toBe("DELETE");
  });
});

describe("when someone else changes the open request", () => {
  it("brings the change if the panel was not touched", async () => {
    await open("one");
    remote("one", { method: "PATCH" });
    refreshOpen("http");
    expect(panel().method).toBe("PATCH");
    expect(changedSinceOpened("http")).toBe(false);
  });

  it("keeps my edits and asks before replacing theirs", async () => {
    await open("one");
    panel().setMethod("PUT");
    remote("one", { method: "PATCH" });
    refreshOpen("http");
    expect(panel().method).toBe("PUT");
    expect(changedSinceOpened("http")).toBe(true);
    expect(quickSave("http")).toBe(false);
    expect(h.saved).toHaveLength(0);
    reloadOpen("http");
    expect(panel().method).toBe("PATCH");
    expect(changedSinceOpened("http")).toBe(false);
  });

  it("does not mix up changes to another request", async () => {
    await open("one");
    panel().setMethod("PUT");
    remote("two", { method: "PATCH" });
    expect(changedSinceOpened("http")).toBe(false);
    await saveOpen("http");
    expect(stored("two").method).toBe("PATCH");
  });

  it("follows a new base URL without saving the old one", async () => {
    await open("one");
    panel().setMethod("PUT");
    useCollectionsStore.setState({ collections: [{ ...col(), baseUrl: "https://new.dev" }] });
    refreshOpen("http");
    await saveOpen("http");
    expect(stored("one").path).toBe("/one");
    refreshOpen("http");
    expect(panel().url).toBe("https://new.dev/one");
  });
});

describe("what is not the open request", () => {
  it("is let go when the panel is reused", async () => {
    await open("one");
    panel().reset();
    expect(findOpen("http")).toBeNull();
    expect(useCollectionsStore.getState().activeRequestId).toBeNull();
  });

  it("is not found after being deleted, nor in another folder with the same ids", async () => {
    await open("one");
    const all = col();
    useCollectionsStore.setState({ collections: [{ ...all, requests: [] }] });
    expect(findOpen("http")).toBeNull();
    useCollectionsStore.setState({ collections: [{ ...all, rootDir: "/b" }] });
    expect(findOpen("http")).toBeNull();
    await expect(saveOpen("http")).rejects.toThrow("no longer");
  });
});

it("asks only about credentials that were not already saved", async () => {
  await open("one");
  panel().setAuthBearer("secret");
  expect(newSecrets().map(s => s.field)).toEqual(["authBearer"]);
  expect(quickSave("http")).toBe(false);
  await saveOpen("http");
  expect(newSecrets()).toEqual([]);
});

describe("gRPC", () => {
  const grpc = (id: string, extra = {}) => req(id, { kind: "grpc", path: "", grpc: { endpoint: "h:1", service: "S", method: id, metadata: {}, ...extra } });
  beforeEach(() => useCollectionsStore.setState({
    collections: [{ ...make(), requests: [grpc("a", { payload: "{\"a\":1}", metadata: { k: "v" }, protoId: "p1", protoName: "P" }), grpc("b"), req("one")] }],
  }));

  it("does not carry over the payload or metadata of the previous one", async () => {
    await open("a");
    await open("b");
    expect(useGrpcStore.getState()).toMatchObject({ selectedMethod: "b", metadata: [] });
    expect(useGrpcStore.getState().payload).not.toContain("a");
  });

  it("keeps the shared proto when it is missing on this computer", async () => {
    await open("a");
    useGrpcStore.setState({ protoId: "reimported" });
    useGrpcStore.getState().setPayload("{\"a\":2}");
    await saveOpen("grpc");
    expect(stored("a").grpc).toMatchObject({ payload: "{\"a\":2}", protoId: "p1", protoName: "P", metadata: { k: "v" } });
    useGrpcStore.setState({ protoId: "p2" });
    await saveOpen("grpc", "Other");
    expect(stored("a").grpc).toMatchObject({ protoId: "p2", protoName: "Other" });
  });

  it("keeps the HTTP and gRPC panels apart", async () => {
    await open("one");
    await open("a");
    panel().setMethod("PUT");
    await saveOpen("http");
    expect(stored("one").method).toBe("PUT");
    expect(stored("a").kind).toBe("grpc");
  });
});

describe("unticked rows", () => {
  const row = (key: string, value: string, enabled: boolean) => ({ id: key + value, key, value, enabled });

  it("are saved apart from what is sent, and come back unticked", async () => {
    await open("one");
    panel().setHeaders([row("X-Env", "prod", true), row("X-Env", "dev", false), row("X-Env", "qa", false), row(" ", "x", false)]);
    panel().setParams([row("page", "2", false)]);
    panel().setExtractors([{ id: "e", path: "$.id", variable: "id", enabled: false }]);
    await saveOpen("http");
    expect(stored("one")).toMatchObject({
      headers: { "X-Env": "prod" },
      disabled: {
        headers: [{ key: "X-Env", value: "dev" }, { key: "X-Env", value: "qa" }],
        params: [{ key: "page", value: "2" }], extractors: [{ path: "$.id", variable: "id" }],
      },
    });
    expect(stored("one").params).toBeUndefined();
    await open("two");
    await open("one");
    expect(panel().headers.map(r => [r.value, r.enabled])).toEqual([["prod", true], ["dev", false], ["qa", false]]);
    expect(panel().getRequest().headers["X-Env"]).toBe("prod");
    expect(panel().getRequest().url).not.toContain("page");
    // Volver a activarla la saca del bloque.
    panel().setParams([row("page", "2", true)]);
    await saveOpen("http");
    expect(stored("one").params).toEqual({ page: "2" });
    expect(stored("one").disabled?.params).toBeUndefined();
  });

  it("work for gRPC metadata", async () => {
    useCollectionsStore.setState({ collections: [{ ...make(), requests: [req("g", { kind: "grpc", path: "", grpc: { service: "S", method: "M", metadata: { a: "1" } } })] }] });
    await open("g");
    useGrpcStore.getState().setMetadata([row("a", "1", false)]);
    await saveOpen("grpc");
    expect(stored("g")).toMatchObject({ grpc: { metadata: {} }, disabled: { metadata: [{ key: "a", value: "1" }] } });
    reloadOpen("grpc");
    expect(useGrpcStore.getState().metadata).toMatchObject([{ key: "a", enabled: false }]);
  });
});
