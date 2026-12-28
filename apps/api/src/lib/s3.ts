import { createHash } from "node:crypto";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  ListObjectsV2Command,
  NoSuchKey,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { DomainError } from "@forge/shared";

export interface S3Config {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export interface StoredBlob {
  sha256: string;
  sizeBytes: number;
  /** False when this content was already stored. */
  created: boolean;
}

/** Content-addressed storage: a blob lives at `blobs/<sha256>` and never changes. */
export interface BlobStore {
  /** Stores text as UTF-8. */
  put: (content: string | Uint8Array) => Promise<StoredBlob>;
  /** Rejects if the stored bytes do not match the hash. */
  get: (sha256: string) => Promise<Buffer>;
  /** A URL that can read this one blob, and nothing else, until it expires. */
  presignGet: (sha256: string, expiresInSeconds: number) => Promise<string>;
  /** Everything that was first stored before a time, in batches. */
  listBefore: (time: Date) => AsyncIterable<string[]>;
  /** Only for modules/files/cleanup.ts, which makes sure that nothing needs it. */
  delete: (sha256: string) => Promise<void>;
  /** Rejects unless the bucket is reachable. */
  check: () => Promise<void>;
  close: () => void;
}

const MAX_PUT_ATTEMPTS = 3;

const hashOf = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

const statusOf = (error: unknown) =>
  error instanceof S3ServiceException ? error.$metadata.httpStatusCode : undefined;

const unavailable = (cause: unknown) =>
  new DomainError("SERVICE_UNAVAILABLE", "File storage is unavailable. Try again.", { cause });

/** `beforePut` runs before a blob is stored, also if it turns out to be there already. */
export function createBlobStore(
  config: S3Config,
  beforePut: (sha256: string) => Promise<void> = () => Promise.resolve(),
): BlobStore {
  const { bucket, endpoint, region, accessKeyId, secretAccessKey } = config;
  const client = new S3Client({
    endpoint,
    region,
    credentials: { accessKeyId, secretAccessKey },
    forcePathStyle: true, // RustFS has no per-bucket hostnames; R2 and S3 accept both
    requestHandler: {
      connectionTimeout: 2000,
      requestTimeout: 10_000,
      throwOnRequestTimeout: true,
    },
  });
  const objectOf = (sha256: string) => ({ Bucket: bucket, Key: `blobs/${sha256}` });

  /** Returns false when the blob already exists. */
  async function putIfAbsent(sha256: string, body: Uint8Array): Promise<boolean> {
    const command = new PutObjectCommand({
      ...objectOf(sha256),
      Body: body,
      ContentType: "application/octet-stream", // so a presigned URL never renders as a page
      IfNoneMatch: "*",
    });
    for (let attempt = 1; ; attempt++) {
      try {
        await client.send(command);
        return true;
      } catch (error) {
        const status = statusOf(error);
        if (status === 412) return false;
        // S3 answers 409 when conditional writes to one key collide, and says to retry.
        if (status !== 409 || attempt === MAX_PUT_ATTEMPTS) throw unavailable(error);
      }
    }
  }

  return {
    async put(content) {
      const body = Buffer.from(content);
      const sha256 = hashOf(body);
      await beforePut(sha256);
      return { sha256, sizeBytes: body.length, created: await putIfAbsent(sha256, body) };
    },

    async get(sha256) {
      let bytes: Uint8Array | undefined;
      try {
        const { Body } = await client.send(new GetObjectCommand(objectOf(sha256)));
        bytes = await Body?.transformToByteArray();
      } catch (error) {
        // A missing blob is lost data, not an outage: retrying will not help.
        if (error instanceof NoSuchKey) throw error;
        throw unavailable(error);
      }
      if (!bytes || hashOf(bytes) !== sha256) {
        throw new Error(`Blob ${sha256} does not match its hash`);
      }
      return Buffer.from(bytes);
    },

    presignGet: (sha256, expiresIn) =>
      getSignedUrl(client, new GetObjectCommand(objectOf(sha256)), { expiresIn }),

    async *listBefore(time) {
      let token: string | undefined;
      do {
        const page = await client.send(
          new ListObjectsV2Command({ Bucket: bucket, Prefix: "blobs/", ContinuationToken: token }),
        );
        yield (page.Contents ?? []).flatMap(({ Key = "", LastModified }) => {
          const sha256 = Key.slice("blobs/".length);
          return /^[0-9a-f]{64}$/.test(sha256) && LastModified && LastModified < time ? [sha256] : [];
        });
        token = page.NextContinuationToken;
      } while (token !== undefined);
    },

    async delete(sha256) {
      await client.send(new DeleteObjectCommand(objectOf(sha256)));
    },

    async check() {
      await client.send(new HeadBucketCommand({ Bucket: bucket }));
    },

    close() {
      client.destroy();
    },
  };
}
