import { PassThrough } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { ApiException, CoreV1Api, Exec, type KubeConfig, type V1Pod, type V1Status } from "@kubernetes/client-node";
import { createCommands, createTail, PORT, type RunOptions } from "./commands.ts";
import type { SandboxProvider, SandboxSpec } from "./types.ts";

const SESSION_LABEL = "forge.dev/session";
const SLUG_LABEL = "forge.dev/slug";
const LABELS = { "app.kubernetes.io/name": "sandbox" };
const SELECTOR = "app.kubernetes.io/name=sandbox";

const CONTAINER = "sandbox";
/** The headless Service of infra/k8s, which gives every sandbox a host name of its own. */
const SERVICE = "sandboxes";

/**
 * A last resort, if neither the reaper nor the reconciler works. Longer than the longest
 * session (SANDBOX_MAX_LIFETIME_MINUTES of the API), which starts before its pod does.
 */
export const POD_DEADLINE_S = 250 * 60;

/** Includes pulling the image, on a node that has not had a sandbox before. */
const RUNNING_TIMEOUT_MS = 90_000;
const ISOLATED_TIMEOUT_MS = 20_000;
const GONE_TIMEOUT_MS = 45_000;
const POLL_MS = 250;

/** Waits for ever, collects the processes that lost their parent, and ends when it is told to. */
const IDLE = "trap 'exit 0' TERM; while :; do sleep 3600 & wait; done";

/**
 * Succeeds once the Kubernetes API cannot be reached. It has a private address, and every pod
 * without a network policy can connect to it.
 */
const WAIT_UNTIL_ISOLATED = `
const { connect } = require("node:net");
const { KUBERNETES_SERVICE_HOST: host, KUBERNETES_SERVICE_PORT: port } = process.env;
if (!host || !port) process.exit(1);
const isOpen = () => new Promise((resolve) => {
  const socket = connect({ host, port: Number(port), timeout: 3000 });
  const done = (open) => { socket.destroy(); resolve(open); };
  socket.once("connect", () => done(true)).once("timeout", () => done(false)).once("error", () => done(false));
});
(async () => {
  const until = Date.now() + ${String(ISOLATED_TIMEOUT_MS - 8000)};
  while (await isOpen()) {
    if (Date.now() > until) process.exit(1);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  process.exit(0);
})();`;

/** How much goes into one message to the cluster. */
const STDIN_CHUNK = 64 * 1024;

const nameOf = (sessionId: string) => `sandbox-${sessionId}`;
const isNotFound = (error: unknown) => error instanceof ApiException && error.code === 404;

/** The pod of a sandbox. infra/k8s has what the whole namespace has in common. */
export function createPod(
  { sessionId, slug }: SandboxSpec,
  { namespace, image }: { namespace: string; image: string },
): V1Pod {
  const name = nameOf(sessionId);
  return {
    apiVersion: "v1",
    kind: "Pod",
    metadata: {
      name,
      namespace,
      labels: { ...LABELS, [SESSION_LABEL]: sessionId, [SLUG_LABEL]: slug },
    },
    spec: {
      runtimeClassName: "gvisor",
      hostname: name,
      subdomain: SERVICE,
      serviceAccountName: "sandbox",
      automountServiceAccountToken: false,
      enableServiceLinks: false,
      restartPolicy: "Never",
      activeDeadlineSeconds: POD_DEADLINE_S,
      terminationGracePeriodSeconds: 1,
      securityContext: {
        runAsNonRoot: true,
        runAsUser: 1000,
        runAsGroup: 1000,
        fsGroup: 1000,
        seccompProfile: { type: "RuntimeDefault" },
      },
      containers: [
        {
          name: CONTAINER,
          image,
          command: ["sh", "-c", IDLE],
          securityContext: {
            allowPrivilegeEscalation: false,
            readOnlyRootFilesystem: true,
            capabilities: { drop: ["ALL"] },
          },
          resources: {
            requests: { cpu: "250m", memory: "512Mi", "ephemeral-storage": "64Mi" },
            // The files below count towards the memory, and logs towards the storage.
            limits: { cpu: "1", memory: "1536Mi", "ephemeral-storage": "64Mi" },
          },
          volumeMounts: [
            { name: "workspace", mountPath: "/workspace" },
            { name: "tmp", mountPath: "/tmp" },
          ],
        },
      ],
      volumes: [
        { name: "workspace", emptyDir: { medium: "Memory", sizeLimit: "640Mi" } },
        { name: "tmp", emptyDir: { medium: "Memory", sizeLimit: "256Mi" } },
      ],
    },
  };
}

/**
 * Sandboxes as pods that run in gVisor, for staging and production. Each is one pod and nothing
 * else. The namespace around them, with its quota, its network policies and the runner's
 * rights, comes from infra/k8s.
 */
