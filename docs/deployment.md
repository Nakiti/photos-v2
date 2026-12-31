# Deployment & Operations — Focal Backend

How to build, run, containerize, and ship the Express/Prisma backend. Covers
the scripts added for production start/build (MISSING-1), the Docker setup
(MISSING-2), and the CI pipeline (MISSING-3).

> The backend runs its TypeScript **directly via `tsx`** — there is no
> compile-to-`dist` step. `npm run build` is a build-time *gate*
> (`prisma generate` + type-check), not a bundler. The production process is
> `tsx index.ts` (`npm start`).

---

## 1. Runtime requirements

| Component | Version |
|-----------|---------|
| Node.js   | **22 LTS** (pinned in `backend/.nvmrc`; `engines.node >=20`). Prisma 6 and the lint toolchain require Node ≥ 18; Node 16 is **not** supported for build/lint. |
| MySQL     | 8.x |
| Redis     | 7.x (used for rate limiting, refresh tokens, the Socket.IO adapter, and BullMQ) |

Local dev that only runs the backend test suite can still use older Node
(Vitest 0.34.6 runs on 16–22), but build/lint/CI use Node 22.

```bash
cd backend
nvm use            # picks up .nvmrc → Node 22
```

---

## 2. Environment variables

Copy `backend/.env.example` and fill it in. The app **fails loudly on boot**
if `NODE_ENV` or `JWT_SECRET` are missing (see `config/config.ts`).

| Variable | Required | Notes |
|----------|----------|-------|
| `NODE_ENV` | ✅ | `production` / `development` / `test`. App throws if unset. |
| `JWT_SECRET` | ✅ | Strong random secret. App throws if unset. **Do not** reuse the dev value. |
| `DATABASE_URL` | ✅ | `mysql://user:pass@host:3306/db`. Each server process opens up to `2 × CPUs + 1` connections; add `?connection_limit=N` to change that. Keep the total below the database's `max_connections` |
| `REDIS_URL` | prod-preferred | Single connection string, e.g. `rediss://default:pass@host:6380`. Use the `rediss://` scheme for TLS. Takes precedence over the discrete vars below — the normal way to wire a managed Redis (ElastiCache/Upstash/Redis Cloud). |
| `REDIS_HOST` / `REDIS_PORT` / `REDIS_USERNAME` / `REDIS_PASSWORD` / `REDIS_TLS` | ✅ (prod, if no `REDIS_URL`) | Discrete fallback. Host/port default to `127.0.0.1:6379`; `REDIS_TLS=true` enables TLS. Good for local dev. |
| `ALLOWED_ORIGINS` | ✅ (prod) | Comma-separated CORS allowlist. Defaults to `*` if unset — **set it in production**. |
| `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` / `AWS_REGION` / `AWS_S3_BUCKET` | ✅ | S3 media storage. Inject via a secrets manager; never bake into the image. |
| `CLOUDFRONT_BASE_URL` | optional | Stable CDN URLs; falls back to direct S3 URLs if unset. |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | prod-preferred | **base64** of the service-account JSON. Preferred over `FIREBASE_SERVICE_ACCOUNT_PATH` (no file to mount). Falls back to ADC if neither is set. |
| `EMAIL_SMTP_HOST` / `EMAIL_SMTP_PORT` / `EMAIL_SMTP_SECURE` / `EMAIL_FROM` | ✅ (prod) | Password reset email. Port `587` with `EMAIL_SMTP_SECURE=false` (STARTTLS), or `465` with `true`. If missing, the API runs but no codes are delivered; it logs an error at startup. |
| `EMAIL_SMTP_USER` / `EMAIL_SMTP_PASS` | ✅ (prod) | SMTP credentials. Inject via a secrets manager. |
| `IOS_TEAM_ID` / `ANDROID_SHA256_CERT` | ✅ for invite links | Served in the `/.well-known` association files. `ANDROID_SHA256_CERT` takes a comma-separated list: include the Play app-signing key and the upload key. |
| `IOS_BUNDLE_ID` / `ANDROID_PACKAGE` | optional | Default to `com.nikhilakiti.photos`. |
| `LOG_LEVEL` | optional | `info` by default (pino). |

