"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { describe, it } = require("node:test");

const {
  parseOriginLogs,
  buildDrilldown,
  classifyAgent,
  classifyDevice,
  classifyReferer,
  classifyIngress,
} = require("../lib/origin-logs");
const { fetchCloudflareAnalytics } = require("../lib/cloudflare");
const {
  getDistributionDirectory,
  buildLaunchShareLinks,
  buildLaunchKitMarkdown,
  broadcastSyndication,
} = require("../lib/syndication");
const { createSitePulseApp } = require("../server");

describe("site-pulse origin log analytics", () => {
  it("parses pipe-delimited cf_analytics and standard combined logs cleanly", () => {
    const now = new Date("2026-12-06T14:40:00Z");
    const sampleLogs = [
      "2026-12-06T14:30:00+00:00|US|203.0.113.10|192.0.2.1|200|12400|GET|example.com/waymark/public/10E2JZM/post/abc12345678901234567|https://www.google.com/|Mozilla/5.0 (Macintosh; Intel Mac OS X) Safari/537.36",
      "2026-12-06T14:31:00+00:00|DE|203.0.113.20|192.0.2.1|200|8400|GET|example.com/about.html|https://news.ycombinator.com/|Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0",
      "2026-12-06T14:32:00+00:00|US|203.0.113.30|192.0.2.1|200|4100|GET|example.com/styles.css|https://example.com/|Mozilla/5.0 Chrome/130.0",
      "2026-12-06T14:32:30+00:00|US|203.0.113.30|192.0.2.1|200|312|POST|example.com/waymark/api/source/ref|https://example.com/waymark/|Mozilla/5.0 Chrome/130.0",
      "2026-12-06T14:32:40+00:00|US|203.0.113.30|192.0.2.1|200|312|GET|example.com/wp-includes/wlwmanifest.xml|-|Mozilla/5.0 Chrome/130.0",
      "2026-12-06T14:32:42+00:00|US|203.0.113.30|192.0.2.1|200|312|GET|example.com/Bin/ScreenConnect.ClientSetup.msi|-|Mozilla/5.0 Chrome/130.0",
      "2026-12-06T14:32:43+00:00|US|203.0.113.30|192.0.2.1|200|5900|GET|example.com/waymark/public/10E2JZM/feed.json|-|node",
      "2026-12-06T14:32:45+00:00|US|203.0.113.30|192.0.2.1|200|110|GET|example.com/.well-known/security.txt|-|Mozilla/5.0 Chrome/130.0",
      "2026-12-06T14:33:00+00:00|US|66.249.66.1|192.0.2.1|200|9200|GET|example.com/waymark/public/10E2JZM/post/abc12345678901234567|-|Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
      '198.51.100.99 - - [06/Dec/2026:14:35:00 +0000] "GET /waymark.html HTTP/1.1" 200 5000 "https://reddit.com/r/selfhosted" "Mozilla/5.0 Firefox/131.0"',
    ].join("\n");

    const parsed = parseOriginLogs({
      logText: sampleLogs,
      range: "24h",
      filter: "all",
      siteDomain: "example.com",
      titleMap: { abc12345678901234567: "My Automated Cluster Post" },
      blogPosts: [{
        docId: "abc12345678901234567",
        title: "My Automated Cluster Post",
        url: "https://example.com/waymark/public/10E2JZM/post/abc12345678901234567",
        path: "/waymark/public/10E2JZM/post/abc12345678901234567",
        category: "AI",
        hasContent: true,
      }],
      now,
    });

    assert.equal(parsed.summary.humanViews, 3);
    assert.equal(parsed.summary.botHits, 2);
    assert.equal(parsed.summary.uniqueVisitors, 3);
    assert.equal(parsed.topPages[0].title, "My Automated Cluster Post");
    assert.equal(parsed.topPages[0].type, "post");
    assert.equal(parsed.topPages.some((p) => /wlwmanifest|ScreenConnect|\/waymark\/api\/|\.well-known/.test(p.path)), false);
    assert.equal(parsed.blogArticles.length, 1);
    assert.equal(parsed.blogArticles[0].humanViews, 1);
    assert.equal(parsed.blogArticles[0].crawlerHits, 1);
    assert.deepEqual(parsed.blogArticles[0].crawlersSeen, ["Googlebot"]);
    assert.ok(parsed.crawlers.some((c) => c.name === "Vulnerability Scanner" && c.hits === 2));
    assert.equal(classifyAgent("node").botName, "CLI / Monitor");
    assert.equal(parsed.referrers[0].count, 1);
    assert.ok(parsed.countries.some((c) => c.code === "US" && c.visits === 1));
    assert.ok(parsed.countries.some((c) => c.code === "DE" && c.visits === 1));
    assert.ok(parsed.crawlers.some((c) => c.name === "Googlebot" && c.hits === 1));
    assert.equal(classifyAgent("Mozilla/5.0 Applebot/0.1").botName, "Applebot");
    assert.equal(classifyReferer("https://news.ycombinator.com/item?id=1"), "Hacker News");
    assert.equal(classifyReferer("https://bsky.app/profile/example.bsky.social"), "Bluesky");
    assert.equal(classifyAgent("ChatGPT-User/1.0").botName, "AI Bot (OpenAI)");
    assert.equal(classifyAgent("ClaudeBot/1.0").botName, "AI Bot (Anthropic)");
    assert.equal(classifyDevice("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile Safari/604.1").deviceType, "Mobile");
    assert.equal(classifyIngress("198.51.100.99", "example.com"), "direct-ip");
    assert.equal(classifyIngress("example.com", "example.com"), "domain");
  });

  it("computes multi-perspective deltas, sessions, heatmap, ingress hygiene, cross-filters, and drilldowns", () => {
    const now = new Date("2026-12-29T16:00:00Z");
    const sample = [
      // Prior 24h period (for delta comparison)
      "2026-12-28T10:00:00+00:00|US|198.51.100.1|172.16.0.1|200|12000|GET|example.com/|-|Mozilla/5.0 Chrome/130.0",
      // Current 24h period: returning visitor journey (home -> blog -> game)
      "2026-12-29T12:00:00+00:00|US|198.51.100.1|172.16.0.1|200|12000|GET|example.com/|https://bsky.app/|Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0",
      "2026-12-29T12:04:00+00:00|US|198.51.100.1|172.16.0.1|200|18000|GET|example.com/waymark/public/10E2JZM/post/kg123456789012345678|https://example.com/|Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0",
      "2026-12-29T12:09:00+00:00|US|198.51.100.1|172.16.0.1|200|24000|GET|example.com/blink-the-end/|https://example.com/|Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0",
      // Media 206 stream
      "2026-12-29T12:10:00+00:00|US|198.51.100.1|172.16.0.1|206|512000|GET|example.com/blink-the-end/assets/cutscenes/intro.mp4|https://example.com/blink-the-end/|Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0",
      // Mobile visitor from DE
      "2026-12-29T13:00:00+00:00|DE|198.51.100.2|172.16.0.1|200|15000|GET|example.com/blink-the-end/|https://news.ycombinator.com/|Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148 Safari/604.1",
      // Direct IP scanner probe
      "2026-12-29T14:00:00+00:00|NL|203.0.113.5|172.16.0.1|404|146|GET|198.51.100.99/.env.bak|-|Mozilla/5.0 Chrome/130.0",
      // AI bot
      "2026-12-29T14:30:00+00:00|US|203.0.113.8|172.16.0.1|200|18000|GET|example.com/waymark/public/10E2JZM/post/kg123456789012345678|-|ChatGPT-User/1.0",
    ].join("\n");

    const titleMap = { kg123456789012345678: "Blink KG Deep Dive" };
    const blogPosts = [{
      docId: "kg123456789012345678",
      title: "Blink KG Deep Dive",
      url: "https://example.com/waymark/public/10E2JZM/post/kg123456789012345678",
      path: "/waymark/public/10E2JZM/post/kg123456789012345678",
      category: "Game Dev & Knowledge Graph",
      hasContent: true,
    }];

    const parsed = parseOriginLogs({
      logText: sample,
      range: "24h",
      siteDomain: "example.com",
      titleMap,
      blogPosts,
      now,
    });

    assert.equal(parsed.summary.humanViews, 4);
    assert.equal(parsed.comparison.prevHumanViews, 1);
    assert.equal(parsed.comparison.deltas.humanViewsPct, 300);
    assert.equal(parsed.sessions.totalSessions, 2);
    assert.equal(parsed.sessions.bounceRatePct, 50);
    assert.equal(parsed.sessions.transitions.length, 2);
    assert.equal(parsed.heatmap.days.length, 7);
    assert.equal(parsed.heatmap.humans.length, 7);
    assert.equal(parsed.heatmap.humans[0].length, 24);
    assert.ok(parsed.health.mediaRangeHits >= 1);
    assert.ok(parsed.health.ingress.some((i) => i.id === "direct-ip" && i.requests === 1));
    assert.ok(parsed.health.topErrors.some((e) => e.path === "/.env.bak" && e.isScanner));
    assert.ok(parsed.sections.some((s) => s.id === "game" && s.humanViews === 2));
    assert.ok(parsed.channels.some((c) => c.channel === "Social & Communities" && c.count === 2));
    assert.equal(parsed.blogArticles[0].topReferrers.length, 1);

    // Cross-filter to Germany + canonical domain
    const filtered = parseOriginLogs({
      logText: sample,
      range: "24h",
      siteDomain: "example.com",
      titleMap,
      blogPosts,
      slice: { country: "DE", ingress: "domain" },
      now,
    });
    assert.equal(filtered.summary.humanViews, 1);
    assert.equal(filtered.countries[0].code, "DE");

    // Drilldown for section=game
    const dd = buildDrilldown({
      logText: sample,
      type: "section",
      value: "game",
      range: "24h",
      siteDomain: "example.com",
      titleMap,
      blogPosts,
      now,
    });
    assert.equal(dd.summary.humanViews, 2);
    assert.equal(dd.label, "Blink the End");
    assert.ok(dd.referrers.some((r) => r.source === "Hacker News"));
  });
});

