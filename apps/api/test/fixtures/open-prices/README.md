# Open Prices fixtures (synthetic)

Responses shaped like the public Open Prices API (`/api/v1/locations`,
`/api/v1/locations/nearby`, `/api/v1/prices`), as recorded from the API schema
on 17/12/2026, but with **invented** content: place names, ids, barcodes (in-store
range `20…`, never a real product) and prices. Contributor fields (`owner`,
`owner_comment`, proof files) are present with dummy values only to prove the
adapter never reads them. Tests never touch the network.
