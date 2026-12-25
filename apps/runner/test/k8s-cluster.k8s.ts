import type { V1Pod, V1ResourceQuota } from "@kubernetes/client-node";
import { afterEach, describe, expect, it } from "vitest";
import { createProvider } from "../src/providers/index.ts";
import { createPod } from "../src/providers/k8s.ts";
import { createK8sHarness, kubectl } from "./k8s.ts";
import { OVERLAYS } from "./k8s-manifests.ts";
import { newSpec } from "./provider-contract.ts";

const { provider, image, sandboxNamespace, controlNamespace, manifests, apply } = createK8sHarness();
const newPod = () => createPod(newSpec(), { namespace: sandboxNamespace, image });
const deleteAll = () => kubectl(["delete", "pods", "-n", sandboxNamespace, "--all", "--now"]);
/** Goes through admission like a real one, but leaves nothing behind if it is let in. */
const admit = (pod: V1Pod) => kubectl(["create", "--dry-run=server", "-f", "-"], pod);

describe.each(OVERLAYS)("the %s manifests are accepted", (overlay) => {
  it("by kubectl", () => {
    expect(apply(manifests(overlay), "--dry-run=client")).toContain("deployment.apps/runner");
  });

  it("by the cluster, without a warning about pod security", () => {
    // Validated strictly, so a misspelt field is an error.
    const output = apply(manifests(overlay), "--dry-run=server", "--validate=strict", "--warnings-as-errors");
    expect(output).toContain("deployment.apps/runner");
  });
});

describe("the sandbox namespace", () => {
  it("lets in a sandbox", () => {
    expect(admit(newPod())).toContain("created (server dry run)");
  });

  it.each<[string, (pod: V1Pod) => void]>([
    ["privileged", (pod) => { container(pod).securityContext = { privileged: true }; }],
    ["runs as root", (pod) => { pod.spec = { ...spec(pod), securityContext: { runAsUser: 0 } }; }],
    ["on the node's network", (pod) => { spec(pod).hostNetwork = true; }],
    ["mounts the node's files", (pod) => { spec(pod).volumes?.push({ name: "host", hostPath: { path: "/" } }); }],
    ["keeps capabilities", (pod) => { container(pod).securityContext = { allowPrivilegeEscalation: false }; }],
  ])("rejects a pod that is or does this: %s", (_name, change) => {
    const pod = newPod();
    change(pod);
    expect(() => admit(pod)).toThrow(/violates PodSecurity "restricted/);
  });

  it("rejects a pod that is larger than a sandbox", () => {
    const pod = newPod();
    container(pod).resources = { limits: { cpu: "1", memory: "4Gi" } };
    expect(() => admit(pod)).toThrow(/maximum memory usage per Container is 1536Mi/);
  });

  describe("quota", () => {
    afterEach(deleteAll);

    it("ends the number of sandboxes, also for the runner", async () => {
      const quota = manifests().find(({ kind }) => kind === "ResourceQuota") as V1ResourceQuota | undefined;
      const max = Number(quota?.spec?.hard?.pods);
      expect(max).toBeGreaterThan(0);
      // No node has this label, so they count but never run.
      const items = Array.from({ length: max }, () => {
        const pod = newPod();
        spec(pod).nodeSelector = { "forge.dev/none": "true" };
        return pod;
      });
      apply(items);
      const extra = newSpec();
      await expect(provider.create(extra)).rejects.toThrow(/exceeded quota/);
      expect(await provider.list()).not.toContainEqual(extra);
      expect(await provider.list()).toHaveLength(max);
    });
  });
});

it("the configuration selects this provider, which finds the cluster by itself", async () => {
  const spec = newSpec();
  const configured = createProvider({ kind: "K8S", namespace: sandboxNamespace, image });
  await configured.create(spec);
  expect(await provider.list()).toContainEqual(spec);
  await configured.destroy(spec.sessionId);
  expect(await provider.list()).not.toContainEqual(spec);
});

it("the runner can do nothing but manage sandboxes", () => {
  const can = (verb: string, resource: string, namespace: string) => {
    const user = `system:serviceaccount:${controlNamespace}:runner`;
    try {
      return kubectl(["auth", "can-i", verb, resource, "-n", namespace, "--as", user]).trim() === "yes";
    } catch {
      return false; // "no" is an error to kubectl
    }
  };
  expect(can("create", "pods", sandboxNamespace)).toBe(true);
  expect(can("get", "secrets", sandboxNamespace)).toBe(false);
  expect(can("delete", "networkpolicies", sandboxNamespace)).toBe(false);
  expect(can("list", "pods", controlNamespace)).toBe(false);
  expect(can("get", "secrets", controlNamespace)).toBe(false);
  expect(can("list", "nodes", "kube-system")).toBe(false);
});

it("hands over no sandbox where network policies are missing or not enforced", async () => {
  kubectl(["delete", "networkpolicies", "-n", sandboxNamespace, "--all"]);
  const open = newSpec();
  try {
    await expect(provider.create(open)).rejects.toThrow(/not isolated/);
  } finally {
    await provider.destroy(open.sessionId);
    apply(manifests().filter(({ kind, metadata }) =>
      kind === "NetworkPolicy" && metadata.namespace === sandboxNamespace));
  }
  const isolated = newSpec();
  await provider.create(isolated);
  await provider.destroy(isolated.sessionId);
});

function spec(pod: V1Pod) {
  if (!pod.spec) throw new Error("No spec");
  return pod.spec;
}

function container(pod: V1Pod) {
  const [first] = spec(pod).containers;
  if (!first) throw new Error("No container");
  return first;
}
