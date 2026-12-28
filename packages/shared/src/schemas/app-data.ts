import { z } from "zod";
import { currentPasswordSchema, emailSchema, newPasswordSchema, personNameSchema } from "./auth.ts";

/** The database and sign-in that generated apps can use (D108). */

/** The file of a project that says which collections it has. */
export const DATA_FILE = "forge.data.json";

/** Paths under this, on an app's own origin, reach the database. */
export const APP_API_PATH = "/__forge/api/";

/** Between the preview proxy and the API: an app user's session, which only the proxy keeps. */
export const APP_SESSION_HEADER = "x-forge-app-session";
export const APP_SESSION_TTL_S = 30 * 24 * 3600;

export const collectionNameSchema = z
  .string()
  .regex(/^[a-z][a-zA-Z0-9_-]{0,63}$/, "Start with a small letter, then use letters, digits, - or _");

export const COLLECTION_ACCESS = ["private", "shared", "team", "public", "inbox"] as const;
export const collectionAccessSchema = z.enum(COLLECTION_ACCESS);
export type CollectionAccess = z.infer<typeof collectionAccessSchema>;

export const collectionsSchema = z
  .record(collectionNameSchema, z.object({ access: collectionAccessSchema }))
  .refine((collections) => Object.keys(collections).length <= 50, "At most 50 collections");
export type Collections = z.infer<typeof collectionsSchema>;
export const dataFileSchema = z.object({ collections: collectionsSchema });

// What apps send.

export const appSignUpSchema = z.object({
  email: emailSchema,
  name: personNameSchema.optional(),
  password: newPasswordSchema,
});
export const appSignInSchema = z.object({ email: emailSchema, password: currentPasswordSchema });

export const recordDataSchema = z.record(z.string(), z.unknown());
export const saveRecordSchema = z.object({ data: recordDataSchema });

export const listRecordsSchema = z.object({
  /** The ID of the last one that the caller has. */
  before: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(200),
});
export type ListRecordsInput = z.infer<typeof listRecordsSchema>;

// What apps get.

export const appUserSchema = z.object({ id: z.uuid(), email: z.string(), name: z.string() });
export type AppUserInfo = z.infer<typeof appUserSchema>;

export const appRecordSchema = z.object({
  id: z.uuid(),
  data: recordDataSchema,
  ownerId: z.uuid().nullable(),
  ownerName: z.string().nullable(),
  isMine: z.boolean(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type AppRecordInfo = z.infer<typeof appRecordSchema>;

// For the owner of the project, in the Data tab.

export const appEnvironmentSchema = z.enum(["PREVIEW", "LIVE"]);
export type AppEnvironmentName = z.infer<typeof appEnvironmentSchema>;
export const dataQuerySchema = z.object({ environment: appEnvironmentSchema });
export const dataRecordsQuerySchema = dataQuerySchema.extend({
  collection: collectionNameSchema,
  before: z.uuid().optional(),
});

export const dataOverviewSchema = z.object({
  /** False if the app does not use the database. */
  isEnabled: z.boolean(),
  collections: z.array(
    z.object({
      name: z.string(),
      /** Null if the app no longer has it, and only its data is left. */
      access: collectionAccessSchema.nullable(),
      count: z.int().nonnegative(),
    }),
  ),
  users: z.int().nonnegative(),
  usedBytes: z.int().nonnegative(),
  limitBytes: z.int().positive(),
});
export type DataOverview = z.infer<typeof dataOverviewSchema>;

export const dataRecordSchema = z.object({
  id: z.uuid(),
  data: z.unknown(),
  ownerEmail: z.string().nullable(),
  createdAt: z.iso.datetime(),
});
export type DataRecord = z.infer<typeof dataRecordSchema>;

export const dataUserSchema = appUserSchema.extend({ createdAt: z.iso.datetime() });
export type DataUser = z.infer<typeof dataUserSchema>;
