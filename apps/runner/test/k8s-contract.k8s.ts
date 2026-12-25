import { createK8sHarness } from "./k8s.ts";
import { describeProviderContract } from "./provider-contract.ts";

describeProviderContract("K8sSandboxProvider", createK8sHarness);
