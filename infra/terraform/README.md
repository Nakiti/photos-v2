# Focal backend — AWS ECS Fargate (Terraform)

Beta-sized, cost-conscious infrastructure for the Focal backend:

- **VPC** — 2 public + 2 private subnets across 2 AZs, no NAT gateway (Fargate
  tasks run in public subnets with a public IP for egress; still firewalled to
  the ALB via security groups). RDS/Redis sit in the private subnets.
- **ECS Fargate** — one service, one task (API + in-process BullMQ worker).
- **RDS MySQL 8** — `db.t3.micro`, 7-day automated backups, deletion protection
  and a final snapshot by default. Multi-AZ in production, single-AZ otherwise.
- **ElastiCache Redis 7** — single node, TLS + AUTH token.
- **ALB** — HTTPS with an ACM cert (required for production; other environments
  can opt in to plain HTTP); health check on `/health`.
- **ECR** — image repo (keeps last 10 images).
- **IAM** — a **task role** (app's S3 identity, no static keys) and an
  **execution role** (pull image + read secrets + write logs).
- **Secrets Manager** — `DATABASE_URL`, `REDIS_URL`, `JWT_SECRET`, and optional
  `FIREBASE_SERVICE_ACCOUNT_JSON` / `SENTRY_DSN` / `EMAIL_SMTP_USER` /
  `EMAIL_SMTP_PASS`, injected as env vars.
- **CloudWatch Logs** — `/ecs/focal-beta-backend`.

> The S3 media bucket + CloudFront are **not** created here — you already have
> them. Pass the bucket name via `s3_bucket_name`; the task role is granted
> access to it. The settings that bucket needs, and how to clean up orphaned
> uploads safely, are in `docs/deployment.md` §11.

## Prerequisites

- Terraform ≥ 1.5, AWS CLI, credentials with permission to create the above.
- An existing S3 media bucket (and ideally CloudFront) in the same region.
- The Firebase service-account JSON, base64-encoded, if you want push.

## First bring-up

```bash
cd infra/terraform
cp terraform.tfvars.example terraform.tfvars   # fill it in
terraform init
terraform apply
```

`apply` completes without a running task (no image exists yet — the service is
created with `wait_for_steady_state = false`). Then push the first image and run
migrations:

```bash
# outputs you'll need:
terraform output ecr_repository_url
terraform output ecs_cluster_name
terraform output ecs_service_name

# build + push (from repo root):
aws ecr get-login-password --region <region> | docker login --username AWS --password-stdin <ecr_repo_url>
docker build -t <ecr_repo_url>:latest ./backend
docker push <ecr_repo_url>:latest

# apply DB migrations as a one-off task (see below), then:
aws ecs update-service --cluster <cluster> --service <service> --force-new-deployment
```

After this, the **GitHub Actions CD workflow** (`.github/workflows/deploy.yml`)
takes over image builds and deploys on every push to `main`.

## Running migrations

Migrations run as a **one-off ECS task** (not on container start), so multiple
replicas never race. The CD workflow does this automatically; to run manually:

```bash
aws ecs run-task \
  --cluster <cluster> \
  --task-definition <task_definition_family> \
  --launch-type FARGATE \
  --network-configuration "awsvpcConfiguration={subnets=[<public-subnet-ids>],securityGroups=[<ecs-sg-id>],assignPublicIp=ENABLED}" \
  --overrides '{"containerOverrides":[{"name":"focal-backend","command":["npm","run","migrate:deploy"]}]}'
```

## Settings to decide per environment

| Variable | Default | Notes |
|----------|---------|-------|
| `environment` | `beta` | Must be exactly `beta`, `staging` or `production`. |
| `certificate_arn` | empty | **Required for production.** |
| `allow_insecure_http` | `false` | Without a certificate, the plan fails unless this is `true`. Ignored for production. |
| `db_deletion_protection` | `true` | RDS refuses to delete the instance. |
| `db_skip_final_snapshot` | `false` | `true` also deletes the automated backups along with the instance. |
| `db_multi_az` | on for production | Roughly doubles the RDS cost. |
| `secret_recovery_window_days` | `30` | `0` deletes secrets immediately. |
| `smtp_host`, `smtp_port`, `smtp_secure`, `email_from` | empty, `587`, `false`, empty | Password reset email. `email_from` is required once `smtp_host` is set. |
| `smtp_user`, `smtp_pass` | empty | Go to Secrets Manager. Set both or neither. |
| `ios_team_id`, `android_sha256_certs` | empty | Invite links open the browser instead of the app until these are set. |
| `ios_bundle_id`, `android_package` | `com.nikhilakiti.photos` | Must match the shipped apps. |

Production plans print a warning (they don't fail) when the email or deep-link
settings are missing.

**Environment variable changes need a deploy.** `apply` registers a new task
definition revision but leaves the running service alone. Run the deploy workflow
afterwards, or `aws ecs update-service --cluster <cluster> --service <service>
--task-definition <task_definition_family>` to move to the latest revision.

**Deep links also need the domain.** iOS and Android fetch the association files
from the host in the link, `https://focal.app/.well-known/...`, over HTTPS and
without redirects. That host has to reach this ALB, or proxy those two paths to it.

## Upgrading an environment created before these settings existed

The first plan turns on deletion protection and the 30-day secret recovery window
in place. An HTTP-only beta must add `allow_insecure_http = true` or the plan fails.

## Tearing down a beta

`terraform destroy` acts on the settings already applied, so opt out first:

```bash
# terraform.tfvars: db_deletion_protection = false, db_skip_final_snapshot = true,
#                   secret_recovery_window_days = 0
terraform apply
terraform destroy
```

Skipping the opt-out for secrets keeps their names reserved for 30 days, and
recreating the environment fails until they are restored or purged.

## Tests

`terraform test` (Terraform ≥ 1.7) checks these rules in `tests/` against mocked
providers. It needs no AWS credentials and creates nothing. CI does not run it.

## Notes / production hardening

- **State**: uncomment the S3 backend in `versions.tf` and create the bucket +
  lock table before real use, so state isn't local-only.
- **HTTPS**: `certificate_arn` (an ACM cert in this region) adds a 443 listener
  + HTTP→HTTPS redirect. Point a DNS record for the certificate's name at
  `alb_dns_name`; the certificate is not valid for the ALB's own hostname.
- **Production sizing**: raise `desired_count` and add autoscaling. Redis is a
  single node without snapshots; losing it logs every user out and drops queued
  background jobs.
- **Separate environments** need separate state. See `docs/deployment.md` §12.
- **Costs (beta, us-east-1, rough)**: Fargate 0.5vCPU/1GB ≈ $18/mo, RDS
  t3.micro ≈ $13/mo, ElastiCache t3.micro ≈ $12/mo, ALB ≈ $16/mo. No NAT
  gateway by design.
