"use strict";

const crypto = require("crypto");
const fs = require("fs");

const MAX_READ_BYTES = 32 * 1024 * 1024;
const SESSION_GAP_MS = 30 * 60 * 1000;
const STATIC_EXT_RE = /\.(?:css|js|mjs|png|jpe?g|gif|ico|svg|webp|woff2?|ttf|eot|wasm|map|mp3|mp4|wav|ogg|webm|webmanifest|json\.map)$/i;
const MEDIA_EXT_RE = /\.(?:mp3|mp4|wav|ogg|webm)$/i;
const NOISE_PATH_RE = /^\/(?:_healthz$|api\/|waymark\/api\/|waymark\/auth\/|\.well-known\/|robots\.txt$|favicon\.ico$)/i;
const SCANNER_PATH_RE = /(?:wlwmanifest\.xml|xmlrpc\.php|wp-includes|wp-admin|wp-login|wp-content|\.php$|\.asp$|\.aspx$|\.msi$|\.env(?:\.|$)|\.pypirc$|\.netrc$|\.docker\/|\.git\/|config\.ya?ml$|\/\(X\(A\)\)|\/boaform|\/actuator|\/vendor\/phpunit|\/admin(?:\/|$)|cgi-bin|phpmyadmin|ScreenConnect)/i;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const IPV6_RE = /^[0-9a-f:]+$/i;

const REGION_NAMES = typeof Intl !== "undefined" && Intl.DisplayNames
  ? new Intl.DisplayNames(["en"], { type: "region" })
  : null;

const SECTION_LABELS = {
  blog: "Blog Articles",
  game: "Blink the End",
  waymark: "Waymark App",
  site: "Site Pages",
  feed: "Feeds & Sitemaps",
};

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function countryName(code) {
  const upper = String(code || "").trim().toUpperCase();
  if (!upper || upper === "-" || upper === "XX" || upper === "T1") return "Unknown";
  try {
    return (REGION_NAMES && REGION_NAMES.of(upper)) || upper;
  } catch {
    return upper;
  }
}

function classifyAgent(uaRaw) {
  const ua = String(uaRaw || "");
  if (!ua || ua === "-") return { isBot: false, botName: null, botCategory: null };
  const rules = [
    ["Googlebot", "search", /Googlebot|Google-InspectionTool|GoogleOther|AdsBot-Google|Mediapartners-Google/i],
    ["Bingbot", "search", /bingbot|msnbot|BingPreview/i],
    ["Applebot", "search", /Applebot/i],
    ["DuckDuckBot", "search", /DuckDuckBot/i],
    ["YandexBot", "search", /YandexBot/i],
    ["AI Bot (OpenAI)", "ai", /GPTBot|ChatGPT-User|OAI-SearchBot/i],
    ["AI Bot (Anthropic)", "ai", /ClaudeBot|Claude-Web|anthropic-ai/i],
    ["AI Bot (Perplexity)", "ai", /PerplexityBot/i],
    ["Security Scanner", "security", /Palo Alto Networks|Cortex-Xpanse|CensysInspect|Shodan|NetAPI|masscan|zgrab|ZoomEye/i],
    ["Feedly / RSS", "feed", /Feedly|Superfeedr|Feedbin|Inoreader|NewsBlur|Tiny Tiny RSS/i],
    ["Social Preview", "social", /Twitterbot|facebookexternalhit|LinkedInBot|Slackbot|Discordbot|TelegramBot|WhatsApp|Bluesky|Cardyb|Meta-ExternalAgent/i],
    ["SEO Crawler", "seo", /AhrefsBot|SemrushBot|MJ12bot|DotBot|Bytespider|CCBot/i],
    ["CLI / Monitor", "cli", /^(?:node$|undici|Waymark-SSR|curl\/|Wget\/)|python-requests|Go-http-client|HeadlessChrome|Playwright/i],
    ["Other Bot", "other", /bot\b|crawler|spider|slurp|archiver|fetcher/i],
  ];
  for (const [label, category, re] of rules) {
    if (re.test(ua)) return { isBot: true, botName: label, botCategory: category };
  }
  return { isBot: false, botName: null, botCategory: null };
}

