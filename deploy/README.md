# `deploy/` — Production Docker & Auto-Deploy Runbook (`kinetik.build`)

Production deployment stack for `kinetik.build`, `docs.kinetik.build`, `studio.kinetik.build`, and `api.kinetik.build`, running on Docker behind **Traefik 2.11** with Cloudflare DNS/TLS (**Full strict**).

## Services & Images (GHCR)

| Service | Image | Hostnames | Networks |
| --- | --- | --- | --- |
| `web` | `ghcr.io/maetek-technologies/kinetik-web` (`nginx:1.27-alpine`) | `kinetik.build`, `docs.kinetik.build` (`www.kinetik.build` 301 → `kinetik.build`) | `traefik-public` |
| `studio` | `ghcr.io/maetek-technologies/kinetik-studio` (`nginx:1.27-alpine`) | `studio.kinetik.build` | `traefik-public` |
| `api` | `ghcr.io/maetek-technologies/kinetik-api` (`node:22-alpine`, non-root) | `api.kinetik.build` (`port 4000`, `/v1/health`) | `traefik-public`, `database-network` |

## Files

- `Dockerfile.web`, `Dockerfile.studio`, `Dockerfile.api` — Multi-stage `linux/amd64` builds from repo root context.
- `nginx-spa.conf` — Gzip, security headers, immutable `/assets/` cache, SPA fallback, `/healthz`.
- `docker-compose.prod.yml` — Traefik labels (`certresolver=cloudflare`, rate limiting on `api`, `responseforwarding.flushinterval=-1` for unbuffered SSE).
- `.env.example` — Template for VPS-local `/opt/docker/sites/kinetik/.env` (`chmod 600`; never commit real secrets).

## Cloudflare DNS & TLS

| Hostname | Type | Proxy Mode | Notes |
| --- | --- | --- | --- |
| `kinetik.build` | `A` | Proxied (Orange) | Static site + docs |
| `www.kinetik.build` | `CNAME` | Proxied (Orange) | Points to `kinetik.build` |
| `docs.kinetik.build` | `CNAME` | Proxied (Orange) | Points to `kinetik.build` |
| `studio.kinetik.build` | `A` | Proxied (Orange) | Public browser Studio UI |
| `api.kinetik.build` | `A` | DNS-only (Grey) | Avoids 100s proxy idle timeout on SSE streams |

Zone SSL/TLS mode is set to **Full (strict)**. Traefik's Cloudflare DNS-01 ACME token must have access to the `kinetik.build` zone.

## Environment Variables (`/opt/docker/sites/kinetik/.env`)

- `NODE_ENV=production`
- `PORT=4000`
- `DATABASE_URL=postgres://kinetik:<password>@postgres:5432/kinetik` (direct port `5432`, bypasses transaction-mode pgbouncer for interactive inventory transactions)
- `KINETIK_ADMIN_TOKEN` (required in production, `>= 16` chars)
- `KINETIK_AUDITOR_TOKEN` (optional read-only `'auditor'` token for live `kinetik mcp` inspection)
- `KINETIK_OPERATOR_TOKEN` (optional)
- `KINETIK_CUSTOMER_TOKEN` (optional)
- `SWEEPER_INTERVAL_MS` (optional; defaults to `30000` ms, set `0` to disable periodic recovery/timeout sweeps)
- `CORS_ORIGINS=https://kinetik.build,https://www.kinetik.build,https://docs.kinetik.build,https://studio.kinetik.build`
- `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` (optional)
- `OIDC_ISSUER`, `OIDC_JWKS_URI`, `OIDC_AUDIENCE`, `OIDC_PROVIDER` (optional; enables `RS256`/`ES256` OIDC/JWKS customer authentication via `createOidcJwksVerifier`)

> **Read-only MCP tokens:** For live `kinetik mcp` inspection, set `KINETIK_AUDITOR_TOKEN` (assigned the read-only `'auditor'` role across `/v1/admin/*` reads, sessions, quotes, and admin SSE; mutations return `403` and payment `clientSecret` values are withheld) instead of sharing `KINETIK_ADMIN_TOKEN`.

## Monitoring (Uptime Kuma)

Three monitors are registered in Uptime Kuma (`status.maetek.com`, 60s interval, 3 retries):

- **Kinetik Web (`kinetik.build`)** — HTTP `200–299` on `https://kinetik.build`
- **Kinetik Studio (`studio.kinetik.build`)** — HTTP `200–299` on `https://studio.kinetik.build`
- **Kinetik API (`api.kinetik.build`)** — Keyword `"status":"ok"` on `https://api.kinetik.build/v1/health`

## Rolling Upgrades & Rollback Order

When deploying a release that introduces new PostgreSQL tables/columns or new workflow effect types, parameters, condition operators, or schema fields:

1. **Apply additive DB migrations first:** Run `bootstrapKinetikSchema(db)` (backward-compatible with older running API replicas).
2. **Replace all API instances next:** Upgrade every `@maetek/kinetik-server` replica before publishing definitions using new features so no older replica remains in rotation.
3. **Publish new workflows/rulesets last:** Only publish definitions referencing new effect types, params, or operators after all API instances run the new release (older replicas reject new sessions with `"Invalid checkout workflow definition"`).
4. **Rollback order:** Before rolling `api` back to an earlier image tag, publish a compatible workflow/ruleset version as latest so older instances can validate new bookings (in-flight sessions pinned to versions with newer effects must complete before older code can run them).

## Auto-Deploy & Rollback (`.github/workflows/deploy.yml`)

Every push to `main` triggers `.github/workflows/deploy.yml` **only after `CI` passes** (`workflow_run`), checks whether `apps/web/**`, `apps/studio-app/**`, `examples/rideshare-reference/**`, `packages/**`, `deploy/**`, `.github/workflows/deploy.yml`, or `pnpm-lock.yaml` changed, builds and pushes `:latest` and `:sha-<short>` images to GHCR, syncs `docker-compose.prod.yml` to `/opt/docker/sites/kinetik/` over SSH (`VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY`), pulls/restarts containers, and smoke-checks all live HTTPS endpoints (including `www.kinetik.build` 301 → `kinetik.build`). Manual runs via `workflow_dispatch` bypass the path filter.

To roll back to a previous commit on the VPS:

```bash
cd /opt/docker/sites/kinetik
IMAGE_TAG=sha-<previous-short-sha> docker compose -f docker-compose.prod.yml pull
IMAGE_TAG=sha-<previous-short-sha> docker compose -f docker-compose.prod.yml up -d
```
