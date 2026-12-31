variable "aws_region" {
  description = "AWS region to deploy into. Keep it in the same region as your S3 bucket."
  type        = string
  default     = "us-east-1"
}

variable "project" {
  description = "Project name, used as a prefix for resource names."
  type        = string
  default     = "focal"
}

variable "environment" {
  description = "Environment name (beta, staging, production). \"production\" turns on stricter requirements (HTTPS, Multi-AZ by default), so other spellings are rejected."
  type        = string
  default     = "beta"

  validation {
    condition     = contains(["beta", "staging", "production"], var.environment)
    error_message = "environment must be exactly one of: beta, staging, production."
  }
}

variable "vpc_cidr" {
  description = "CIDR block for the VPC."
  type        = string
  default     = "10.20.0.0/16"
}

# ---------------------------------------------------------------------------
# Application configuration (non-secret env for the container)
# ---------------------------------------------------------------------------

variable "image_tag" {
  description = "ECR image tag the ECS service runs. The CD pipeline pushes and updates this; 'latest' is fine for the first bring-up."
  type        = string
  default     = "latest"
}

variable "allowed_origins" {
  description = "Comma-separated CORS allow-list (ALLOWED_ORIGINS). Required by the app in production."
  type        = string
  default     = "*"
}

variable "s3_bucket_name" {
  description = "Name of the EXISTING S3 bucket the app stores media in (AWS_S3_BUCKET). The task role is granted access to it."
  type        = string
}

variable "cloudfront_base_url" {
  description = "CloudFront base URL for media (CLOUDFRONT_BASE_URL). Optional; falls back to direct S3 URLs if empty."
  type        = string
  default     = ""
}

variable "log_level" {
  description = "pino LOG_LEVEL."
  type        = string
  default     = "info"
}

# ---------------------------------------------------------------------------
# Outgoing email (password reset codes). Leave smtp_host empty to wire no email
# settings at all; password reset cannot deliver codes until this is set.
# ---------------------------------------------------------------------------

variable "smtp_host" {
  description = "SMTP server hostname (EMAIL_SMTP_HOST). Empty = email not configured."
  type        = string
  default     = ""
}

variable "smtp_port" {
  description = "SMTP port (EMAIL_SMTP_PORT). 587 for STARTTLS, 465 for implicit TLS. AWS blocks outbound port 25 by default."
  type        = number
  default     = 587
}

variable "smtp_secure" {
  description = "EMAIL_SMTP_SECURE. true = TLS from the first byte (port 465); false = plain connection upgraded with STARTTLS (port 587)."
  type        = bool
  default     = false
}

variable "email_from" {
  description = "From address (EMAIL_FROM), e.g. \"Focal <noreply@example.com>\". Required when smtp_host is set; the SMTP provider must have verified the domain."
  type        = string
  default     = ""
}

# ---------------------------------------------------------------------------
# Deep links. The backend serves /.well-known/apple-app-site-association and
# /.well-known/assetlinks.json from these. The ids must match the shipped apps.
# ---------------------------------------------------------------------------

variable "ios_team_id" {
  description = "10-character Apple Developer Team ID (IOS_TEAM_ID). Empty = iOS Universal Links do not verify."
  type        = string
  default     = ""

  validation {
    condition     = var.ios_team_id == "" || can(regex("^[A-Z0-9]{10}$", var.ios_team_id))
    error_message = "ios_team_id must be the 10-character Apple Team ID (uppercase letters and digits)."
  }
}

variable "ios_bundle_id" {
  description = "iOS bundle identifier (IOS_BUNDLE_ID)."
  type        = string
  default     = "com.nikhilakiti.photos"
}

variable "android_package" {
  description = "Android application id (ANDROID_PACKAGE)."
  type        = string
  default     = "com.nikhilakiti.photos"
}

variable "android_sha256_certs" {
  description = "SHA-256 signing-certificate fingerprints for Android App Links (ANDROID_SHA256_CERT, joined with commas). List both the Play app-signing key and the upload key. Empty = App Links do not verify."
  type        = list(string)
  default     = []

  validation {
    condition     = alltrue([for c in var.android_sha256_certs : can(regex("^([0-9A-Fa-f]{2}:){31}[0-9A-Fa-f]{2}$", c))])
    error_message = "Each android_sha256_certs entry must be 32 colon-separated hex bytes, as printed by keytool or the Play Console."
  }
}

# ---------------------------------------------------------------------------
# Secrets (stored in Secrets Manager, injected into the container)
# ---------------------------------------------------------------------------

