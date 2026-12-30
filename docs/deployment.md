# Deployment & Operations — renderkitfram

## Secrets Configuration
Never commit real secrets. Set production secrets via Wrangler:
```bash
cd apps/gateway
npx wrangler secret put INSTABOX_API_KEY
npx wrangler secret put GITHUB_TOKEN
npx wrangler secret put MCP_AUTH_TOKEN
npx wrangler secret put WORKER_CALLBACK_SECRET
```
Or run `bash scripts/deploy-worker.sh`, which safely reads `.env.local`, applies D1 migrations, uploads secrets without printing values, and deploys the Worker.

## External Verification
```bash
node scripts/verify-deployment.mjs
```

## Instabox Worker Bootstrap
Once a verification card is added at `https://dashboard.instabox.sh/card`, create up to 5 sandboxes from the `agent-browser` template and run `scripts/setup-instabox-worker.sh` inside each (or snapshot the first prepared sandbox and boot the other 4 from that snapshot!).
