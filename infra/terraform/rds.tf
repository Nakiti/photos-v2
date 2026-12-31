resource "aws_db_subnet_group" "main" {
  name       = "${local.name_prefix}-db"
  subnet_ids = aws_subnet.private[*].id
  tags       = { Name = "${local.name_prefix}-db" }
}

resource "random_password" "db" {
  length  = 32
  special = false # keep the password URL-safe for DATABASE_URL
}

# Suffix for the final snapshot name. Snapshot names must be unique, so a fixed
# one would make destroying a rebuilt environment fail.
resource "random_id" "db_final_snapshot" {
  byte_length = 4
}

resource "aws_db_instance" "main" {
  identifier     = "${local.name_prefix}-mysql"
  engine         = "mysql"
  engine_version = "8.0"
  instance_class = var.db_instance_class

  allocated_storage     = var.db_allocated_storage
  max_allocated_storage = var.db_allocated_storage * 2 # storage autoscaling headroom
  storage_type          = "gp3"
  storage_encrypted     = true

  db_name  = "focal"
  username = "focal_admin"
  password = random_password.db.result

  db_subnet_group_name   = aws_db_subnet_group.main.name
  vpc_security_group_ids = [aws_security_group.rds.id]
  publicly_accessible    = false
  multi_az               = var.db_multi_az != null ? var.db_multi_az : var.environment == "production"

  backup_retention_period = 7 # daily automated backups, 7-day window
  deletion_protection     = var.db_deletion_protection

  # On deletion, keep a final snapshot and the automated backups unless opted out.
  skip_final_snapshot       = var.db_skip_final_snapshot
  final_snapshot_identifier = var.db_skip_final_snapshot ? null : "${local.name_prefix}-mysql-final-${random_id.db_final_snapshot.hex}"
  delete_automated_backups  = var.db_skip_final_snapshot

  apply_immediately = true

  tags = { Name = "${local.name_prefix}-mysql" }
}
