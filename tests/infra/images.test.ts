import Docker from "dockerode";
import { describe, expect, it } from "vitest";

const docker = new Docker();

/** Runs a command in a new container of the image, as the image's own user. */
export async function runIn(image: string, command: string[]): Promise<string> {
  const container = await docker.createContainer({
    Image: image,
    Entrypoint: command,
    Cmd: [],
    Tty: true, // plain output, without Docker's frame headers
    HostConfig: { ReadonlyRootfs: true, CapDrop: ["ALL"], NetworkMode: "none" },
  });
  try {
    await container.start();
    const chunks: Buffer[] = [];
    for await (const chunk of await container.logs({ stdout: true, stderr: true, follow: true })) {
      chunks.push(chunk as Buffer);
    }
    const output = Buffer.concat(chunks).toString().trim();
    const { StatusCode } = await container.wait() as { StatusCode: number };
    if (StatusCode !== 0) throw new Error(`${image} exit ${String(StatusCode)}: ${output}`);
    return output;
  } finally {
    await container.remove({ force: true });
  }
}

const IMAGES = ["forge-api", "forge-migrate", "forge-runner", "forge-preview-proxy", "forge-web"];

describe.each(IMAGES)("the image %s", (image) => {
  it("runs as a user that Kubernetes can tell is not root", async () => {
    const { Config } = await docker.getImage(image).inspect();
    // `runAsNonRoot` only accepts a number.
    expect(Config.User).toMatch(/^[1-9]\d*(?::\d+)?$/);
    expect(await runIn(image, ["id", "-u"])).toBe("1000");
  });

  it("holds no configuration of this machine", async () => {
    const { Config } = await docker.getImage(image).inspect();
    expect(Config.Env.join("\n")).not.toMatch(/SECRET|TOKEN|PASSWORD|PRIVATE_KEY|API_KEY/);
    // Skip only base image directories that the image user cannot traverse.
    const files = await runIn(image, [
      "find", "/", "-xdev", "(", "-path", "/root", "-o", "-path", "/var/cache/ldconfig",
      "-o", "-path", "/var/cache/apt/archives/partial", ")", "-prune", "-o",
      "(", "-name", ".env*", "-o", "-name", "*.pem.key", "-o", "-name", ".git", ")", "-print",
    ]);
    expect(files).toBe("");
  });
});

it.each(["forge-api", "forge-runner", "forge-preview-proxy"])(
  "%s has no package manager, no tests and no build tools",
  async (image) => {
    const found = (await runIn(image, [
      "find", "/usr/local", "/app/apps", "-mindepth", "2", "-maxdepth", "3",
    ])).split(/\s+/);
    expect(found.filter((path) => /\/(?:npm|npx|pnpm|yarn|corepack|test|typescript|vitest|vite|prisma)$/.test(path))).toEqual([]);
    expect(found).toContain("/usr/local/bin/node");
  },
);

it("forge-web has the built app, and neither Node nor sources", async () => {
  const files = await runIn("forge-web", ["sh", "-c", "if command -v node; then exit 1; fi; find /usr/share/nginx/html -type f"]);
  expect(files).toMatch(/index\.html/);
  expect(files).toMatch(/assets\/.+\.js/);
  expect(files).not.toMatch(/bin\/node|\.tsx?\b|\.map\b/);
});

it("reports a failed image inspection even without output", async () => {
  await expect(runIn("forge-api", ["sh", "-c", "exit 7"])).rejects.toThrow("exit 7");
});