Secrets must come from the environment / a secrets manager. `.env` is
git-ignored and excluded from the Docker image (`.dockerignore`).

---

## 3. npm scripts (`backend/`)

| Script | Command | Purpose |
|--------|---------|---------|
| `npm run dev` | `nodemon --exec tsx index.ts` | Local hot-reload dev server |
| `npm start` | `tsx index.ts` | **Production process** (binds `0.0.0.0:4000`) |
| `npm run build` | `prisma generate && tsc -p tsconfig.build.json` | Build gate: generate client + type-check app code (tests excluded) |
| `npm run typecheck` | `tsc -p tsconfig.build.json` | Type-check app code only |
| `npm run prisma:generate` | `prisma generate` | Regenerate the Prisma client |
| `npm run migrate:deploy` | `prisma migrate deploy` | Apply pending migrations (**production**) |
| `npm run migrate:dev` | `prisma migrate dev` | Create/apply migrations (dev only) |
| `npm test` | `vitest run` | Unit tests (fully mocked — no DB/Redis needed) |

---

## 4. Database migrations

Migrations live in `backend/prisma/migrations/`. **Apply them as a separate
release step**, before rolling new app instances — never on container start
in a multi-replica deployment (concurrent `migrate deploy` calls race).

```bash
# Release step (run once per deploy, from a single job):
cd backend
npm run migrate:deploy
```

`prisma migrate deploy` only applies committed migrations and never generates
new ones or prompts — it is safe for CI/CD.

**Rollback:** Prisma has no automatic down-migrations. To roll back, deploy a
new forward migration that reverses the change, or restore from a database
backup taken immediately before the release. Take a backup before every
migration that drops or alters columns.

---

## 5. Docker

### Build the image

```bash
docker build -t focal-backend ./backend
```

The image (`backend/Dockerfile`):
- Base `node:22-bookworm-slim` + OpenSSL (Prisma requirement).
- Installs **production** deps only (`npm ci --omit=dev`) — which include
  `tsx`, `sharp`, `@prisma/client`, and the `prisma` CLI, so the same image
  serves traffic **and** can run `migrate:deploy`.
- Runs `prisma generate` at build time.
- Runs as the non-root `node` user.
- Declares a `HEALTHCHECK` against `/health` (liveness — see §8).

### Run

```bash
docker run --rm -p 4000:4000 --env-file ./backend/.env focal-backend
# migrations (separate step, same image):
docker run --rm --env-file ./backend/.env focal-backend npm run migrate:deploy
```

### Local dev parity (compose)

`docker-compose.yml` (repo root) brings up MySQL + Redis + the backend, wired
together, and applies migrations on start (single-instance dev convenience):

```bash
docker compose up --build
# backend → http://localhost:4000  (GET /health)
```

Compose reads secrets from `backend/.env` (`env_file`) and overrides
`DATABASE_URL` / `REDIS_HOST` to point at the compose services.

> Verified statically with `docker compose config`. The image build itself was
> **not** run in this environment (no Docker daemon available at authoring
> time) — run `docker build ./backend` once in CI/locally to confirm.

---

## 6. CI (`.github/workflows/ci.yml`)

Runs on pushes to `main` and all PRs, on Node 22.

| Job | Gating? | Steps |
|-----|---------|-------|
| **backend** | ✅ blocking | `npm ci` → `prisma generate` → `npm run typecheck` → `npm test` |
| **backend-audit** | advisory (`continue-on-error`) | `npm audit --omit=dev` — tighten to blocking once HARD-7 is resolved |
| **frontend** | advisory (`continue-on-error`) | `npm ci` → `tsc --noEmit` → `npm run lint` → `npm test` |

The frontend job is advisory because of known pre-existing issues (the
untracked member-invite screen leaves 2 type errors, and there is a backlog of
~104 lint errors). Lint itself runs correctly under Node 22; the previous
"crash" was only Node 16 lacking `structuredClone`.

