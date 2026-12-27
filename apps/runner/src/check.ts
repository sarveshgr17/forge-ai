import { stripVTControlCharacters } from "node:util";
import { type CheckJob, type CheckResult, MAX_CHECK_OUTPUT } from "@forge/shared";
import type { Deps } from "./deploy.ts";
import { SandboxError } from "./providers/types.ts";

const failed = (output: string): CheckResult => ({
  status: "failed",
  output: stripVTControlCharacters(output).slice(-MAX_CHECK_OUTPUT).toWellFormed(),
});

/**
 * Builds an app that is not saved yet, in a sandbox that lives only for this. Nobody can open
 * it, because it gets no route.
 */
export function createChecker({ api, provider, log }: Omit<Deps, "routes">) {
  async function build(sessionId: string): Promise<CheckResult> {
    try {
      await provider.install(sessionId);
    } catch (error) {
      // Refused by npm, for example because there is no such package.
      if (error instanceof SandboxError && error.output !== undefined) return failed(error.output);
      throw error;
    }
    const output = await provider.build(sessionId);
    return output === undefined ? { status: "passed" } : failed(output);
  }

  return async ({ checkId, slug }: CheckJob): Promise<void> => {
    const changes = await api.checkFiles(checkId);
    if (!changes) return;
    try {
      await provider.destroy(checkId); // from a run that died
      await provider.create({ sessionId: checkId, slug });
      await provider.sync(checkId, changes);
      await api.reportCheck(checkId, await build(checkId));
    } catch (error) {
      await api.reportCheck(checkId, { status: "skipped" }).catch(() => undefined);
      throw error;
    } finally {
      await provider.destroy(checkId).catch((error: unknown) => {
        log.error({ err: error, checkId }, "Could not remove the sandbox of a check; reconciling will");
      });
    }
  };
}