describe("site-pulse Cloudflare client", () => {
  it("flags missing Analytics Read scope cleanly while keeping zone info", async () => {
    const mockFetch = async (url) => {
      if (url.includes("/zones")) {
        return {
          json: async () => ({ success: true, result: [{ id: "zone-1", name: "example.com", status: "active" }] }),
        };
      }
      return {
        json: async () => ({
          data: null,
          errors: [{ message: "Actor does not have permission 'com.cloudflare.api.account.zone.analytics.read'" }],
        }),
      };
    };

    const res = await fetchCloudflareAnalytics({ apiToken: "tok-123456", fetchFn: mockFetch, bypassCache: true });
    assert.equal(res.connected, true);
    assert.equal(res.needsAnalyticsScope, true);
    assert.equal(res.zone.name, "example.com");
  });

  it("parses GraphQL groups into KPIs and countries when Analytics scope is enabled", async () => {
    const mockFetch = async (url) => {
      if (url.includes("/zones")) {
        return {
          json: async () => ({ success: true, result: [{ id: "zone-2", name: "example.com", status: "active" }] }),
        };
      }
      return {
        json: async () => ({
          data: {
            viewer: {
              zones: [{
                groups: [{
                  dimensions: { label: "2026-12-06" },
                  uniq: { uniques: 42 },
                  sum: {
                    requests: 310,
                    pageViews: 88,
                    bytes: 204800,
                    cachedRequests: 248,
                    threats: 2,
                    countryMap: [{ clientCountryName: "US", requests: 210 }],
                    browserMap: [{ uaBrowserFamily: "Chrome", pageViews: 60 }],
                    responseStatusMap: [{ edgeResponseStatus: 200, requests: 300 }],
                  },
                }],
              }],
            },
          },
        }),
      };
    };

    const res = await fetchCloudflareAnalytics({ apiToken: "tok-good", range: "7d", fetchFn: mockFetch, bypassCache: true });
    assert.equal(res.needsAnalyticsScope, false);
    assert.equal(res.summary.uniques, 42);
    assert.equal(res.summary.cacheRate, 80);
    assert.equal(res.countries[0].key, "US");
  });
});