function classifyDevice(uaRaw, isBot = false) {
  if (isBot) return { deviceType: "Bot", os: "Bot", browser: "Bot" };
  const ua = String(uaRaw || "");
  if (!ua || ua === "-") return { deviceType: "Unknown", os: "Unknown", browser: "Unknown" };

  let deviceType = "Desktop";
  if (/iPad|Tablet|PlayBook|Silk|(?:Android(?!.*Mobile))/i.test(ua)) {
    deviceType = "Tablet";
  } else if (/Mobile|iPhone|iPod|Android.*Mobile|Windows Phone|BlackBerry|Opera Mini/i.test(ua)) {
    deviceType = "Mobile";
  }

  let os = "Other";
  if (/iPhone|iPad|iPod/i.test(ua)) os = "iOS";
  else if (/Android/i.test(ua)) os = "Android";
  else if (/Windows/i.test(ua)) os = "Windows";
  else if (/Macintosh|Mac OS X/i.test(ua)) os = "macOS";
  else if (/CrOS/i.test(ua)) os = "ChromeOS";
  else if (/Linux|X11/i.test(ua)) os = "Linux";

  let browser = "Other";
  if (/Edg\//i.test(ua)) browser = "Edge";
  else if (/OPR\/|Opera/i.test(ua)) browser = "Opera";
  else if (/Firefox\/|FxiOS\//i.test(ua)) browser = "Firefox";
  else if (/CriOS\/|Chrome\/|Chromium\//i.test(ua)) browser = "Chrome";
  else if (/Safari\//i.test(ua)) browser = "Safari";

  return { deviceType, os, browser };
}

function classifyReferer(refRaw, siteDomain = "example.com") {
  const ref = String(refRaw || "").trim();
  if (!ref || ref === "-") return "Direct / Bookmark";
  let parsed;
  try {
    parsed = new URL(ref);
  } catch {
    return "Other";
  }
  const host = parsed.hostname.replace(/^www\./i, "").toLowerCase();
  if (!host || host === siteDomain.toLowerCase()) return "Internal Navigation";
  if (/google\./i.test(host) || host === "googleapis.com") return "Google Search / Discover";
  if (/(^|\.)bing\.com$|msn\.com$/i.test(host)) return "Bing / Microsoft Start";
  if (/duckduckgo\.com$/i.test(host)) return "DuckDuckGo";
  if (/search\.yahoo\.com$|yandex\./i.test(host)) return "Other Search";
  if (/bsky\.app$|bsky\.social$/i.test(host)) return "Bluesky";
  if (/news\.ycombinator\.com$/i.test(host)) return "Hacker News";
  if (/reddit\.com$|old\.reddit\.com$|redd\.it$/i.test(host)) return "Reddit";
  if (/^(t\.co|x\.com|twitter\.com)$/.test(host)) return "X / Twitter";
  if (/linkedin\.com$|lnkd\.in$/i.test(host)) return "LinkedIn";
  if (/youtube\.com$|youtu\.be$/i.test(host)) return "YouTube";
  if (/mastodon\.|fosstodon\.|hachyderm\./i.test(host)) return "Mastodon";
  if (/threads\.net$/i.test(host)) return "Threads";
  if (/lobste\.rs$/i.test(host)) return "Lobsters";
  if (/substack\.com$/i.test(host)) return "Substack";
  if (/github\.com$/i.test(host)) return "GitHub";
  if (/daily\.dev$/i.test(host)) return "daily.dev";
  if (/flipboard\.com$/i.test(host)) return "Flipboard";
  if (/feedly\.com$/i.test(host)) return "Feedly";
  if (/dev\.to$/i.test(host)) return "Dev.to";
  if (/hashnode\./i.test(host)) return "Hashnode";
  if (/medium\.com$/i.test(host)) return "Medium";
  if (/chatgpt\.com$|chat\.openai\.com$/i.test(host)) return "ChatGPT";
  if (/perplexity\.ai$/i.test(host)) return "Perplexity";
  if (/claude\.ai$/i.test(host)) return "Claude";
  return host;
}

function classifyChannel(refSource) {
  if (refSource === "Direct / Bookmark") return "Direct";
  if (refSource === "Internal Navigation") return "Internal";
  if (/Google Search|Bing|DuckDuckGo|Other Search/i.test(refSource)) return "Search";
  if (/Bluesky|Hacker News|Reddit|X \/ Twitter|LinkedIn|YouTube|Mastodon|Threads|Lobsters/i.test(refSource)) {
    return "Social & Communities";
  }
  if (/GitHub|daily\.dev|Dev\.to|Hashnode|Medium|Substack|Flipboard|Feedly/i.test(refSource)) {
    return "Developer Platforms";
  }
  if (/ChatGPT|Perplexity|Claude/i.test(refSource)) return "AI Assistants";
  return "Other Referral";
}

function classifyIngress(hostRaw, siteDomain = "example.com") {
  const host = String(hostRaw || "").trim().toLowerCase().replace(/:\d+$/, "").replace(/-+$/, "");
  if (!host) return "domain"; // Combined log format lacks Host field
  const cleanDomain = String(siteDomain || "example.com").toLowerCase().replace(/^www\./, "");
  if (host === cleanDomain || host === `www.${cleanDomain}` || host.endsWith(`.${cleanDomain}`)) {
    return "domain";
  }
  if (IPV4_RE.test(host) || (host.includes(":") && IPV6_RE.test(host)) || /\.comcast\.net$|\.verizon\.net$|\.att\.net$/i.test(host)) {
    return "direct-ip";
  }
  return "spoofed-host";
}

function statusGroupOf(code) {
  const n = Number(code) || 0;
  if (n >= 200 && n < 300) return "2xx";
  if (n >= 300 && n < 400) return "3xx";
  if (n >= 400 && n < 500) return "4xx";
  if (n >= 500) return "5xx";
  return "Other";
}

function parseCombinedTimestamp(tsRaw) {
  const m = String(tsRaw || "").match(/^(\d{2})\/([A-Za-z]{3})\/(\d{4}):(\d{2}:\d{2}:\d{2}) ([+-]\d{4})$/);
  if (!m) return null;
  const d = new Date(`${m[2]} ${m[1]} ${m[3]} ${m[4]} GMT${m[5]}`);
  return Number.isNaN(d.getTime()) ? null : d;
}

function parseLogLine(line) {
  const trimmed = String(line || "").trim();
  if (!trimmed) return null;

  // Format 1: pipe-delimited cf_analytics
  if (trimmed.includes("|") && /^\d{4}-\d{2}-\d{2}T/.test(trimmed)) {
    const parts = trimmed.split("|");
    if (parts.length >= 10) {
      const [ts, country, cfIp, remoteAddr, statusStr, bytesStr, method, hostPath, referer] = parts;
      const ua = parts.slice(9).join("|");
      const timestamp = new Date(ts);
      if (Number.isNaN(timestamp.getTime())) return null;
      const slashIdx = hostPath.indexOf("/");
      const host = (slashIdx >= 0 ? hostPath.slice(0, slashIdx) : hostPath).toLowerCase();
      const rawUrl = slashIdx >= 0 ? hostPath.slice(slashIdx) : "/";
      const qIdx = rawUrl.indexOf("?");
      const pathname = (qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl) || "/";
      const query = qIdx >= 0 ? rawUrl.slice(qIdx + 1) : "";
      return {
        timestamp,
        country: (country && country !== "-") ? country.toUpperCase() : "XX",
        ip: (cfIp && cfIp !== "-") ? cfIp : remoteAddr,
        status: parseInt(statusStr, 10) || 0,
        bytes: parseInt(bytesStr, 10) || 0,
        method,
        host,
        pathname,
        query,
        referer,
        ua,
      };
    }
  }

  // Format 2: standard nginx combined fallback
  const m = trimmed.match(/^(\S+) \S+ \S+ \[([^\]]+)\] "(\S+) (\S+) [^"]*" (\d{3}) (\d+|-) "([^"]*)" "([^"]*)"/);
  if (!m) return null;
  const timestamp = parseCombinedTimestamp(m[2]);
  if (!timestamp) return null;
  const qIdx = m[4].indexOf("?");
  return {
    timestamp,
    country: "XX",
    ip: m[1],
    status: parseInt(m[5], 10) || 0,
    bytes: m[6] === "-" ? 0 : (parseInt(m[6], 10) || 0),
    method: m[3],
    host: "",
    pathname: (qIdx >= 0 ? m[4].slice(0, qIdx) : m[4]) || "/",
    query: qIdx >= 0 ? m[4].slice(qIdx + 1) : "",
    referer: m[7],
    ua: m[8],
  };
}

function hashVisitor(ip, dayKey) {
  return crypto.createHash("sha256").update(`${dayKey}:${ip || "anon"}`).digest("hex").slice(0, 12);
}

function hashVisitorPersistent(ip) {
  return crypto.createHash("sha256").update(`sp-anon:${ip || "anon"}`).digest("hex").slice(0, 12);
}

function readTailUtf8(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return "";
  const stat = fs.statSync(filePath);
  if (stat.size <= 0) return "";
  if (stat.size <= MAX_READ_BYTES) {
    return fs.readFileSync(filePath, "utf8");
  }
  const fd = fs.openSync(filePath, "r");
  try {
    const buf = Buffer.allocUnsafe(MAX_READ_BYTES);
    fs.readSync(fd, buf, 0, MAX_READ_BYTES, stat.size - MAX_READ_BYTES);
    const text = buf.toString("utf8");
    const firstNewline = text.indexOf("\n");
    return firstNewline >= 0 ? text.slice(firstNewline + 1) : text;
  } finally {
    fs.closeSync(fd);
  }
}

function buildBuckets(range, now) {
  const buckets = new Map();
  if (range === "24h") {
    for (let i = 23; i >= 0; i--) {
      const d = new Date(now.getTime() - i * 60 * 60 * 1000);
      const key = d.toISOString().slice(0, 13) + ":00";
      buckets.set(key, { label: key, humans: 0, bots: 0, bytes: 0, uniques: new Set() });
    }
    return { buckets, getKey: (d) => d.toISOString().slice(0, 13) + ":00" };
  }
  const days = range === "30d" ? 30 : 7;
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now.getTime() - i * 24 * 60 * 60 * 1000);
    const key = d.toISOString().slice(0, 10);
    buckets.set(key, { label: key, humans: 0, bots: 0, bytes: 0, uniques: new Set() });
  }
  return { buckets, getKey: (d) => d.toISOString().slice(0, 10) };
}

function resolvePageMeta(pathname, titleMap = {}) {
  if (pathname === "/") return { title: "Swift Irons Home", isPost: false, type: "page", section: "site" };
  if (pathname === "/waymark.html") return { title: "Waymark Landing Page", isPost: false, type: "page", section: "site" };
  if (pathname === "/about.html") return { title: "About", isPost: false, type: "page", section: "site" };
  if (pathname === "/downloads.html") return { title: "Downloads", isPost: false, type: "page", section: "site" };
  if (pathname === "/privacy.html") return { title: "Privacy Policy", isPost: false, type: "page", section: "site" };
  if (pathname === "/blink-the-end" || pathname === "/blink-the-end/") {
    return { title: "Blink the End (Live Game)", isPost: false, type: "game", section: "game" };
  }
  if (pathname.startsWith("/blink-the-end/")) {
    return { title: pathname, isPost: false, type: "game", section: "game" };
  }
  if (pathname === "/waymark/" || pathname === "/waymark") {
    return { title: "Waymark App", isPost: false, type: "page", section: "waymark" };
  }
  const postMatch = pathname.match(/\/public\/[^/]+\/post\/([a-zA-Z0-9_-]+)/);
  if (postMatch && titleMap[postMatch[1]]) {
    return { title: titleMap[postMatch[1]], isPost: true, type: "post", section: "blog" };
  }
  if (postMatch) return { title: pathname, isPost: true, type: "post", section: "blog" };
  if (/\/public\/[^/]+\/?$/.test(pathname)) {
    return { title: "Waymark Public Blog Index", isPost: false, type: "page", section: "blog" };
  }
  if (/\/(sitemap|news-sitemap)\.xml$/.test(pathname)) {
    return { title: `Sitemap (${pathname.split("/").pop()})`, isPost: false, type: "feed", section: "feed" };
  }
  if (/\/(rss\.xml|feed\.json)$/.test(pathname)) {
    return { title: `Blog Feed (${pathname.split("/").pop()})`, isPost: false, type: "feed", section: "feed" };
  }
  if (pathname.startsWith("/waymark/")) {
    return { title: pathname, isPost: false, type: "page", section: "waymark" };
  }
  return { title: pathname, isPost: false, type: "page", section: "site" };
}

function pctDelta(cur, prev) {
  if (!prev) return cur > 0 ? 100 : 0;
  return Math.round(((cur - prev) / prev) * 1000) / 10;
}

function normalizeSlice(slice = {}) {
  const s = slice && typeof slice === "object" ? slice : {};
  const out = {};
  for (const k of ["section", "country", "referrer", "path", "device", "statusGroup", "ingress", "bucket", "q"]) {
    const val = String(s[k] || "").trim();
    if (val) out[k] = val;
  }
  return out;
}

function matchesSlice(rec, slice) {
  if (slice.section && rec.meta.section !== slice.section) return false;
  if (slice.country && rec.entry.country !== slice.country.toUpperCase()) return false;
  if (slice.referrer) {
    const target = slice.referrer.toLowerCase();
    if (rec.refSource.toLowerCase() !== target && (!rec.agent.botName || rec.agent.botName.toLowerCase() !== target)) {
      return false;
    }
  }
  if (slice.path && rec.entry.pathname !== slice.path) return false;
  if (slice.device && rec.device.deviceType.toLowerCase() !== slice.device.toLowerCase()) return false;
  if (slice.statusGroup && statusGroupOf(rec.entry.status) !== slice.statusGroup) return false;
  if (slice.ingress && rec.ingress !== slice.ingress) return false;
  if (slice.bucket && rec.bucketKey !== slice.bucket) return false;
  if (slice.q) {
    const q = slice.q.toLowerCase();
    const hay = `${rec.entry.pathname} ${rec.meta.title} ${rec.refSource} ${rec.countryLabel} ${rec.agent.botName || ""}`.toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

function buildHeatmapGrid() {
  return Array.from({ length: 7 }, () => Array(24).fill(0));
}

function parseUtm(query) {
  if (!query || !query.includes("utm_")) return null;
  try {
    const params = new URLSearchParams(query);
    const source = params.get("utm_source") || "";
    const campaign = params.get("utm_campaign") || "";
    const medium = params.get("utm_medium") || "";
    if (!source && !campaign) return null;
    return { source: source || "(none)", campaign: campaign || "(none)", medium: medium || "(none)" };
  } catch {
    return null;
  }
}

function computeSessions(humanEvents, siteDomain) {
  const byVisitor = new Map();
  for (const ev of humanEvents) {
    let list = byVisitor.get(ev.persistentId);
    if (!list) {
      list = [];
      byVisitor.set(ev.persistentId, list);
    }
    list.push(ev);
  }

  let totalSessions = 0;
  let bounceSessions = 0;
  let totalPages = 0;
  let totalDurationSec = 0;
  let returningVisitors = 0;
  let multiPageSessions = 0;
  const depthCounts = { "1 page": 0, "2-3 pages": 0, "4-9 pages": 0, "10+ pages": 0 };
  const landing = new Map();
  const exiting = new Map();
  const transitions = new Map();

  for (const events of byVisitor.values()) {
    events.sort((a, b) => a.tsMs - b.tsMs);
    const sessions = [];
    let cur = [events[0]];
    for (let i = 1; i < events.length; i++) {
      if (events[i].tsMs - events[i - 1].tsMs > SESSION_GAP_MS) {
        sessions.push(cur);
        cur = [events[i]];
      } else {
        cur.push(events[i]);
      }
    }
    sessions.push(cur);
    if (sessions.length >= 2) returningVisitors++;

    for (const sess of sessions) {
      totalSessions++;
      const n = sess.length;
      totalPages += n;
      if (n === 1) {
        bounceSessions++;
        depthCounts["1 page"]++;
      } else {
        multiPageSessions++;
        if (n <= 3) depthCounts["2-3 pages"]++;
        else if (n <= 9) depthCounts["4-9 pages"]++;
        else depthCounts["10+ pages"]++;
      }
      totalDurationSec += Math.max(0, Math.round((sess[n - 1].tsMs - sess[0].tsMs) / 1000));

      const lp = sess[0];
      const lPrev = landing.get(lp.path) || { path: lp.path, title: lp.title, sessions: 0 };
      lPrev.sessions++;
      landing.set(lp.path, lPrev);

      const ep = sess[n - 1];
      const ePrev = exiting.get(ep.path) || { path: ep.path, title: ep.title, sessions: 0 };
      ePrev.sessions++;
      exiting.set(ep.path, ePrev);

      for (let i = 1; i < n; i++) {
        if (sess[i - 1].path === sess[i].path) continue;
        const key = `${sess[i - 1].path}|||${sess[i].path}`;
        const tPrev = transitions.get(key) || {
          fromPath: sess[i - 1].path,
          fromTitle: sess[i - 1].title,
          toPath: sess[i].path,
          toTitle: sess[i].title,
          count: 0,
        };
        tPrev.count++;
        transitions.set(key, tPrev);
      }
    }
  }

  return {
    totalSessions,
    bounceRatePct: totalSessions > 0 ? Math.round((bounceSessions / totalSessions) * 1000) / 10 : 0,
    avgPagesPerSession: totalSessions > 0 ? Math.round((totalPages / totalSessions) * 100) / 100 : 0,
    avgDurationSec: totalSessions > 0 ? Math.round(totalDurationSec / totalSessions) : 0,
    returningVisitors,
    multiPageSessions,
    depthBuckets: Object.entries(depthCounts).map(([label, count]) => ({ label, count })),
    landingPages: [...landing.values()].sort((a, b) => b.sessions - a.sessions).slice(0, 10),
    exitPages: [...exiting.values()].sort((a, b) => b.sessions - a.sessions).slice(0, 10),
    transitions: [...transitions.values()].sort((a, b) => b.count - a.count).slice(0, 12),
    siteDomain,
  };
}

/**
 * Parse nginx analytics logs (cf_analytics or combined fallback) into multi-perspective visitor metrics.
 * @param {Object} opts
 * @returns {Object}
 */
function parseOriginLogs({
  logPath = "",
  logText = null,
  range = "7d",
  filter = "all",
  siteDomain = "example.com",
  titleMap = {},
  blogPosts = [],
  slice = {},
  now = new Date(),
} = {}) {
  const raw = typeof logText === "string" ? logText : readTailUtf8(logPath);
  const windowMs = range === "24h"
    ? 24 * 60 * 60 * 1000
    : (range === "30d" ? 30 : 7) * 24 * 60 * 60 * 1000;
  const cutoffMs = now.getTime() - windowMs;
  const prevCutoffMs = cutoffMs - windowMs;
  const activeSlice = normalizeSlice(slice);

  const { buckets, getKey } = buildBuckets(range, now);
  const uniqueVisitors = new Set();
  const prevUniques = new Set();
  const pages = new Map();
  const postStats = new Map();
  const referrers = new Map();
  const channels = new Map();
  const countries = new Map();
  const crawlers = new Map();
  const sectionMap = new Map();
  const deviceTypes = new Map();
  const browsers = new Map();
  const operatingSystems = new Map();
  const statusGroups = new Map();
  const statusCodes = new Map();
  const errorPaths = new Map();
  const ingressMap = new Map([
    ["domain", { id: "domain", label: `Canonical (${siteDomain})`, requests: 0, humanViews: 0 }],
    ["direct-ip", { id: "direct-ip", label: "Direct IP / Bypass", requests: 0, humanViews: 0 }],
    ["spoofed-host", { id: "spoofed-host", label: "Spoofed / Other Host", requests: 0, humanViews: 0 }],
  ]);
  const campaignsMap = new Map();
  const humanHeatmap = buildHeatmapGrid();
  const botHeatmap = buildHeatmapGrid();
  const humanSessionEvents = [];
  const recentVisits = [];

  let totalRequests = 0;
  let pageViews = 0;
  let humanViews = 0;
  let botHits = 0;
  let bytes = 0;
  let mediaRangeHits = 0;
  let mediaRangeBytes = 0;

  let prevTotalRequests = 0;
  let prevHumanViews = 0;
  let prevBotHits = 0;

  const ensureSection = (id) => {
    let sec = sectionMap.get(id);
    if (!sec) {
      sec = { id, label: SECTION_LABELS[id] || id, humanViews: 0, uniques: new Set(), botHits: 0, bytes: 0 };
      sectionMap.set(id, sec);
    }
    return sec;
  };

  for (const line of raw.split("\n")) {
    const entry = parseLogLine(line);
    if (!entry) continue;
    const tsMs = entry.timestamp.getTime();
    if (tsMs < prevCutoffMs || tsMs > now.getTime() + 5 * 60 * 1000) continue;
    if (NOISE_PATH_RE.test(entry.pathname)) continue;

    const isScanner = SCANNER_PATH_RE.test(entry.pathname);
    const isAsset = STATIC_EXT_RE.test(entry.pathname);
    const agent = classifyAgent(entry.ua);
    const device = classifyDevice(entry.ua, agent.isBot);
    const refSource = classifyReferer(entry.referer, siteDomain);
    const ingress = classifyIngress(entry.host, siteDomain);
    const meta = isScanner
      ? { title: entry.pathname, isPost: false, type: "scanner", section: "site" }
      : resolvePageMeta(entry.pathname, titleMap);
    const bucketKey = getKey(entry.timestamp);
    const cLabel = countryName(entry.country);

    // Previous period comparison (same slice except bucket)
    if (tsMs < cutoffMs) {
      if (activeSlice.ingress && ingress !== activeSlice.ingress) continue;
      if (activeSlice.section && meta.section !== activeSlice.section) continue;
      if (activeSlice.country && entry.country !== activeSlice.country.toUpperCase()) continue;
      prevTotalRequests++;
      if (isScanner) {
        prevBotHits++;
      } else if (!isAsset) {
        if (agent.isBot) prevBotHits++;
        else {
          prevHumanViews++;
          prevUniques.add(hashVisitor(entry.ip, entry.timestamp.toISOString().slice(0, 10)));
        }
      }
      continue;
    }

    const rec = { entry, agent, device, refSource, ingress, meta, bucketKey, countryLabel: cLabel };
    if (!matchesSlice(rec, activeSlice)) continue;

    totalRequests++;
    bytes += entry.bytes;
    const ingEntry = ingressMap.get(ingress);
    if (ingEntry) ingEntry.requests++;

    const sCodeStr = String(entry.status || 0);
    statusCodes.set(sCodeStr, (statusCodes.get(sCodeStr) || 0) + 1);
    const sGroup = statusGroupOf(entry.status);
    statusGroups.set(sGroup, (statusGroups.get(sGroup) || 0) + 1);

    if (entry.status === 206 || MEDIA_EXT_RE.test(entry.pathname)) {
      mediaRangeHits++;
      mediaRangeBytes += entry.bytes;
    }

    if (entry.status >= 400) {
      const errKey = `${entry.status}:${entry.pathname}`;
      const ep = errorPaths.get(errKey) || { path: entry.pathname, status: entry.status, count: 0, isScanner };
      ep.count++;
      errorPaths.set(errKey, ep);
    }

    if (isScanner) {
      const cPrev = crawlers.get("Vulnerability Scanner") || {
        name: "Vulnerability Scanner",
        category: "security",
        hits: 0,
        lastSeen: entry.timestamp.toISOString(),
      };
      cPrev.hits++;
      cPrev.lastSeen = entry.timestamp.toISOString();
      crawlers.set("Vulnerability Scanner", cPrev);
      continue;
    }

    const secObj = ensureSection(meta.section);
    secObj.bytes += entry.bytes;

    if (agent.isBot) {
      const cPrev = crawlers.get(agent.botName) || {
        name: agent.botName,
        category: agent.botCategory || "other",
        hits: 0,
        lastSeen: entry.timestamp.toISOString(),
      };
      cPrev.hits++;
      cPrev.lastSeen = entry.timestamp.toISOString();
      crawlers.set(agent.botName, cPrev);
    }

    if (isAsset) continue;
    if (filter === "human" && agent.isBot) continue;
    if (filter === "bot" && !agent.isBot) continue;

    pageViews++;
    const dayIdx = entry.timestamp.getUTCDay();
    const hourIdx = entry.timestamp.getUTCHours();

    if (agent.isBot) {
      botHits++;
      secObj.botHits++;
      botHeatmap[dayIdx][hourIdx]++;
    } else {
      humanViews++;
      secObj.humanViews++;
      if (ingEntry) ingEntry.humanViews++;
      humanHeatmap[dayIdx][hourIdx]++;
    }

    const dayKey = entry.timestamp.toISOString().slice(0, 10);
    const visitorId = hashVisitor(entry.ip, dayKey);
    const persistentId = hashVisitorPersistent(entry.ip);
    if (!agent.isBot) {
      uniqueVisitors.add(visitorId);
      secObj.uniques.add(visitorId);
      humanSessionEvents.push({
        persistentId,
        tsMs,
        path: entry.pathname,
        title: meta.title,
      });
    }

    const bucket = buckets.get(bucketKey);
    if (bucket) {
      bucket.bytes += entry.bytes;
      if (agent.isBot) bucket.bots++;
      else {
        bucket.humans++;
        bucket.uniques.add(visitorId);
      }
    }

    const prevPage = pages.get(entry.pathname) || {
      path: entry.pathname,
      title: meta.title,
      isPost: meta.isPost,
      type: meta.type,
      section: meta.section,
      views: 0,
      humanViews: 0,
      bytes: 0,
      uniques: new Set(),
    };
    prevPage.views++;
    prevPage.bytes += entry.bytes;
    if (!agent.isBot) {
      prevPage.humanViews++;
      prevPage.uniques.add(visitorId);
    }
    pages.set(entry.pathname, prevPage);

    const postMatch = entry.pathname.match(/\/public\/[^/]+\/post\/([a-zA-Z0-9_-]+)/);
    if (postMatch) {
      const pId = postMatch[1];
      const ps = postStats.get(pId) || {
        humanViews: 0,
        uniques: new Set(),
        crawlerHits: 0,
        crawlersSeen: new Set(),
        refs: new Map(),
        countries: new Map(),
        lastVisited: "",
      };
      if (agent.isBot) {
        ps.crawlerHits++;
        if (agent.botName !== "CLI / Monitor") ps.crawlersSeen.add(agent.botName);
      } else {
        ps.humanViews++;
        ps.uniques.add(visitorId);
        ps.refs.set(refSource, (ps.refs.get(refSource) || 0) + 1);
        ps.countries.set(entry.country, (ps.countries.get(entry.country) || 0) + 1);
        if (!ps.lastVisited || entry.timestamp.toISOString() > ps.lastVisited) {
          ps.lastVisited = entry.timestamp.toISOString();
        }
      }
      postStats.set(pId, ps);
    }

    if (!agent.isBot) {
      referrers.set(refSource, (referrers.get(refSource) || 0) + 1);
      const ch = classifyChannel(refSource);
      channels.set(ch, (channels.get(ch) || 0) + 1);

      const cCode = entry.country;
      const cEntry = countries.get(cCode) || { code: cCode, name: cLabel, visits: 0 };
      cEntry.visits++;
      countries.set(cCode, cEntry);

      deviceTypes.set(device.deviceType, (deviceTypes.get(device.deviceType) || 0) + 1);
      browsers.set(device.browser, (browsers.get(device.browser) || 0) + 1);
      operatingSystems.set(device.os, (operatingSystems.get(device.os) || 0) + 1);

      const utm = parseUtm(entry.query);
      if (utm) {
        const uk = `${utm.source}|${utm.campaign}|${utm.medium}`;
        const uPrev = campaignsMap.get(uk) || { ...utm, hits: 0 };
        uPrev.hits++;
        campaignsMap.set(uk, uPrev);
      }
    }

    recentVisits.push({
      time: entry.timestamp.toISOString(),
      path: entry.pathname,
      title: meta.title,
      section: meta.section,
      country: entry.country,
      countryName: cLabel,
      source: agent.isBot ? agent.botName : refSource,
      deviceType: device.deviceType,
      browser: device.browser,
      os: device.os,
      ingress,
      host: entry.host,
      bytes: entry.bytes,
      status: entry.status,
      isBot: agent.isBot,
    });
  }

  const series = [...buckets.values()].map((b) => ({
    label: b.label,
    humans: b.humans,
    bots: b.bots,
    bytes: b.bytes,
    uniques: b.uniques.size,
  }));

  const blogArticles = (blogPosts || []).map((post) => {
    const st = postStats.get(post.docId);
    const topReferrers = st
      ? [...st.refs.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([source, count]) => ({ source, count }))
      : [];
    const topCountries = st
      ? [...st.countries.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([code, count]) => ({ code, name: countryName(code), count }))
      : [];
    return {
      docId: post.docId,
      title: post.title,
      url: post.url,
      path: post.path,
      category: post.category || "",
      datePublished: post.datePublished || "",
      hasContent: Boolean(post.hasContent),
      humanViews: st ? st.humanViews : 0,
      uniqueVisitors: st ? st.uniques.size : 0,
      crawlerHits: st ? st.crawlerHits : 0,
      crawlersSeen: st ? [...st.crawlersSeen] : [],
      topReferrers,
      topCountries,
      lastVisited: st ? st.lastVisited : "",
    };
  });

  const sections = Object.keys(SECTION_LABELS)
    .map((id) => {
      const s = sectionMap.get(id);
      return {
        id,
        label: SECTION_LABELS[id],
        humanViews: s ? s.humanViews : 0,
        uniqueVisitors: s ? s.uniques.size : 0,
        botHits: s ? s.botHits : 0,
        bytes: s ? s.bytes : 0,
      };
    });

  const maxGrid = (grid) => {
    let m = 0;
    for (const row of grid) for (const v of row) if (v > m) m = v;
    return m;
  };

  const toSortedKV = (map, keyName = "name") =>
    [...map.entries()]
      .map(([k, count]) => ({ [keyName]: k, count }))
      .sort((a, b) => b.count - a.count);

  const curUniques = uniqueVisitors.size;
  const prevUniquesCount = prevUniques.size;

  return {
    available: raw.length > 0,
    logPath,
    activeSlice,
    summary: {
      totalRequests,
      pageViews,
      humanViews,
      botHits,
      uniqueVisitors: curUniques,
      bytes,
    },
    comparison: {
      prevHumanViews,
      prevUniqueVisitors: prevUniquesCount,
      prevBotHits,
      prevTotalRequests,
      deltas: {
        humanViewsPct: pctDelta(humanViews, prevHumanViews),
        uniqueVisitorsPct: pctDelta(curUniques, prevUniquesCount),
        botHitsPct: pctDelta(botHits, prevBotHits),
        totalRequestsPct: pctDelta(totalRequests, prevTotalRequests),
      },
    },
    series,
    sections,
    blogArticles,
    topPages: [...pages.values()]
      .map((p) => ({ ...p, uniqueVisitors: p.uniques.size, uniques: undefined }))
      .sort((a, b) => b.humanViews - a.humanViews || b.views - a.views)
      .slice(0, 25),
    referrers: [...referrers.entries()]
      .map(([source, count]) => ({ source, count, channel: classifyChannel(source) }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 20),
    channels: toSortedKV(channels, "channel"),
    countries: [...countries.values()]
      .sort((a, b) => b.visits - a.visits)
      .slice(0, 25),
    crawlers: [...crawlers.values()]
      .sort((a, b) => b.hits - a.hits),
    devices: {
      types: toSortedKV(deviceTypes, "label"),
      browsers: toSortedKV(browsers, "label").slice(0, 10),
      operatingSystems: toSortedKV(operatingSystems, "label").slice(0, 10),
    },
    heatmap: {
      days: DAY_NAMES,
      hours: Array.from({ length: 24 }, (_, i) => i),
      humans: humanHeatmap,
      bots: botHeatmap,
      maxHuman: maxGrid(humanHeatmap),
      maxBot: maxGrid(botHeatmap),
    },
    sessions: computeSessions(humanSessionEvents, siteDomain),
    health: {
      statusGroups: ["2xx", "3xx", "4xx", "5xx", "Other"]
        .filter((g) => statusGroups.has(g))
        .map((group) => ({ group, count: statusGroups.get(group) })),
      statusCodes: toSortedKV(statusCodes, "code").slice(0, 12),
      topErrors: [...errorPaths.values()]
        .sort((a, b) => b.count - a.count)
        .slice(0, 20),
      ingress: [...ingressMap.values()],
      mediaRangeHits,
      mediaRangeBytes,
      bandwidthBySection: sections
        .map((s) => ({ id: s.id, label: s.label, bytes: s.bytes }))
        .sort((a, b) => b.bytes - a.bytes),
    },
    campaigns: [...campaignsMap.values()].sort((a, b) => b.hits - a.hits).slice(0, 15),
    recentVisits: recentVisits.slice(-100).reverse(),
  };
}

/**
 * Build a focused deep-dive drilldown for a single post, page, country, referrer, section, device, or crawler.
 * @param {Object} opts
 * @returns {Object}
 */
function buildDrilldown({
  logPath = "",
  logText = null,
  type = "section",
  value = "",
  range = "7d",
  filter = "all",
  ingress = "",
  siteDomain = "example.com",
  titleMap = {},
  blogPosts = [],
  now = new Date(),
} = {}) {
  const targetVal = String(value || "").trim();
  const slice = {};
  if (ingress) slice.ingress = ingress;

  if (type === "section") slice.section = targetVal;
  else if (type === "country") slice.country = targetVal.toUpperCase();
  else if (type === "referrer") slice.referrer = targetVal;
  else if (type === "device") slice.device = targetVal;
  else if (type === "page") slice.path = targetVal;
  else if (type === "crawler") slice.referrer = targetVal;
  else if (type === "post") {
    const matchedPost = (blogPosts || []).find((p) => p.docId === targetVal || p.path === targetVal);
    if (matchedPost && matchedPost.path) {
      slice.path = matchedPost.path;
    } else if (/^\/waymark\/public\//.test(targetVal)) {
      slice.path = targetVal;
    } else {
      slice.q = targetVal;
    }
  }

  const effectiveFilter = type === "crawler" ? "bot" : filter;
  const report = parseOriginLogs({
    logPath,
    logText,
    range,
    filter: effectiveFilter,
    siteDomain,
    titleMap,
    blogPosts,
    slice,
    now,
  });

  const matchedPost = type === "post"
    ? (blogPosts || []).find((p) => p.docId === targetVal || p.path === targetVal)
    : null;

  return {
    type,
    value: targetVal,
    label: matchedPost
      ? matchedPost.title
      : type === "country"
        ? `${countryName(targetVal)} (${targetVal.toUpperCase()})`
        : type === "section"
          ? SECTION_LABELS[targetVal] || targetVal
          : titleMap[targetVal] || targetVal,
    summary: report.summary,
    series: report.series,
    referrers: report.referrers.slice(0, 10),
    countries: report.countries.slice(0, 10),
    devices: report.devices,
    topPages: report.topPages.slice(0, 12),
    statusCodes: report.health.statusCodes.slice(0, 8),
    crawlers: report.crawlers.slice(0, 10),
    recentVisits: report.recentVisits.slice(0, 30),
  };
}

let _catalogCache = { at: 0, data: { titleMap: {}, posts: [] } };

/**
 * Fetch post docId -> title mapping and full published post catalog from JSON Feed (cached 5m).
 * @param {string} blogFeedUrl
 * @param {Function} [fetchFn]
 * @returns {Promise<{ titleMap: Object, posts: Array }>}
 */
async function fetchBlogCatalog(blogFeedUrl, fetchFn = globalThis.fetch) {
  if (!blogFeedUrl) return { titleMap: {}, posts: [] };
  if ((Date.now() - _catalogCache.at) < 5 * 60 * 1000) return _catalogCache.data;
  try {
    const res = await fetchFn(blogFeedUrl, {
      signal: AbortSignal.timeout ? AbortSignal.timeout(5000) : undefined,
    });
    if (!res.ok) return _catalogCache.data;
    const feed = await res.json();
    const titleMap = {};
    const posts = [];
    for (const item of feed.items || []) {
      const m = String(item.url || "").match(/\/public\/[^/]+\/post\/([a-zA-Z0-9_-]+)/);
      if (m && item.title) {
        const docId = m[1];
        titleMap[docId] = item.title;
        let pathname = "";
        try {
          pathname = new URL(item.url).pathname;
        } catch { /* ignore */ }
        posts.push({
          docId,
          title: item.title,
          url: item.url,
          path: pathname,
          category: Array.isArray(item.tags) && item.tags[0] ? item.tags[0] : "",
          datePublished: item.date_published || "",
          hasContent: Boolean(item.content_html && item.content_html.length > 0),
        });
      }
    }
    const data = { titleMap, posts };
    _catalogCache = { at: Date.now(), data };
    return data;
  } catch {
    return _catalogCache.data;
  }
}

async function fetchBlogTitleMap(blogFeedUrl, fetchFn = globalThis.fetch) {
  const cat = await fetchBlogCatalog(blogFeedUrl, fetchFn);
  return cat.titleMap;
}

module.exports = {
  parseOriginLogs,
  buildDrilldown,
  fetchBlogTitleMap,
  fetchBlogCatalog,
  classifyAgent,
  classifyDevice,
  classifyReferer,
  classifyChannel,
  classifyIngress,
  resolvePageMeta,
  countryName,
};
