(function () {
  "use strict";

  const { esc, el, showToast, copyTextToClipboard } = window.PocketUI;

  const state = {
    range: "7d",
    filter: "all",
    tab: "overview",
    chartMode: "split",
    heatMode: "humans",
    pivot: "post",
    zoneId: "",
    slices: {
      section: "",
      country: "",
      referrer: "",
      path: "",
      device: "",
      statusGroup: "",
      ingress: "",
      bucket: "",
      q: "",
    },
    lastOverview: null,
    selectedPivotValue: "",
    drawerTarget: null,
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

  function formatDuration(sec) {
    const s = Math.max(0, Math.round(Number(sec || 0)));
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    const rem = s % 60;
    if (m < 60) return `${m}m ${rem}s`;
    return `${Math.floor(m / 60)}h ${m % 60}m`;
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

  function renderDelta(elId, pct, range) {
    const node = document.getElementById(elId);
    if (!node) return;
    if (pct === undefined || pct === null || Number.isNaN(pct)) {
      node.textContent = "";
      node.className = "kpi-delta";
      return;
    }
    const sign = pct > 0 ? "+" : "";
    const arrow = pct > 0 ? "\u25B2" : pct < 0 ? "\u25BC" : "\u2022";
    node.textContent = `${arrow} ${sign}${pct}% vs prior ${range}`;
    node.className = `kpi-delta ${pct > 0 ? "delta-up" : pct < 0 ? "delta-down" : "muted-text"}`;
  }

  function setSlice(key, value) {
    if (!Object.prototype.hasOwnProperty.call(state.slices, key)) return;
    const next = state.slices[key] === value ? "" : value;
    state.slices[key] = next;
    renderActiveSliceBar();
    refreshAll();
  }

  function clearAllSlices() {
    for (const k of Object.keys(state.slices)) state.slices[k] = "";
    const searchEl = document.getElementById("sliceSearchInput");
    if (searchEl) searchEl.value = "";
    const ingEl = document.getElementById("ingressSelect");
    if (ingEl) ingEl.value = "";
    renderActiveSliceBar();
    refreshAll();
  }

  function renderActiveSliceBar() {
    const row = document.getElementById("activeSlicesRow");
    const clearBtn = document.getElementById("clearSlicesBtn");
    const ingEl = document.getElementById("ingressSelect");
    if (ingEl && ingEl.value !== state.slices.ingress) ingEl.value = state.slices.ingress;
    if (!row) return;
    row.innerHTML = "";
    const labels = {
      section: "Section",
      country: "Country",
      referrer: "Source",
      path: "Page",
      device: "Device",
      statusGroup: "Status",
      ingress: "Ingress",
      bucket: "Window",
      q: "Search",
    };
    const active = Object.entries(state.slices).filter(([, v]) => Boolean(v));
    if (clearBtn) clearBtn.classList.toggle("hidden", active.length === 0);
    row.classList.toggle("hidden", active.length === 0);
    for (const [k, v] of active) {
      const chip = el("button", {
        type: "button",
        className: "slice-chip",
        title: "Click to remove filter",
        textContent: `${labels[k] || k}: ${v} \u00d7`,
      });
      chip.addEventListener("click", () => {
        state.slices[k] = "";
        if (k === "q") {
          const s = document.getElementById("sliceSearchInput");
          if (s) s.value = "";
        }
        renderActiveSliceBar();
        refreshAll();
      });
      row.appendChild(chip);
    }
  }

  function renderChart(container, originSeries, cfSeries, range, opts = {}) {
    container.innerHTML = "";
    const mode = opts.mode || state.chartMode;
    const height = opts.compact ? 132 : 196;
    const useCf =
      !opts.compact &&
      mode === "split" &&
      Array.isArray(cfSeries) &&
      cfSeries.length > 0 &&
      (!originSeries || originSeries.every((d) => d.humans === 0 && d.bots === 0));

    const rows = useCf
      ? cfSeries.map((c) => ({ label: c.label, a: c.uniques || c.pageViews, b: c.requests, raw: c }))
      : (originSeries || []).map((o) => {
          if (mode === "uniques") return { label: o.label, a: o.uniques || 0, b: 0, raw: o };
          if (mode === "bytes") return { label: o.label, a: o.bytes || 0, b: 0, raw: o };
          return { label: o.label, a: o.humans || 0, b: o.bots || 0, raw: o };
        });

    if (rows.length === 0) {
      container.appendChild(
        el("p", { className: "muted-text", textContent: "No time-series data yet for this selection." })
      );
      return;
    }

    const width = 820;
    const padLeft = mode === "bytes" ? 54 : 36;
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
    svg.setAttribute("class", opts.compact ? "chart-svg chart-svg-compact" : "chart-svg");
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", "Traffic over time chart");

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
      yLbl.textContent = mode === "bytes" ? formatBytes(val) : String(val);
      svg.appendChild(yLbl);
    }

    const readoutEl = opts.readoutEl || document.getElementById("chartReadout");
    const step = rows.length > 14 ? Math.ceil(rows.length / 8) : 1;

    rows.forEach((r, idx) => {
      const x = padLeft + idx * slotW + (slotW - barW) / 2;
      const hA = Math.round((r.a / maxVal) * plotH);
      const hB = Math.round((r.b / maxVal) * plotH);
      const baseLine = padTop + plotH;

      const updateReadout = () => {
        if (!readoutEl) return;
        if (mode === "bytes") readoutEl.textContent = `${shortLabel(r.label, range)} · ${formatBytes(r.a)} transferred`;
        else if (mode === "uniques") readoutEl.textContent = `${shortLabel(r.label, range)} · ${num(r.a)} unique visitors`;
        else readoutEl.textContent = `${shortLabel(r.label, range)} · ${num(r.a)} humans · ${num(r.b)} crawlers`;
      };

      const onBarClick = opts.disableSlice ? null : () => setSlice("bucket", r.label);

      if (hB > 0) {
        const rectB = document.createElementNS(ns, "rect");
        rectB.setAttribute("x", String(x));
        rectB.setAttribute("y", String(baseLine - Math.min(plotH, hA + hB)));
        rectB.setAttribute("width", String(barW));
        rectB.setAttribute("height", String(hB));
        rectB.setAttribute("rx", "3");
        rectB.setAttribute("class", "chart-bar-bot");
        rectB.addEventListener("mouseenter", updateReadout);
        if (onBarClick) rectB.addEventListener("click", onBarClick);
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
        if (onBarClick) rectA.addEventListener("click", onBarClick);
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

  function renderBarList(container, items, getLabel, getCount, emptyMsg, opts = {}) {
    if (!container) return;
    container.innerHTML = "";
    if (!items || items.length === 0) {
      container.appendChild(el("p", { className: "muted-text", textContent: emptyMsg }));
      return;
    }
    const maxVal = Math.max(1, ...items.map(getCount));
    const total = Math.max(1, items.reduce((acc, it) => acc + getCount(it), 0));
    const fmt = opts.formatValue || num;
    for (const item of items) {
      const count = getCount(item);
      const pct = Math.round((count / maxVal) * 100);
      const share = Math.round((count / total) * 100);
      const row = el(opts.onClick ? "button" : "div", {
        ...(opts.onClick ? { type: "button" } : {}),
        className: opts.onClick ? "bar-row bar-row-btn" : "bar-row",
      }, [
        el("span", { className: "bar-label", title: getLabel(item), textContent: getLabel(item) }),
        createBarSvg(pct),
        el("span", { className: "bar-count", textContent: `${fmt(count)} (${share}%)` }),
      ]);
      if (opts.onClick) row.addEventListener("click", () => opts.onClick(item));
      container.appendChild(row);
    }
  }

  function makeTypeBadge(type) {
    if (type === "post") return el("span", { className: "sp-badge badge-post", textContent: "Article" });
    if (type === "game") return el("span", { className: "sp-badge badge-game", textContent: "Game" });
    if (type === "feed") return el("span", { className: "sp-badge badge-feed", textContent: "Feed" });
    return el("span", { className: "sp-badge badge-page", textContent: "Page" });
  }

  function renderHeatmap(org) {
    const wrap = document.getElementById("heatmapWrap");
    if (!wrap) return;
    wrap.innerHTML = "";
    const hm = org && org.heatmap;
    if (!hm || !Array.isArray(hm.days)) {
      wrap.appendChild(el("p", { className: "muted-text", textContent: "No heatmap data yet." }));
      return;
    }
    const grid = state.heatMode === "bots" ? hm.bots : hm.humans;
    const maxVal = Math.max(1, state.heatMode === "bots" ? hm.maxBot : hm.maxHuman);

    const tbl = el("div", { className: "heat-grid", role: "grid", ariaLabel: "Activity heatmap" });
    const headerRow = el("div", { className: "heat-row heat-header" }, [
      el("span", { className: "heat-day-lbl", textContent: "" }),
      ...hm.hours.map((h) => el("span", { className: "heat-hour-lbl", textContent: h % 3 === 0 ? String(h).padStart(2, "0") : "" })),
    ]);
    tbl.appendChild(headerRow);

    hm.days.forEach((dayName, dIdx) => {
      const cells = hm.hours.map((hIdx) => {
        const val = (grid[dIdx] && grid[dIdx][hIdx]) || 0;
        const ratio = val / maxVal;
        const level = val === 0 ? 0 : ratio < 0.25 ? 1 : ratio < 0.5 ? 2 : ratio < 0.8 ? 3 : 4;
        return el("span", {
          className: `heat-cell heat-${level}`,
          title: `${dayName} ${String(hIdx).padStart(2, "0")}:00 UTC — ${num(val)} ${state.heatMode}`,
          ariaLabel: `${dayName} ${hIdx}:00 UTC ${val} hits`,
        });
      });
      tbl.appendChild(el("div", { className: "heat-row" }, [
        el("span", { className: "heat-day-lbl", textContent: dayName }),
        ...cells,
      ]));
    });
    wrap.appendChild(tbl);
  }

  function renderDrilldownInto(container, dd, range) {
    if (!container) return;
    container.innerHTML = "";
    const sum = dd.summary || {};
    container.appendChild(
      el("div", { className: "mini-kpi-grid" }, [
        el("div", { className: "mini-kpi" }, [el("span", { textContent: "Uniques" }), el("strong", { textContent: num(sum.uniqueVisitors) })]),
        el("div", { className: "mini-kpi" }, [el("span", { textContent: "Humans" }), el("strong", { textContent: num(sum.humanViews) })]),
        el("div", { className: "mini-kpi" }, [el("span", { textContent: "Bots" }), el("strong", { textContent: num(sum.botHits) })]),
        el("div", { className: "mini-kpi" }, [el("span", { textContent: "Bytes" }), el("strong", { textContent: formatBytes(sum.bytes) })]),
      ])
    );

    const chartHost = el("div", { className: "chart-wrap chart-wrap-compact" });
    const readout = el("p", { className: "muted-text", textContent: `Trend (${range})` });
    container.appendChild(readout);
    container.appendChild(chartHost);
    renderChart(chartHost, dd.series || [], null, range, { compact: true, mode: "split", disableSlice: true, readoutEl: readout });

    const two = el("div", { className: "two-col" });
    const refCard = el("div", { className: "sub-box" }, [el("h3", { className: "sub-heading", textContent: "Top Referrers" })]);
    const refList = el("div", { className: "bar-list" });
    renderBarList(refList, dd.referrers || [], (r) => r.source, (r) => r.count, "No referrers in range.");
    refCard.appendChild(refList);

    const ctyCard = el("div", { className: "sub-box" }, [el("h3", { className: "sub-heading", textContent: "Top Countries" })]);
    const ctyList = el("div", { className: "bar-list" });
    renderBarList(ctyList, dd.countries || [], (c) => `${countryFlag(c.code)} ${c.name}`.trim(), (c) => c.visits, "No countries in range.");
    ctyCard.appendChild(ctyList);
    two.appendChild(refCard);
    two.appendChild(ctyCard);
    container.appendChild(two);

    if ((dd.topPages || []).length > 1) {
      const pgBox = el("div", { className: "sub-box" }, [el("h3", { className: "sub-heading", textContent: "Top Pages in This Slice" })]);
      const pgList = el("div", { className: "bar-list" });
      renderBarList(pgList, dd.topPages.slice(0, 6), (p) => p.title || p.path, (p) => p.humanViews || p.views, "No pages.");
      pgBox.appendChild(pgList);
      container.appendChild(pgBox);
    }

    const recentBox = el("div", { className: "sub-box" }, [el("h3", { className: "sub-heading", textContent: `Recent Hits (${(dd.recentVisits || []).length})` })]);
    if ((dd.recentVisits || []).length === 0) {
      recentBox.appendChild(el("p", { className: "muted-text", textContent: "No recent hits." }));
    } else {
      const list = el("div", { className: "compact-hit-list" });
      for (const v of dd.recentVisits.slice(0, 12)) {
        list.appendChild(
          el("div", { className: "compact-hit-row" }, [
            el("span", { className: "muted-text", textContent: relativeTime(v.time) }),
            el("span", { className: "compact-hit-path", title: v.path, textContent: v.title || v.path }),
            el("span", { className: "muted-text", textContent: v.source }),
            el("span", { className: v.isBot ? "sp-badge badge-bot" : "sp-badge badge-human", textContent: v.isBot ? "Bot" : v.deviceType }),
          ])
        );
      }
      recentBox.appendChild(list);
    }
    container.appendChild(recentBox);
  }

  async function fetchDrilldown(type, value) {
    const qs = new URLSearchParams({ type, value, range: state.range, filter: state.filter });
    if (state.slices.ingress) qs.set("ingress", state.slices.ingress);
    const res = await fetch(`./api/drilldown?${qs.toString()}`);
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || "Drilldown failed");
    return data.drilldown;
  }

  async function openDrawer(type, value, displayTitle) {
    const backdrop = document.getElementById("drilldownBackdrop");
    const drawer = document.getElementById("drilldownDrawer");
    const titleEl = document.getElementById("drawerTitle");
    const typePill = document.getElementById("drawerTypePill");
    const body = document.getElementById("drawerBody");
    if (!drawer || !body) return;
    state.drawerTarget = { type, value };
    typePill.textContent = type.toUpperCase();
    titleEl.textContent = displayTitle || value;
    body.innerHTML = "";
    body.appendChild(el("p", { className: "muted-text", textContent: "Loading deep-dive telemetry…" }));
    backdrop.classList.remove("hidden");
    drawer.classList.remove("hidden");
    try {
      const dd = await fetchDrilldown(type, value);
      titleEl.textContent = dd.label || displayTitle || value;
      renderDrilldownInto(body, dd, state.range);
    } catch (err) {
      body.innerHTML = "";
      body.appendChild(el("p", { className: "muted-text", textContent: `Failed to load drilldown: ${err.message}` }));
    }
  }

  function closeDrawer() {
    document.getElementById("drilldownBackdrop")?.classList.add("hidden");
    document.getElementById("drilldownDrawer")?.classList.add("hidden");
  }

  function getPivotItems(org) {
    if (!org) return [];
    if (state.pivot === "post") {
      return (org.blogArticles || []).map((a) => ({ value: a.docId, label: a.title, meta: `${num(a.humanViews)} views · ${num(a.crawlerHits)} crawls` }));
    }
    if (state.pivot === "section") {
      return (org.sections || []).map((s) => ({ value: s.id, label: s.label, meta: `${num(s.humanViews)} views · ${formatBytes(s.bytes)}` }));
    }
    if (state.pivot === "referrer") {
      return (org.referrers || []).map((r) => ({ value: r.source, label: r.source, meta: `${num(r.count)} hits · ${r.channel || ""}` }));
    }
    if (state.pivot === "country") {
      return (org.countries || []).map((c) => ({ value: c.code, label: `${countryFlag(c.code)} ${c.name}`.trim(), meta: `${num(c.visits)} visits` }));
    }
    if (state.pivot === "device") {
      return (org.devices?.types || []).map((d) => ({ value: d.label, label: d.label, meta: `${num(d.count)} views` }));
    }
    if (state.pivot === "crawler") {
      return (org.crawlers || []).map((c) => ({ value: c.name, label: c.name, meta: `${num(c.hits)} hits · ${c.category || ""}` }));
    }
    return [];
  }

  async function renderExplorer(org) {
    const listEl = document.getElementById("explorerList");
    const inspEl = document.getElementById("explorerInspector");
    if (!listEl || !inspEl) return;
    listEl.innerHTML = "";
    const items = getPivotItems(org);
    if (items.length === 0) {
      listEl.appendChild(el("p", { className: "muted-text", textContent: "No items available for this dimension." }));
      inspEl.innerHTML = "";
      inspEl.appendChild(el("p", { className: "muted-text", textContent: "Try widening the timeframe or clearing filters." }));
      return;
    }
    if (!items.some((i) => i.value === state.selectedPivotValue)) {
      state.selectedPivotValue = items[0].value;
    }
    for (const item of items) {
      const btn = el("button", {
        type: "button",
        className: `explorer-item${item.value === state.selectedPivotValue ? " active" : ""}`,
      }, [
        el("strong", { textContent: item.label }),
        el("span", { className: "muted-text", textContent: item.meta }),
      ]);
      btn.addEventListener("click", async () => {
        state.selectedPivotValue = item.value;
        listEl.querySelectorAll(".explorer-item").forEach((n) => n.classList.remove("active"));
        btn.classList.add("active");
        inspEl.innerHTML = "";
        inspEl.appendChild(el("p", { className: "muted-text", textContent: "Loading drilldown…" }));
        try {
          const dd = await fetchDrilldown(state.pivot, item.value);
          renderDrilldownInto(inspEl, dd, state.range);
        } catch (err) {
          inspEl.textContent = err.message;
        }
      });
      listEl.appendChild(btn);
    }

    if (state.tab === "explorer" && state.selectedPivotValue) {
      try {
        const dd = await fetchDrilldown(state.pivot, state.selectedPivotValue);
        renderDrilldownInto(inspEl, dd, state.range);
      } catch (err) {
        inspEl.textContent = err.message;
      }
    }
    renderHeatmap(org);
  }

  function renderAudience(org) {
    const sess = org.sessions || {};
    document.getElementById("kpiSessions").textContent = num(sess.totalSessions);
    document.getElementById("kpiBounce").textContent = `${sess.bounceRatePct || 0}%`;
    document.getElementById("kpiPagesPerSess").textContent = String(sess.avgPagesPerSession || 0);
    document.getElementById("kpiAvgDur").textContent = formatDuration(sess.avgDurationSec);
    document.getElementById("kpiReturning").textContent = num(sess.returningVisitors);

    document.getElementById("channelCountPill").textContent = `${(org.channels || []).length} channels`;
    renderBarList(document.getElementById("channelsList"), org.channels || [], (c) => c.channel, (c) => c.count, "No channel data.");

    document.getElementById("multiPagePill").textContent = `${num(sess.multiPageSessions)} multi-page`;
    renderBarList(document.getElementById("depthList"), sess.depthBuckets || [], (d) => d.label, (d) => d.count, "No sessions.");

    renderBarList(
      document.getElementById("deviceTypesList"),
      org.devices?.types || [],
      (d) => d.label,
      (d) => d.count,
      "No device data.",
      { onClick: (d) => setSlice("device", d.label) }
    );
    renderBarList(document.getElementById("browsersList"), org.devices?.browsers || [], (b) => b.label, (b) => b.count, "No browser data.");
    renderBarList(document.getElementById("osList"), org.devices?.operatingSystems || [], (o) => o.label, (o) => o.count, "No OS data.");

    renderBarList(
      document.getElementById("landingPagesList"),
      sess.landingPages || [],
      (p) => p.title || p.path,
      (p) => p.sessions,
      "No landing pages.",
      { onClick: (p) => openDrawer("page", p.path, p.title) }
    );

    const transEl = document.getElementById("transitionsList");
    transEl.innerHTML = "";
    const flows = sess.transitions || [];
    if (flows.length === 0) {
      transEl.appendChild(el("p", { className: "muted-text", textContent: "No multi-page navigation transitions in this window yet." }));
    } else {
      for (const f of flows) {
        transEl.appendChild(
          el("div", { className: "flow-row" }, [
            el("span", { className: "flow-step", title: f.fromPath, textContent: f.fromTitle || f.fromPath }),
            el("span", { className: "muted-text", textContent: "\u2192" }),
            el("span", { className: "flow-step", title: f.toPath, textContent: f.toTitle || f.toPath }),
            el("span", { className: "bar-count", textContent: num(f.count) }),
          ])
        );
      }
    }
  }

  function renderHealth(org) {
    const health = org.health || {};
    renderBarList(
      document.getElementById("ingressList"),
      health.ingress || [],
      (i) => i.label,
      (i) => i.requests,
      "No ingress telemetry.",
      { onClick: (i) => setSlice("ingress", i.id) }
    );
    document.getElementById("mediaRangeMeta").textContent =
      `Media 206 streams: ${num(health.mediaRangeHits)} hits (${formatBytes(health.mediaRangeBytes)})`;
    renderBarList(
      document.getElementById("bandwidthSectionList"),
      health.bandwidthBySection || [],
      (b) => b.label,
      (b) => b.bytes,
      "No bandwidth data.",
      { formatValue: formatBytes, onClick: (b) => setSlice("section", b.id) }
    );
    renderBarList(
      document.getElementById("statusGroupsList"),
      health.statusGroups || [],
      (g) => g.group,
      (g) => g.count,
      "No status groups.",
      { onClick: (g) => setSlice("statusGroup", g.group) }
    );
    renderBarList(document.getElementById("statusCodesList"), health.statusCodes || [], (c) => `HTTP ${c.code}`, (c) => c.count, "No status codes.");

    const errBody = document.getElementById("topErrorsBody");
    errBody.innerHTML = "";
    const errs = health.topErrors || [];
    document.getElementById("errorsCountPill").textContent = `${errs.length} paths`;
    if (errs.length === 0) {
      errBody.appendChild(el("tr", {}, [el("td", { colSpan: "4", className: "muted-text", textContent: "Zero 4xx/5xx error paths in this window." })]));
    } else {
      for (const e of errs) {
        errBody.appendChild(
          el("tr", {}, [
            el("td", { className: "page-subpath", title: e.path, textContent: e.path }),
            el("td", {}, [
              el("span", {
                className: e.isScanner ? "sp-badge badge-bot" : "sp-badge badge-feed",
                textContent: e.isScanner ? "Scanner Probe" : "Check Link",
              }),
            ]),
            el("td", { className: "num-col", textContent: String(e.status) }),
            el("td", { className: "num-col", textContent: num(e.count) }),
          ])
        );
      }
    }
  }

  function renderOverview(data) {
    state.lastOverview = data;
    const cf = data.cloudflare || {};
    const org = data.origin || {};
    const orgSum = org.summary || {};
    const cmp = org.comparison?.deltas || {};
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
    renderDelta("kpiUniquesDelta", cmp.uniqueVisitorsPct, data.range);
    document.getElementById("kpiUniquesSub").textContent = cfSum
      ? `Edge: ${num(cfSum.uniques)} · Origin: ${num(orgSum.uniqueVisitors)}`
      : `Origin unique visitors`;

    document.getElementById("kpiViews").textContent = num(cfSum ? Math.max(cfSum.pageViews, orgSum.humanViews) : orgSum.humanViews);
    renderDelta("kpiViewsDelta", cmp.humanViewsPct, data.range);
    document.getElementById("kpiViewsSub").textContent = `Origin human views: ${num(orgSum.humanViews)}`;

    document.getElementById("kpiRequests").textContent = num(cfSum ? cfSum.requests : orgSum.totalRequests);
    renderDelta("kpiRequestsDelta", cmp.totalRequestsPct, data.range);
    document.getElementById("kpiRequestsSub").textContent = cfSum
      ? `${formatBytes(cfSum.bytes)} (${num(cfSum.threats)} blocked)`
      : `${formatBytes(orgSum.bytes)} transferred`;

    const countryItems = (cf.countries && cf.countries.length > 0)
      ? cf.countries.map((c) => ({ code: c.key, label: `${countryFlag(c.key)} ${c.key}`.trim(), count: c.count }))
      : (org.countries || []).map((c) => ({
          code: c.code,
          label: `${countryFlag(c.code)} ${c.name} (${c.code})`.trim(),
          count: c.visits,
        }));
    document.getElementById("kpiCountry").textContent = countryItems[0] ? countryItems[0].label : "—";
    document.getElementById("kpiCountrySub").textContent = countryItems[0] ? `${num(countryItems[0].count)} hits` : "Awaiting visits";

    document.getElementById("kpiCrawlers").textContent = num(orgSum.botHits);
    renderDelta("kpiCrawlersDelta", cmp.botHitsPct, data.range);
    document.getElementById("kpiCrawlersSub").textContent = `${(org.crawlers || []).length} crawler types seen`;

    document.getElementById("kpiCache").textContent = cfSum ? `${cfSum.cacheRate}%` : formatBytes(org.health?.mediaRangeBytes || 0);
    document.getElementById("kpiCacheSub").textContent = cfSum
      ? `${num(cfSum.cachedRequests)} cached hits`
      : `${num(org.health?.mediaRangeHits || 0)} media 206 streams`;

    const secStrip = document.getElementById("sectionsStrip");
    secStrip.innerHTML = "";
    for (const sec of org.sections || []) {
      const btn = el("button", {
        type: "button",
        className: `section-pill-card${state.slices.section === sec.id ? " active" : ""}`,
      }, [
        el("span", { className: "section-card-label", textContent: sec.label }),
        el("strong", { textContent: `${num(sec.humanViews)} views` }),
        el("span", { className: "muted-text", textContent: `${num(sec.uniqueVisitors)} uniq · ${formatBytes(sec.bytes)}` }),
      ]);
      btn.addEventListener("click", () => setSlice("section", sec.id));
      secStrip.appendChild(btn);
    }

    renderChart(document.getElementById("chartWrap"), org.series, cf.series, data.range);

    document.getElementById("referrerCountPill").textContent = `${(org.referrers || []).length} sources`;
    renderBarList(
      document.getElementById("referrersList"),
      org.referrers || [],
      (r) => r.source,
      (r) => r.count,
      "No referrer traffic recorded in this window yet.",
      { onClick: (r) => setSlice("referrer", r.source) }
    );

    document.getElementById("countryCountPill").textContent = `${countryItems.length} countries`;
    renderBarList(
      document.getElementById("countriesList"),
      countryItems,
      (c) => c.label,
      (c) => c.count,
      "No country headers recorded in this window yet.",
      { onClick: (c) => setSlice("country", c.code) }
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
        const topRef = art.topReferrers && art.topReferrers[0] ? ` · Top: ${art.topReferrers[0].source}` : "";
        const inspectBtn = el("button", { type: "button", className: "sp-btn sp-btn-sm", textContent: "Inspect" });
        inspectBtn.addEventListener("click", () => openDrawer("post", art.docId, art.title));
        blogBody.appendChild(
          el("tr", {}, [
            el("td", {}, [
              el("a", { className: "page-link", href: art.url, target: "_blank", rel: "noopener", textContent: art.title }),
              el("span", {
                className: "page-subpath",
                textContent: `${art.datePublished ? new Date(art.datePublished).toLocaleDateString() : ""}${topRef}`,
              }),
            ]),
            el("td", {}, [el("span", { className: "sp-badge badge-page", textContent: art.category || "Blog" })]),
            el("td", { className: "num-col", textContent: num(art.humanViews) }),
            el("td", { className: "num-col", title: crawlLabel, textContent: num(art.crawlerHits) }),
            el("td", {}, [inspectBtn]),
          ])
        );
      }
    }

    const topBody = document.getElementById("topPagesBody");
    topBody.innerHTML = "";
    const pages = org.topPages || [];
    document.getElementById("pagesCountPill").textContent = `${pages.length} pages`;
    if (pages.length === 0) {
      topBody.appendChild(el("tr", {}, [el("td", { colSpan: "5", className: "muted-text", textContent: "No page hits logged in this window yet." })]));
    } else {
      for (const pg of pages) {
        const href = `https://${data.config?.siteDomain || "example.com"}${pg.path}`;
        const inspectBtn = el("button", { type: "button", className: "sp-btn sp-btn-sm", textContent: "Inspect" });
        inspectBtn.addEventListener("click", () => openDrawer("page", pg.path, pg.title));
        topBody.appendChild(
          el("tr", {}, [
            el("td", {}, [
              el("a", { className: "page-link", href, target: "_blank", rel: "noopener", textContent: pg.title }),
              pg.title !== pg.path ? el("span", { className: "page-subpath", textContent: pg.path }) : null,
            ].filter(Boolean)),
            el("td", {}, [makeTypeBadge(pg.type)]),
            el("td", { className: "num-col", textContent: num(pg.humanViews) }),
            el("td", { className: "num-col", textContent: num(pg.uniqueVisitors) }),
            el("td", {}, [inspectBtn]),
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
      "No crawler hits logged in this window yet.",
      { onClick: (c) => openDrawer("crawler", c.name, c.name) }
    );

    const recentBody = document.getElementById("recentVisitsBody");
    recentBody.innerHTML = "";
    const visits = org.recentVisits || [];
    document.getElementById("recentUpdatedPill").textContent = `Last ${visits.length} events`;
    if (visits.length === 0) {
      recentBody.appendChild(el("tr", {}, [el("td", { colSpan: "7", className: "muted-text", textContent: "Waiting for next visitor or crawler hit." })]));
    } else {
      for (const v of visits) {
        const flag = countryFlag(v.country);
        const row = el("tr", { className: "clickable-row" }, [
          el("td", { title: new Date(v.time).toLocaleString(), textContent: relativeTime(v.time) }),
          el("td", { title: v.path, textContent: v.title }),
          el("td", { textContent: flag ? `${flag} ${v.countryName}` : v.countryName }),
          el("td", { textContent: v.source }),
          el("td", { textContent: v.isBot ? "Bot" : `${v.deviceType || ""}${v.os ? ` · ${v.os}` : ""}` }),
          el("td", {}, [
            el("span", {
              className: v.isBot ? "sp-badge badge-bot" : "sp-badge badge-human",
              textContent: v.isBot ? "Bot" : "Human",
            }),
          ]),
          el("td", { className: "num-col", textContent: String(v.status || 200) }),
        ]);
        row.addEventListener("click", () => openDrawer("page", v.path, v.title));
        recentBody.appendChild(row);
      }
    }

    renderAudience(org);
    renderHealth(org);
    renderExplorer(org);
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

    const clLink = document.getElementById("checklistSheetLink");
    if (clLink && dir.waymarkSheets?.checklistUrl) {
      clLink.href = dir.waymarkSheets.checklistUrl;
      clLink.classList.remove("hidden");
    }
    const wbLink = document.getElementById("workbenchSheetLink");
    if (wbLink && dir.waymarkSheets?.workbenchUrl) {
      wbLink.href = dir.waymarkSheets.workbenchUrl;
      wbLink.classList.remove("hidden");
    }

    const tier1Grid = document.getElementById("tier1Grid");
    if (tier1Grid) {
      tier1Grid.innerHTML = "";
      const labels = { bluesky: "Bluesky", devto: "Dev.to", hashnode: "Hashnode" };
      const t1 = dir.tier1 || {};
      for (const key of ["bluesky", "devto", "hashnode"]) {
        const info = t1[key] || { connected: false, identity: "", postedCount: 0 };
        tier1Grid.appendChild(
          el("div", { className: "channel-card" }, [
            el("div", { className: "channel-head" }, [
              el("strong", { textContent: labels[key] || key }),
              el("span", {
                className: info.connected ? "sp-badge badge-human" : "sp-badge badge-feed",
                textContent: info.connected ? "Connected" : info.postedCount > 0 ? "Ledger Active" : "Not Configured",
              }),
            ]),
            el("p", {
              className: "muted-text",
              textContent: `${info.identity ? `@${info.identity} · ` : ""}${num(info.postedCount)} cross-post(s) tracked`,
            }),
          ])
        );
      }
    }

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
    const map = {
      overview: "tabOverview",
      explorer: "tabExplorer",
      audience: "tabAudience",
      health: "tabHealth",
      activity: "tabActivity",
      distribution: "tabDistribution",
    };
    for (const [k, id] of Object.entries(map)) {
      document.getElementById(id)?.classList.toggle("hidden", k !== tabName);
    }
    if (tabName === "explorer" && state.lastOverview?.origin) {
      renderExplorer(state.lastOverview.origin);
    }
  }

  function triggerDownload(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function refreshAll() {
    try {
      const qs = new URLSearchParams({ range: state.range, filter: state.filter });
      if (state.zoneId) qs.set("zone", state.zoneId);
      for (const [k, v] of Object.entries(state.slices)) {
        if (v) qs.set(k, v);
      }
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

    document.querySelectorAll("[data-chart-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.chartMode = btn.dataset.chartMode;
        document.querySelectorAll("[data-chart-mode]").forEach((b) => b.classList.toggle("active", b.dataset.chartMode === state.chartMode));
        if (state.lastOverview) {
          renderChart(
            document.getElementById("chartWrap"),
            state.lastOverview.origin?.series,
            state.lastOverview.cloudflare?.series,
            state.lastOverview.range
          );
        }
      });
    });

    document.querySelectorAll("[data-heat-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.heatMode = btn.dataset.heatMode;
        document.querySelectorAll("[data-heat-mode]").forEach((b) => b.classList.toggle("active", b.dataset.heatMode === state.heatMode));
        if (state.lastOverview?.origin) renderHeatmap(state.lastOverview.origin);
      });
    });

    document.querySelectorAll("[data-pivot]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.pivot = btn.dataset.pivot;
        state.selectedPivotValue = "";
        document.querySelectorAll("[data-pivot]").forEach((b) => b.classList.toggle("active", b.dataset.pivot === state.pivot));
        if (state.lastOverview?.origin) renderExplorer(state.lastOverview.origin);
      });
    });

    document.getElementById("applySearchBtn")?.addEventListener("click", () => {
      state.slices.q = (document.getElementById("sliceSearchInput")?.value || "").trim();
      renderActiveSliceBar();
      refreshAll();
    });

    document.getElementById("sliceSearchInput")?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        state.slices.q = e.target.value.trim();
        renderActiveSliceBar();
        refreshAll();
      }
    });

    document.getElementById("ingressSelect")?.addEventListener("change", (e) => {
      state.slices.ingress = e.target.value;
      renderActiveSliceBar();
      refreshAll();
    });

    document.getElementById("filterCleanDomainBtn")?.addEventListener("click", () => {
      state.slices.ingress = "domain";
      renderActiveSliceBar();
      refreshAll();
    });

    document.getElementById("clearSlicesBtn")?.addEventListener("click", clearAllSlices);
    document.getElementById("drawerCloseBtn")?.addEventListener("click", closeDrawer);
    document.getElementById("drilldownBackdrop")?.addEventListener("click", closeDrawer);
    document.getElementById("drawerApplySliceBtn")?.addEventListener("click", () => {
      if (!state.drawerTarget) return;
      const { type, value } = state.drawerTarget;
      closeDrawer();
      if (type === "page") setSlice("path", value);
      else if (type === "post") {
        const art = (state.lastOverview?.origin?.blogArticles || []).find((a) => a.docId === value);
        setSlice("path", art?.path || value);
      } else if (type === "country") setSlice("country", value);
      else if (type === "referrer" || type === "crawler") setSlice("referrer", value);
      else if (type === "section") setSlice("section", value);
      else if (type === "device") setSlice("device", value);
    });

    document.getElementById("exportJsonBtn")?.addEventListener("click", () => {
      if (!state.lastOverview) return;
      triggerDownload(`site-pulse-${state.range}.json`, JSON.stringify(state.lastOverview, null, 2), "application/json");
    });

    document.getElementById("exportCsvBtn")?.addEventListener("click", () => {
      const pages = state.lastOverview?.origin?.topPages || [];
      const rows = [["path", "title", "section", "type", "humanViews", "uniqueVisitors", "bytes"]];
      for (const p of pages) {
        rows.push([p.path, p.title, p.section || "", p.type || "", p.humanViews || 0, p.uniqueVisitors || 0, p.bytes || 0]);
      }
      const csv = rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",")).join("\n");
      triggerDownload(`site-pulse-pages-${state.range}.csv`, csv, "text/csv");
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
