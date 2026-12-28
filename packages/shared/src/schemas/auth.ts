import { z } from "zod";

export const emailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email());

export const personNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(50)
  // Postgres cannot store NUL, and the rest have no place in a name.
  .refine((name) => !/\p{Cc}/u.test(name), "Name must not contain control characters");

export const newPasswordSchema = z.string().min(10).max(72);

export const signupSchema = z.object({
  email: emailSchema,
  name: personNameSchema,
  password: newPasswordSchema,
});
export type SignupInput = z.infer<typeof signupSchema>;

export const currentPasswordSchema = z.string().min(1).max(72);

/** Has no password minimum: a short password is a failed login, not a malformed request. */
export const loginSchema = z.object({
  email: emailSchema,
  password: currentPasswordSchema,
});
export type LoginInput = z.infer<typeof loginSchema>;

export const userSchema = z.object({
  id: z.uuid(),
  email: z.email(),
  name: z.string(),
  /** Until it is, the user cannot use the AI, or publish. */
  isEmailVerified: z.boolean(),
  createdAt: z.iso.datetime(),
});
export type User = z.infer<typeof userSchema>;

/** The refresh token is never in a body; it travels only as an HttpOnly cookie. */
export const authResponseSchema = z.object({ user: userSchema, accessToken: z.string() });
export type AuthResponse = z.infer<typeof authResponseSchema>;
