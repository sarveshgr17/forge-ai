import { z } from "zod";

export const emailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email());

export const signupSchema = z.object({
  email: emailSchema,
  name: z
    .string()
    .trim()
    .min(1)
    .max(50)
    // Postgres cannot store NUL, and the rest have no place in a name.
    .refine((name) => !/\p{Cc}/u.test(name), "Name must not contain control characters"),
  password: z.string().min(10).max(72),
});
export type SignupInput = z.infer<typeof signupSchema>;

/** Has no password minimum: a short password is a failed login, not a malformed request. */
export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(72),
});
export type LoginInput = z.infer<typeof loginSchema>;

export const userSchema = z.object({
  id: z.uuid(),
  email: z.email(),
  name: z.string(),
  createdAt: z.iso.datetime(),
});
export type User = z.infer<typeof userSchema>;

/** The refresh token is never in a body; it travels only as an HttpOnly cookie. */
export const authResponseSchema = z.object({ user: userSchema, accessToken: z.string() });
export type AuthResponse = z.infer<typeof authResponseSchema>;
