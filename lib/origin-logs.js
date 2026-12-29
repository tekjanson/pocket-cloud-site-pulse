"use strict";

const crypto = require("crypto");
const fs = require("fs");

const MAX_READ_BYTES = 8 * 1024 * 1024;
const STATIC_EXT_RE = /\.(?:css|js|mjs|png|jpe?g|gif|ico|svg|webp|woff2?|ttf|eot|wasm|map)$/i;
const NOISE_PATH_RE = /^\/(?:_healthz$|api\/|waymark\/api\/|waymark\/auth\/|\.well-known\/|robots\.txt$|favicon\.ico$)/i;
const SCANNER_PATH_RE = /(?:wlwmanifest\.xml|xmlrpc\.php|wp-includes|wp-admin|wp-login|wp-content|\.php$|\.asp$|\.aspx$|\.msi$|\.env$|\.git\/|cgi-bin|phpmyadmin|ScreenConnect)/i;
const REGION_NAMES = typeof Intl !== "undefined" && Intl.DisplayNames
  ? new Intl.DisplayNames(["en"], { type: "region" })
  : null;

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
  if (!ua || ua === "-") return { isBot: false, botName: null };
  const rules = [
    ["Googlebot", /Googlebot|Google-InspectionTool|GoogleOther|AdsBot-Google|Mediapartners-Google/i],
    ["Bingbot", /bingbot|msnbot|BingPreview/i],
    ["Applebot", /Applebot/i],
    ["DuckDuckBot", /DuckDuckBot/i],
    ["Feedly / RSS", /Feedly|Superfeedr|Feedbin|Inoreader|NewsBlur|Tiny Tiny RSS/i],
    ["YandexBot", /YandexBot/i],
    ["Social Preview", /Twitterbot|facebookexternalhit|LinkedInBot|Slackbot|Discordbot|TelegramBot|WhatsApp/i],
    ["SEO Crawler", /AhrefsBot|SemrushBot|MJ12bot|DotBot|Bytespider|GPTBot|ClaudeBot|CCBot/i],
    ["CLI / Monitor", /^(?:node$|undici|Waymark-SSR|curl\/|Wget\/)|python-requests|Go-http-client|HeadlessChrome|Playwright/i],
    ["Other Bot", /bot\b|crawler|spider|slurp|archiver|fetcher/i],
  ];
  for (const [label, re] of rules) {
    if (re.test(ua)) return { isBot: true, botName: label };
  }
  return { isBot: false, botName: null };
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
  if (/news\.ycombinator\.com$/i.test(host)) return "Hacker News";
  if (/reddit\.com$|old\.reddit\.com$|redd\.it$/i.test(host)) return "Reddit";
  if (/^(t\.co|x\.com|twitter\.com)$/.test(host)) return "X / Twitter";
  if (/linkedin\.com$|lnkd\.in$/i.test(host)) return "LinkedIn";
  if (/github\.com$/i.test(host)) return "GitHub";
  if (/daily\.dev$/i.test(host)) return "daily.dev";
  if (/flipboard\.com$/i.test(host)) return "Flipboard";
  if (/feedly\.com$/i.test(host)) return "Feedly";
  if (/dev\.to$/i.test(host)) return "Dev.to";
  if (/hashnode\./i.test(host)) return "Hashnode";
  if (/medium\.com$/i.test(host)) return "Medium";
  return host;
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
      const rawUrl = slashIdx >= 0 ? hostPath.slice(slashIdx) : "/";
      const pathname = rawUrl.split("?")[0] || "/";
      return {
        timestamp,
        country: (country && country !== "-") ? country.toUpperCase() : "XX",
        ip: (cfIp && cfIp !== "-") ? cfIp : remoteAddr,
        status: parseInt(statusStr, 10) || 0,
        bytes: parseInt(bytesStr, 10) || 0,
        method,
        pathname,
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
  return {
    timestamp,
    country: "XX",
    ip: m[1],
    status: parseInt(m[5], 10) || 0,
    bytes: m[6] === "-" ? 0 : (parseInt(m[6], 10) || 0),
    method: m[3],
    pathname: m[4].split("?")[0] || "/",
    referer: m[7],
    ua: m[8],
  };
}

