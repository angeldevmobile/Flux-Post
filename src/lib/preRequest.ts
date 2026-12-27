import { useConsoleStore } from "@/stores/console";
import type { LogSource } from "@/stores/console";
import type { TestResult } from "@/stores/testResults";
import type { ScriptJob, ScriptResponse, ScriptResult } from "@/lib/scriptRuntime";

export interface PreRequestMutations {
  headers: Record<string, string>;
  envVars: Record<string, string>;
  /**
   * El script reventó. Se sigue enviando la peticion (en la UI quieres ver que
   * ha llegado) pero quien llame tiene que poder decirlo en voz alta: un aviso
   * en el panel de consola es demasiado facil de no ver, y la peticion sale sin
   * la cabecera o el token que el script iba a poner.
   */
  error?: string;
}

export interface PostResponseMutations {
  envVars: Record<string, string>;
  testResults: TestResult[];
  error?: string;
}

/** Un `while (true)` ya no congela la app: el Worker se mata al pasar de aqui. */
export const SCRIPT_TIMEOUT_MS = 10_000;

/** Un Worker por ejecucion, para que un script no deje nada al siguiente. */
function execute(job: ScriptJob): Promise<ScriptResult> {
  return new Promise((resolve) => {
    const worker = new Worker(new URL("./scriptWorker.ts", import.meta.url), { type: "module" });
    const finish = (result: ScriptResult) => {
      clearTimeout(timer);
      worker.terminate();
      resolve(result);
    };
    const fail = (error: string) => finish({
      headers: {}, envVars: {}, testResults: [], logs: [{ level: "error", message: error }], error,
    });
    const timer = setTimeout(
      () => fail(`Script stopped after ${SCRIPT_TIMEOUT_MS / 1000} seconds`),
      SCRIPT_TIMEOUT_MS,
    );
    worker.onmessage = (e: MessageEvent<ScriptResult>) => finish(e.data);
    worker.onerror = (e) => fail(e.message || "The script could not be started");
    worker.postMessage(job);
  });
}

async function run(job: ScriptJob, source: LogSource): Promise<ScriptResult> {
  const result = await execute(job);
  const { push } = useConsoleStore.getState();
  for (const { level, message } of result.logs) push(level, message, source);
  return result;
}

export async function runPreRequestScript(
  script: string,
  envVars: Record<string, string>,
): Promise<PreRequestMutations> {
  const { headers, envVars: written, error } = await run({ script, envVars }, "pre-request");
  return { headers, envVars: written, error };
}

export async function runPostResponseScript(
  script: string,
  response: ScriptResponse,
  envVars: Record<string, string>,
): Promise<PostResponseMutations> {
  const { envVars: written, testResults, error } =
    await run({ script, envVars, response }, "post-response");
  return { envVars: written, testResults, error };
}
