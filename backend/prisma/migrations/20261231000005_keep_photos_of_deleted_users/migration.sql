-- Deleting a user used to delete their photo rows too. The soft-deleted rows must stay,
-- without an uploader, so that other members' clients learn of the deletion when they sync.
-- DropForeignKey
ALTER TABLE `Photo` DROP FOREIGN KEY `Photo_uploaderId_fkey`;

-- AlterTable
ALTER TABLE `Photo` MODIFY `uploaderId` VARCHAR(191) NULL;

-- AddForeignKey
ALTER TABLE `Photo` ADD CONSTRAINT `Photo_uploaderId_fkey` FOREIGN KEY (`uploaderId`) REFERENCES `User`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