function hashVisitor(ip, dayKey) {
  return crypto.createHash("sha256").update(`${dayKey}:${ip || "anon"}`).digest("hex").slice(0, 12);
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
      buckets.set(key, { label: key, humans: 0, bots: 0, uniques: new Set() });
    }
    return { buckets, getKey: (d) => d.toISOString().slice(0, 13) + ":00" };
  }
  const days = range === "30d" ? 30 : 7;
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now.getTime() - i * 24 * 60 * 60 * 1000);
    const key = d.toISOString().slice(0, 10);
    buckets.set(key, { label: key, humans: 0, bots: 0, uniques: new Set() });
  }
  return { buckets, getKey: (d) => d.toISOString().slice(0, 10) };
}

function resolvePageMeta(pathname, titleMap) {
  if (pathname === "/") return { title: "Swift Irons Home", isPost: false, type: "page" };
  if (pathname === "/waymark.html") return { title: "Waymark Landing Page", isPost: false, type: "page" };
  if (pathname === "/about.html") return { title: "About About", isPost: false, type: "page" };
  if (pathname === "/downloads.html") return { title: "Downloads", isPost: false, type: "page" };
  if (pathname === "/waymark/" || pathname === "/waymark") return { title: "Waymark App", isPost: false, type: "page" };
  const postMatch = pathname.match(/\/public\/[^/]+\/post\/([a-zA-Z0-9_-]+)/);
  if (postMatch && titleMap[postMatch[1]]) {
    return { title: titleMap[postMatch[1]], isPost: true, type: "post" };
  }
  if (postMatch) return { title: pathname, isPost: true, type: "post" };
  if (/\/public\/[^/]+\/?$/.test(pathname)) return { title: "Waymark Public Blog Index", isPost: false, type: "page" };
  if (/\/(sitemap|news-sitemap)\.xml$/.test(pathname)) return { title: `Sitemap (${pathname.split("/").pop()})`, isPost: false, type: "feed" };
  if (/\/(rss\.xml|feed\.json)$/.test(pathname)) return { title: `Blog Feed (${pathname.split("/").pop()})`, isPost: false, type: "feed" };
  return { title: pathname, isPost: false, type: "page" };
}

