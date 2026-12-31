-- Client-generated upload ID, used to deduplicate retried upload confirmations.
-- NULLs are not compared by a MySQL unique index, so existing rows are unaffected.
ALTER TABLE `Photo` ADD COLUMN `clientId` VARCHAR(128) NULL;
CREATE UNIQUE INDEX `Photo_uploaderId_clientId_key` ON `Photo`(`uploaderId`, `clientId`);

-- Object keys now include the uploader ID, so give the derived URLs more room.
ALTER TABLE `Photo` MODIFY `s3Url` VARCHAR(512) NOT NULL;
ALTER TABLE `Photo` MODIFY `thumbnailUrl` VARCHAR(512) NULL;
