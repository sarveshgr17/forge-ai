import type { DeployJob, ReportStatusInput, SandboxStatus } from "@forge/shared";
import type { Logger } from "pino";
import type { InternalApi } from "./api.ts";
import { printable, SandboxError, type SandboxProvider } from "./providers/types.ts";
import type { Routes } from "./routes.ts";
import { catchUp } from "./sync.ts";

export interface Deps {
  api: InternalApi;
  provider: SandboxProvider;
  routes: Routes;
  log: Logger;
}

/** The API did not accept a status, because the session is over or was ready before. */
class NotAccepted extends Error {
  readonly status: SandboxStatus;

  constructor(status: SandboxStatus) {
    super(`The session is ${status}`);
    this.status = status;
  }
}

/** First the route, so that nobody is sent to a sandbox that is half gone. */
export async function removeSandbox(
  { provider, routes }: Pick<Deps, "provider" | "routes">,
  { sessionId, slug }: { sessionId: string; slug: string },
): Promise<void> {
  await routes.delete(slug, sessionId);
  await provider.destroy(sessionId);
}

/**
 * Brings a sandbox up, or leaves nothing behind. Runs again from the start if the runner dies
 * in the middle.
 */
export function createDeployer({ api, provider, routes, log }: Deps) {
  /** Restarts the app in the sandbox it has (D100). Returns false if that takes a new sandbox. */
  async function restart(
    { sessionId, slug }: DeployJob,
    report: (input: ReportStatusInput) => Promise<void>,
  ): Promise<boolean> {
    try {
      if ((await routes.get(slug))?.sessionId !== sessionId) return false;
      await report({ status: "SYNCING" });
      const snapshotId = await catchUp({ api, provider }, sessionId);
      await provider.stop(sessionId);
      await provider.start(sessionId);
      await provider.waitUntilReady(sessionId);
      if (snapshotId !== undefined) await api.synced(sessionId, snapshotId);
    } catch (error) {
      if (error instanceof NotAccepted) throw error;
      log.warn({ err: error, sessionId }, "Could not reuse a sandbox; making a new one");
      return false;
    }
    await report({ status: "READY" });
    return true;
  }

  return async (job: DeployJob): Promise<void> => {
    const { sessionId, slug, endsBy } = job;
    const report = async (input: ReportStatusInput) => {
      const { accepted, status } = await api.report(sessionId, input);
      if (!accepted) throw new NotAccepted(status);
    };
    try {
      if (job.reuse && (await restart(job, report))) return;
      await report({ status: "PROVISIONING" });
      await provider.destroy(sessionId); // from a run that died
      const { ref, target } = await provider.create({ sessionId, slug });
      await report({ status: "SYNCING", providerRef: ref });
      const { changes } = await api.files(sessionId);
      await provider.sync(sessionId, changes);
      await report({ status: "INSTALLING" });
      await provider.install(sessionId);
      await provider.start(sessionId);
      await provider.waitUntilReady(sessionId);
      await routes.set(slug, { sessionId, target }, new Date(endsBy));
      await report({ status: "READY" });
    } catch (error) {
      if (error instanceof NotAccepted && error.status === "READY") return; // done before

      await removeSandbox({ provider, routes }, { sessionId, slug }).catch((cause: unknown) => {
        log.error({ err: cause, sessionId }, "Could not clean up a deploy; reconciling will");
      });
      if (error instanceof NotAccepted) {
        log.info({ sessionId, status: error.status }, "A deploy was cancelled");
        return;
      }
      const { code: errorCode, output } =
        error instanceof SandboxError ? error : { code: "PROVISION_FAILED" as const, output: undefined };
      // Last, so that a client that sees the failure can deploy again at once.
      await api.report(sessionId, { status: "FAILED", errorCode, ...(output !== undefined && { output: printable(output) }) });
      throw error;
    }
  };
}
