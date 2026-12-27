import type { TestResult } from "@/stores/testResults";

/**
 * Ejecuta un script de `pm`. Corre dentro de un Worker (ver scriptWorker.ts):
 * no importar aqui stores ni nada que toque Tauri.
 *
 * La superficie de `pm` tiene que coincidir con flux-cli/src/js_shim.js.
 */

export interface ScriptResponse {
  status: number;
  body: string;
  headers: Record<string, string>;
  durationMs: number;
}

export interface ScriptJob {
  script: string;
  envVars: Record<string, string>;
  /** Presente solo en los scripts de post-response. */
  response?: ScriptResponse;
}

export type ScriptLogLevel = "log" | "info" | "warn" | "error";

export interface ScriptResult {
  headers: Record<string, string>;
  envVars: Record<string, string>;
  testResults: TestResult[];
  logs: { level: ScriptLogLevel; message: string }[];
  error?: string;
}

const messageOf = (e: unknown) => String(e instanceof Error ? e.message : e);

function makeExpect(value: unknown) {
  const chain = {
    to: null as unknown,
  };

  function assert(pass: boolean, msg: string) {
    if (!pass) throw new Error(msg);
  }

  const assertions = {
    equal: (expected: unknown) => { assert(value === expected, `Expected ${JSON.stringify(value)} to equal ${JSON.stringify(expected)}`); return assertions; },
    eql: (expected: unknown) => { assert(JSON.stringify(value) === JSON.stringify(expected), `Expected deep equal`); return assertions; },
    include: (needle: unknown) => {
      if (typeof value === "string") assert(value.includes(String(needle)), `Expected "${value}" to include "${needle}"`);
      else if (Array.isArray(value)) assert(value.includes(needle), `Expected array to include ${needle}`);
      return assertions;
    },
    be: {
      a: (type: string) => { assert(typeof value === type, `Expected ${typeof value} to be ${type}`); return assertions; },
      an: (type: string) => { assert(typeof value === type, `Expected ${typeof value} to be ${type}`); return assertions; },
      ok: () => { assert(!!value, `Expected ${value} to be truthy`); return assertions; },
      null: () => { assert(value === null, `Expected ${value} to be null`); return assertions; },
      undefined: () => { assert(value === undefined, `Expected ${value} to be undefined`); return assertions; },
      above: (n: number) => { assert(Number(value) > n, `Expected ${value} > ${n}`); return assertions; },
      below: (n: number) => { assert(Number(value) < n, `Expected ${value} < ${n}`); return assertions; },
      least: (n: number) => { assert(Number(value) >= n, `Expected ${value} >= ${n}`); return assertions; },
      most: (n: number) => { assert(Number(value) <= n, `Expected ${value} <= ${n}`); return assertions; },
    },
    have: {
      status: (code: number) => { assert(value === code, `Expected status ${value} to equal ${code}`); return assertions; },
      property: (key: string) => { assert(key in (value as object), `Expected object to have property "${key}"`); return assertions; },
      lengthOf: (n: number) => { assert((value as unknown[]).length === n, `Expected length ${(value as unknown[]).length} to equal ${n}`); return assertions; },
    },
    not: {
      equal: (expected: unknown) => { assert(value !== expected, `Expected ${value} to not equal ${expected}`); return assertions; },
      include: (needle: unknown) => {
        if (typeof value === "string") assert(!value.includes(String(needle)), `Expected string to not include "${needle}"`);
        return assertions;
      },
      be: {
        null: () => { assert(value !== null, `Expected value to not be null`); return assertions; },
        undefined: () => { assert(value !== undefined, `Expected value to not be undefined`); return assertions; },
      },
    },
  };

  chain.to = assertions;
  return chain;
}

export function runScript({ script, envVars, response }: ScriptJob): ScriptResult {
  const out: ScriptResult = { headers: {}, envVars: {}, testResults: [], logs: [] };
  // Copia viva: un `set` tiene que verlo un `get` posterior del mismo script,
  // que es lo que hace el shim del CLI y lo que hace Postman.
  const live: Record<string, string> = { ...envVars };

  const store = {
    get: (key: string): string => live[key] ?? "",
    set: (key: string, value: unknown) => {
      out.envVars[key] = String(value);
      live[key] = String(value);
    },
  };
  const setHeader = (key: string, value: unknown) => { out.headers[key] = String(value); };

  const logger = (level: ScriptLogLevel) => (...args: unknown[]) => {
    out.logs.push({
      level,
      message: args
        .map(a => typeof a === "object" ? JSON.stringify(a, null, 2) : String(a))
        .join(" "),
    });
  };
  const scriptConsole = {
    log: logger("log"), info: logger("info"), warn: logger("warn"), error: logger("error"),
  };

  const pm: Record<string, unknown> = { environment: store, variables: store };

  if (response) {
    let json: unknown = null;
    try { json = JSON.parse(response.body); } catch { /* non-JSON */ }

    pm.test = (name: string, fn: () => void) => {
      try {
        fn();
        out.testResults.push({ name: String(name), pass: true });
      } catch (e) {
        out.testResults.push({ name: String(name), pass: false, error: messageOf(e) });
      }
    };
    pm.expect = makeExpect;
    pm.response = {
      status: response.status,
      text: () => response.body,
      json: () => json,
      to: makeExpect(response.status).to,
      headers: {
        get: (key: string) => response.headers[key.toLowerCase()] ?? null,
        toObject: () => response.headers,
      },
      responseTime: response.durationMs,
    };
  } else {
    pm.request = { headers: { upsert: setHeader, add: setHeader } };
  }

  try {
    // eslint-disable-next-line no-new-func
    new Function("pm", "console", script)(pm, scriptConsole);
  } catch (e) {
    out.logs.push({ level: "error", message: String(e) });
    out.error = messageOf(e);
  }
  return out;
}