variable "firebase_service_account_json_base64" {
  description = "base64 of the Firebase service-account JSON (FIREBASE_SERVICE_ACCOUNT_JSON). Leave empty to disable push notifications."
  type        = string
  default     = ""
  sensitive   = true
}

variable "sentry_dsn" {
  description = "Backend Sentry DSN (SENTRY_DSN). Leave empty to disable error tracking."
  type        = string
  default     = ""
  sensitive   = true
}

variable "smtp_user" {
  description = "SMTP username (EMAIL_SMTP_USER). Set together with smtp_pass."
  type        = string
  default     = ""
  sensitive   = true
}

variable "smtp_pass" {
  description = "SMTP password (EMAIL_SMTP_PASS). Set together with smtp_user."
  type        = string
  default     = ""
  sensitive   = true
}

# ---------------------------------------------------------------------------
# Data safety. Defaults are the safe choice in every environment; a disposable
# beta opts out explicitly (see "Tearing down a beta" in README.md).
# ---------------------------------------------------------------------------

variable "db_deletion_protection" {
  description = "Block deletion of the RDS instance. Set false (and apply) before destroying a disposable environment."
  type        = bool
  default     = true
}

variable "db_skip_final_snapshot" {
  description = "Skip the final snapshot when the RDS instance is deleted. true means the data is gone for good."
  type        = bool
  default     = false
}

variable "db_multi_az" {
  description = "Run a standby RDS instance in a second AZ (roughly doubles the RDS cost). null = on for production, off otherwise."
  type        = bool
  default     = null
}

variable "secret_recovery_window_days" {
  description = "Days a deleted secret can still be restored: 7-30, or 0 to delete immediately (lets a torn-down beta be recreated under the same names)."
  type        = number
  default     = 30

  validation {
    condition     = var.secret_recovery_window_days == 0 || (var.secret_recovery_window_days >= 7 && var.secret_recovery_window_days <= 30)
    error_message = "secret_recovery_window_days must be 0, or between 7 and 30."
  }
}

# ---------------------------------------------------------------------------
# Sizing (beta defaults — small + cheap)
# ---------------------------------------------------------------------------

variable "db_instance_class" {
  description = "RDS MySQL instance class."
  type        = string
  default     = "db.t3.micro"
}

variable "db_allocated_storage" {
  description = "RDS storage in GB."
  type        = number
  default     = 20
}

variable "redis_node_type" {
  description = "ElastiCache Redis node type."
  type        = string
  default     = "cache.t3.micro"
}

variable "container_cpu" {
  description = "Fargate task CPU units (256 = 0.25 vCPU)."
  type        = number
  default     = 512
}

variable "container_memory" {
  description = "Fargate task memory in MB."
  type        = number
  default     = 1024
}

variable "desired_count" {
  description = "Number of ECS tasks. 1 for beta."
  type        = number
  default     = 1
}

# ---------------------------------------------------------------------------
# HTTPS. Provide an ACM certificate ARN (in this region) to enable a 443
# listener + HTTP->HTTPS redirect. Production always needs one. Elsewhere, plain
# HTTP has to be requested with allow_insecure_http (enforced in alb.tf).
# ---------------------------------------------------------------------------

variable "certificate_arn" {
  description = "ACM certificate ARN for the ALB HTTPS listener. Required for production; empty is only accepted with allow_insecure_http."
  type        = string
  default     = ""

  validation {
    condition     = var.certificate_arn == "" || can(regex("^arn:aws[a-z-]*:acm:", var.certificate_arn))
    error_message = "certificate_arn must be an ACM certificate ARN (arn:aws:acm:...)."
  }
}

variable "allow_insecure_http" {
  description = "Serve plain HTTP when no certificate is set. Passwords and tokens then cross the internet unencrypted, and release app builds require https. Ignored for production."
  type        = bool
  default     = false
}

# ---------------------------------------------------------------------------
# GitHub Actions OIDC deploy role (optional). Set github_repo to "owner/repo"
# to provision an IAM role the CD workflow can assume with no static keys.
# ---------------------------------------------------------------------------

variable "github_repo" {
  description = "GitHub repo (owner/repo) allowed to assume the deploy role. Empty = don't create the deploy role."
  type        = string
  default     = ""
}

variable "github_oidc_provider_arn" {
  description = "ARN of an existing GitHub OIDC provider to reuse. Empty = create one (an account can only have a single provider for this URL)."
  type        = string
  default     = ""
}
