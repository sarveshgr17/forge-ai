import { randomUUID } from "node:crypto";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { Redis } from "ioredis";
import pg from "pg";
import { expect, it } from "vitest";
import { services } from "./config.ts";

it("Postgres is version 17", async () => {
  const client = new pg.Client({ connectionString: services.databaseUrl });
  await client.connect();
  try {
    const { rows } = await client.query<{ major: number }>(
      "SELECT current_setting('server_version_num')::int / 10000 AS major",
    );
    expect(rows).toEqual([{ major: 17 }]);
  } finally {
    await client.end();
  }
});

it("Redis is version 7, answers, and never evicts", async () => {
  const redis = new Redis(services.redisUrl, { maxRetriesPerRequest: 1 });
  try {
    expect(await redis.ping()).toBe("PONG");
    expect(await redis.info("server")).toMatch(/^redis_version:7\./m);
    expect(await redis.info("memory")).toMatch(/^maxmemory_policy:noeviction/m);
  } finally {
    redis.disconnect();
  }
});

it("an S3 object round-trips through the created bucket", async () => {
  const { bucket, endpoint, region, accessKeyId, secretAccessKey } = services.s3;
  const s3 = new S3Client({
    endpoint,
    region,
    forcePathStyle: true,
    credentials: { accessKeyId, secretAccessKey },
  });
  const object = { Bucket: bucket, Key: `infra-test/${randomUUID()}` };
  try {
    await s3.send(new PutObjectCommand({ ...object, Body: "héllo" }));
    const { Body } = await s3.send(new GetObjectCommand(object));
    expect(await Body?.transformToString()).toBe("héllo");
  } finally {
    await s3.send(new DeleteObjectCommand(object));
    s3.destroy();
  }
});
