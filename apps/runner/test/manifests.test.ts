import type {
  V1ConfigMap, V1Deployment, V1LimitRange, V1Namespace, V1NetworkPolicy, V1ResourceQuota, V1Role,
  V1RoleBinding, V1RuntimeClass, V1Service, V1ServiceAccount,
} from "@kubernetes/client-node";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";
import { createPod } from "../src/providers/k8s.ts";
import { type Manifest, OVERLAYS, render } from "./k8s-manifests.ts";
import { newSpec } from "./provider-contract.ts";

const SANDBOX = "forge-sandbox";
const CONTROL = "forge";
const PRIVATE = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16", "100.64.0.0/10"];

interface Kinds {
  ConfigMap: V1ConfigMap;
  Deployment: V1Deployment;
  LimitRange: V1LimitRange;
  Namespace: V1Namespace;
  NetworkPolicy: V1NetworkPolicy;
  ResourceQuota: V1ResourceQuota;
  Role: V1Role;
  RoleBinding: V1RoleBinding;
  RuntimeClass: V1RuntimeClass;
  Service: V1Service;
  ServiceAccount: V1ServiceAccount;
}

describe.each(OVERLAYS)("infra/k8s/overlays/%s", (overlay) => {
  const manifests = render(overlay);
  const all = <K extends keyof Kinds>(kind: K, namespace?: string) =>
    manifests.filter(
      (manifest) => manifest.kind === kind && manifest.metadata.namespace === namespace,
    ) as (Kinds[K] & Manifest)[];
  const one = <K extends keyof Kinds>(kind: K, namespace?: string): Kinds[K] & Manifest => {
    const [found, ...rest] = all(kind, namespace);
    if (!found || rest.length > 0) throw new Error(`Expected one ${kind} in ${String(namespace)}`);
    return found;
  };
  const deployment = (name: string) => {
    const found = all("Deployment", CONTROL).find(({ metadata }) => metadata.name === name);
    if (!found) throw new Error(`No Deployment ${name}`);
    return found;
  };

  it("enforces the restricted Pod Security Standard in both namespaces", () => {
    const namespaces = all("Namespace");
    expect(namespaces.map(({ metadata }) => metadata.name).sort()).toEqual([CONTROL, SANDBOX]);
    for (const { metadata } of namespaces) {
      expect(metadata.labels).toMatchObject({
        "pod-security.kubernetes.io/enforce": "restricted",
        "pod-security.kubernetes.io/audit": "restricted",
        "pod-security.kubernetes.io/warn": "restricted",
      });
    }
  });

  it("maps the gvisor runtime class to runsc", () => {
    expect(one("RuntimeClass")).toMatchObject({ metadata: { name: "gvisor" }, handler: "runsc" });
  });

  it("limits what all sandboxes together, and each of them, may use", () => {
    const { hard } = one("ResourceQuota", SANDBOX).spec ?? {};
    for (const name of ["pods", "requests.cpu", "requests.memory", "limits.cpu", "limits.memory"]) {
      expect(Number.parseInt(hard?.[name] ?? "0", 10), name).toBeGreaterThan(0);
    }
    expect(hard).toMatchObject({
      persistentvolumeclaims: "0", "services.nodeports": "0", "services.loadbalancers": "0",
    });
    // A sandbox is exactly as large as one is allowed to be.
    const [limit] = one("LimitRange", SANDBOX).spec?.limits ?? [];
    const pod = createPod(newSpec(), { namespace: SANDBOX, image: "x" });
    expect(limit?.max).toEqual(pod.spec?.containers[0]?.resources?.limits);
  });

  describe("the network policies of the sandbox namespace", () => {
    const policies = all("NetworkPolicy", SANDBOX);
    const egress = policies.flatMap(({ spec }) => spec?.egress ?? []);
    const ingress = policies.flatMap(({ spec }) => spec?.ingress ?? []);

    it("deny everything, for every pod, unless a rule allows it", () => {
      expect(policies.some(({ spec }) =>
        Object.keys(spec?.podSelector ?? {}).length === 0 &&
        spec?.policyTypes?.includes("Ingress") && spec.policyTypes.includes("Egress"),
      )).toBe(true);
    });

    it("let out HTTPS to public IPv4 addresses, DNS to the cluster's resolver, and nothing else", () => {
      expect(egress).toHaveLength(2);
      const web = egress.find(({ to }) => to?.some((peer) => peer.ipBlock));
      expect(web?.ports).toEqual([{ protocol: "TCP", port: 443 }]);
      expect(web?.to).toHaveLength(1);
      // No rule for IPv6, so all of it is denied, however an address is written.
      expect(web?.to?.[0]?.ipBlock?.cidr).toBe("0.0.0.0/0");
      expect(web?.to?.[0]?.ipBlock?.except).toEqual(expect.arrayContaining(PRIVATE));

      const dns = egress.find((rule) => rule !== web);
      expect(dns?.ports).toEqual([{ protocol: "UDP", port: 53 }, { protocol: "TCP", port: 53 }]);
      expect(dns?.to).toEqual([{
        namespaceSelector: { matchLabels: { "kubernetes.io/metadata.name": "kube-system" } },
        podSelector: { matchLabels: { "k8s-app": "kube-dns" } },
      }]);
    });

    it("let in only the preview proxy, and only to the dev server", () => {
      expect(ingress).toEqual([{
        from: [{
          namespaceSelector: { matchLabels: { "kubernetes.io/metadata.name": CONTROL } },
          podSelector: { matchLabels: { "app.kubernetes.io/name": "preview-proxy" } },
        }],
        ports: [{ protocol: "TCP", port: 5173 }],
      }]);
      const labels = deployment("preview-proxy").spec?.template.metadata?.labels;
      expect(labels).toMatchObject({ "app.kubernetes.io/name": "preview-proxy" });
    });
  });

  it("opens the internal API to the runner and the preview proxy only", () => {
    const rules = all("NetworkPolicy", CONTROL)
      .filter(({ spec }) => spec?.podSelector?.matchLabels?.["app.kubernetes.io/name"] === "api")
      .flatMap(({ spec }) => spec?.ingress ?? []);
    const internal = rules.filter(({ ports }) => !ports || ports.some(({ port }) => port === 3001));
    expect(internal).toEqual([{
      from: ["runner", "preview-proxy"].map((name) => ({
        podSelector: { matchLabels: { "app.kubernetes.io/name": name } },
      })),
      ports: [{ protocol: "TCP", port: 3001 }],
    }]);
    for (const { spec } of all("Service", CONTROL)) expect(spec?.type ?? "ClusterIP").toBe("ClusterIP");
  });

  it("lets only Nginx reach the public API, which believes it about the user's address", () => {
    const rules = all("NetworkPolicy", CONTROL)
      .filter(({ spec }) => spec?.podSelector?.matchLabels?.["app.kubernetes.io/name"] === "api")
      .flatMap(({ spec }) => spec?.ingress ?? []);
    expect(rules.filter(({ ports }) => !ports || ports.some(({ port }) => port === 3000))).toEqual([{
      from: [{ podSelector: { matchLabels: { "app.kubernetes.io/name": "web" } } }],
      ports: [{ protocol: "TCP", port: 3000 }],
    }]);
  });

  it("lets the runner manage pods in the sandbox namespace, and nothing else anywhere", () => {
    expect(manifests.filter(({ kind }) => /^ClusterRole/.test(kind))).toEqual([]);
    expect(all("Role", CONTROL)).toEqual([]);
    expect(one("Role", SANDBOX).rules).toEqual([
      { apiGroups: [""], resources: ["pods"], verbs: ["create", "get", "list", "delete"] },
      { apiGroups: [""], resources: ["pods/exec"], verbs: ["create", "get"] },
    ]);
    const { subjects, roleRef } = one("RoleBinding", SANDBOX);
    expect(subjects).toEqual([{ kind: "ServiceAccount", name: "runner", namespace: CONTROL }]);
    expect(roleRef).toMatchObject({ kind: "Role", name: one("Role", SANDBOX).metadata.name });
  });

  it("gives an API token to the runner alone", () => {
    for (const { metadata, spec } of all("Deployment", CONTROL)) {
      const isRunner = metadata.name === "runner";
      expect(spec?.template.spec?.automountServiceAccountToken, metadata.name).toBe(isRunner);
    }
    const [sandbox] = all("ServiceAccount", SANDBOX);
    expect(sandbox).toMatchObject({ metadata: { name: "sandbox" }, automountServiceAccountToken: false });
  });

  it("hardens and limits every service", () => {
    const deployments = all("Deployment", CONTROL);
    expect(deployments.map(({ metadata }) => metadata.name).sort()).toEqual([
      "api", "preview-proxy", "runner", "web",
    ]);
    for (const { metadata, spec } of deployments) {
      const pod = spec?.template.spec;
      expect(pod?.securityContext, metadata.name).toMatchObject({
        runAsNonRoot: true, runAsUser: 1000, seccompProfile: { type: "RuntimeDefault" },
      });
      for (const container of [...(pod?.containers ?? []), ...(pod?.initContainers ?? [])]) {
        expect(container.securityContext, metadata.name).toEqual({
          allowPrivilegeEscalation: false,
          readOnlyRootFilesystem: true,
          capabilities: { drop: ["ALL"] },
        });
        expect(container.resources?.limits?.memory, metadata.name).toBeDefined();
        expect(container.image, metadata.name).not.toMatch(/:latest$|^[^:]+$/);
      }
    }
  });

  it("contains no secrets, and gives the runner only its own", () => {
    expect(manifests.filter(({ kind }) => kind === "Secret")).toEqual([]);
    const [runner] = deployment("runner").spec?.template.spec?.containers ?? [];
    expect(runner?.env?.filter(({ valueFrom }) => valueFrom) ?? []).toEqual([]);
    expect(runner?.envFrom?.flatMap(({ secretRef }) => secretRef?.name ?? [])).toEqual(["runner-secrets"]);
  });

  it("configures the runner and the API for Kubernetes", () => {
    const dataOf = (name: string) => {
      const [container] = deployment(name).spec?.template.spec?.containers ?? [];
      const references = container?.envFrom?.flatMap(({ configMapRef }) => configMapRef?.name ?? []);
      return all("ConfigMap", CONTROL).find(({ metadata }) => references?.includes(metadata.name))?.data;
    };
    const secrets = { INTERNAL_API_TOKEN: "t".repeat(32), REDIS_URL: "redis://redis" };
    const { provider } = loadConfig({ ...dataOf("runner"), ...secrets });
    expect(provider).toMatchObject({ kind: "K8S", namespace: SANDBOX });
    expect(dataOf("api")).toMatchObject({ SANDBOX_PROVIDER: "K8S" });
  });

  it("gives sandboxes their host names", () => {
    const service = one("Service", SANDBOX);
    const pod = createPod(newSpec(), { namespace: SANDBOX, image: "x" });
    expect(service.metadata.name).toBe(pod.spec?.subdomain);
    expect(service.spec?.clusterIP).toBe("None");
    expect(pod.metadata?.labels).toMatchObject(service.spec?.selector ?? { none: "" });
  });
});
