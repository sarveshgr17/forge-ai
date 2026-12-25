const env = process.env;

/** Connection settings, with the same defaults as docker-compose.yml. */
export const services = {
  databaseUrl: env.DATABASE_URL ?? "postgresql://forge:forge-local-password@127.0.0.1:55432/forge",
  redisUrl: env.REDIS_URL ?? "redis://127.0.0.1:6379",
  s3: {
    endpoint: env.S3_ENDPOINT ?? "http://127.0.0.1:9000",
    region: env.S3_REGION ?? "us-east-1",
    bucket: env.S3_BUCKET ?? "forge",
    accessKeyId: env.S3_ACCESS_KEY_ID ?? "forge-local",
    secretAccessKey: env.S3_SECRET_ACCESS_KEY ?? "forge-local-secret",
  },
};
