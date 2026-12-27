// El entorno de tests es node, pero varios módulos de la app importan el store
// de settings, que lee `localStorage` al construirse. Sin este stub, cualquier
// test que roce el store falla con "localStorage is not defined".
const store = new Map<string, string>();

const localStorageStub: Storage = {
  get length() { return store.size; },
  clear: () => store.clear(),
  getItem: (k) => store.get(k) ?? null,
  key: (i) => [...store.keys()][i] ?? null,
  removeItem: (k) => { store.delete(k); },
  setItem: (k, v) => { store.set(k, String(v)); },
};

globalThis.localStorage = localStorageStub;

// Node no tiene el Worker del navegador. Este ejecuta el mismo runtime y pasa
// los datos por structuredClone, como haria el de verdad; el aislamiento no se
// puede probar aqui, solo en un navegador.
class WorkerStub {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: { message: string }) => void) | null = null;
  postMessage(job: unknown) {
    void import("@/lib/scriptRuntime").then(({ runScript }) => {
      this.onmessage?.({ data: structuredClone(runScript(structuredClone(job) as never)) });
    });
  }
  terminate() {}
}
globalThis.Worker = WorkerStub as unknown as typeof Worker;