**Recommended branch protection:** require the **backend** check; treat the
advisory jobs as informational until their underlying issues are cleared.

---

## 7. Deploy workflow (`.github/workflows/deploy.yml`)

Runs after CI succeeds on `main`, or by hand (*Actions → Deploy backend → Run
workflow*). It builds and pushes the image, runs `migrate:deploy` as a one-off ECS
task, and rolls the service only if the migration succeeded.

It needs this configuration (*Settings → Secrets and variables → Actions*):

| Kind | Name | Terraform output |
|------|------|------------------|
| Secret | `AWS_DEPLOY_ROLE_ARN` | `github_deploy_role_arn` (set `github_repo` first) |
| Variable | `AWS_REGION` | your `aws_region` |
| Variable | `ECR_REPOSITORY` | `ecr_repository_url`, only the part after the `/` |
| Variable | `ECS_CLUSTER` | `ecs_cluster_name` |
| Variable | `ECS_SERVICE` | `ecs_service_name` |
| Variable | `ECS_TASK_FAMILY` | `task_definition_family` |
| Variable | `CONTAINER_NAME` | `focal-backend` |

- **None set:** the run succeeds, deploys nothing, and shows a "Deploy skipped" notice.
- **Some set:** the run fails and lists the missing names.
- **All set:** it deploys.

The workflow targets one environment. See §12 for staging.

## 8. Health & readiness endpoints

| Endpoint | Purpose | Checks | Status codes |
|----------|---------|--------|--------------|
| `GET /health` | **Liveness** — is the process up? | none (cheap) | always `200` |
| `GET /ready` | **Readiness** — can it serve traffic? | MySQL (`SELECT 1`), Redis (`PING`), S3 (`HeadObject` on a probe key) | `200` if all pass, else `503` |

`/ready` returns a per-dependency breakdown so failures are diagnosable:

```json
{ "status": "degraded",
  "checks": { "database": { "ok": true },
              "redis": { "ok": false, "error": "ECONNREFUSED" },
              "s3": { "ok": true } } }
```

