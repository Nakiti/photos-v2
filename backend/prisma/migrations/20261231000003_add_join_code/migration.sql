-- joinCode was in schema.prisma without a migration, so migrated databases lacked it.
-- AlterTable
ALTER TABLE `Community` ADD COLUMN `joinCode` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `Gallery` ADD COLUMN `joinCode` VARCHAR(191) NULL;

-- CreateIndex
CREATE UNIQUE INDEX `Community_joinCode_key` ON `Community`(`joinCode`);

-- CreateIndex
CREATE UNIQUE INDEX `Gallery_joinCode_key` ON `Gallery`(`joinCode`);

