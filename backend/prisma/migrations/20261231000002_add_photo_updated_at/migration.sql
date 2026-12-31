-- Photo.updatedAt drives the /photos/changes sync cursor.
ALTER TABLE `Photo` ADD COLUMN `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3);

-- Backfill: a photo last changed when it was soft-deleted, otherwise when it was created.
UPDATE `Photo` SET `updatedAt` = COALESCE(`deletedAt`, `createdAt`);

-- CreateIndex
CREATE INDEX `Photo_galleryId_updatedAt_id_idx` ON `Photo`(`galleryId`, `updatedAt`, `id`);
