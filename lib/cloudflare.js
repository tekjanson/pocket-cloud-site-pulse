"use strict";

const CACHE_TTL_MS = 2 * 60 * 1000;
const _cfCache = new Map();

function getRangeBounds(range) {
  const now = new Date();
  if (range === "24h") {
    const start = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    return {
      dataset: "httpRequests1hGroups",
      dimKey: "datetime",
      limit: 24,
      filter: {
        datetime_geq: start.toISOString(),
        datetime_leq: now.toISOString(),
      },
    };
  }
  const days = range === "30d" ? 30 : 7;
  const start = new Date(now.getTime() - (days - 1) * 24 * 60 * 60 * 1000);
  return {
    dataset: "httpRequests1dGroups",
    dimKey: "date",
    limit: days,
    filter: {
      date_geq: start.toISOString().slice(0, 10),
      date_leq: now.toISOString().slice(0, 10),
    },
  };
}

function buildGraphQlQuery(zoneTag, range) {
  const bounds = getRangeBounds(range);
  const filterKey = bounds.dimKey === "datetime" ? "datetime_geq" : "date_geq";
  const filterEnd = bounds.dimKey === "datetime" ? "datetime_leq" : "date_leq";
  const query = `{
    viewer {
      zones(filter: { zoneTag: "${zoneTag}" }) {
        groups: ${bounds.dataset}(
          limit: ${bounds.limit},
          orderBy: [${bounds.dimKey}_ASC],
          filter: { ${filterKey}: "${bounds.filter[filterKey]}", ${filterEnd}: "${bounds.filter[filterEnd]}" }
        ) {
          dimensions { label: ${bounds.dimKey} }
          uniq { uniques }
          sum {
            requests
            pageViews
            bytes
            cachedRequests
            threats
            countryMap { clientCountryName requests threats }
            browserMap { uaBrowserFamily pageViews }
            responseStatusMap { edgeResponseStatus requests }
          }
        }
      }
    }
  }`;
  return { query, dimKey: bounds.dimKey };
}

