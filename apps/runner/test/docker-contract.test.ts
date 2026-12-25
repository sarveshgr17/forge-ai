import { createDockerHarness } from "./docker.ts";
import { describeProviderContract } from "./provider-contract.ts";

describeProviderContract("DockerSandboxProvider", createDockerHarness);
