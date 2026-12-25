import { describe, expect, it } from "vitest";
import { filePathSchema } from "../src/index.ts";

describe("filePathSchema", () => {
  it.each([
    "package.json",
    ".env.example",
    "src/[id]/page.tsx",
    "src/(group)/@slot/page.tsx",
    "src/..hidden/a...b.ts",
    "public/100% done.txt",
    "docs/日本語.md",
    "x".repeat(512),
  ])("accepts %j", (path) => {
    expect(filePathSchema.parse(path)).toBe(path);
  });

  it.each([
    ["empty", ""],
    ["parent", ".."],
    ["leading parent", "../etc/passwd"],
    ["nested parent", "src/../../etc/passwd"],
    ["trailing parent", "src/.."],
    ["current directory", "./src/App.tsx"],
    ["absolute", "/etc/passwd"],
    ["drive letter", "C:/Windows/system.ini"],
    ["double slash", "src//App.tsx"],
    ["trailing slash", "src/"],
    ["backslash", "src\\App.tsx"],
    ["backslash parent", "..\\secret"],
    ["null byte", "src/App.tsx\0.png"],
    ["newline", "src/App\n.tsx"],
    ["raw 0x0e", "src/\x0e/App.tsx"],
    ["DEL", "src/\x7f.ts"],
    ["C1 control", "src/\x85.ts"],
    ["encoded parent", "%2e%2e/secret"],
    ["encoded parent, upper case", "%2E%2E/secret"],
    ["half-encoded parent", ".%2e/secret"],
    ["encoded slash", "..%2fsecret"],
    ["encoded control", "src/%0e/App.tsx"],
    ["double-encoded parent", "%252e%252e/secret"],
    ["lone surrogate", "src/\ud800.ts"],
    ["too long", "x".repeat(513)],
  ])("rejects %s", (_label, path) => {
    expect(filePathSchema.safeParse(path).success).toBe(false);
  });
});