function aggregateGroups(groups) {
  let requests = 0;
  let pageViews = 0;
  let bytes = 0;
  let cachedRequests = 0;
  let threats = 0;
  let uniques = 0;
  const countries = new Map();
  const browsers = new Map();
  const statuses = new Map();

  const series = (groups || []).map((g) => {
    const sum = g.sum || {};
    const u = Number(g.uniq?.uniques || 0);
    const req = Number(sum.requests || 0);
    const pv = Number(sum.pageViews || 0);
    requests += req;
    pageViews += pv;
    bytes += Number(sum.bytes || 0);
    cachedRequests += Number(sum.cachedRequests || 0);
    threats += Number(sum.threats || 0);
    uniques += u;

    for (const c of sum.countryMap || []) {
      const code = String(c.clientCountryName || "XX").toUpperCase();
      countries.set(code, (countries.get(code) || 0) + Number(c.requests || 0));
    }
    for (const b of sum.browserMap || []) {
      const name = String(b.uaBrowserFamily || "Other");
      browsers.set(name, (browsers.get(name) || 0) + Number(b.pageViews || 0));
    }
    for (const st of sum.responseStatusMap || []) {
      const code = String(st.edgeResponseStatus || "0");
      statuses.set(code, (statuses.get(code) || 0) + Number(st.requests || 0));
    }

    return {
      label: String(g.dimensions?.label || ""),
      requests: req,
      pageViews: pv,
      uniques: u,
      cachedRequests: Number(sum.cachedRequests || 0),
    };
  });

  const toSortedList = (map) =>
    [...map.entries()]
      .map(([key, count]) => ({ key, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 15);

  return {
    summary: {
      requests,
      pageViews,
      uniques,
      bytes,
      cachedRequests,
      cacheRate: requests > 0 ? Math.round((cachedRequests / requests) * 1000) / 10 : 0,
      threats,
    },
    series,
    countries: toSortedList(countries),
    browsers: toSortedList(browsers),
    statuses: toSortedList(statuses),
  };
}

/**
 * Fetch Cloudflare zones and GraphQL Analytics for the requested range.
 * Gracefully identifies missing Zone Analytics Read permission.
 * @param {{ apiToken: string, zoneId?: string, range?: string, fetchFn?: Function, bypassCache?: boolean }} opts
 * @returns {Promise<Object>}
 */
async function fetchCloudflareAnalytics({
  apiToken,
  zoneId = "",
  range = "7d",
  fetchFn = globalThis.fetch,
  bypassCache = false,
}) {
  const token = String(apiToken || "").trim();
  if (!token) {
    return {
      configured: false,
      connected: false,
      needsAnalyticsScope: false,
      zones: [],
      zone: null,
      error: "No Cloudflare API token configured.",
    };
  }

  const cacheKey = `${zoneId || "auto"}:${range}`;
  if (!bypassCache) {
    const cached = _cfCache.get(cacheKey);
    if (cached && (Date.now() - cached.at) < CACHE_TTL_MS) {
      return cached.data;
    }
  }

  const headers = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };

  let zones = [];
  try {
    const zResp = await fetchFn("https://api.cloudflare.com/client/v4/zones?per_page=50", {
      headers,
      signal: AbortSignal.timeout ? AbortSignal.timeout(8000) : undefined,
    });
    const zJson = await zResp.json();
    if (!zJson.success) {
      const msg = (zJson.errors || []).map((e) => e.message).join("; ") || "Cloudflare token rejected";
      return { configured: true, connected: false, needsAnalyticsScope: false, zones: [], zone: null, error: msg };
    }
    zones = (zJson.result || []).map((z) => ({
      id: z.id,
      name: z.name,
      status: z.status,
      plan: z.plan?.name || "",
    }));
  } catch (err) {
    return {
      configured: true,
      connected: false,
      needsAnalyticsScope: false,
      zones: [],
      zone: null,
      error: err && err.message ? err.message : "Failed to reach Cloudflare API",
    };
  }

  const activeZone = (zoneId && zones.find((z) => z.id === zoneId || z.name === zoneId)) || zones[0] || null;
  if (!activeZone) {
    return {
      configured: true,
      connected: true,
      needsAnalyticsScope: false,
      zones: [],
      zone: null,
      error: "Token has no accessible zones.",
    };
  }

  try {
    const { query } = buildGraphQlQuery(activeZone.id, range);
    const gResp = await fetchFn("https://api.cloudflare.com/client/v4/graphql", {
      method: "POST",
      headers,
      body: JSON.stringify({ query }),
      signal: AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined,
    });
    const gJson = await gResp.json();
    if (Array.isArray(gJson.errors) && gJson.errors.length > 0) {
      const errMsg = gJson.errors.map((e) => e.message).join("; ");
      const needsAnalyticsScope = /analytics\.read|authz|permission/i.test(errMsg);
      const out = {
        configured: true,
        connected: true,
        needsAnalyticsScope,
        zones,
        zone: activeZone,
        error: needsAnalyticsScope
          ? "Token can read your zone list, but needs 'Zone → Analytics → Read' permission for Cloudflare edge analytics."
          : errMsg,
      };
      _cfCache.set(cacheKey, { at: Date.now(), data: out });
      return out;
    }

    const groups = gJson?.data?.viewer?.zones?.[0]?.groups || [];
    const aggregated = aggregateGroups(groups);
    const out = {
      configured: true,
      connected: true,
      needsAnalyticsScope: false,
      zones,
      zone: activeZone,
      range,
      ...aggregated,
      error: null,
    };
    _cfCache.set(cacheKey, { at: Date.now(), data: out });
    return out;
  } catch (err) {
    return {
      configured: true,
      connected: true,
      needsAnalyticsScope: false,
      zones,
      zone: activeZone,
      error: err && err.message ? err.message : "Cloudflare GraphQL query failed",
    };
  }
}

module.exports = {
  fetchCloudflareAnalytics,
  aggregateGroups,
  clearCache: () => _cfCache.clear(),
};
