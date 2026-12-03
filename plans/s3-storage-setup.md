# S3 storage setup (chunk 9B)

Runbook for the private bucket that holds tenant files. Today that's customer profile photos; optional application scans come later.

## 1. What the API needs

| Env | Example | Notes |
|---|---|---|
| `S3_BUCKET` | `drivingschoolhq-prod-files` | required |
| `S3_REGION` | `ap-south-1` | required. Mumbai is the closest AWS region to Sri Lanka |
| `S3_ENDPOINT` | — | leave **unset** on AWS (only for local S3-compatible servers) |
| `S3_FORCE_PATH_STYLE` | `false` | `true` only for local servers |
| `STORAGE_UPLOAD_URL_TTL_SECONDS` | `600` | presigned upload lifetime |
| `STORAGE_DOWNLOAD_URL_TTL_SECONDS` | `300` | signed view/download lifetime |

- **Credentials:** the API uses the **AWS default credential chain**. In production that's an IAM role (ECS task role, EC2 instance profile or App Runner instance role). Don't put access keys in env files on servers.
- **Boot check:** the API refuses to boot without `S3_BUCKET` and `S3_REGION`.

## 2. Bucket

1. **Create** the bucket in the API's region: `drivingschoolhq-<env>-files`.
2. **Block Public Access:** turn on all four settings. No bucket policy may grant public read.
3. **Object Ownership:** set it to *Bucket owner enforced* (ACLs disabled).
4. **Default encryption:** SSE-S3 (AES-256). Use SSE-KMS only if a customer-managed key is required, which adds KMS request costs.
5. **Versioning:** optional.
   - Browsers can only write staging keys (`uploads/…`). Permanent objects (`tenants/…`) are written once by the API with a server-side copy, and no presigned form can reach them.
   - So versioning only protects against accidental deletes made outside the API.
6. **CORS:** browsers upload directly with presigned POST. List exact dashboard origins only:

```json
[
  {
    "AllowedOrigins": ["https://app.drivingschoolhq.lk", "https://admin.drivingschoolhq.lk"],
    "AllowedMethods": ["POST", "GET"],
    "AllowedHeaders": ["*"],
    "MaxAgeSeconds": 3000
  }
]
```

7. **Lifecycle rules** (cost):
   - transition objects to **Glacier Instant Retrieval** after **90 days**. They still open in milliseconds and cost about a fifth as much to store.
   - **expire everything under `uploads/` after 1 day.** These are staging uploads: attached ones are copied away at once, and abandoned ones are removed by the API's daily cleanup. This rule is the backstop.
   - **abort incomplete multipart uploads** after 1 day.
   - **Don't add expiration rules.** Deleting files is the application's decision, because a file that's still referenced must never disappear.

## 3. IAM policy for the API role (least privilege)

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:PutObject", "s3:GetObject", "s3:DeleteObject"],
      "Resource": [
        "arn:aws:s3:::drivingschoolhq-prod-files/uploads/*",
        "arn:aws:s3:::drivingschoolhq-prod-files/tenants/*"
      ]
    },
    {
      "Effect": "Allow",
      "Action": "s3:ListBucket",
      "Resource": "arn:aws:s3:::drivingschoolhq-prod-files",
      "Condition": {
        "StringLike": { "s3:prefix": ["uploads/*", "tenants/*"] }
      }
    }
  ]
}
```

- **`PutObject` and `GetObject`:**
  - presigned POST and GET URLs act with the signer's permissions;
  - the server-side copy reads `uploads/` and writes `tenants/`.
- **`DeleteObject`:** removes staging objects and failed copies.
- **`ListBucket` (scoped):** without it, S3 answers a missing key with **403 instead of 404**, and the API would report "storage unavailable" instead of `FILE_NOT_UPLOADED`. The API never actually lists the bucket.

## 4. Network

- **API in a private subnet behind a NAT gateway:** add an **S3 gateway VPC endpoint**. It's free and avoids NAT data-processing charges.
- **API outside AWS:** it only signs URLs and makes small HEAD and range requests. File bytes go directly between browsers and S3.

## 5. Object layout and lifecycle in the app

- **Keys:**
  - browsers upload to `uploads/{tenantId}/{fileId}`, the staging key, which is never trusted. A presigned form can be reused until it expires.
  - on attach, the API copies it server-side to `tenants/{tenantId}/files/{fileId}/{copyId}`. It then checks **that copy** (size, type, file signature) and records it.
  - the permanent object is never overwritten, so the bytes that were checked are the bytes that are kept.
- **Records:** every object has a `stored_files` row. Rows referenced by customers (and later by applicant snapshots) can't be deleted, because the database enforces it.
- **Abandoned uploads:** uploads never attached are deleted by a daily job (03:30 Asia/Colombo) after 24 h, with the `uploads/` lifecycle rule as the backstop.
- **Limits:** 30 upload requests per minute per client, and at most 20 unfinished uploads per user.
- **Replaced or removed photos are kept.** Retention or purging needs a business and legal decision. Sri Lanka's Personal Data Protection Act No. 9 of 2022 expects personal data not to be kept longer than needed.

## 6. Local development and tests

- `docker compose up -d s3` starts **SeaweedFS 4.56** (an S3-compatible server, version pinned) on `http://localhost:8333`. Its credentials are in `docker/seaweedfs/s3.json` (local only), and authentication is enabled, so signatures and POST conditions are enforced as on AWS.
- `npm run storage:init` creates the local bucket from `.env`. It refuses to run without `S3_ENDPOINT`, so it never touches AWS.
- `npm run test:e2e` needs the `s3` service running. The S3 adapter test creates the `drivingschoolhq-test` bucket. Other e2e suites replace storage with an in-memory fake.
- **Why not MinIO or LocalStack:** MinIO's public Docker images and LocalStack's free S3 image are no longer available.
