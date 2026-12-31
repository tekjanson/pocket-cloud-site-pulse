"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

const DEFAULT_BLOG_CONFIG_PATH = path.join(os.homedir(), ".cluster", "blog-config.json");
const DEFAULT_BLOG_LEDGER_PATH = path.join(os.homedir(), ".cluster", "blog-promotions.json");

function xmlEscape(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

let _lastBroadcast = null;

const TOPIC_SUBREDDIT_RULES = [
  { re: /game|roguelite|indie|gamedev|blink|canvas|arcade/i, subs: ["r/gamedev", "r/indiegaming", "r/roguelites", "r/webgames"] },
  { re: /e-?ink|boox|onyx|diary/i, subs: ["r/Onyx_Boox", "r/eink"] },
  { re: /\bai\b|llm|agent|agentic|voice|whisper|kokoro|knowledge.?graph|architecture/i, subs: ["r/LocalLLaMA", "r/programming", "r/artificial"] },
  { re: /pocket.?cloud|cluster|self-?host|homelab|home.?hub|docker|drive|waymark/i, subs: ["r/selfhosted", "r/homelab"] },
  { re: /smart.?home|home.?assistant|zigbee|mqtt|lights/i, subs: ["r/homeassistant"] },
  { re: /cad|3d|print/i, subs: ["r/3Dprinting"] },
  { re: /side.?project|creative|workflow|production/i, subs: ["r/SideProject"] },
];

/**
 * Pick topic-aware Reddit communities based on post title and category.
 * Always keeps at least r/selfhosted, r/homelab, or r/LocalLLaMA within 4 subreddits.
 * @param {{ title?: string, category?: string }} post
 * @returns {string[]}
 */
function pickTopicSubreddits(post) {
  const haystack = `${post?.title || ""} ${post?.category || ""}`;
  const chosen = [];
  const add = (sub) => {
    if (chosen.length < 4 && !chosen.includes(sub)) chosen.push(sub);
  };
  for (const rule of TOPIC_SUBREDDIT_RULES) {
    if (rule.re.test(haystack)) {
      for (const s of rule.subs) add(s);
    }
  }
  for (const fallback of ["r/selfhosted", "r/homelab", "r/LocalLLaMA"]) {
    if (chosen.length >= 3) break;
    add(fallback);
  }
  return chosen;
}

/**
 * Build pre-filled community & social submission links for a published post.
 * @param {{ title?: string, url?: string, category?: string }|null} post
 * @param {string} [siteDomain]
 * @returns {Array<{ id: string, name: string, audience: string, url: string }>}
 */
function buildLaunchShareLinks(post, siteDomain = "example.com") {
  if (!post || !post.url || !post.title) return [];
  const u = encodeURIComponent(post.url);
  const t = encodeURIComponent(post.title);
  const socialText = encodeURIComponent(`${post.title} — ${post.url}`);
  const subs = pickTopicSubreddits(post);

  const subLinks = subs.map((sub) => {
    const clean = sub.replace(/^r\//, "");
    const id = `r-${clean.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
    return {
      id,
      name: `Reddit ${sub}`,
      audience: `Submit link to ${sub}`,
      url: `https://www.reddit.com/${sub}/submit?url=${u}&title=${t}`,
    };
  });

  return [
    { id: "hn", name: "Hacker News", audience: "Submit to Show HN / HN", url: `https://news.ycombinator.com/submitlink?u=${u}&t=${t}` },
    ...subLinks,
    { id: "x", name: "X / Twitter", audience: "Quick share post", url: `https://twitter.com/intent/tweet?text=${t}&url=${u}` },
    { id: "bsky", name: "Bluesky", audience: "Open social post", url: `https://bsky.app/intent/compose?text=${socialText}` },
    { id: "linkedin", name: "LinkedIn", audience: "Engineering network share", url: `https://www.linkedin.com/sharing/share-offsite/?url=${u}` },
    { id: "devto", name: "Dev.to (Canonical)", audience: `Cross-post with canonical_url set to ${siteDomain}`, url: "https://dev.to/new" },
  ];
}

/**
 * Build a copy-ready Markdown launch kit for a published post.
 * @param {{ title?: string, url?: string, category?: string, date?: string, datePublished?: string, photo?: string }|null} post
 * @param {{ excerpt?: string, blogRssUrl?: string }} [opts]
 * @returns {string}
 */
function buildLaunchKitMarkdown(post, { excerpt = "", blogRssUrl = "", siteDomain = "" } = {}) {
  if (!post || !post.url || !post.title) return "";
  let inferredDomain = siteDomain;
  if (!inferredDomain) {
    try { inferredDomain = new URL(post.url).hostname; } catch { inferredDomain = "example.com"; }
  }
  const links = buildLaunchShareLinks(post, inferredDomain);
  const dateStr = post.date || (post.datePublished ? String(post.datePublished).slice(0, 10) : "");
  const lines = [
    `# Launch Kit — ${post.title}`,
    "",
    `- **Canonical URL:** ${post.url}`,
    ...(dateStr ? [`- **Date:** ${dateStr}`] : []),
    ...(post.category ? [`- **Category:** ${post.category}`] : []),
    ...(post.photo ? [`- **Cover Photo:** ${post.photo}`] : []),
    ...(blogRssUrl ? [`- **Blog RSS:** ${blogRssUrl}`] : []),
    "",
    "## One-Click Submit & Share Links",
    ...links.map((l) => `- **${l.name}** (${l.audience}): ${l.url}`),
    "",
    "## Suggested First Comment / Summary Copy",
    excerpt
      ? `> ${excerpt}\n>\n> Full write-up: ${post.url}`
      : `> ${post.title}\n>\n> Full write-up: ${post.url}`,
    "",
    "## Dev.to / Hashnode Canonical Cross-Post",
    `- Set \`canonical_url\` to \`${post.url}\` so search authority points back to Waymark.`,
    "",
  ];
  return lines.join("\n");
}

/**
 * Extract a Waymark public sheet ID from a blog index or feed URL.
 * @param {string} url
 * @returns {string}
 */
function extractPublicSheetId(url) {
  const m = String(url || "").match(/\/public\/([a-zA-Z0-9_-]+)/);
  return m ? m[1] : "";
}

function safeReadJson(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Read non-secret blog syndication config and promotion ledger counts for Site Pulse.
 * @param {{ blogConfigPath?: string, ledgerPath?: string, siteOrigin?: string }} [opts]
 */
function readBlogOpsSummary({
  blogConfigPath = DEFAULT_BLOG_CONFIG_PATH,
  ledgerPath = DEFAULT_BLOG_LEDGER_PATH,
  siteOrigin = "https://example.com",
} = {}) {
  const cfg = safeReadJson(blogConfigPath) || {};
  const ledger = safeReadJson(ledgerPath) || {};
  const entries = Object.values(ledger.entries || {});
  const ledgerCountsByPlatform = { bluesky: 0, devto: 0, hashnode: 0 };
  for (const e of entries) {
    if (e && e.platform && Object.prototype.hasOwnProperty.call(ledgerCountsByPlatform, e.platform)) {
      ledgerCountsByPlatform[e.platform] += 1;
    }
  }
  const cleanOrigin = String(cfg.siteOrigin || siteOrigin).replace(/\/+$/, "");
  const checklistSheetId = String(cfg.checklistSheetId || "").trim();
  const workbenchSheetId = String(cfg.workbenchSheetId || "").trim();
  return {
    checklistSheetId,
    workbenchSheetId,
    checklistUrl: checklistSheetId ? `${cleanOrigin}/waymark/#/sheet/${encodeURIComponent(checklistSheetId)}` : "",
    workbenchUrl: workbenchSheetId ? `${cleanOrigin}/waymark/#/sheet/${encodeURIComponent(workbenchSheetId)}` : "",
    commentsSheetId: String(cfg.commentsSheetId || "").trim(),
    indexNowKey: String(cfg.indexNowKey || "").trim(),
    ledgerCountsByPlatform,
  };
}

/**
 * Build the list of automated open distribution channels & 1-click platform links.
 * @param {{ siteDomain: string, blogIndexUrl: string, blogRssUrl: string, latestPost?: Object|null, posts?: Array, tier1Status?: Object|null, blogOps?: Object|null }} opts
 * @returns {Object}
 */
function getDistributionDirectory({
  siteDomain = "example.com",
  blogIndexUrl = "",
  blogRssUrl = "",
  latestPost = null,
  posts = [],
  tier1Status = null,
  blogOps = null,
} = {}) {
  const origin = `https://${siteDomain}`;
  const encodedRss = encodeURIComponent(blogRssUrl || `${origin}/`);
  const listSource = Array.isArray(posts) && posts.length > 0 ? posts : latestPost ? [latestPost] : [];
  const primaryPost = latestPost || listSource[0] || null;
  const recentPosts = listSource.slice(0, 10).map((p) => ({
    docId: p.docId || "",
    title: p.title || "",
    url: p.url || "",
    category: p.category || "",
    date: p.date || (p.datePublished ? String(p.datePublished).slice(0, 10) : ""),
    launchLinks: buildLaunchShareLinks(p, siteDomain),
    launchKitMarkdown: buildLaunchKitMarkdown(p, { blogRssUrl, siteDomain }),
  }));

  const sanitizedTier1 = tier1Status && tier1Status.platforms
    ? Object.fromEntries(
        Object.entries(tier1Status.platforms).map(([k, v]) => [
          k,
          {
            connected: Boolean(v?.connected),
            source: v?.source || null,
            identity: v?.identity || "",
            postedCount: Number(v?.postedCount || 0),
          },
        ])
      )
    : blogOps?.ledgerCountsByPlatform
      ? Object.fromEntries(
          Object.entries(blogOps.ledgerCountsByPlatform).map(([k, count]) => [
            k,
            { connected: false, source: null, identity: "", postedCount: Number(count || 0) },
          ])
        )
      : null;

  return {
    rssUrl: blogRssUrl,
    blogUrl: blogIndexUrl,
    latestPost: primaryPost,
    launchLinks: buildLaunchShareLinks(primaryPost, siteDomain),
    recentPosts,
    ...(sanitizedTier1 ? { tier1: sanitizedTier1 } : {}),
    ...(blogOps
      ? {
          waymarkSheets: {
            checklistUrl: blogOps.checklistUrl || "",
            workbenchUrl: blogOps.workbenchUrl || "",
          },
        }
      : {}),
    automatedChannels: [
      { id: "waymark-notify", name: "Waymark Public Blog Notify", audience: "Refreshes SSR/RSS/sitemap cache & pings WebSub/IndexNow" },
      { id: "google-websub", name: "Google WebSub Hub", audience: "Google Reader / Feed discovery" },
      { id: "superfeedr", name: "Superfeedr WebSub Hub", audience: "Real-time RSS subscribers" },
      { id: "indexnow", name: "IndexNow Multi-Engine", audience: "Bing, MSN/Start, DuckDuckGo, Yandex, Seznam, Naver" },
      { id: "pingomatic", name: "Ping-O-Matic", audience: "Blog directories & aggregator ping network" },
      { id: "feedly", name: "Feedly Public Indexer", audience: "Feedly RSS catalog refresh" },
    ],
    manualPlatforms: [
      {
        id: "google-index-check",
        name: "Check Google Live Index",
        status: "Live Search",
        actionLabel: "View Indexed Pages",
        url: `https://www.google.com/search?q=site:${encodeURIComponent(siteDomain)}/waymark/public`,
        note: "Shows every blog article currently indexed in Google Search (updates over 1-3 days).",
      },
      {
        id: "bing-index-check",
        name: "Check Bing Live Index",
        status: "Live Search",
        actionLabel: "View Indexed Pages",
        url: `https://www.bing.com/search?q=site:${encodeURIComponent(siteDomain)}/waymark/public`,
        note: "Shows pages indexed on Bing, DuckDuckGo, Yahoo, and Microsoft Start.",
      },
      {
        id: "google-search-console",
        name: "Google Search Console",
        status: "Setup started",
        actionLabel: "Open Performance",
        url: "https://search.google.com/search-console",
        note: "Shows Google Search & Discover impressions/clicks once indexed.",
      },
      {
        id: "bing-webmasters",
        name: "Bing Webmaster Tools",
        status: "Setup started",
        actionLabel: "Open Dashboard",
        url: "https://www.bing.com/webmasters",
        note: "Feeds Bing, DuckDuckGo, Yahoo, and Microsoft Start.",
      },
      {
        id: "daily-dev",
        name: "daily.dev",
        status: "Submit RSS (account)",
        actionLabel: "Suggest Source",
        url: "https://app.daily.dev",
        note: "Great for developer/AI posts — paste your RSS link under Suggest a Source.",
      },
      {
        id: "flipboard",
        name: "Flipboard",
        status: "Connect RSS (account)",
        actionLabel: "Publisher Portal",
        url: "https://publishers.flipboard.com",
        note: "Connect RSS so new posts auto-publish into Flipboard tech topics.",
      },
      {
        id: "feedly-follow",
        name: "Feedly Directory",
        status: "Free account",
        actionLabel: "Open Feed in Feedly",
        url: `https://feedly.com/i/subscription/feed/${encodedRss}`,
        note: "Opens your RSS feed inside Feedly (free sign-in lets you follow & verify all posts).",
      },
      {
        id: "inoreader",
        name: "Inoreader",
        status: "Free account",
        actionLabel: "Open Feed in Inoreader",
        url: `https://www.inoreader.com/feed/${encodedRss}`,
        note: "Opens your RSS feed inside Inoreader after signing in.",
      },
      {
        id: "devto",
        name: "Dev.to (Canonical Cross-Post)",
        status: "Canonical SEO safe",
        actionLabel: "New Post",
        url: "https://dev.to/new",
        note: `Cross-post articles with Canonical URL set to your ${siteDomain} post link.`,
      },
      {
        id: "hashnode",
        name: "Hashnode (Canonical Cross-Post)",
        status: "Canonical SEO safe",
        actionLabel: "Open Hashnode",
        url: "https://hashnode.com",
        note: `Cross-post with your ${siteDomain} canonical URL.`,
      },
    ],
    lastBroadcast: _lastBroadcast,
  };
}

async function safePost(url, headers, body, fetchFn) {
  try {
    const res = await fetchFn(url, {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.timeout ? AbortSignal.timeout(7000) : undefined,
    });
    return { ok: res.ok, status: res.status };
  } catch (err) {
    return { ok: false, status: 0, error: err && err.message ? err.message : "request failed" };
  }
}

async function safeGet(url, fetchFn) {
  try {
    const res = await fetchFn(url, {
      signal: AbortSignal.timeout ? AbortSignal.timeout(7000) : undefined,
    });
    return { ok: res.ok, status: res.status };
  } catch (err) {
    return { ok: false, status: 0, error: err && err.message ? err.message : "request failed" };
  }
}

/**
 * Broadcast site URLs and RSS/JSON feeds to Waymark notify + open syndication hubs & search engines.
 * @param {Object} opts
 * @returns {Promise<Object>}
 */
async function broadcastSyndication({
  siteDomain = "example.com",
  blogIndexUrl = "",
  blogRssUrl = "",
  blogFeedUrl = "",
  indexNowKey = "",
  postUrls = [],
  fetchFn = globalThis.fetch,
} = {}) {
  const origin = `https://${siteDomain}`;
  const sheetId = extractPublicSheetId(blogIndexUrl || blogFeedUrl || blogRssUrl);
  let waymarkNotify;

  if (sheetId) {
    const nr = await safePost(
      `${origin}/waymark/api/public-blog/notify`,
      { "Content-Type": "application/json" },
      JSON.stringify({ sheetId }),
      fetchFn
    );
    waymarkNotify = {
      service: "Waymark Public Blog Notify",
      ok: Boolean(nr.ok || nr.status === 429),
      status: nr.status,
      detail: nr.status === 429 ? "Rate-limited (recently notified)" : nr.ok ? "Cache refreshed & hubs notified" : nr.error || `HTTP ${nr.status}`,
    };
  } else {
    waymarkNotify = {
      service: "Waymark Public Blog Notify",
      ok: false,
      status: 0,
      detail: "No public sheetId in blog URL",
    };
  }

  let urls = Array.isArray(postUrls) ? postUrls.slice() : [];
  let blogTitle = "Waymark Blog";

  if (urls.length === 0 && blogFeedUrl) {
    try {
      const fRes = await fetchFn(blogFeedUrl, {
        signal: AbortSignal.timeout ? AbortSignal.timeout(6000) : undefined,
      });
      if (fRes.ok) {
        const feed = await fRes.json();
        blogTitle = feed.title || blogTitle;
        urls = (feed.items || []).map((i) => i.url).filter(Boolean);
      }
    } catch { /* fall back to base URLs */ }
  }

  const allUrls = [
    `${origin}/`,
    `${origin}/about.html`,
    `${origin}/waymark.html`,
    ...(blogIndexUrl ? [blogIndexUrl] : []),
    ...urls,
  ];
  const uniqueUrls = [...new Set(allUrls)].slice(0, 100);
  const feedTargets = [blogRssUrl, blogFeedUrl].filter(Boolean);

  const websubForm = (feedUrl) => `hub.mode=publish&hub.url=${encodeURIComponent(feedUrl)}`;
  const pingomaticXml = `<?xml version="1.0"?>
<methodCall>
  <methodName>weblogUpdates.extendedPing</methodName>
  <params>
    <param><value>${xmlEscape(blogTitle)}</value></param>
    <param><value>${xmlEscape(blogIndexUrl || origin)}</value></param>
    <param><value>${xmlEscape(blogRssUrl || `${origin}/`)}</value></param>
    <param><value>${xmlEscape(blogRssUrl || `${origin}/`)}</value></param>
  </params>
</methodCall>`;

  const [googleWebSub, superfeedr, indexNow, pingomatic, feedly] = await Promise.all([
    Promise.all(feedTargets.map((u) =>
      safePost("https://pubsubhubbub.appspot.com/", { "Content-Type": "application/x-www-form-urlencoded" }, websubForm(u), fetchFn)
    )).then((arr) => ({
      service: "Google WebSub Hub",
      ok: arr.some((r) => r.ok),
      status: arr[0]?.status || 0,
      detail: `${arr.filter((r) => r.ok).length}/${arr.length} feeds pinged`,
    })),
    Promise.all(feedTargets.map((u) =>
      safePost("https://pubsubhubbub.superfeedr.com/", { "Content-Type": "application/x-www-form-urlencoded" }, websubForm(u), fetchFn)
    )).then((arr) => ({
      service: "Superfeedr WebSub Hub",
      ok: arr.some((r) => r.ok),
      status: arr[0]?.status || 0,
      detail: `${arr.filter((r) => r.ok).length}/${arr.length} feeds pinged`,
    })),
    indexNowKey
      ? safePost(
          "https://api.indexnow.org/indexnow",
          { "Content-Type": "application/json; charset=utf-8" },
          JSON.stringify({
            host: siteDomain,
            key: indexNowKey,
            keyLocation: `${origin}/${indexNowKey}.txt`,
            urlList: uniqueUrls,
          }),
          fetchFn
        ).then((r) => ({
          service: "IndexNow (Bing/DDG/Yandex/MSN)",
          ok: r.ok,
          status: r.status,
          detail: `${uniqueUrls.length} URLs submitted`,
        }))
      : Promise.resolve({
          service: "IndexNow (Bing/DDG/Yandex/MSN)",
          ok: false,
          status: 0,
          detail: "INDEXNOW_KEY not configured",
        }),
    safePost("https://rpc.pingomatic.com/", { "Content-Type": "text/xml; charset=utf-8" }, pingomaticXml, fetchFn).then((r) => ({
      service: "Ping-O-Matic",
      ok: r.ok,
      status: r.status,
      detail: r.ok ? "Extended XML-RPC ping accepted" : (r.error || `HTTP ${r.status}`),
    })),
    blogRssUrl
      ? safeGet(`https://cloud.feedly.com/v3/feeds/feed%2F${encodeURIComponent(blogRssUrl)}`, fetchFn).then((r) => ({
          service: "Feedly Public Indexer",
          ok: r.ok,
          status: r.status,
          detail: r.ok ? "Feed indexed in Feedly cloud" : (r.error || `HTTP ${r.status}`),
        }))
      : Promise.resolve({ service: "Feedly Public Indexer", ok: false, status: 0, detail: "No RSS URL" }),
  ]);

  const report = {
    timestamp: new Date().toISOString(),
    urlCount: uniqueUrls.length,
    results: [waymarkNotify, googleWebSub, superfeedr, indexNow, pingomatic, feedly],
  };
  _lastBroadcast = report;
  return report;
}

module.exports = {
  getDistributionDirectory,
  broadcastSyndication,
  buildLaunchShareLinks,
  buildLaunchKitMarkdown,
  pickTopicSubreddits,
  readBlogOpsSummary,
};
