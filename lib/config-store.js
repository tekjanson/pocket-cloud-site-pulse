"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

const DEFAULT_CONFIG_PATH = path.join(os.homedir(), ".cluster", "site-pulse-config.json");

function readPersistedConfig(configPath = DEFAULT_CONFIG_PATH) {
  try {
    if (!fs.existsSync(configPath)) return {};
    const parsed = JSON.parse(fs.readFileSync(configPath, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Load effective Site Pulse configuration by merging env defaults and persisted settings.
 * @param {{ env?: NodeJS.ProcessEnv, configPath?: string }} [opts]
 * @returns {Object}
 */
function loadConfig(opts = {}) {
  const env = opts.env || process.env;
  const configPath = opts.configPath || env.SITE_PULSE_CONFIG_PATH || DEFAULT_CONFIG_PATH;
  const saved = readPersistedConfig(configPath);
  return {
    configPath,
    cfApiToken: String(saved.cfApiToken || env.CF_API_TOKEN || "").trim(),
    cfZoneId: String(saved.cfZoneId || env.CF_ZONE_ID || "").trim(),
    siteDomain: String(saved.siteDomain || env.SITE_DOMAIN || "example.com").trim(),
    nginxLogPath: String(
      saved.nginxLogPath || env.NGINX_LOG_PATH || ""
    ).trim(),
    blogFeedUrl: String(
      saved.blogFeedUrl ||
        env.BLOG_FEED_URL ||
        ""
    ).trim(),
    blogRssUrl: String(
      saved.blogRssUrl ||
        env.BLOG_RSS_URL ||
        ""
    ).trim(),
    blogIndexUrl: String(
      saved.blogIndexUrl ||
        env.BLOG_INDEX_URL ||
        "#"
    ).trim(),
    indexNowKey: String(saved.indexNowKey || env.INDEXNOW_KEY || "").trim(),
  };
}

function maskToken(token) {
  const s = String(token || "").trim();
  if (!s) return "";
  if (s.length <= 6) return "••••";
  return `••••${s.slice(-4)}`;
}

/**
 * Return public-safe config with Cloudflare token masked.
 * @param {{ env?: NodeJS.ProcessEnv, configPath?: string }} [opts]
 * @returns {Object}
 */
function getPublicConfig(opts = {}) {
  const cfg = loadConfig(opts);
  return {
    cfConfigured: Boolean(cfg.cfApiToken),
    cfTokenMask: maskToken(cfg.cfApiToken),
    cfZoneId: cfg.cfZoneId,
    siteDomain: cfg.siteDomain,
    nginxLogPath: cfg.nginxLogPath,
    blogFeedUrl: cfg.blogFeedUrl,
    blogRssUrl: cfg.blogRssUrl,
    blogIndexUrl: cfg.blogIndexUrl,
    indexNowConfigured: Boolean(cfg.indexNowKey),
  };
}

/**
 * Persist updated settings safely with mode 0600, keeping existing cfApiToken if left blank.
 * @param {Object} patch
 * @param {{ env?: NodeJS.ProcessEnv, configPath?: string }} [opts]
 * @returns {Object} public config after save
 */
function saveConfig(patch = {}, opts = {}) {
  const env = opts.env || process.env;
  const configPath = opts.configPath || env.SITE_PULSE_CONFIG_PATH || DEFAULT_CONFIG_PATH;
  const current = readPersistedConfig(configPath);
  const next = { ...current };

  if (typeof patch.cfApiToken === "string" && patch.cfApiToken.trim()) {
    next.cfApiToken = patch.cfApiToken.trim();
  }
  const fields = ["cfZoneId", "siteDomain", "nginxLogPath", "blogFeedUrl", "blogRssUrl", "blogIndexUrl", "indexNowKey"];
  for (const key of fields) {
    if (typeof patch[key] === "string") {
      const val = patch[key].trim();
      if (val) next[key] = val;
      else delete next[key];
    }
  }

  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
  try {
    fs.chmodSync(configPath, 0o600);
  } catch { /* ignore */ }
  return getPublicConfig(opts);
}

module.exports = {
  loadConfig,
  getPublicConfig,
  saveConfig,
  maskToken,
};
