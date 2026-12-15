import { describe, expect, test } from "vitest";
import {
  CreateProjectBodySchema,
  FileTreeResponseSchema,
  InviteMemberBodySchema,
  ProjectSchema,
  UpdateMemberRoleBodySchema,
} from "../src/index.js";

describe("workspace schemas", () => {
  test("CreateProjectBodySchema validates trimmed 1..80 char names", () => {
    expect(CreateProjectBodySchema.parse({ name: "  My App  " })).toEqual({ name: "My App" });
    expect(() => CreateProjectBodySchema.parse({ name: "   " })).toThrow();
    expect(() => CreateProjectBodySchema.parse({ name: "a".repeat(81) })).toThrow();
  });

  test("InviteMemberBodySchema and UpdateMemberRoleBodySchema disallow OWNER", () => {
    expect(InviteMemberBodySchema.parse({ email: "a@b.com", role: "EDITOR" })).toEqual({
      email: "a@b.com",
      role: "EDITOR",
    });
    expect(() => InviteMemberBodySchema.parse({ email: "a@b.com", role: "OWNER" })).toThrow();
    expect(() => UpdateMemberRoleBodySchema.parse({ role: "OWNER" })).toThrow();
  });

  test("ProjectSchema and FileTreeResponseSchema validate expected shapes", () => {
    const project = ProjectSchema.parse({
      id: 1,
      name: "App",
      ownerId: 2,
      role: "OWNER",
      createdAt: "2026-12-15T00:00:00.000Z",
      updatedAt: "2026-12-15T00:00:00.000Z",
    });
    expect(project.role).toBe("OWNER");

    const tree = FileTreeResponseSchema.parse([
      {
        name: "src",
        path: "src",
        type: "dir",
        children: [{ name: "App.tsx", path: "src/App.tsx", type: "file" }],
      },
      { name: "package.json", path: "package.json", type: "file" },
    ]);
    expect(tree).toHaveLength(2);
  });
});
