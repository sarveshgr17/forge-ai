import { execFile, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { KubeConfig, type V1Pod } from "@kubernetes/client-node";
import { afterAll, beforeAll, expect, inject } from "vitest";
import { createK8sProvider, createPod } from "../src/providers/k8s.ts";
import { type Manifest, type Overlay, render } from "./k8s-manifests.ts";
import { type Harness, newSpec } from "./provider-contract.ts";

const TEST_LABEL = "forge.dev/test";
const TIMEOUT_MS = 100_000;

/** Runs kubectl as the cluster's administrator. Throws what it prints when it fails. */
export function kubectl(args: string[], input?: string | object): string {
  const text = typeof input === "object" ? JSON.stringify(input) : input;
  return execFileSync("kubectl", args, {
    encoding: "utf8",
    timeout: TIMEOUT_MS,
    stdio: "pipe", // the error has what kubectl prints
    ...(text !== undefined && { input: text }),
  });
}

function run(args: string[]): Promise<{ exitCode: number; output: string }> {
  return new Promise((resolve, reject) => {
    execFile("kubectl", args, { timeout: TIMEOUT_MS, maxBuffer: 2 ** 26 }, (error, stdout, stderr) => {
      if (error && typeof error.code !== "number") reject(new Error(stderr, { cause: error }));
      else resolve({ exitCode: Number(error?.code ?? 0), output: stdout + stderr });
    });
  });
}

export function deleteTestNamespaces(): void {
  kubectl(["delete", "namespace", "-l", TEST_LABEL, "--wait", "--timeout=90s"]);
}

/**
 * The manifests of infra/k8s with a sandbox namespace and a control namespace of the test's own.
 * The runner's part is played with the runner's own rights, and the preview proxy's by a pod
 * with its labels.
 */
export function createK8sHarness() {
  const id = randomUUID().slice(0, 8);
  const sandboxNamespace = `forge-test-sandbox-${id}`;
  const controlNamespace = `forge-test-${id}`;

  /** The real manifests, moved to the namespaces of this test. */
  const manifests = (overlay: Overlay = "staging"): Manifest[] =>
    render(overlay).map((manifest) => {
      const moved = JSON.stringify(manifest)
        .replaceAll('"forge-sandbox"', `"${sandboxNamespace}"`)
        .replaceAll('"forge"', `"${controlNamespace}"`);
      return JSON.parse(moved) as Manifest;
    });
  const apply = (items: object[], ...options: string[]) =>
    kubectl(["apply", "-f", "-", ...options], { apiVersion: "v1", kind: "List", items });

  const admin = new KubeConfig();
  admin.loadFromDefault();
  const cluster = admin.getCurrentCluster();
  if (!cluster) throw new Error("kubectl has no current cluster");
  const runner = new KubeConfig();
  const signIn = (token: string) => {
    runner.loadFromClusterAndUser(cluster, { name: "runner", token });
  };
  signIn("");
  const image = inject("sandboxImage");
  const provider = createK8sProvider({ kubeConfig: runner, namespace: sandboxNamespace, image });

  /** A pod that is no sandbox, and to which no egress rule applies. */
  const outsider = (name: string, labels: Record<string, string>): V1Pod => {
    const { spec } = createPod(newSpec(), { namespace: controlNamespace, image });
    if (!spec) throw new Error("No spec");
    delete spec.runtimeClassName;
    delete spec.subdomain;
    delete spec.hostname;
    return {
      apiVersion: "v1",
      kind: "Pod",
      metadata: { name, namespace: controlNamespace, labels },
      spec: { ...spec, serviceAccountName: "runner" },
    };
  };

  const execIn = (namespace: string, pod: string, command: string[]) =>
    run(["exec", "-n", namespace, pod, "--", ...command]);
  const execAs = (pod: "preview-proxy" | "stranger", command: string[]) =>
    execIn(controlNamespace, pod, command);

  beforeAll(() => {
    const own = manifests().filter(
      ({ kind, metadata }) =>
        kind === "Namespace" || kind === "ServiceAccount" || metadata.namespace === sandboxNamespace,
    );
    for (const { kind, metadata } of own) {
      if (kind === "Namespace") metadata.labels = { ...metadata.labels, [TEST_LABEL]: "true" };
    }
    apply(own);
    apply([
      outsider("preview-proxy", { "app.kubernetes.io/name": "preview-proxy" }),
      outsider("stranger", { "app.kubernetes.io/name": "stranger" }),
    ]);
    kubectl(["wait", "-n", controlNamespace, "--for=condition=Ready", "pod", "--all", "--timeout=90s"]);
    signIn(kubectl(["create", "token", "runner", "-n", controlNamespace, "--duration=1h"]).trim());
  });

  afterAll(() => {
    try {
      // The tests remove their sandboxes themselves, and nothing else may be left of them.
      const left = kubectl(["get", "pods,services,secrets,persistentvolumeclaims", "-n", sandboxNamespace, "-o", "name"]);
      expect(left.trim().split("\n")).toEqual(["service/sandboxes"]);
    } finally {
      const names = [sandboxNamespace, controlNamespace];
      kubectl(["delete", "namespace", ...names, "--ignore-not-found", "--wait", "--timeout=90s"]);
    }
  });

  const harness: Harness = {
    provider,
    exec: (sessionId, command) => execIn(sandboxNamespace, `sandbox-${sessionId}`, command),
    async get(_sessionId, url) {
      const script = `fetch(process.argv[1]).then(async (r) =>
        console.log(JSON.stringify({ status: r.status, body: await r.text() })))`;
      const { output } = await execAs("preview-proxy", ["node", "-e", script, "--", url]);
      return JSON.parse(output) as { status: number; body: string };
    },
    async leftovers(sessionId) {
      const kinds = "pods,services,configmaps,secrets,persistentvolumeclaims,networkpolicies";
      const { output } = await run(["get", kinds, "-n", sandboxNamespace, "-o", "name"]);
      return output.split("\n").filter((name) => name.includes(sessionId));
    },
  };
  return { ...harness, image, sandboxNamespace, controlNamespace, manifests, apply, execAs };
}