export function createK8sProvider({
  kubeConfig,
  namespace,
  image,
}: {
  kubeConfig: KubeConfig;
  /** Holds nothing but sandboxes. */
  namespace: string;
  /** Built from infra/sandbox. */
  image: string;
}): SandboxProvider {
  const core = kubeConfig.makeApiClient(CoreV1Api);
  const exec = new Exec(kubeConfig);
  // The cluster's DNS adds the rest of the name.
  const hostOf = (sessionId: string) => `${nameOf(sessionId)}.${SERVICE}.${namespace}.svc`;

  async function run(sessionId: string, command: string[], { timeoutMs, stdin, env, stdout }: RunOptions) {
    const variables = Object.entries(env ?? {}).map(([name, value]) => `${name}=${value}`);
    const output = createTail();
    // Never ended, because older protocols can only do that by closing the connection.
    const input = stdin && new PassThrough();
    const { promise: finished, resolve, reject } = Promise.withResolvers<V1Status>();
    const timer = setTimeout(() => { reject(new Error("Timed out")); }, timeoutMs);
    const connecting = exec.exec(
      namespace,
      nameOf(sessionId),
      CONTAINER,
      variables.length > 0 ? ["env", ...variables, ...command] : command,
      stdout ?? output.open(),
      output.open(),
      input ?? null,
      false,
      resolve,
    );
    connecting.then(
      (socket) => {
        socket.addEventListener("close", () => { reject(new Error("The connection was closed")); });
        for (let at = 0; stdin && at < stdin.length; at += STDIN_CHUNK) {
          input?.write(stdin.subarray(at, at + STDIN_CHUNK));
        }
      },
      // Not an Error, but an event that has one.
      (event: unknown) => { reject(new Error("Could not connect", { cause: (event as { error?: unknown }).error })); },
    );
    try {
      const { status, reason, message, details } = await finished;
      if (status === "Success") return { exitCode: 0, output: output.read() };
      const exitCode = details?.causes?.find((cause) => cause.reason === "ExitCode")?.message;
      if (reason !== "NonZeroExitCode" || exitCode === undefined) throw new Error(message);
      return { exitCode: Number(exitCode), output: output.read() };
    } catch (cause) {
      // The command may still run. The caller gives up on the whole sandbox.
      throw new Error(`Command did not finish: ${output.read()}`, { cause });
    } finally {
      clearTimeout(timer);
      connecting.then((socket) => { socket.terminate(); }, () => undefined);
    }
  }

  async function runDetached(sessionId: string, command: string[], env: Record<string, string>) {
    const script = 'setsid "$@" < /dev/null > /dev/null 2>&1 &';
    const { exitCode, output } = await run(sessionId, ["sh", "-c", script, "sh", ...command], {
      timeoutMs: 10_000,
      env,
    });
    if (exitCode !== 0) throw new Error(`Could not start a command: ${output}`);
  }

  /** Undefined when there is none. */
  async function find(sessionId: string): Promise<V1Pod | undefined> {
    try {
      return await core.readNamespacedPod({ name: nameOf(sessionId), namespace });
    } catch (error) {
      if (isNotFound(error)) return undefined;
      throw error;
    }
  }

  async function waitUntilRunning(sessionId: string): Promise<void> {
    const until = Date.now() + RUNNING_TIMEOUT_MS;
    for (;;) {
      const { phase, reason, containerStatuses, conditions } = (await find(sessionId))?.status ?? {};
      if (phase === "Running" && containerStatuses?.every(({ ready }) => ready)) return;
      const isOver = phase === "Failed" || phase === "Succeeded";
      if (isOver || Date.now() > until) {
        const why = [
          phase,
          reason,
          containerStatuses?.[0]?.state?.waiting?.reason,
          conditions?.find(({ type }) => type === "PodScheduled")?.message,
        ];
        throw new Error(`The pod did not start: ${why.filter(Boolean).join(", ")}`);
      }
      await sleep(POLL_MS);
    }
  }

  /** Policies apply a moment after the pod starts, and in some clusters never. */
  async function waitUntilIsolated(sessionId: string): Promise<void> {
    const command = ["node", "-e", WAIT_UNTIL_ISOLATED];
    const { exitCode } = await run(sessionId, command, { timeoutMs: ISOLATED_TIMEOUT_MS });
    if (exitCode !== 0) throw new Error("The sandbox is not isolated. Does the cluster enforce network policies?");
  }

  return {
    ...createCommands({ run, runDetached }, { hostOf }),

    async create(spec) {
      const { sessionId } = spec;
      await core.createNamespacedPod({ namespace, body: createPod(spec, { namespace, image }) });
      await waitUntilRunning(sessionId);
      await waitUntilIsolated(sessionId);
      // The name, not the address, which the cluster gives to another pod later.
      return { ref: nameOf(sessionId), target: `http://${hostOf(sessionId)}:${String(PORT)}` };
    },

    async destroy(sessionId) {
      try {
        await core.deleteNamespacedPod({ name: nameOf(sessionId), namespace });
      } catch (error) {
        if (isNotFound(error)) return;
        throw error;
      }
      const until = Date.now() + GONE_TIMEOUT_MS;
      while (await find(sessionId)) {
        if (Date.now() > until) throw new Error("The pod does not end");
        await sleep(POLL_MS);
      }
    },

    async list() {
      const { items } = await core.listNamespacedPod({ namespace, labelSelector: SELECTOR });
      return items.flatMap(({ metadata }) => {
        const { [SESSION_LABEL]: sessionId, [SLUG_LABEL]: slug } = metadata?.labels ?? {};
        return sessionId !== undefined && slug !== undefined ? [{ sessionId, slug }] : [];
      });
    },
  };
}
