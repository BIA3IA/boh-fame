-- The owner's decision of 22/12/2026 (docs/sources.md#ingest): the loaded stores and prices show.
-- The seed never changes the status of a source that is already there. Only from «evaluating»:
-- a source somebody switched off stays off.
UPDATE "price_providers" SET "status" = 'enabled', "updated_at" = now() WHERE "key" = 'ingest' AND "status" = 'evaluating';
