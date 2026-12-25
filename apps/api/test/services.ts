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
