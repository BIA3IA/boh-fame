-- Open Food Facts turns on, for products by barcode (docs/sources.md#open-food-facts). The seed never changes
-- the status of a source that is already there. Only from «evaluating»: a source somebody switched off, or that
-- refused us, stays as it is. The site asks nothing until OFF_LOOKUP_ENABLED is on too.
UPDATE "price_providers" SET "status" = 'enabled', "updated_at" = now() WHERE "key" = 'open-food-facts' AND "status" = 'evaluating';
