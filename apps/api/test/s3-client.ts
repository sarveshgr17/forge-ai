import { S3Client } from "@aws-sdk/client-s3";
import { testS3Env } from "./services.ts";

/** A client of the tests' own, so that they do not check the app's storage code with itself. */
export function testS3Client(): S3Client {
  return new S3Client({
    endpoint: testS3Env.S3_ENDPOINT,
    region: testS3Env.S3_REGION,
    forcePathStyle: true,
    credentials: {
      accessKeyId: testS3Env.S3_ACCESS_KEY_ID,
      secretAccessKey: testS3Env.S3_SECRET_ACCESS_KEY,
    },
  });
}
