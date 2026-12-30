# Instabox Integration — renderkitfram

Implemented in [`infrastructure/instabox/src/client.ts`](../infrastructure/instabox/src/client.ts) and verified directly against the live OpenAPI schema at `https://api.instabox.sh/v1/openapi.json`.

## Verified Endpoints Used
- `GET /v1/me` — signed-in account metadata and plan tiers
- `GET /v1/orgs` — workspace ID, tier, `cardRequired`, and allowed machine specs
- `GET /v1/templates` — discover creatable Linux templates (`agent-browser` includes Chromium, 4 vCPU / 8 GiB RAM / 20 GiB disk)
- `GET /v1/machines` — discover existing sandboxes for reuse
- `POST /v1/machines` — create sandbox (sends required `Idempotency-Key` header)
- `POST /v1/machines/{id}/start`, `/wake`, `/suspend`, `/resume`, `/stop`
- `DELETE /v1/machines/{id}`
- `GET /v1/operations/{id}` — poll lifecycle operations to completion
- `POST /v1/machines/{id}/exec` — execute production commands (up to 600s synchronous; detached background supported)
- `PUT /v1/machines/{id}/files` — upload manifests/configs
- `GET /v1/machines/{id}/files/content` — download rendered artifacts
- `POST /v1/machines/{id}/files/upload-url` — signed upload URLs up to 5 GiB

## Current Account Status
- Authentication: **Verified HTTP 200 OK**
- Organization: `org_74ab42faa80d446da2859de748443f81` (tier: `free`)
- Live sandbox provisioning: Currently returns `HTTP 403 card_required` until a verification card (no charge on Free plan) is added at `https://dashboard.instabox.sh/card`.
