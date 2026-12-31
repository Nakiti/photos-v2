# Run with `terraform test` (Terraform >= 1.7). Every provider is mocked, so no
# AWS credentials are needed and nothing is created.

mock_provider "aws" {
  mock_data "aws_availability_zones" {
    defaults = { names = ["us-east-1a", "us-east-1b"] }
  }
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}" }
  }
  mock_resource "aws_lb" {
    defaults = { arn = "arn:aws:elasticloadbalancing:us-east-1:123456789012:loadbalancer/app/test/1" }
  }
  mock_resource "aws_lb_target_group" {
    defaults = { arn = "arn:aws:elasticloadbalancing:us-east-1:123456789012:targetgroup/test/1" }
  }
  mock_resource "aws_iam_role" {
    defaults = { arn = "arn:aws:iam::123456789012:role/test" }
  }
}

mock_provider "random" {
  mock_resource "random_password" {
    defaults = { result = "mockedpasswordmockedpassword" }
  }
}

variables {
  s3_bucket_name  = "test-bucket"
  certificate_arn = "arn:aws:acm:us-east-1:123456789012:certificate/test"
}

run "production_defaults_are_safe" {
  command = plan
  variables {
    environment          = "production"
    smtp_host            = "smtp.example.com"
    email_from           = "Focal <noreply@example.com>"
    ios_team_id          = "ABCDE12345"
    android_sha256_certs = ["00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF"]
  }

  assert {
    condition     = aws_db_instance.main.deletion_protection && !aws_db_instance.main.skip_final_snapshot && !aws_db_instance.main.delete_automated_backups
    error_message = "The production database must be protected and keep its backups."
  }
  assert {
    condition     = aws_db_instance.main.multi_az
    error_message = "Production must default to Multi-AZ."
  }
  assert {
    condition     = aws_secretsmanager_secret.jwt_secret.recovery_window_in_days == 30
    error_message = "Deleted secrets must be recoverable."
  }
  assert {
    condition     = aws_lb_listener.http.default_action[0].type == "redirect" && length(aws_lb_listener.https) == 1
    error_message = "HTTP must redirect to an HTTPS listener."
  }
}

run "final_snapshot_is_named" {
  command = apply # mocked: resolves the random suffix, creates nothing
  assert {
    condition     = startswith(aws_db_instance.main.final_snapshot_identifier, "focal-beta-mysql-final-")
    error_message = "A final snapshot needs an identifier or the destroy fails."
  }
}

run "production_requires_a_certificate_even_with_the_opt_in" {
  command = plan
  variables {
    environment          = "production"
    certificate_arn      = ""
    allow_insecure_http  = true
    smtp_host            = "smtp.example.com"
    email_from           = "Focal <noreply@example.com>"
    ios_team_id          = "ABCDE12345"
    android_sha256_certs = ["00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF"]
  }
  expect_failures = [aws_lb_listener.http]
}

run "beta_does_not_fall_back_to_http_silently" {
  command = plan
  variables {
    certificate_arn = ""
  }
  expect_failures = [aws_lb_listener.http]
}

run "beta_can_opt_out" {
  command = plan
  variables {
    certificate_arn             = ""
    allow_insecure_http         = true
    db_deletion_protection      = false
    db_skip_final_snapshot      = true
    secret_recovery_window_days = 0
  }

  assert {
    condition     = aws_lb_listener.http.default_action[0].type == "forward"
    error_message = "The HTTP opt-in must serve traffic on port 80."
  }
  assert {
    condition     = !aws_db_instance.main.deletion_protection && aws_db_instance.main.skip_final_snapshot && aws_db_instance.main.final_snapshot_identifier == null && !aws_db_instance.main.multi_az
    error_message = "A beta must be able to opt out of the database safeguards."
  }
  assert {
    condition     = aws_secretsmanager_secret.jwt_secret.recovery_window_in_days == 0
    error_message = "A beta must be able to delete secrets immediately."
  }
}

run "environment_typos_are_rejected" {
  command = plan
  variables {
    environment = "prod"
  }
  expect_failures = [var.environment]
}

run "email_and_deep_links_reach_the_container" {
  command = apply # mocked: secret ARNs are only known after apply
  variables {
    smtp_host  = "smtp.example.com"
    email_from = "Focal <noreply@example.com>"
    smtp_user  = "test-user"
    smtp_pass  = "test-pass"
    android_sha256_certs = [
      "00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF",
      "FF:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF",
    ]
  }

  assert {
    condition = alltrue([
      for name in ["EMAIL_SMTP_HOST", "EMAIL_SMTP_PORT", "EMAIL_SMTP_SECURE", "EMAIL_FROM", "IOS_TEAM_ID", "IOS_BUNDLE_ID", "ANDROID_PACKAGE"] :
      contains([for e in local.container_environment : e.name], name)
    ])
    error_message = "Email and deep-link settings must be in the container environment."
  }
  assert {
    condition     = one([for e in local.container_environment : e.value if e.name == "ANDROID_SHA256_CERT"]) == join(",", var.android_sha256_certs)
    error_message = "Every Android fingerprint must be passed, comma-separated."
  }
  assert {
    condition     = alltrue([for name in ["EMAIL_SMTP_USER", "EMAIL_SMTP_PASS"] : contains([for s in nonsensitive(local.container_secrets) : s.name], name)])
    error_message = "SMTP credentials must be injected as secrets."
  }
  assert {
    condition     = contains(nonsensitive(local.secret_arns), aws_secretsmanager_secret.smtp_user[0].arn) && contains(nonsensitive(local.secret_arns), aws_secretsmanager_secret.smtp_pass[0].arn)
    error_message = "The execution role must be allowed to read the SMTP secrets."
  }
}

run "smtp_credentials_must_be_paired" {
  command = plan
  variables {
    smtp_user = "test-user"
  }
  expect_failures = [aws_ecs_task_definition.backend]
}

run "production_warns_about_missing_email_and_deep_links" {
  command = plan
  variables {
    environment = "production"
  }
  expect_failures = [check.production_email, check.production_deep_links]
}
