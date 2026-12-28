import type { PublishJob, PublishResult } from "@forge/shared";
import { tryBuild } from "./check.ts";
import type { Deps } from "./deploy.ts";
import { printable, SandboxError } from "./providers/types.ts";

/**
 * Builds an app and hands what comes out to the API, which serves it from then on. The sandbox
 * lives only for this, so a published app costs nothing while nobody opens it.
 */
export function createPublisher({ api, provider, log }: Omit<Deps, "routes">) {
  async function build(publicationId: string): Promise<PublishResult> {
    const output = await tryBuild(provider, publicationId);
    if (output !== undefined) return { status: "failed", output };
    try {
      await api.addPublishedFiles(publicationId, await provider.readSite(publicationId));
    } catch (error) {
      if (error instanceof SandboxError && error.output !== undefined) {
        return { status: "failed", output: printable(error.output) };
      }
      throw error;
    }
    return { status: "built" };
  }

  return async ({ publicationId, slug }: PublishJob): Promise<void> => {
    const changes = await api.publicationFiles(publicationId);
    if (!changes) return;
    try {
      await provider.destroy(publicationId); // from a run that died
      await provider.create({ sessionId: publicationId, slug });
      await provider.sync(publicationId, changes);
      await api.reportPublication(publicationId, await build(publicationId));
    } catch (error) {
      await api.reportPublication(publicationId, { status: "skipped" }).catch(() => undefined);
      throw error;
    } finally {
      await provider.destroy(publicationId).catch((error: unknown) => {
        log.error({ err: error, publicationId }, "Could not remove the sandbox of a build; reconciling will");
      });
    }
  };
}
