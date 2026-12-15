import { z } from "zod";
import { RoleSchema } from "./enums.js";

export const ProjectIdParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
});
export type ProjectIdParams = z.infer<typeof ProjectIdParamsSchema>;

export const MemberParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
  userId: z.coerce.number().int().positive(),
});
export type MemberParams = z.infer<typeof MemberParamsSchema>;

export const FilePathQuerySchema = z.object({
  path: z.string(),
});
export type FilePathQuery = z.infer<typeof FilePathQuerySchema>;

export const InternalRoleQuerySchema = z.object({
  userId: z.coerce.number().int().positive(),
});
export type InternalRoleQuery = z.infer<typeof InternalRoleQuerySchema>;

export const CreateProjectBodySchema = z.object({
  name: z.string().trim().min(1).max(80),
});
export type CreateProjectBody = z.infer<typeof CreateProjectBodySchema>;

export const UpdateProjectBodySchema = z.object({
  name: z.string().trim().min(1).max(80),
});
export type UpdateProjectBody = z.infer<typeof UpdateProjectBodySchema>;

export const ProjectSchema = z.object({
  id: z.number().int().positive(),
  name: z.string().min(1).max(80),
  ownerId: z.number().int().positive(),
  role: RoleSchema,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Project = z.infer<typeof ProjectSchema>;

export const ProjectListResponseSchema = z.array(ProjectSchema);
export type ProjectListResponse = z.infer<typeof ProjectListResponseSchema>;

export const MemberAssignableRoleSchema = z.enum(["EDITOR", "VIEWER"]);
export type MemberAssignableRole = z.infer<typeof MemberAssignableRoleSchema>;

export const InviteMemberBodySchema = z.object({
  email: z.string().trim().email(),
  role: MemberAssignableRoleSchema,
});
export type InviteMemberBody = z.infer<typeof InviteMemberBodySchema>;

export const UpdateMemberRoleBodySchema = z.object({
  role: MemberAssignableRoleSchema,
});
export type UpdateMemberRoleBody = z.infer<typeof UpdateMemberRoleBodySchema>;

export const ProjectMemberSchema = z.object({
  userId: z.number().int().positive(),
  name: z.string().min(1).max(60),
  email: z.string().email(),
  role: RoleSchema,
});
export type ProjectMember = z.infer<typeof ProjectMemberSchema>;

export const ProjectMembersResponseSchema = z.array(ProjectMemberSchema);
export type ProjectMembersResponse = z.infer<typeof ProjectMembersResponseSchema>;

const BaseTreeNodeSchema = z.object({
  name: z.string(),
  path: z.string(),
  type: z.enum(["file", "dir"]),
});

export type TreeNode = z.infer<typeof BaseTreeNodeSchema> & {
  children?: TreeNode[];
};

export const TreeNodeSchema: z.ZodType<TreeNode> = BaseTreeNodeSchema.extend({
  children: z.lazy(() => TreeNodeSchema.array()).optional(),
});

export const FileTreeResponseSchema = z.array(TreeNodeSchema);
export type FileTreeResponse = z.infer<typeof FileTreeResponseSchema>;

export const FileContentResponseSchema = z.object({
  path: z.string(),
  content: z.string(),
});
export type FileContentResponse = z.infer<typeof FileContentResponseSchema>;

export const WriteFileBodySchema = z.object({
  path: z.string(),
  content: z.string(),
});
export type WriteFileBody = z.infer<typeof WriteFileBodySchema>;

export const WriteFileResponseSchema = z.object({
  path: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  updatedAt: z.string().datetime(),
});
export type WriteFileResponse = z.infer<typeof WriteFileResponseSchema>;

export const InternalProjectRoleResponseSchema = z.object({
  role: RoleSchema.nullable(),
});
export type InternalProjectRoleResponse = z.infer<typeof InternalProjectRoleResponseSchema>;

export const InternalProjectTreeResponseSchema = z.object({
  paths: z.array(z.string()),
});
export type InternalProjectTreeResponse = z.infer<typeof InternalProjectTreeResponseSchema>;

export const InternalWriteFileBodySchema = z.object({
  path: z.string(),
  content: z.string(),
  userId: z.number().int().positive(),
});
export type InternalWriteFileBody = z.infer<typeof InternalWriteFileBodySchema>;
