-- Existing quotes cannot be assigned to a business or branch without an explicit,
-- verifiable backfill. Abort before the first permanent schema change instead.
CREATE TEMPORARY TABLE `_quotes_empty_guard` (`marker` INTEGER NOT NULL PRIMARY KEY);
INSERT INTO `_quotes_empty_guard` (`marker`) VALUES (0);
INSERT INTO `_quotes_empty_guard` (`marker`)
SELECT 0 WHERE EXISTS (SELECT 1 FROM `Quote`);
DROP TEMPORARY TABLE `_quotes_empty_guard`;

-- DropForeignKey
ALTER TABLE `Quote` DROP FOREIGN KEY `Quote_clienteId_fkey`;

-- AlterTable
ALTER TABLE `Quote`
    ADD COLUMN `businessId` INTEGER NOT NULL,
    ADD COLUMN `branchId` INTEGER NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX `Client_id_businessId_key` ON `Client`(`id`, `businessId`);

-- CreateIndex
CREATE INDEX `Quote_businessId_branchId_idx` ON `Quote`(`businessId`, `branchId`);

-- AddForeignKey
ALTER TABLE `Quote` ADD CONSTRAINT `Quote_businessId_fkey`
    FOREIGN KEY (`businessId`) REFERENCES `Business`(`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Quote` ADD CONSTRAINT `Quote_branchId_businessId_fkey`
    FOREIGN KEY (`branchId`, `businessId`) REFERENCES `Branch`(`id`, `businessId`)
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Quote` ADD CONSTRAINT `Quote_clienteId_businessId_fkey`
    FOREIGN KEY (`clienteId`, `businessId`) REFERENCES `Client`(`id`, `businessId`)
    ON DELETE RESTRICT ON UPDATE CASCADE;
