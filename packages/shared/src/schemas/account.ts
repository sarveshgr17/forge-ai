import { z } from "zod";
import { currentPasswordSchema, emailSchema, newPasswordSchema, personNameSchema } from "./auth.ts";

/** What a link that we sent by email ends with. */
export const emailTokenSchema = z.object({ token: z.string().min(1).max(100) });

export const forgotPasswordSchema = z.object({ email: emailSchema });

export const resetPasswordSchema = emailTokenSchema.extend({ password: newPasswordSchema });
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;

export const updateAccountSchema = z.object({ name: personNameSchema });
export type UpdateAccountInput = z.infer<typeof updateAccountSchema>;

/** Whoever finds a browser signed in must not be able to take the account, so these ask again. */
export const changeEmailSchema = z.object({ email: emailSchema, password: currentPasswordSchema });
export type ChangeEmailInput = z.infer<typeof changeEmailSchema>;

export const changePasswordSchema = z.object({
  currentPassword: currentPasswordSchema,
  newPassword: newPasswordSchema,
});
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

export const deleteAccountSchema = z.object({ password: currentPasswordSchema });

/** How a user has arranged the app. */
export const preferencesSchema = z.object({
  theme: z.enum(["light", "dark", "system"]),
  /** Project IDs, the newest first. */
  pinned: z.array(z.uuid()).max(200),
  viewed: z.array(z.uuid()).max(50),
  isSidebarCollapsed: z.boolean(),
  isProjectList: z.boolean(),
  chatWidth: z.number().int().min(200).max(2000),
});
export type Preferences = z.infer<typeof preferencesSchema>;

/** Those that were never changed are not there. */
export const savedPreferencesSchema = preferencesSchema.partial();
export type SavedPreferences = z.infer<typeof savedPreferencesSchema>;