Each check has a 2–3s timeout so a hung dependency can't hang the probe. The S3
check treats a `404`/`NotFound` as healthy (bucket reachable, creds valid — the
probe key just doesn't exist), so it works with `s3:GetObject`-only IAM.

**Wire it up:** container `HEALTHCHECK` → `/health` (don't kill the pod on a
dependency blip); load-balancer / orchestrator readiness probe → `/ready`.

Logic lives in `backend/libs/health.ts`; covered by `src/__tests__/health.test.ts`.

## 9. Error tracking (Sentry)

Error tracking is wired on both apps (errors only — **no** performance tracing
and **no** source-map upload yet; see the upgrade note below).

**Backend (`@sentry/node`)**
- `backend/instrument.ts` calls `Sentry.init()` and is imported on the very
  first line of `index.ts` (before any other module). Disabled (safe no-op)
  when `SENTRY_DSN` is unset.
- Captures: unhandled exceptions/rejections (default integrations), Express
  errors ≥ 500 (`Sentry.setupExpressErrorHandler` in `server.ts`), and BullMQ
  job failures (`worker.on('failed', …)` in `photo.worker.ts`). Buffered events
  are flushed on graceful shutdown.
- Config via env: `SENTRY_DSN` (enable/disable), `SENTRY_ENVIRONMENT`
  (defaults to `NODE_ENV`), `SENTRY_RELEASE`.

**Frontend (`@sentry/react-native`)**
- DSN lives in `frontend/src/config/sentry.ts` (a Sentry DSN is a *publishable*
  client key, safe to commit). `SENTRY_ENABLED` is `!__DEV__ && DSN set`, so it
  only reports from release builds. Paste the project DSN there to enable.
- `Sentry.init()` runs first via `frontend/src/sentry.ts` (imported first in
  `index.js`); `App` is wrapped with `Sentry.wrap()`; the existing
  `ErrorBoundary` reports render crashes; `apiClient` reports 5xx/network errors.
- iOS needs `pod install` (autolinking). Android autolinks with no Gradle change.

**Upgrade path (not done):** source-map / native-symbol upload (so production
stack traces are readable) needs the Sentry Metro + Gradle plugins, Xcode
build-phase changes, and a `SENTRY_AUTH_TOKEN` in CI. Performance tracing (APM)
is off (`tracesSampleRate: 0`) — raise it to sample transactions.

## 10. Production checklist (still open)

Details are in `PRODUCTION_READINESS.md`.

- HARD-1: rotate the AWS key and JWT secret (§15). Only the owner can do this.
- Create the staging and production environments, and configure the deploy workflow (§7).
- Rehearse a database restore once (§14).
- Apply the S3 bucket settings (§11).
- Make the dependency audit job blocking.

---

## 11. S3 media bucket

Terraform does not own the bucket, so these settings are applied by hand. Nothing
in this repository checks them.

| Setting | Value | Why |
|---------|-------|-----|
| Block Public Access | all four options on | Photos are private. Presigned uploads still work. |
| Object ownership | Bucket owner enforced (ACLs off) | The app never sets ACLs. |
| Reads | CloudFront with Origin Access Control (OAC) | The bucket policy allows only your distribution. |
| Versioning | on, with old versions expiring | Undo for accidental deletes and overwrites. |
| Encryption | SSE-S3 (the default) | With SSE-KMS, the task role and CloudFront need extra key permissions. |

**Order matters.** Set `cloudfront_base_url`, deploy, and check that images load
before blocking public access. Without it the backend returns direct S3 URLs, and
those stop working.

CloudFront URLs are not signed: anyone who has a photo's URL can open it.

Bucket policy for OAC:

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Sid": "AllowCloudFrontRead",
    "Effect": "Allow",
    "Principal": { "Service": "cloudfront.amazonaws.com" },
    "Action": "s3:GetObject",
    "Resource": "arn:aws:s3:::<bucket>/*",
    "Condition": { "StringEquals": { "AWS:SourceArn": "arn:aws:cloudfront::<account-id>:distribution/<distribution-id>" } }
  }]
}
```

### Lifecycle rules

> **Never add a rule that expires current objects by age.** Uploads go straight to
> their final key (`photos/...`, `thumbnails/...`), so S3 cannot tell an abandoned
> upload from a real photo. Such a rule would delete users' photos.

These rules are safe. They remove only old versions and unfinished multipart uploads:

```json
{
  "Rules": [{
    "ID": "expire-old-versions",
    "Status": "Enabled",
    "Filter": {},
    "NoncurrentVersionExpiration": { "NoncurrentDays": 30 },
    "Expiration": { "ExpiredObjectDeleteMarker": true },
    "AbortIncompleteMultipartUpload": { "DaysAfterInitiation": 7 }
  }]
}
```

```bash
# This call replaces every existing rule, so look at the current ones first.
aws s3api get-bucket-lifecycle-configuration --bucket <bucket>
aws s3api put-bucket-lifecycle-configuration --bucket <bucket> --lifecycle-configuration file://lifecycle.json
```

With versioning on, a photo a user deletes stays recoverable for 30 days. Your
privacy policy should allow for that, or use fewer days.

### Orphaned uploads

An orphan is an object that was uploaded but never confirmed, so no database row
points to it. Orphans cost storage and are otherwise harmless. **No cleanup job
exists yet.** To clean up by hand:

1. List `photos/` and `thumbnails/` (S3 Inventory for a large bucket). Keep only
   objects older than 30 days, so uploads still being retried are left alone.
2. **After** the listing, export every `s3Key` and `thumbnailKey` from `Photo`,
   including soft-deleted rows.
3. Orphans are the listed keys missing from the export. Check a sample by hand.
4. Delete them with versioning on, so a mistake can be undone for 30 days.

Leave `avatars/`, `icons/` and `community-icons/` out: other tables refer to those.

To automate this, tag objects as pending in the presigned upload and remove the tag
on confirm. A lifecycle rule can then expire only objects that still have the tag.
That needs backend and client changes plus tagging permissions on the task role.

---

# Runbook

Placeholders are in `<angle brackets>`. These procedures were written from the
Terraform and workflow code and **have not been rehearsed on a live environment**.
Try them on staging first.

## 12. Staging

No staging environment exists yet. Give it its own state: changing `environment`
in the same state would replace the existing environment.

```bash
cd infra/terraform
terraform workspace new staging            # later: terraform workspace select staging
cp terraform.tfvars.example staging.tfvars # *.tfvars is git-ignored
terraform plan -var-file=staging.tfvars -out=staging.tfplan
terraform apply staging.tfplan
```

Run `terraform workspace show` before every apply. Saved plans contain secrets, so
delete `staging.tfplan` afterwards. In `staging.tfvars`:

- `environment = "staging"`.
- A separate `s3_bucket_name` and `cloudfront_base_url`. Never share the production
  bucket: deleting a photo in staging deletes the file.
- `github_oidc_provider_arn`, if another environment in the account already created
  the provider. AWS allows one per account.
- A certificate, so staging behaves like production.

The deploy workflow has one target. Until it supports GitHub Environments, deploy to
staging by hand with the commands in `infra/terraform/README.md`. Never copy
production data into staging without removing personal data.

## 13. Releasing, migrating and rolling back

### Before a release with a migration

1. Read the SQL in `backend/prisma/migrations/`. The old version keeps serving while
   the migration runs, so **the migration must work with the old code**. Add columns
   as nullable or with a default. Remove or rename in a later release, once nothing
   uses the old name.
2. Run it on staging against a realistic amount of data, and note how long it takes.
3. Take a snapshot and wait for it:

   ```bash
   aws rds create-db-snapshot --db-instance-identifier focal-production-mysql \
     --db-snapshot-identifier focal-production-pre-<release>
   aws rds wait db-snapshot-available --db-snapshot-identifier focal-production-pre-<release>
   ```

4. Note the running revision, for rollback:

   ```bash
   aws ecs describe-services --cluster <cluster> --services <service> \
     --query 'services[0].taskDefinition' --output text
   ```

Then merge to `main` or run the deploy workflow. Afterwards check `GET /ready`,
Sentry and the logs, and upload a photo.

### If the migration fails

The workflow stops and the old version keeps running. MySQL cannot roll back schema
changes, so the migration may be half applied, and later deploys are refused until
that is resolved.

1. Read the error in the `/ecs/<name>-backend` log group.
2. Compare the schema with the migration's SQL. Then either undo the applied part
   and mark it rolled back, or finish it by hand and mark it applied. Run this as a
   one-off task (see "Running migrations" in the Terraform README):

   ```bash
   npx prisma migrate resolve --rolled-back <migration_name>   # or --applied
   ```

3. Fix the migration if needed and deploy again.

### Rolling back the app

```bash
aws ecs update-service --cluster <cluster> --service <service> --task-definition <previous-revision-arn>
aws ecs wait services-stable --cluster <cluster> --services <service>
```

- This does not undo migrations. It is safe only if the migration works with the old code.
- ECR keeps the last 10 images. An older revision cannot start.
- Revert the commit on `main` too, or the next deploy brings the problem back.

To undo a schema change, write a new forward migration. Restore the database only
when data was lost or corrupted, because a restore discards every later write.

## 14. Restoring the database

RDS keeps 7 days of automated backups and can restore to any second in that window.
A restore always creates a **new** instance. The steps below then rename it, which
keeps the endpoint, and so `DATABASE_URL`, unchanged.

1. **Stop writes.** Note the current task count, then:

   ```bash
   aws ecs update-service --cluster <cluster> --service <service> --desired-count 0
   ```

2. **Restore** to just before the incident (UTC). Subnet group and security group are
   named `<prefix>-db` and `<prefix>-rds`, e.g. `focal-production-db`.

   ```bash
   aws rds restore-db-instance-to-point-in-time \
     --source-db-instance-identifier focal-production-mysql \
     --target-db-instance-identifier focal-production-mysql-restored \
     --restore-time <YYYY-MM-DDTHH:MM:SSZ> \
     --db-subnet-group-name focal-production-db \
     --vpc-security-group-ids <rds-security-group-id> \
     --no-publicly-accessible --multi-az --deletion-protection
   aws rds wait db-instance-available --db-instance-identifier focal-production-mysql-restored
   ```

   To use a snapshot instead: `aws rds restore-db-instance-from-db-snapshot` with
   `--db-snapshot-identifier` and the same options.

3. **Check the data** before switching. The instance is private, so query it from a
   one-off ECS task. Check row counts and the newest `Photo` rows.

4. **Swap the names.** Wait for each rename to finish before the next step.

   ```bash
   aws rds modify-db-instance --db-instance-identifier focal-production-mysql \
     --new-db-instance-identifier focal-production-mysql-old --apply-immediately
   aws rds modify-db-instance --db-instance-identifier focal-production-mysql-restored \
     --new-db-instance-identifier focal-production-mysql --apply-immediately
   ```

5. **Point Terraform at the restored instance.** Its state still tracks the old one.

   ```bash
   terraform state rm aws_db_instance.main
   terraform import -var-file=<env>.tfvars aws_db_instance.main focal-production-mysql
   terraform plan -var-file=<env>.tfvars
   ```

   The plan may update the instance in place. **Stop if it wants to replace or
   destroy it.**

6. **Start the app** with the original `--desired-count`. Check `/ready`, sign in and
   open a gallery. If the restore point is older than the last migration, run
   `migrate:deploy` first.

7. Keep the old instance until you are sure, then delete it with a final snapshot.

What a restore does not fix: photos deleted after the restore point come back as rows
whose files are gone (recoverable for 30 days if the bucket is versioned). Photos
uploaded after it become orphans in S3. Phones may still show rows the server no
longer has.

**Rehearse steps 2 and 3 on staging** and write down how long they take.

## 15. Rotating the AWS key and JWT secret

> **Status: outstanding (HARD-1).** Only the owner can do this, because it needs
> access to the AWS account and to the machine that holds the development `.env`.

Never paste either value into a commit, issue, chat or CI log.

### AWS access key

ECS uses its task role, so an environment built with this Terraform has no key to
rotate. The outstanding key is the long-lived one in the development `.env`.

If you suspect someone else has it, do step 5 first and accept that uploads break
until you finish.

1. Find the key's IAM user in the IAM console, and check when and where the key was
   last used:

   ```bash
   aws iam list-access-keys --user-name <user>
   aws iam get-access-key-last-used --access-key-id <old-key-id>
   ```

2. Look through CloudTrail for activity you don't recognise.
3. Create the new key, preferably on a new IAM user limited to `s3:GetObject`,
   `s3:PutObject`, `s3:DeleteObject` and `s3:ListBucket` on a development bucket. The
   secret is shown only once.
4. Update `backend/.env` and any other place that uses the old key. Restart the
   backend, check that `GET /ready` reports `s3` as ok, and upload a photo.
5. Deactivate the old key. This can be undone:

   ```bash
   aws iam update-access-key --user-name <user> --access-key-id <old-key-id> --status Inactive
   ```

6. After a few days without problems, delete it:

   ```bash
   aws iam delete-access-key --user-name <user> --access-key-id <old-key-id>
   ```

### JWT secret

Access tokens signed with the old secret stop working at once. The app then uses its
refresh token, which does not depend on this secret, so users normally stay signed in.

**Development:** put the output of `openssl rand -hex 32` in `JWT_SECRET` in
`backend/.env` and restart.

**An environment managed by Terraform** (which generated its own strong secret):

```bash
terraform plan -var-file=<env>.tfvars -replace=random_password.jwt -out=jwt.tfplan
# Check that only the password and its secret version change.
terraform apply jwt.tfplan && rm jwt.tfplan
aws ecs update-service --cluster <cluster> --service <service> --force-new-deployment
aws ecs wait services-stable --cluster <cluster> --services <service>
```

Tasks read the secret only when they start, so the new deployment is required. While
old and new tasks overlap, some requests get a 401 and are retried after a refresh.

**Any other host:** make sure it does not use the development value.

When both are done, tick HARD-1 in `PRODUCTION_READINESS.md`.
