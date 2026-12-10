import { DurableObject } from "cloudflare:workers";

/** Port the Express server listens on inside the container (see PORT below). */
const PORT = 8080;
/** Keep a container running this long after its last request. */
const INACTIVITY_TIMEOUT_MS = 2 * 60 * 1000;
/** Number of container instances requests are spread across. */
const POOL_SIZE = 3;

/** Worker variables and secrets that the app reads, forwarded into the container. */
const FORWARDED_ENV = new Set([
  "CACHE_SECONDS",
  "DELETE_AFTER_HOURS",
  "OAUTH_CLIENT_ID",
  "OAUTH_CLIENT_SECRET",
  "OAUTH_REDIRECT_URI",
  "POSTGRES_URL",
  "REPEAT_BASE_URL",
  "TOKEN_ENCRYPTION_KEY",
  "UPDATE_AFTER_HOURS",
]);
const PAT_NAME = /^PAT_\d+$/;

const isForwarded = (name) => FORWARDED_ENV.has(name) || PAT_NAME.test(name);

/**
 * One container per instance name. Each runs the Dockerfile.vercel image, which serves the
 * frontend and the /api routes from Express.
 */
export class StatsContainer extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.starting = undefined;
    this.monitoring = undefined;
    if (ctx.container?.running) {
      // Restore the timeout and exit monitoring after a Durable Object restart.
      void ctx.blockConcurrencyWhile(() =>
        ctx.container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS),
      );
      this.observeExit();
    }
  }

  async fetch(request) {
    // Share startup across concurrent requests, including after a failed attempt.
    this.starting ??= this.startAndWaitForPort().finally(() => {
      this.starting = undefined;
    });
    await this.starting;

    const url = new URL(request.url);
    url.protocol = "http:";
    url.host = "container";
    const forwarded = new Request(url, request);
    forwarded.headers.delete("host");
    return this.ctx.container.getTcpPort(PORT).fetch(forwarded);
  }

  async startAndWaitForPort() {
    const container = this.ctx.container;
    if (!container.running) {
      const env = { PORT: String(PORT) };
      for (const [name, value] of Object.entries(this.env)) {
        if (typeof value === "string" && isForwarded(name)) {
          env[name] = value;
        }
      }
      // enableInternet is required: the app calls the GitHub API for every card.
      container.start({
        image: container.images.base,
        instance: "lite",
        enableInternet: true,
        env,
      });
    }
    this.observeExit();
    await container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS);

    // "running" means startup was requested, not that the HTTP server is ready.
    const port = container.getTcpPort(PORT);
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        const response = await port.fetch("http://container/api/status/up", {
          signal: AbortSignal.timeout(1000),
        });
        await response.body?.cancel();
        if (response.ok) return;
      } catch {
        // The port may not be listening yet. Retry the readiness probe only.
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error(`Container did not become ready on port ${PORT}`);
  }

  observeExit() {
    if (this.monitoring) return;
    this.monitoring = this.ctx.container
      .monitor()
      .then(() => console.log("Container exited successfully"))
      .catch((error) => console.error("Container failed:", error))
      .finally(() => {
        this.monitoring = undefined;
      });
    this.ctx.waitUntil(this.monitoring);
  }
}

export default {
  async fetch(request, env) {
    const index = Math.floor(Math.random() * POOL_SIZE);
    return env.STATS_CONTAINER.getByName(`pool-${index}`).fetch(request);
  },
};
