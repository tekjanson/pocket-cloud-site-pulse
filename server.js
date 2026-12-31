"use strict";

const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const { loadShared } = require("./lib/shared-loader");
const { loadConfig, getPublicConfig, saveConfig } = require("./lib/config-store");
const { fetchCloudflareAnalytics } = require("./lib/cloudflare");
const { parseOriginLogs, buildDrilldown, fetchBlogCatalog } = require("./lib/origin-logs");
const { getDistributionDirectory, broadcastSyndication, readBlogOpsSummary } = require("./lib/syndication");

let optionalGetTier1Status = null;
try {
  ({ getTier1Status: optionalGetTier1Status } = require("../../controller/lib/blog-publishers"));
} catch {
  optionalGetTier1Status = null;
}

const appKit = loadShared("app-kit");
const eventBus = loadShared("event-bus");

const PUBLIC_DIR = path.join(__dirname, "public");
const PKG_VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, "package.json"), "utf8")).version || "1.0.0";
  } catch {
    return "1.0.0";
  }
})();

/**
 * Create the Site Pulse analytics & syndication Express-free HTTP server app.
 * @param {Object} [opts]
 * @returns {{ server: http.Server, start: Function, stop: Function }}
 */
function createSitePulseApp(opts = {}) {
  const port = opts.port !== undefined ? opts.port : parseInt(process.env.PORT || "4200", 10) || 4200;
  const basePath = appKit.normalizeBasePath(
    opts.basePath !== undefined ? opts.basePath : process.env.BASE_PATH || "/site-pulse"
  );
  const nodeId = opts.nodeId || process.env.NODE_ID || os.hostname().replace(/\.local$/i, "");
  const configPath = opts.configPath || process.env.SITE_PULSE_CONFIG_PATH || undefined;
  const fetchFn = opts.fetchFn || globalThis.fetch;

  const disableMqtt = Boolean(opts.disableMqtt || process.env.DISABLE_MQTT === "1");
  const bus = disableMqtt
    ? null
    : opts.bus ||
      eventBus.createBusClient({
        app: "site-pulse",
        instanceId: nodeId,
        nodeId,
        version: PKG_VERSION,
        url: `http://127.0.0.1:${port}${basePath}/`,
        capabilities: ["site-pulse", "analytics", "syndication"],
        primaryHost: process.env.MQTT_HOST || undefined,
        fallbackHost: process.env.MQTT_FALLBACK_HOST || undefined,
        port: parseInt(process.env.MQTT_PORT || "1883", 10) || 1883,
        clusterAgentUrl: opts.clusterAgentUrl || process.env.CLUSTER_AGENT_URL || "http://127.0.0.1:8080",
        clusterToken: process.env.CLUSTER_TOKEN || "",
        autoDiscover: opts.autoDiscover !== false,
      });

  const handleStatic = appKit.createStaticHandler({
    publicDir: PUBLIC_DIR,
    appDir: __dirname,
    basePath,
    cacheControl: "no-cache",
  });

  const cfgOpts = () => ({ configPath });

  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url || "/", `http://127.0.0.1:${port}`);
      const rawPath = urlObj.pathname;

      if (basePath && (rawPath === "/" || rawPath === basePath)) {
        res.writeHead(302, { Location: `${basePath}/` });
        return res.end();
      }

      const p = appKit.stripBasePath(rawPath, basePath);

      if (p === "/api/health" && req.method === "GET") {
        const cfg = loadConfig(cfgOpts());
        return appKit.sendJson(res, 200, {
          ok: true,
          app: "site-pulse",
          version: PKG_VERSION,
          nodeId,
          siteDomain: cfg.siteDomain,
          cfConfigured: Boolean(cfg.cfApiToken),
          logExists: Boolean(cfg.nginxLogPath && fs.existsSync(cfg.nginxLogPath)),
          mqttConnected: Boolean(bus && bus.getSnapshot && bus.getSnapshot().connected),
        }, { req });
      }

      if (p === "/api/config" && req.method === "GET") {
        const cfg = loadConfig(cfgOpts());
        const cfStatus = await fetchCloudflareAnalytics({
          apiToken: cfg.cfApiToken,
          zoneId: cfg.cfZoneId,
          range: "24h",
          fetchFn,
        });
        return appKit.sendJson(res, 200, {
          ok: true,
          config: getPublicConfig(cfgOpts()),
          cloudflare: {
            configured: cfStatus.configured,
            connected: cfStatus.connected,
            needsAnalyticsScope: cfStatus.needsAnalyticsScope,
            zones: cfStatus.zones || [],
            zone: cfStatus.zone || null,
            error: cfStatus.error || null,
          },
        }, { req });
      }

      if (p === "/api/config" && req.method === "POST") {
        const body = await appKit.readJsonBody(req);
        const publicCfg = saveConfig(body || {}, cfgOpts());
        const fullCfg = loadConfig(cfgOpts());
        const cfStatus = await fetchCloudflareAnalytics({
          apiToken: fullCfg.cfApiToken,
          zoneId: fullCfg.cfZoneId,
          range: "24h",
          fetchFn,
          bypassCache: true,
        });
        return appKit.sendJson(res, 200, {
          ok: true,
          config: publicCfg,
          cloudflare: {
            configured: cfStatus.configured,
            connected: cfStatus.connected,
            needsAnalyticsScope: cfStatus.needsAnalyticsScope,
            zones: cfStatus.zones || [],
            zone: cfStatus.zone || null,
            error: cfStatus.error || null,
          },
        }, { req });
      }

      if (p === "/api/overview" && req.method === "GET") {
        const range = ["24h", "7d", "30d"].includes(urlObj.searchParams.get("range"))
          ? urlObj.searchParams.get("range")
          : "7d";
        const filter = ["all", "human", "bot"].includes(urlObj.searchParams.get("filter"))
          ? urlObj.searchParams.get("filter")
          : "all";
        const zoneParam = urlObj.searchParams.get("zone") || "";
        const slice = {
          section: urlObj.searchParams.get("section") || "",
          country: urlObj.searchParams.get("country") || "",
          referrer: urlObj.searchParams.get("referrer") || "",
          path: urlObj.searchParams.get("path") || "",
          device: urlObj.searchParams.get("device") || "",
          statusGroup: urlObj.searchParams.get("statusGroup") || "",
          ingress: urlObj.searchParams.get("ingress") || "",
          bucket: urlObj.searchParams.get("bucket") || "",
          q: urlObj.searchParams.get("q") || "",
        };
        const cfg = loadConfig(cfgOpts());

        const [catalog, cloudflare] = await Promise.all([
          opts.titleMap
            ? Promise.resolve({ titleMap: opts.titleMap, posts: opts.blogPosts || [] })
            : fetchBlogCatalog(cfg.blogFeedUrl, fetchFn),
          fetchCloudflareAnalytics({
            apiToken: cfg.cfApiToken,
            zoneId: zoneParam || cfg.cfZoneId,
            range,
            fetchFn,
          }),
        ]);

        const origin = parseOriginLogs({
          logPath: opts.logPath !== undefined ? opts.logPath : cfg.nginxLogPath,
          range,
          filter,
          siteDomain: cfg.siteDomain,
          titleMap: catalog.titleMap,
          blogPosts: catalog.posts,
          slice,
        });

        return appKit.sendJson(res, 200, {
          ok: true,
          range,
          filter,
          generatedAt: new Date().toISOString(),
          config: getPublicConfig(cfgOpts()),
          cloudflare,
          origin,
        }, { req });
      }

      if (p === "/api/drilldown" && req.method === "GET") {
        const range = ["24h", "7d", "30d"].includes(urlObj.searchParams.get("range"))
          ? urlObj.searchParams.get("range")
          : "7d";
        const filter = ["all", "human", "bot"].includes(urlObj.searchParams.get("filter"))
          ? urlObj.searchParams.get("filter")
          : "all";
        const allowedTypes = ["post", "page", "country", "referrer", "section", "device", "crawler"];
        const type = allowedTypes.includes(urlObj.searchParams.get("type"))
          ? urlObj.searchParams.get("type")
          : "section";
        const value = urlObj.searchParams.get("value") || "";
        const ingress = urlObj.searchParams.get("ingress") || "";
        const cfg = loadConfig(cfgOpts());
        const catalog = opts.titleMap
          ? { titleMap: opts.titleMap, posts: opts.blogPosts || [] }
          : await fetchBlogCatalog(cfg.blogFeedUrl, fetchFn);
        const drilldown = buildDrilldown({
          logPath: opts.logPath !== undefined ? opts.logPath : cfg.nginxLogPath,
          type,
          value,
          range,
          filter,
          ingress,
          siteDomain: cfg.siteDomain,
          titleMap: catalog.titleMap,
          blogPosts: catalog.posts,
        });
        return appKit.sendJson(res, 200, { ok: true, type, value, range, drilldown }, { req });
      }

      if (p === "/api/syndication" && req.method === "GET") {
        const cfg = loadConfig(cfgOpts());
        const blogOps = readBlogOpsSummary({
          blogConfigPath: opts.blogConfigPath,
          ledgerPath: opts.ledgerPath,
          siteOrigin: `https://${cfg.siteDomain}`,
        });
        const tier1Fn = opts.getTier1Status || optionalGetTier1Status;
        let tier1Status = null;
        if (typeof tier1Fn === "function") {
          try {
            tier1Status = await tier1Fn({ ledgerPath: opts.ledgerPath });
          } catch {
            tier1Status = null;
          }
        }
        const catalog = opts.blogPosts
          ? { posts: opts.blogPosts }
          : await fetchBlogCatalog(cfg.blogFeedUrl, fetchFn);
        const latestPost = (catalog.posts && catalog.posts[0]) || null;
        return appKit.sendJson(res, 200, {
          ok: true,
          directory: getDistributionDirectory({
            ...cfg,
            latestPost,
            posts: catalog.posts || [],
            tier1Status,
            blogOps,
          }),
        }, { req });
      }

      if (p === "/api/syndication/ping" && req.method === "POST") {
        const body = await appKit.readJsonBody(req).catch(() => ({}));
        const cfg = loadConfig(cfgOpts());
        const blogOps = readBlogOpsSummary({
          blogConfigPath: opts.blogConfigPath,
          ledgerPath: opts.ledgerPath,
          siteOrigin: `https://${cfg.siteDomain}`,
        });
        const report = await broadcastSyndication({
          siteDomain: cfg.siteDomain,
          blogIndexUrl: cfg.blogIndexUrl,
          blogRssUrl: cfg.blogRssUrl,
          blogFeedUrl: cfg.blogFeedUrl,
          indexNowKey: cfg.indexNowKey || blogOps.indexNowKey,
          postUrls: Array.isArray(body?.postUrls) ? body.postUrls : [],
          fetchFn,
        });
        return appKit.sendJson(res, 200, { ok: true, report }, { req });
      }

      if (req.method === "GET" || req.method === "HEAD") {
        return handleStatic(rawPath, req, res);
      }

      return appKit.sendJson(res, 404, { ok: false, error: "Not found" }, { req });
    } catch (err) {
      const code = err && err.statusCode ? err.statusCode : 500;
      return appKit.sendJson(res, code, { ok: false, error: err && err.message ? err.message : String(err) }, { req });
    }
  });

  async function start() {
    if (bus && typeof bus.start === "function") bus.start();
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "0.0.0.0", () => {
        server.removeListener("error", reject);
        resolve();
      });
    });
    const addr = server.address();
    return { port: addr ? addr.port : port, basePath };
  }

  async function stop() {
    if (bus && !opts.bus && typeof bus.stop === "function") bus.stop();
    await new Promise((resolve) => server.close(resolve));
  }

  return { server, start, stop };
}

if (require.main === module) {
  const app = createSitePulseApp();
  app.start().then((info) => {
    console.log(`[site-pulse] listening on :${info.port} (basePath=${info.basePath || "/"})`);
  });
}

module.exports = { createSitePulseApp };