/**
 * Parse nginx analytics logs (cf_analytics or combined fallback) into visitor metrics.
 * @param {{ logPath?: string, logText?: string, range?: string, filter?: string, siteDomain?: string, titleMap?: Object, now?: Date }} opts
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
  now = new Date(),
} = {}) {
  const raw = typeof logText === "string" ? logText : readTailUtf8(logPath);
  const cutoffMs = range === "24h"
    ? now.getTime() - 24 * 60 * 60 * 1000
    : now.getTime() - (range === "30d" ? 30 : 7) * 24 * 60 * 60 * 1000;

  const { buckets, getKey } = buildBuckets(range, now);
  const uniqueVisitors = new Set();
  const pages = new Map();
  const postStats = new Map();
  const referrers = new Map();
  const countries = new Map();
  const crawlers = new Map();
  const recentVisits = [];

  let totalRequests = 0;
  let pageViews = 0;
  let humanViews = 0;
  let botHits = 0;
  let bytes = 0;

  for (const line of raw.split("\n")) {
    const entry = parseLogLine(line);
    if (!entry || entry.timestamp.getTime() < cutoffMs) continue;
    if (NOISE_PATH_RE.test(entry.pathname)) continue;

    if (SCANNER_PATH_RE.test(entry.pathname)) {
      totalRequests++;
      bytes += entry.bytes;
      crawlers.set("Vulnerability Scanner", {
        name: "Vulnerability Scanner",
        hits: (crawlers.get("Vulnerability Scanner")?.hits || 0) + 1,
        lastSeen: entry.timestamp.toISOString(),
      });
      continue;
    }

    totalRequests++;
    bytes += entry.bytes;

    const isAsset = STATIC_EXT_RE.test(entry.pathname);
    const agent = classifyAgent(entry.ua);

    if (agent.isBot) {
      crawlers.set(agent.botName, {
        name: agent.botName,
        hits: (crawlers.get(agent.botName)?.hits || 0) + 1,
        lastSeen: entry.timestamp.toISOString(),
      });
    }

    if (isAsset) continue;
    if (filter === "human" && agent.isBot) continue;
    if (filter === "bot" && !agent.isBot) continue;

    pageViews++;
    if (agent.isBot) botHits++;
    else humanViews++;

    const dayKey = entry.timestamp.toISOString().slice(0, 10);
    const visitorId = hashVisitor(entry.ip, dayKey);
    if (!agent.isBot) uniqueVisitors.add(visitorId);

    const bucket = buckets.get(getKey(entry.timestamp));
    if (bucket) {
      if (agent.isBot) bucket.bots++;
      else {
        bucket.humans++;
        bucket.uniques.add(visitorId);
      }
    }

    const meta = resolvePageMeta(entry.pathname, titleMap);
    const prevPage = pages.get(entry.pathname) || {
      path: entry.pathname,
      title: meta.title,
      isPost: meta.isPost,
      type: meta.type,
      views: 0,
      humanViews: 0,
      uniques: new Set(),
    };
    prevPage.views++;
    if (!agent.isBot) {
      prevPage.humanViews++;
      prevPage.uniques.add(visitorId);
    }
    pages.set(entry.pathname, prevPage);

    const postMatch = entry.pathname.match(/\/public\/[^/]+\/post\/([a-zA-Z0-9_-]+)/);
    if (postMatch) {
      const pId = postMatch[1];
      const ps = postStats.get(pId) || { humanViews: 0, uniques: new Set(), crawlerHits: 0, crawlersSeen: new Set() };
      if (agent.isBot) {
        ps.crawlerHits++;
        if (agent.botName !== "CLI / Monitor") ps.crawlersSeen.add(agent.botName);
      } else {
        ps.humanViews++;
        ps.uniques.add(visitorId);
      }
      postStats.set(pId, ps);
    }

    if (!agent.isBot) {
      const refSource = classifyReferer(entry.referer, siteDomain);
      referrers.set(refSource, (referrers.get(refSource) || 0) + 1);
      const cCode = entry.country;
      const cEntry = countries.get(cCode) || { code: cCode, name: countryName(cCode), visits: 0 };
      cEntry.visits++;
      countries.set(cCode, cEntry);
    }

    recentVisits.push({
      time: entry.timestamp.toISOString(),
      path: entry.pathname,
      title: meta.title,
      country: entry.country,
      countryName: countryName(entry.country),
      source: agent.isBot ? agent.botName : classifyReferer(entry.referer, siteDomain),
      status: entry.status,
      isBot: agent.isBot,
    });
  }

  const series = [...buckets.values()].map((b) => ({
    label: b.label,
    humans: b.humans,
    bots: b.bots,
    uniques: b.uniques.size,
  }));

  const blogArticles = (blogPosts || []).map((post) => {
    const st = postStats.get(post.docId);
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
    };
  });

  return {
    available: raw.length > 0,
    logPath,
    summary: {
      totalRequests,
      pageViews,
      humanViews,
      botHits,
      uniqueVisitors: uniqueVisitors.size,
      bytes,
    },
    series,
    blogArticles,
    topPages: [...pages.values()]
      .map((p) => ({ ...p, uniqueVisitors: p.uniques.size, uniques: undefined }))
      .sort((a, b) => b.humanViews - a.humanViews || b.views - a.views)
      .slice(0, 20),
    referrers: [...referrers.entries()]
      .map(([source, count]) => ({ source, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 15),
    countries: [...countries.values()]
      .sort((a, b) => b.visits - a.visits)
      .slice(0, 20),
    crawlers: [...crawlers.values()]
      .sort((a, b) => b.hits - a.hits),
    recentVisits: recentVisits.slice(-40).reverse(),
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
  fetchBlogTitleMap,
  fetchBlogCatalog,
  classifyAgent,
  classifyReferer,
  countryName,
};
