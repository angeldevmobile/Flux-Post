import { describe, it, expect } from "vitest";
import { resolveRequestUrl, appendQuery, toRequestPath } from "@/lib/requestUrl";

describe("resolveRequestUrl", () => {
  it("joins with exactly one slash", () => {
    expect(resolveRequestUrl("https://api.test", "/users")).toBe("https://api.test/users");
    expect(resolveRequestUrl("https://api.test/", "users")).toBe("https://api.test/users");
    expect(resolveRequestUrl("https://api.test/", "/users")).toBe("https://api.test/users");
  });

  it("leaves an absolute path alone", () => {
    expect(resolveRequestUrl("https://api.test", "https://other.test/x"))
      .toBe("https://other.test/x");
  });

  it("returns the path when there is no base url", () => {
    expect(resolveRequestUrl(undefined, "/users")).toBe("/users");
    expect(resolveRequestUrl("   ", "/users")).toBe("/users");
  });

  it("keeps variable placeholders untouched", () => {
    expect(resolveRequestUrl("{{BASE}}", "/users/{{id}}")).toBe("{{BASE}}/users/{{id}}");
  });
});

describe("appendQuery", () => {
  it("leaves the url alone when there is nothing to add", () => {
    expect(appendQuery("https://api.example.com/x", {})).toBe("https://api.example.com/x");
  });

  it("adds the first parameter with a question mark", () => {
    expect(appendQuery("https://api.example.com/x", { a: "1" })).toBe("https://api.example.com/x?a=1");
  });

  it("appends to a url that already has a query", () => {
    expect(appendQuery("https://api.example.com/x?a=1", { b: "2" })).toBe(
      "https://api.example.com/x?a=1&b=2",
    );
  });

  it("encodes keys and values", () => {
    expect(appendQuery("https://api.example.com/x", { "a b": "c&d" })).toBe(
      "https://api.example.com/x?a%20b=c%26d",
    );
  });

  it("keeps the fragment at the end", () => {
    expect(appendQuery("https://api.example.com/x#top", { a: "1" })).toBe(
      "https://api.example.com/x?a=1#top",
    );
  });

  it("does not double up separators", () => {
    expect(appendQuery("https://api.example.com/x?", { a: "1" })).toBe("https://api.example.com/x?a=1");
    expect(appendQuery("https://api.example.com/x?a=1&", { b: "2" })).toBe(
      "https://api.example.com/x?a=1&b=2",
    );
  });

  it("skips empty keys", () => {
    expect(appendQuery("https://api.example.com/x", { "": "1", a: "2" })).toBe(
      "https://api.example.com/x?a=2",
    );
  });
});

describe("toRequestPath", () => {
  it("gives back a path that resolves to the same url", () => {
    for (const base of [undefined, "", "https://a.dev", "https://a.dev/v1/", "{{HOST}}", " https://a.dev "]) {
      for (const original of ["", "/", "/x", "x", "https://other.dev/x", "//x"]) {
        for (const url of ["", "https://a.dev", "https://a.dev/x?y=1", "https://a.dev?x", "https://a.dev/v1/z", "https://a.dev.evil.com/x",
          "https://a.dev//x", "{{HOST}}/x", "/x", resolveRequestUrl(base, original)]) {
          // Con baseUrl no hay ruta que de una url relativa o vacia.
          if (base?.trim() && !/^(https:|\{\{)/.test(url)) continue;
          if (base?.trim() && url.startsWith("{{") && base !== "{{HOST}}") continue;
          expect(resolveRequestUrl(base, toRequestPath(base, original, url)), `${base} ${original} ${url}`).toBe(url);
        }
      }
    }
  });
  it("keeps paths relative, in the style they had", () => {
    expect(toRequestPath("https://a.dev/v1", "/x", "https://a.dev/v1/y")).toBe("/y");
    expect(toRequestPath("https://a.dev/v1", "x", "https://a.dev/v1/y")).toBe("y");
    expect(toRequestPath("https://a.dev", "/x", "https://a.dev.evil.com/x")).toBe("https://a.dev.evil.com/x");
    expect(toRequestPath("https://a.dev", "https://a.dev/x", "https://a.dev/y")).toBe("https://a.dev/y");
  });
});
