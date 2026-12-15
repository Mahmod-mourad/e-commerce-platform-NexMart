-- Reset tokens were stored in plain text. Keep outstanding (still valid) links
-- working by replacing each stored token with its SHA-256 digest, which is what
-- the application now compares against. sha256() is built in from PostgreSQL 11.

ALTER INDEX "PasswordResetToken_token_key" RENAME TO "PasswordResetToken_tokenHash_key";
ALTER TABLE "PasswordResetToken" RENAME COLUMN "token" TO "tokenHash";

UPDATE "PasswordResetToken"
SET "tokenHash" = encode(sha256(convert_to("tokenHash", 'UTF8')), 'hex');

-- Expired rows are useless and were never cleaned up.
DELETE FROM "PasswordResetToken" WHERE "expiresAt" < now();