describe("site-pulse HTTP server & syndication", () => {
  it("serves overview, masked config, syndication directory, and static UI", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "site-pulse-test-"));
    const cfgFile = path.join(tmpDir, "cfg.json");
    const logFile = path.join(tmpDir, "cf.log");
    const nowIso = new Date().toISOString();
    fs.writeFileSync(
      logFile,
      `${nowIso}|US|198.51.100.1|192.0.2.1|200|4096|GET|example.com/about.html|https://duckduckgo.com/|Mozilla/5.0 Chrome/130.0\n`
    );
    fs.writeFileSync(cfgFile, JSON.stringify({ cfApiToken: "secret-abcdef99", cfZoneId: "z1", indexNowKey: "key-12345678" }));

    const mockFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ success: true, result: [], items: [{ url: "https://example.com/waymark/public/1/post/a" }] }),
    });

    const app = createSitePulseApp({
      port: 0,
      basePath: "/site-pulse",
      disableMqtt: true,
      configPath: cfgFile,
      blogConfigPath: path.join(tmpDir, "blog-cfg.json"),
      ledgerPath: path.join(tmpDir, "ledger.json"),
      getTier1Status: async () => ({
        platforms: {
          bluesky: { connected: true, source: "vault", identity: "example.bsky.social", postedCount: 2 },
          devto: { connected: false, source: null, identity: "", postedCount: 0 },
          hashnode: { connected: false, source: null, identity: "", postedCount: 0 },
        },
      }),
      logPath: logFile,
      titleMap: {},
      fetchFn: mockFetch,
    });
    fs.writeFileSync(
      path.join(tmpDir, "blog-cfg.json"),
      JSON.stringify({ checklistSheetId: "cl-123", workbenchSheetId: "wb-456" })
    );
    const info = await app.start();
    try {
      const base = `http://127.0.0.1:${info.port}/site-pulse`;
      const health = await (await fetch(`${base}/api/health`)).json();
      assert.equal(health.ok, true);
      assert.equal(health.cfConfigured, true);

      const ov = await (await fetch(`${base}/api/overview?range=24h`)).json();
      assert.equal(ov.ok, true);
      assert.equal(ov.config.cfTokenMask, "••••ef99");
      assert.equal(ov.origin.summary.humanViews, 1);
      assert.ok(ov.origin.comparison);
      assert.ok(ov.origin.heatmap);
      assert.ok(ov.origin.sessions);
      assert.ok(ov.origin.health);

      const dd = await (await fetch(`${base}/api/drilldown?type=country&value=US&range=24h`)).json();
      assert.equal(dd.ok, true);
      assert.equal(dd.drilldown.summary.humanViews, 1);

      const syn = await (await fetch(`${base}/api/syndication`)).json();
      assert.equal(syn.ok, true);
      assert.equal(syn.directory.tier1.bluesky.connected, true);
      assert.equal(syn.directory.tier1.bluesky.postedCount, 2);
      assert.ok(syn.directory.waymarkSheets.checklistUrl.includes("/waymark/#/sheet/cl-123"));
      assert.ok(syn.directory.waymarkSheets.workbenchUrl.includes("/waymark/#/sheet/wb-456"));

      const htmlRes = await fetch(`${base}/`);
      assert.equal(htmlRes.status, 200);
      assert.ok((await htmlRes.text()).includes("<h1>Site Pulse</h1>"));

      const ping = await (await fetch(`${base}/api/syndication/ping`, { method: "POST", body: "{}" })).json();
      assert.equal(ping.ok, true);
      assert.equal(ping.report.results.length, 6);
    } finally {
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("returns structured distribution directory with multi-post launch kits and topic-aware links", () => {
    const post1 = {
      docId: "xyz",
      title: "Configure Your Slop",
      url: "https://example.com/waymark/public/1/post/xyz",
      category: "Pocket Cloud",
      datePublished: "2026-12-06",
    };
    const post2 = {
      docId: "abc",
      title: "Human in Production: AI Architecture",
      url: "https://example.com/waymark/public/1/post/abc",
      category: "AI Architecture",
      datePublished: "2026-12-09",
    };
    const dir = getDistributionDirectory({
      siteDomain: "example.com",
      blogIndexUrl: "https://example.com/waymark/public/1",
      blogRssUrl: "https://example.com/waymark/public/1/rss.xml",
      latestPost: post2,
      posts: [post2, post1],
    });
    assert.equal(dir.automatedChannels.length, 6);
    assert.ok(dir.automatedChannels.some((c) => c.id === "waymark-notify"));
    assert.ok(dir.manualPlatforms.some((p) => p.id === "daily-dev"));
    assert.equal(dir.recentPosts.length, 2);
    assert.ok(dir.recentPosts[0].launchLinks.some((l) => l.id === "r-localllama"));
    assert.ok(dir.recentPosts[0].launchKitMarkdown.includes("canonical_url"));

    const links = buildLaunchShareLinks(post1);
    assert.ok(links.some((l) => l.id === "hn" && l.url.includes("news.ycombinator.com")));
    assert.ok(links.some((l) => l.id === "r-selfhosted" && l.url.includes("reddit.com/r/selfhosted")));

    const md = buildLaunchKitMarkdown(post2, { excerpt: "Immutable originals plus production repair." });
    assert.ok(md.includes("Human in Production"));
    assert.ok(md.includes("Immutable originals"));
  });

  it("broadcastSyndication notifies Waymark public blog endpoint gracefully on 200 or 429", async () => {
    const seen = [];
    const mockFetch = async (url) => {
      seen.push(url);
      if (url.includes("/api/public-blog/notify")) return { ok: false, status: 429 };
      return { ok: true, status: 200, json: async () => ({ items: [] }) };
    };
    const report = await broadcastSyndication({
      siteDomain: "example.com",
      blogIndexUrl: "https://example.com/waymark/public/10E2JZM",
      blogRssUrl: "https://example.com/waymark/public/10E2JZM/rss.xml",
      blogFeedUrl: "https://example.com/waymark/public/10E2JZM/feed.json",
      fetchFn: mockFetch,
    });
    assert.equal(report.results.length, 6);
    assert.equal(report.results[0].service, "Waymark Public Blog Notify");
    assert.equal(report.results[0].ok, true);
    assert.ok(seen.some((u) => u.includes("/waymark/api/public-blog/notify")));
  });
});
