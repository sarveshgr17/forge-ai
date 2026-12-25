import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { parseAllDocuments } from "yaml";

export const OVERLAYS = ["staging", "prod"] as const;
export type Overlay = (typeof OVERLAYS)[number];

export interface Manifest {
  apiVersion: string;
  kind: string;
  metadata: { name: string; namespace?: string; labels?: Record<string, string> };
}

/** Renders an overlay of infra/k8s. This needs kubectl, but no cluster. */
export function render(overlay: Overlay): Manifest[] {
  const path = join(import.meta.dirname, "../../../infra/k8s/overlays", overlay);
  const output = execFileSync("kubectl", ["kustomize", path], { encoding: "utf8" });
  return parseAllDocuments(output).map((document) => document.toJS() as Manifest);
}
