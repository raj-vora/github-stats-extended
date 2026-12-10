# Deploying to Cloudflare

This runs the same `Dockerfile.vercel` image as the Vercel deployment, as Cloudflare Containers behind a small Worker (`cloudflare/worker.js`). Requires the Workers Paid plan and Docker, either locally or in CI.

## Setup

1. Install dependencies and log in:

   ```bash
   npx wrangler login
   ```

2. Set the secrets the app needs. `PAT_1` is required for cards to render. The rest are optional:

   ```bash
   npx wrangler secret put PAT_1
   npx wrangler secret put PAT_2
   npx wrangler secret put POSTGRES_URL
   npx wrangler secret put TOKEN_ENCRYPTION_KEY
   npx wrangler secret put OAUTH_CLIENT_ID
   npx wrangler secret put OAUTH_CLIENT_SECRET
   npx wrangler secret put OAUTH_REDIRECT_URI
   ```

   Any `PAT_<n>` secret and the other variables listed in `FORWARDED_ENV` in `cloudflare/worker.js` are passed into the container.

3. Deploy:

   ```bash
   npx wrangler deploy
   ```

The first deploy builds and pushes the image, and it can take several minutes. Until provisioning finishes, container requests may fail.

## How it runs

- `wrangler.jsonc` declares the container from `Dockerfile.vercel` and binds it to the `StatsContainer` Durable Object.
- Each request goes to one of three container instances, chosen at random. Each instance starts on first use and stops after two minutes without requests.
- The container listens on port 8080 (`PORT` is set by the Worker). Its `ENTRYPOINT` replaces the OAuth client ID placeholder in the frontend bundle at startup.
- The ISR proxy in `apps/isr-proxy` is Vercel-specific and is not used here.
