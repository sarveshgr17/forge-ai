import { z } from "zod";
import { emailSchema } from "./auth.ts";

export const projectRoleSchema = z.enum(["OWNER", "EDITOR", "VIEWER"]);
export type ProjectRole = z.infer<typeof projectRoleSchema>;

export const createProjectSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .refine((name) => !/\p{Cc}/u.test(name), "Name must not contain control characters"),
});
export type CreateProjectInput = z.infer<typeof createProjectSchema>;

export const renameProjectSchema = createProjectSchema;
export type RenameProjectInput = z.infer<typeof renameProjectSchema>;

export const projectSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  role: projectRoleSchema, // the caller's role
  headSnapshotId: z.uuid(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Project = z.infer<typeof projectSchema>;

export const addMemberSchema = z.object({ email: emailSchema, role: projectRoleSchema });
export type AddMemberInput = z.infer<typeof addMemberSchema>;

export const changeMemberRoleSchema = z.object({ role: projectRoleSchema });
export type ChangeMemberRoleInput = z.infer<typeof changeMemberRoleSchema>;

export const projectMemberSchema = z.object({
  userId: z.uuid(),
  email: z.email(),
  name: z.string(),
  role: projectRoleSchema,
});
export type ProjectMember = z.infer<typeof projectMemberSchema>;
