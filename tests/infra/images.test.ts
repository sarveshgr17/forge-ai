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
    return Buffer.concat(chunks).toString().trim();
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
    const find = "find / -xdev \\( -name '.env*' -o -name '*.pem.key' -o -name .git \\) -not -path '/proc/*' 2>/dev/null";
    expect(await runIn(image, ["sh", "-c", `${find}; true`])).toBe("");
  });
});

it.each(["forge-api", "forge-runner", "forge-preview-proxy"])(
  "%s has no package manager, no tests and no build tools",
  async (image) => {
    const look = "ls -d /usr/local/lib/node_modules/* /usr/local/bin/* /app/apps/*/test /app/apps/*/node_modules/* 2>/dev/null; true";
    const found = (await runIn(image, ["sh", "-c", look])).split(/\s+/);
    expect(found.filter((path) => /\/(?:npm|npx|pnpm|yarn|corepack|test|typescript|vitest|vite|prisma)$/.test(path))).toEqual([]);
    expect(found).toContain("/usr/local/bin/node");
  },
);

it("forge-web has the built app, and neither Node nor sources", async () => {
  const files = await runIn("forge-web", ["sh", "-c", "which node; find /usr/share/nginx/html -type f"]);
  expect(files).toMatch(/index\.html/);
  expect(files).toMatch(/assets\/.+\.js/);
  expect(files).not.toMatch(/bin\/node|\.tsx?\b|\.map\b/);
});
