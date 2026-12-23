-- Esselunga online turns on (docs/sources.md#esselunga). The seed never changes the status of a source
-- that is already there. Only from «evaluating»: a source somebody switched off stays off.
UPDATE "price_providers" SET "status" = 'enabled', "updated_at" = now() WHERE "key" = 'esselunga' AND "status" = 'evaluating';
