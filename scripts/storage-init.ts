/**
 * Creates the local development bucket in the S3-compatible server from
 * docker-compose (SeaweedFS). Refuses to run against AWS: real buckets are
 * provisioned by infrastructure (see plans/s3-storage-setup.md).
 *
 *   npm run storage:init
 */
import 'dotenv/config';
import {
  BucketAlreadyOwnedByYou,
  CreateBucketCommand,
  HeadBucketCommand,
  S3Client,
} from '@aws-sdk/client-s3';

const bucket = process.env.S3_BUCKET;
const endpoint = process.env.S3_ENDPOINT;
if (!bucket || !endpoint) {
  throw new Error(
    'S3_BUCKET and S3_ENDPOINT must be set; this script is for local S3 only',
  );
}

const client = new S3Client({
  region: process.env.S3_REGION ?? 'us-east-1',
  endpoint,
  forcePathStyle: process.env.S3_FORCE_PATH_STYLE === 'true',
});

try {
  await client.send(new HeadBucketCommand({ Bucket: bucket }));
  console.log(`Bucket ${bucket} already exists`);
} catch {
  try {
    await client.send(new CreateBucketCommand({ Bucket: bucket }));
    console.log(`Created bucket ${bucket}`);
  } catch (error) {
    if (!(error instanceof BucketAlreadyOwnedByYou)) throw error;
  }
}
