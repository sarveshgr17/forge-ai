import { KubeConfig } from "@kubernetes/client-node";
import Docker from "dockerode";
import type { ProviderConfig } from "../config.ts";
import { createDockerProvider } from "./docker.ts";
import { createK8sProvider } from "./k8s.ts";
import type { SandboxProvider } from "./types.ts";

/** The provider that the configuration asks for. Does not connect to it yet. */
export function createProvider(config: ProviderConfig): SandboxProvider {
  if (config.kind === "K8S") {
    const kubeConfig = new KubeConfig();
    kubeConfig.loadFromDefault(); // in a pod, its service account
    return createK8sProvider({ kubeConfig, namespace: config.namespace, image: config.image });
  }
  const { hostname: host, port } = config.apiUrl;
  // The first version of the API with isolated bridges. The socket proxy needs a version in the URL.
  const docker = new Docker({ protocol: "http", host, port, version: "v1.48" });
  return createDockerProvider({ docker, namespace: "forge-sandbox" });
}
