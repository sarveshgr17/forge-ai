const base = new URL(
  process.env.DATABASE_URL ?? "postgresql://forge:forge-local-password@127.0.0.1:55432/forge",
);

const test = new URL(base);
test.pathname = `${base.pathname}_test`;

/** Tests use their own database next to the development one. */
export const adminDatabaseUrl = base.href;
export const testDatabaseUrl = test.href;
export const testDatabaseName = test.pathname.slice(1);
export const testRedisUrl = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";

/** Next to the development bucket, for the same reason. The rest matches docker-compose.yml. */
export const testS3Env = {
  S3_ENDPOINT: process.env.S3_ENDPOINT ?? "http://127.0.0.1:9000",
  S3_REGION: process.env.S3_REGION ?? "us-east-1",
  S3_BUCKET: `${process.env.S3_BUCKET ?? "forge"}-test`,
  S3_ACCESS_KEY_ID: process.env.S3_ACCESS_KEY_ID ?? "forge-local",
  S3_SECRET_ACCESS_KEY: process.env.S3_SECRET_ACCESS_KEY ?? "forge-local-secret",
};
