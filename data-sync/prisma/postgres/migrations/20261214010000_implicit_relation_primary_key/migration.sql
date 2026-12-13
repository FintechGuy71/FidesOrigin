-- Prisma 7 models this join as a composite PK. Reuse the existing unique
-- index on two NOT NULL columns, retaining every row and both foreign keys.
ALTER TABLE "_RiskAddressToSyncHistory"
  ADD CONSTRAINT "_RiskAddressToSyncHistory_AB_pkey"
  PRIMARY KEY USING INDEX "_RiskAddressToSyncHistory_AB_unique";
