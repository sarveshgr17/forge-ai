import { expect, it } from "vitest";
import { createPod, POD_DEADLINE_S } from "../src/providers/k8s.ts";
import { newSpec } from "./provider-contract.ts";

const spec = newSpec();
const pod = createPod(spec, { namespace: "forge-sandbox", image: "registry.test/sandbox:1" });
const [container, ...others] = pod.spec?.containers ?? [];

it("is named and labelled by its session", () => {
  expect(pod.metadata).toMatchObject({
    name: `sandbox-${spec.sessionId}`,
    namespace: "forge-sandbox",
    labels: { "forge.dev/session": spec.sessionId, "forge.dev/slug": spec.slug },
  });
});

it("runs in gVisor, without a service account token or a list of services", () => {
  expect(pod.spec).toMatchObject({
    runtimeClassName: "gvisor",
    serviceAccountName: "sandbox",
    automountServiceAccountToken: false,
    enableServiceLinks: false,
  });
});

it("shares nothing with the node", () => {
  for (const key of ["hostNetwork", "hostPID", "hostIPC", "hostUsers"] as const) {
    expect(pod.spec?.[key], key).toBeUndefined();
  }
  expect(container?.ports?.every((port) => port.hostPort === undefined) ?? true).toBe(true);
});

it("meets the restricted Pod Security Standard, with a read-only root", () => {
  expect(pod.spec?.securityContext).toMatchObject({
    runAsNonRoot: true,
    runAsUser: 1000,
    runAsGroup: 1000,
    seccompProfile: { type: "RuntimeDefault" },
  });
  expect(others).toEqual([]);
  expect(pod.spec?.initContainers).toBeUndefined();
  expect(container?.securityContext).toEqual({
    allowPrivilegeEscalation: false,
    readOnlyRootFilesystem: true,
    capabilities: { drop: ["ALL"] },
  });
});

it("can write to size-limited memory only", () => {
  expect(container?.volumeMounts?.map(({ mountPath }) => mountPath).sort()).toEqual(["/tmp", "/workspace"]);
  for (const { name, ...source } of pod.spec?.volumes ?? []) {
    const sizeLimit = expect.stringMatching(/^\d+Mi$/) as string;
    expect(source, name).toEqual({ emptyDir: { medium: "Memory", sizeLimit } });
  }
});

it("has requests and limits for CPU, memory and disk", () => {
  const { requests, limits } = container?.resources ?? {};
  for (const values of [requests, limits]) {
    expect(Object.keys(values ?? {}).sort()).toEqual(["cpu", "ephemeral-storage", "memory"]);
  }
});

it("ends by itself, but not before the longest session, and is not restarted", () => {
  expect(pod.spec?.activeDeadlineSeconds).toBe(POD_DEADLINE_S);
  expect(POD_DEADLINE_S).toBeGreaterThan(240 * 60); // SANDBOX_MAX_LIFETIME_MINUTES
  expect(pod.spec?.restartPolicy).toBe("Never");
});

it("is given no environment, and so no credentials", () => {
  expect(container?.env).toBeUndefined();
  expect(container?.envFrom).toBeUndefined();
});
