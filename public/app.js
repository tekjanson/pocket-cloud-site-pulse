(function () {
  "use strict";

  const { esc, el, showToast, copyTextToClipboard } = window.PocketUI;

  const state = {
    range: "7d",
    filter: "all",
    tab: "overview",
    zoneId: "",
    rssUrl: "",
    latestPostUrl: "",
    recentPosts: [],
    selectedPostDocId: "",
    selectedLaunchKitMarkdown: "",
    blogUrl: "",
  };

  function num(n) {
    return Number(n || 0).toLocaleString();
  }

  function formatBytes(bytes) {
    const b = Number(bytes || 0);
    if (b < 1024) return `${b} B`;
    if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
    if (b < 1024 * 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)} MB`;
    return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  function shortLabel(lbl, range) {
    if (!lbl) return "";
    if (range === "24h") return lbl.slice(11, 16);
    return lbl.slice(5, 10);
  }

  function countryFlag(code) {
    const c = String(code || "").trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(c) || c === "XX") return "";
    return String.fromCodePoint(...[...c].map((ch) => 127397 + ch.charCodeAt(0)));
  }

  function relativeTime(isoStr) {
    const ms = Date.now() - new Date(isoStr).getTime();
    if (!Number.isFinite(ms) || ms < 0) return new Date(isoStr).toLocaleTimeString();
    const sec = Math.floor(ms / 1000);
    if (sec < 60) return `${sec}s ago`;
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min}m ago`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr}h ago`;
    return `${Math.floor(hr / 24)}d ago`;
  }

  function renderChart(container, originSeries, cfSeries, range) {
    container.innerHTML = "";
    const useCf =
      Array.isArray(cfSeries) &&
      cfSeries.length > 0 &&
      (!originSeries || originSeries.every((d) => d.humans === 0 && d.bots === 0));
    const rows = useCf
      ? cfSeries.map((c) => ({ label: c.label, a: c.uniques || c.pageViews, b: c.requests }))
      : (originSeries || []).map((o) => ({ label: o.label, a: o.humans, b: o.bots }));

    if (rows.length === 0) {
      container.appendChild(
        el("p", { className: "muted-text", textContent: "No time-series data yet. Traffic will appear as visits arrive." })
      );
      return;
    }

    const width = 820;
    const height = 196;
    const padLeft = 34;
    const padTop = 10;
    const padBottom = 24;
    const plotW = width - padLeft - 8;
    const plotH = height - padTop - padBottom;
    const maxVal = Math.max(1, ...rows.map((r) => Math.max(r.a + r.b, r.a, r.b)));
    const slotW = plotW / rows.length;
    const barW = Math.max(6, Math.min(28, slotW * 0.64));

    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.setAttribute("class", "chart-svg");
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", "Traffic over time chart");

    const defs = document.createElementNS(ns, "defs");
    const grad = document.createElementNS(ns, "linearGradient");
    grad.setAttribute("id", "spHumanGrad");
    grad.setAttribute("x1", "0");
    grad.setAttribute("y1", "0");
    grad.setAttribute("x2", "0");
    grad.setAttribute("y2", "1");
    const s1 = document.createElementNS(ns, "stop");
    s1.setAttribute("offset", "0%");
    s1.setAttribute("stop-color", "#38bdf8");
    const s2 = document.createElementNS(ns, "stop");
    s2.setAttribute("offset", "100%");
    s2.setAttribute("stop-color", "#0284c7");
    grad.appendChild(s1);
    grad.appendChild(s2);
    defs.appendChild(grad);
    svg.appendChild(defs);

    // Gridlines and Y labels (0, mid, max)
    for (let g = 0; g <= 2; g++) {
      const y = padTop + Math.round((plotH / 2) * g);
      const val = Math.round(maxVal * (1 - g / 2));
      const line = document.createElementNS(ns, "line");
      line.setAttribute("x1", String(padLeft));
      line.setAttribute("x2", String(width - 4));
      line.setAttribute("y1", String(y));
      line.setAttribute("y2", String(y));
      line.setAttribute("class", "chart-grid-line");
      svg.appendChild(line);

      const yLbl = document.createElementNS(ns, "text");
      yLbl.setAttribute("x", String(padLeft - 6));
      yLbl.setAttribute("y", String(y + 3));
      yLbl.setAttribute("text-anchor", "end");
      yLbl.setAttribute("class", "chart-axis-text");
      yLbl.textContent = String(val);
      svg.appendChild(yLbl);
    }

    const readoutEl = document.getElementById("chartReadout");
    const step = rows.length > 14 ? Math.ceil(rows.length / 8) : 1;

    rows.forEach((r, idx) => {
      const x = padLeft + idx * slotW + (slotW - barW) / 2;
      const hA = Math.round((r.a / maxVal) * plotH);
      const hB = Math.round((r.b / maxVal) * plotH);
      const baseLine = padTop + plotH;

      const updateReadout = () => {
        if (readoutEl) {
          readoutEl.textContent = `${shortLabel(r.label, range)} · ${num(r.a)} humans · ${num(r.b)} crawlers`;
        }
      };

      if (hB > 0) {
        const rectB = document.createElementNS(ns, "rect");
        rectB.setAttribute("x", String(x));
        rectB.setAttribute("y", String(baseLine - Math.min(plotH, hA + hB)));
        rectB.setAttribute("width", String(barW));
        rectB.setAttribute("height", String(hB));
        rectB.setAttribute("rx", "3");
        rectB.setAttribute("class", "chart-bar-bot");
        rectB.addEventListener("mouseenter", updateReadout);
        svg.appendChild(rectB);
      }
      if (hA > 0) {
        const rectA = document.createElementNS(ns, "rect");
        rectA.setAttribute("x", String(x));
        rectA.setAttribute("y", String(baseLine - hA));
        rectA.setAttribute("width", String(barW));
        rectA.setAttribute("height", String(hA));
        rectA.setAttribute("rx", "3");
        rectA.setAttribute("class", "chart-bar-human");
        rectA.addEventListener("mouseenter", updateReadout);
        svg.appendChild(rectA);
      }
      if (idx % step === 0 || idx === rows.length - 1) {
        const txt = document.createElementNS(ns, "text");
        txt.setAttribute("x", String(x + barW / 2));
        txt.setAttribute("y", String(height - 6));
        txt.setAttribute("text-anchor", "middle");
        txt.setAttribute("class", "chart-axis-text");
        txt.textContent = shortLabel(r.label, range);
        svg.appendChild(txt);
      }
    });
    container.appendChild(svg);
  }

  function createBarSvg(pct) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("class", "bar-svg");
    svg.setAttribute("viewBox", "0 0 100 6");
    svg.setAttribute("preserveAspectRatio", "none");
    svg.setAttribute("aria-hidden", "true");

    const bg = document.createElementNS(ns, "rect");
    bg.setAttribute("class", "bar-svg-bg");
    bg.setAttribute("width", "100");
    bg.setAttribute("height", "6");
    bg.setAttribute("rx", "3");
    svg.appendChild(bg);

    const fill = document.createElementNS(ns, "rect");
    fill.setAttribute("class", "bar-svg-fill");
    fill.setAttribute("width", String(Math.max(4, Math.min(100, pct))));
    fill.setAttribute("height", "6");
    fill.setAttribute("rx", "3");
    svg.appendChild(fill);
    return svg;
  }

  function renderBarList(container, items, getLabel, getCount, emptyMsg) {
    container.innerHTML = "";
    if (!items || items.length === 0) {
      container.appendChild(el("p", { className: "muted-text", textContent: emptyMsg }));
      return;
    }
    const maxVal = Math.max(1, ...items.map(getCount));
    const total = Math.max(1, items.reduce((acc, it) => acc + getCount(it), 0));
    for (const item of items) {
      const count = getCount(item);
      const pct = Math.round((count / maxVal) * 100);
      const share = Math.round((count / total) * 100);
      container.appendChild(
        el("div", { className: "bar-row" }, [
          el("span", { className: "bar-label", title: getLabel(item), textContent: getLabel(item) }),
          createBarSvg(pct),
          el("span", { className: "bar-count", textContent: `${num(count)} (${share}%)` }),
        ])
      );
    }
  }

  function makeTypeBadge(type) {
    if (type === "post") return el("span", { className: "sp-badge badge-post", textContent: "Article" });
    if (type === "feed") return el("span", { className: "sp-badge badge-feed", textContent: "Feed" });
    return el("span", { className: "sp-badge badge-page", textContent: "Page" });
  }

  function renderOverview(data) {
    const cf = data.cloudflare || {};
    const org = data.origin || {};
    const orgSum = org.summary || {};
    const cfSum = cf.summary || null;

    document.getElementById("siteSub").textContent =
      `${data.config?.siteDomain || "example.com"} · Range ${data.range} · Updated ${new Date(data.generatedAt).toLocaleTimeString()}`;

    const cfChip = document.getElementById("cfStateChip");
    if (cfSum) {
      cfChip.textContent = `Cloudflare Edge Connected (${cf.zone?.name || "active"})`;
      cfChip.className = "sp-pill ok";
    } else if (cf.needsAnalyticsScope) {
      cfChip.textContent = `Zone ${cf.zone?.name || "example.com"} linked · Needs Analytics Read scope`;
      cfChip.className = "sp-pill warn";
    } else {
      cfChip.textContent = "Origin Log Mode";
      cfChip.className = "sp-pill";
    }

    const zoneSelect = document.getElementById("zoneSelect");
    if (Array.isArray(cf.zones) && cf.zones.length > 0) {
      zoneSelect.classList.remove("hidden");
      zoneSelect.innerHTML = cf.zones
        .map((z) => `<option value="${esc(z.id)}" ${z.id === (cf.zone && cf.zone.id) ? "selected" : ""}>${esc(z.name)}</option>`)
        .join("");
    }

    const notice = document.getElementById("cfNotice");
    const noticeTitle = document.getElementById("cfNoticeTitle");
    const noticeBody = document.getElementById("cfNoticeBody");
    if (!cf.configured || cf.needsAnalyticsScope || cf.error) {
      notice.classList.remove("hidden");
      if (cf.needsAnalyticsScope) {
        noticeTitle.textContent = `Origin visitor tracking is live — optional Cloudflare Edge upgrade available`;
        noticeBody.textContent = `Your token recognizes ${cf.zone?.name || "example.com"}, but needs 'Zone → Analytics → Read' to also display edge bandwidth & cache ratio.`;
      } else {
        noticeTitle.textContent = "Cloudflare Edge Analytics Setup";
        noticeBody.textContent = cf.error || "Add a Cloudflare API token in Settings to pull edge metrics.";
      }
    } else {
      notice.classList.add("hidden");
    }

    const uniques = cfSum ? Math.max(cfSum.uniques, orgSum.uniqueVisitors) : orgSum.uniqueVisitors;
    document.getElementById("kpiUniques").textContent = num(uniques);
    document.getElementById("kpiUniquesSub").textContent = cfSum
      ? `Edge: ${num(cfSum.uniques)} · Origin: ${num(orgSum.uniqueVisitors)}`
      : `Origin unique visitors`;

    document.getElementById("kpiViews").textContent = num(cfSum ? Math.max(cfSum.pageViews, orgSum.humanViews) : orgSum.humanViews);
    document.getElementById("kpiViewsSub").textContent = `Origin human views: ${num(orgSum.humanViews)}`;

    document.getElementById("kpiRequests").textContent = num(cfSum ? cfSum.requests : orgSum.totalRequests);
    document.getElementById("kpiRequestsSub").textContent = cfSum
      ? `${formatBytes(cfSum.bytes)} (${num(cfSum.threats)} blocked)`
      : `${formatBytes(orgSum.bytes)} transferred`;

    const countryItems = (cf.countries && cf.countries.length > 0)
      ? cf.countries.map((c) => ({ label: `${countryFlag(c.key)} ${c.key}`.trim(), count: c.count }))
      : (org.countries || []).map((c) => ({
          label: `${countryFlag(c.code)} ${c.name} (${c.code})`.trim(),
          count: c.visits,
        }));
    document.getElementById("kpiCountry").textContent = countryItems[0] ? countryItems[0].label : "—";
    document.getElementById("kpiCountrySub").textContent = countryItems[0] ? `${num(countryItems[0].count)} hits` : "Awaiting visits";

    document.getElementById("kpiCrawlers").textContent = num(orgSum.botHits);
    document.getElementById("kpiCrawlersSub").textContent = `${(org.crawlers || []).length} crawler types seen`;

    document.getElementById("kpiCache").textContent = cfSum ? `${cfSum.cacheRate}%` : "Origin Live";
    document.getElementById("kpiCacheSub").textContent = cfSum ? `${num(cfSum.cachedRequests)} cached hits` : "Origin log telemetry active";

    renderChart(document.getElementById("chartWrap"), org.series, cf.series, data.range);

    document.getElementById("referrerCountPill").textContent = `${(org.referrers || []).length} sources`;
    renderBarList(
      document.getElementById("referrersList"),
      org.referrers || [],
      (r) => r.source,
      (r) => r.count,
      "No referrer traffic recorded in this window yet."
    );

    document.getElementById("countryCountPill").textContent = `${countryItems.length} countries`;
    renderBarList(
      document.getElementById("countriesList"),
      countryItems,
      (c) => c.label,
      (c) => c.count,
      "No country headers recorded in this window yet."
    );

    const blogBody = document.getElementById("blogArticlesBody");
    blogBody.innerHTML = "";
    const articles = org.blogArticles || [];
    document.getElementById("blogCountPill").textContent = `${articles.length} published`;
    if (articles.length === 0) {
      blogBody.appendChild(el("tr", {}, [el("td", { colSpan: "5", className: "muted-text", textContent: "Loading published blog feed…" })]));
    } else {
      for (const art of articles) {
        const crawlLabel = art.crawlersSeen && art.crawlersSeen.length > 0
          ? `${num(art.crawlerHits)} (${art.crawlersSeen.join(", ")})`
          : num(art.crawlerHits);
        blogBody.appendChild(
          el("tr", {}, [
            el("td", {}, [
              el("a", { className: "page-link", href: art.url, target: "_blank", rel: "noopener", textContent: art.title }),
              art.datePublished ? el("span", { className: "page-subpath", textContent: new Date(art.datePublished).toLocaleDateString() }) : null,
            ].filter(Boolean)),
            el("td", {}, [el("span", { className: "sp-badge badge-page", textContent: art.category || "Blog" })]),
            el("td", { className: "num-col", textContent: num(art.humanViews) }),
            el("td", { className: "num-col", title: crawlLabel, textContent: num(art.crawlerHits) }),
            el("td", {}, [
              el("span", {
                className: art.hasContent ? "sp-badge badge-human" : "sp-badge badge-feed",
                textContent: art.hasContent ? "SSR Ready" : "Summary Only",
              }),
            ]),
          ])
        );
      }
    }

    const topBody = document.getElementById("topPagesBody");
    topBody.innerHTML = "";
    const pages = org.topPages || [];
    document.getElementById("pagesCountPill").textContent = `${pages.length} pages`;
    if (pages.length === 0) {
      topBody.appendChild(el("tr", {}, [el("td", { colSpan: "4", className: "muted-text", textContent: "No page hits logged in this window yet." })]));
    } else {
      for (const pg of pages) {
        const href = `https://${data.config?.siteDomain || "example.com"}${pg.path}`;
        topBody.appendChild(
          el("tr", {}, [
            el("td", {}, [
              el("a", { className: "page-link", href, target: "_blank", rel: "noopener", textContent: pg.title }),
              pg.title !== pg.path ? el("span", { className: "page-subpath", textContent: pg.path }) : null,
            ].filter(Boolean)),
            el("td", {}, [makeTypeBadge(pg.type)]),
            el("td", { className: "num-col", textContent: num(pg.humanViews) }),
            el("td", { className: "num-col", textContent: num(pg.uniqueVisitors) }),
          ])
        );
      }
    }

    document.getElementById("crawlersCountPill").textContent = `${(org.crawlers || []).length} crawlers`;
    renderBarList(
      document.getElementById("crawlersList"),
      org.crawlers || [],
      (c) => c.name,
      (c) => c.hits,
      "No crawler hits logged in this window yet."
    );

    const recentBody = document.getElementById("recentVisitsBody");
    recentBody.innerHTML = "";
    const visits = org.recentVisits || [];
    document.getElementById("recentUpdatedPill").textContent = `Last ${visits.length} events`;
    if (visits.length === 0) {
      recentBody.appendChild(el("tr", {}, [el("td", { colSpan: "6", className: "muted-text", textContent: "Waiting for next visitor or crawler hit." })]));
    } else {
      for (const v of visits) {
        const flag = countryFlag(v.country);
        recentBody.appendChild(
          el("tr", {}, [
            el("td", { title: new Date(v.time).toLocaleString(), textContent: relativeTime(v.time) }),
            el("td", { textContent: v.title }),
            el("td", { textContent: flag ? `${flag} ${v.countryName}` : v.countryName }),
            el("td", { textContent: v.source }),
            el("td", {}, [
              el("span", {
                className: v.isBot ? "sp-badge badge-bot" : "sp-badge badge-human",
                textContent: v.isBot ? "Bot" : "Human",
              }),
            ]),
            el("td", { className: "num-col", textContent: String(v.status || 200) }),
          ])
        );
      }
    }
  }

  function renderSelectedLaunchPost(post, fallbackLinks, fallbackUrl) {
    state.latestPostUrl = (post && post.url) || fallbackUrl || "";
    state.selectedLaunchKitMarkdown = (post && post.launchKitMarkdown) || "";
    const titleEl = document.getElementById("latestPostTitle");
    if (titleEl) {
      titleEl.textContent = post && post.title ? post.title : "No published post loaded yet";
    }
    const openLink = document.getElementById("openLatestPostLink");
    if (openLink && state.latestPostUrl) {
      openLink.href = state.latestPostUrl;
    }
    const launchGrid = document.getElementById("launchLinksGrid");
    if (launchGrid) {
      launchGrid.innerHTML = "";
      const links = (post && post.launchLinks) || fallbackLinks || [];
      for (const item of links) {
        launchGrid.appendChild(
          el("div", { className: "channel-card" }, [
            el("div", { className: "channel-head" }, [
              el("strong", { textContent: item.name }),
              el("a", { className: "sp-btn", href: item.url, target: "_blank", rel: "noopener", textContent: "Share \u2197" }),
            ]),
            el("p", { className: "muted-text", textContent: item.audience }),
          ])
        );
      }
    }
  }

  function renderSyndication(dir) {
    state.rssUrl = dir.rssUrl || "";
    state.blogUrl = dir.blogUrl || "";
    state.recentPosts = Array.isArray(dir.recentPosts) ? dir.recentPosts : [];

    const selectEl = document.getElementById("launchPostSelect");
    let activePost = dir.latestPost || null;
    if (selectEl) {
      selectEl.innerHTML = "";
      if (state.recentPosts.length > 0) {
        for (const p of state.recentPosts) {
          const opt = document.createElement("option");
          opt.value = p.docId || p.url || p.title;
          opt.textContent = p.title;
          selectEl.appendChild(opt);
        }
        const matched = state.recentPosts.find((p) => (p.docId || p.url || p.title) === state.selectedPostDocId);
        activePost = matched || state.recentPosts[0];
        state.selectedPostDocId = activePost.docId || activePost.url || activePost.title;
        selectEl.value = state.selectedPostDocId;
        selectEl.classList.remove("hidden");
      } else {
        selectEl.classList.add("hidden");
      }
    }
    renderSelectedLaunchPost(activePost, dir.launchLinks || [], dir.blogUrl || "");

    const grid = document.getElementById("broadcastResults");
    grid.innerHTML = "";
    const lastMap = new Map((dir.lastBroadcast?.results || []).map((r) => [r.service, r]));

    for (const ch of dir.automatedChannels || []) {
      const match = [...lastMap.values()].find((r) => r.service.toLowerCase().includes(ch.name.split(" ")[0].toLowerCase()));
      const statusText = match ? (match.ok ? `OK (${match.detail})` : match.detail) : "Ready";
      grid.appendChild(
        el("div", { className: "channel-card" }, [
          el("div", { className: "channel-head" }, [
            el("strong", { textContent: ch.name }),
            el("span", { className: match && match.ok ? "status-ok" : "muted-text", textContent: statusText }),
          ]),
          el("p", { className: "muted-text", textContent: ch.audience }),
        ])
      );
    }

    const manGrid = document.getElementById("manualPlatformsGrid");
    manGrid.innerHTML = "";
    for (const p of dir.manualPlatforms || []) {
      manGrid.appendChild(
        el("div", { className: "channel-card" }, [
          el("div", { className: "channel-head" }, [
            el("strong", { textContent: p.name }),
            el("a", { className: "sp-btn", href: p.url, target: "_blank", rel: "noopener", textContent: p.actionLabel }),
          ]),
          el("p", { className: "muted-text", textContent: p.note }),
        ])
      );
    }
  }

  function populateSettingsForm(cfg) {
    document.getElementById("cfTokenMaskLabel").textContent = cfg.cfTokenMask || "none";
    document.getElementById("cfZoneInput").value = cfg.cfZoneId || "";
    document.getElementById("siteDomainInput").value = cfg.siteDomain || "example.com";
    document.getElementById("blogRssInput").value = cfg.blogRssUrl || "";
  }

  function switchTab(tabName) {
    state.tab = tabName;
    document.querySelectorAll("[data-tab]").forEach((btn) => {
      const active = btn.dataset.tab === tabName;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });
    document.getElementById("tabOverview").classList.toggle("hidden", tabName !== "overview");
    document.getElementById("tabActivity").classList.toggle("hidden", tabName !== "activity");
    document.getElementById("tabDistribution").classList.toggle("hidden", tabName !== "distribution");
  }

  async function refreshAll() {
    try {
      const qs = new URLSearchParams({ range: state.range, filter: state.filter });
      if (state.zoneId) qs.set("zone", state.zoneId);
      const [ovRes, synRes] = await Promise.all([
        fetch(`./api/overview?${qs.toString()}`),
        fetch("./api/syndication"),
      ]);
      const ov = await ovRes.json();
      if (ov.ok) {
        renderOverview(ov);
        populateSettingsForm(ov.config || {});
      }
      const syn = await synRes.json();
      if (syn.ok && syn.directory) renderSyndication(syn.directory);
    } catch (err) {
      showToast(`Refresh failed: ${err.message}`, "error");
    }
  }

  function wireControls() {
    document.querySelectorAll("[data-tab]").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    document.querySelectorAll("[data-range]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.range = btn.dataset.range;
        document.querySelectorAll("[data-range]").forEach((b) => b.classList.toggle("active", b.dataset.range === state.range));
        refreshAll();
      });
    });

    document.querySelectorAll("[data-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.filter = btn.dataset.filter;
        document.querySelectorAll("[data-filter]").forEach((b) => b.classList.toggle("active", b.dataset.filter === state.filter));
        refreshAll();
      });
    });

    document.getElementById("zoneSelect").addEventListener("change", (e) => {
      state.zoneId = e.target.value;
      refreshAll();
    });

    document.getElementById("refreshBtn").addEventListener("click", refreshAll);

    const toggleSettings = (open) => {
      document.getElementById("settingsPanel").classList.toggle("hidden", !open);
    };
    document.getElementById("settingsBtn").addEventListener("click", () => {
      const hidden = document.getElementById("settingsPanel").classList.contains("hidden");
      toggleSettings(hidden);
    });
    document.getElementById("cfNoticeSettingsBtn").addEventListener("click", () => toggleSettings(true));
    document.getElementById("closeSettingsBtn").addEventListener("click", () => toggleSettings(false));

    document.getElementById("settingsForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const res = await fetch("./api/config", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            cfApiToken: document.getElementById("cfTokenInput").value,
            cfZoneId: document.getElementById("cfZoneInput").value,
            siteDomain: document.getElementById("siteDomainInput").value,
            blogRssUrl: document.getElementById("blogRssInput").value,
          }),
        });
        const data = await res.json();
        if (!data.ok) throw new Error(data.error || "Failed to save");
        document.getElementById("cfTokenInput").value = "";
        showToast("Settings saved");
        toggleSettings(false);
        await refreshAll();
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    document.getElementById("copyRssBtn").addEventListener("click", async () => {
      if (!state.rssUrl) return;
      await copyTextToClipboard(state.rssUrl);
      showToast("Copied RSS feed URL");
    });

    document.getElementById("copyLatestPostBtn").addEventListener("click", async () => {
      if (!state.latestPostUrl) return;
      await copyTextToClipboard(state.latestPostUrl);
      showToast("Copied latest article URL");
    });

    const launchSelect = document.getElementById("launchPostSelect");
    if (launchSelect) {
      launchSelect.addEventListener("change", (e) => {
        state.selectedPostDocId = e.target.value;
        const post = state.recentPosts.find((p) => (p.docId || p.url || p.title) === state.selectedPostDocId) || null;
        renderSelectedLaunchPost(post, [], state.blogUrl);
      });
    }

    const copyKitBtn = document.getElementById("copyLaunchKitBtn");
    if (copyKitBtn) {
      copyKitBtn.addEventListener("click", async () => {
        if (!state.selectedLaunchKitMarkdown) {
          showToast("No launch kit available yet", "error");
          return;
        }
        await copyTextToClipboard(state.selectedLaunchKitMarkdown);
        showToast("Copied Markdown Launch Kit");
      });
    }

    document.getElementById("pingAllBtn").addEventListener("click", async () => {
      const btn = document.getElementById("pingAllBtn");
      btn.disabled = true;
      btn.textContent = "Pinging…";
      try {
        const res = await fetch("./api/syndication/ping", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
        const data = await res.json();
        if (data.ok && data.report) {
          const okCount = (data.report.results || []).filter((r) => r.ok).length;
          showToast(`Broadcast complete (${okCount}/${(data.report.results || []).length} channels OK)`);
        }
        await refreshAll();
      } catch (err) {
        showToast(`Broadcast failed: ${err.message}`, "error");
      } finally {
        btn.disabled = false;
        btn.textContent = "Ping All Open Platforms";
      }
    });
  }

  wireControls();
  refreshAll();
})();
