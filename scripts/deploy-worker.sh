#!/usr/bin/env bash
set -euo pipefail

# Safely load .env.local without ever echoing secret values
if [ -f ".env.local" ]; then
  set -a
  # shellcheck disable=SC1091
  source .env.local
  set +a
fi

cd apps/gateway

echo "[deploy] Applying D1 database migrations..."
npx wrangler d1 migrations apply renderkitfram-db --remote

echo "[deploy] Uploading Worker secrets securely (values hidden)..."
if [ -n "${INSTABOX_API_KEY:-}" ]; then
  printf '%s' "$INSTABOX_API_KEY" | npx wrangler secret put INSTABOX_API_KEY >/dev/null
  echo "  - INSTABOX_API_KEY updated"
fi
if [ -n "${GITHUB_TOKEN:-}" ]; then
  printf '%s' "$GITHUB_TOKEN" | npx wrangler secret put GITHUB_TOKEN >/dev/null
  echo "  - GITHUB_TOKEN updated"
fi
if [ -n "${MCP_AUTH_TOKEN:-}" ]; then
  printf '%s' "$MCP_AUTH_TOKEN" | npx wrangler secret put MCP_AUTH_TOKEN >/dev/null
  echo "  - MCP_AUTH_TOKEN updated"
fi
if [ -n "${WORKER_CALLBACK_SECRET:-}" ]; then
  printf '%s' "$WORKER_CALLBACK_SECRET" | npx wrangler secret put WORKER_CALLBACK_SECRET >/dev/null
  echo "  - WORKER_CALLBACK_SECRET updated"
fi

echo "[deploy] Deploying Cloudflare Worker..."
npx wrangler deploy
