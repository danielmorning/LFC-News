// Builds data.json for the Liverpool inbox. Runs in GitHub Actions (Node 20+), no dependencies.
// Each section is fetched on its own: if one fails, the previous copy of that section is kept.
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const OUT = new URL("../data.json", import.meta.url);
const UA = "Mozilla/5.0 (compatible; LFCInbox/1.0)";

const HOSTS = {
  "liverpoolfc.com": "Liverpool FC", "bbc.co.uk": "BBC Sport", "bbc.com": "BBC Sport", "skysports.com": "Sky Sports",
  "theathletic.com": "The Athletic", "nytimes.com": "The Athletic", "theguardian.com": "The Guardian",
  "premierleague.com": "Premier League", "espn.co.uk": "ESPN UK", "football365.com": "Football365",
};
const ALLOWED_NAME = /^(liverpool fc|bbc( sport)?|sky sports|the athletic|the guardian|guardian|premier league|espn( uk)?|football365)$/i;
const BLOCKED = /sportpesa|betting|betway|bet365|oddschecker|casino|kenya|nairobi|pulse\.|\.ke\b/i;
// Strictly "trusted" for transfer alerts (Football365 is allowed in the feed but is gossip-heavy, so it is not).
const TRUSTED_SOURCE = /^(liverpool fc|bbc sport|sky sports|the athletic|the guardian|premier league|espn uk)$/i;
const NAMED = /romano|ornstein/i;
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } };
// Is this story from a publisher on the list? (Romano/Ornstein stories pass only on the gossip tab, and never from blocked sites.)
export function isAllowed(it, { named = false } = {}) {
  if (BLOCKED.test(hostOf(it.url) + " " + (it.src || ""))) return false;
  const h = hostOf(it.url);
  if (Object.keys(HOSTS).some((k) => h === k || h.endsWith("." + k))) return true;
  if (/google\.|bing\./.test(h) && ALLOWED_NAME.test((it.src || "").trim())) return true; // link could not be resolved; judge by name
  return named && NAMED.test(it.h + " " + (it.s || ""));
}
const INJURY_WORDS = /injur|fitness|ruled out|team news|suspen|back in training|return(s|ed)? to training|doubt|sidelin|knock|illness|setback|comeback|race against time/i;
// Anything about the women's team or the WSL is excluded.
const WOMEN = /\bwomen'?s?\b|\bwsl\b|\blfc women\b|women'?s super league|\/women\b|\/lfc-women/i;
// Club-site pages and adverts that are not stories.
const NOT_NEWS = /ticket|hospitality|official store|my account|account\b|log ?in|sign in|sign up|membership|museum|stadium tour|careers|privacy|cookie|terms and conditions|contact us|winter sale|black friday|£1\b|subscribe|premium|offer|^home\b/i;

async function get(url) {
  const r = await fetch(url, { headers: { "user-agent": UA, accept: "*/*" }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r;
}

export function decode(s = "") {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&#x27;/g, "'").replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&").trim();
}
const tag = (block, name) => {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i"));
  return m ? decode(m[1]) : "";
};
const plain = (s) => decode(decode(s)).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
const hostName = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } };
const sourceFor = (u, fallback) => { const h = hostName(u); const k = Object.keys(HOSTS).find((x) => h === x || h.endsWith("." + x)); return k ? HOSTS[k] : fallback; };

// A usable story has a real, complete headline.
export function usable(it) {
  const t = it.h.replace(/\s+/g, " ").trim();
  return t.length >= 25 && /^[A-Za-z0-9'"‘“]/.test(t) && t.split(" ").length >= 4 && !NOT_NEWS.test(t)
    && !WOMEN.test(t + " " + (it.s || "") + " " + (it.url || ""));
}

// Google News RSS -> [{h, src, url, iso}]  (headline only)
export function parseGoogle(xml) {
  const items = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const b = m[1];
    let title = tag(b, "title");
    const src = tag(b, "source");
    if (src && title.endsWith(" - " + src)) title = title.slice(0, -(src.length + 3));
    const url = tag(b, "link");
    const d = new Date(tag(b, "pubDate"));
    if (!title || !url.startsWith("https://") || isNaN(d)) continue;
    items.push({ h: title.slice(0, 160), src: src || "News", url, iso: d.toISOString() });
  }
  return items;
}

// Bing News RSS -> [{h, src, url, iso, s}]  (headline plus a short preview)
export function parseBing(xml) {
  const items = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const b = m[1];
    const title = plain(tag(b, "title"));
    const link = tag(b, "link");
    let real = "";
    try { real = new URL(link).searchParams.get("url") || ""; } catch {}
    if (!real) real = link;
    const d = new Date(tag(b, "pubDate"));
    if (!title || !real.startsWith("https://") || isNaN(d)) continue;
    let s = plain(tag(b, "description")).replace(/\s*\.\.\.$/, "…");
    if (s.length > 280) s = s.slice(0, 277).replace(/\s+\S*$/, "") + "…";
    if (s.toLowerCase().startsWith(title.toLowerCase().slice(0, 30))) s = "";
    items.push({ h: title.slice(0, 160), src: sourceFor(real, plain(tag(b, "News:Source")) || "News"), url: real, iso: d.toISOString(), ...(s.length > 25 ? { s } : {}) });
  }
  return items;
}

const google = async (q, days) =>
  parseGoogle(await (await get(`https://news.google.com/rss/search?q=${encodeURIComponent(q + ` when:${days}d`)}&hl=en-GB&gl=GB&ceid=GB:en`)).text());
const bing = async (q) =>
  parseBing(await (await get(`https://www.bing.com/news/search?q=${encodeURIComponent(q)}&format=RSS&mkt=en-GB`)).text());

async function collect(queries, { days, limit, filter, allow }) {
  const settled = await Promise.allSettled(queries.flatMap((q) => [bing(q), google(q, days)]));
  const ok = settled.filter((s) => s.status === "fulfilled");
  if (!ok.length) throw new Error("all feeds failed");
  const cutoff = Date.now() - days * 86400e3;
  const byKey = new Map();
  for (const it of ok.flatMap((s) => s.value)) {
    if (!usable(it) || Date.parse(it.iso) < cutoff || (filter && !filter(it))) continue;
    const key = it.h.toLowerCase().replace(/[^a-z0-9]+/g, " ").slice(0, 60);
    const old = byKey.get(key);
    if (!old || (!old.s && it.s)) byKey.set(key, old ? { ...old, ...it } : it); // keep the copy with a preview
  }
  const cand = [...byKey.values()].sort((a, b) => b.iso.localeCompare(a.iso)).slice(0, limit * 3);
  if (!cand.length) throw new Error("no items");
  await resolveAll(cand);
  const kept = allow ? cand.filter(allow) : cand;
  console.log(`sources kept: ${kept.length}/${cand.length}`);
  if (!kept.length) throw new Error("no items from allowed sources");
  return (await addPreviews(kept)).slice(0, limit);
}

// ---- Google News links are redirects; turn them back into the publisher's real article URL.
function decodeToken(id) { // older tokens carry the URL inside the base64 text
  try {
    const t = Buffer.from(id.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("latin1");
    const m = t.match(/https?:\/\/[\x21-\x7e]+/);
    return m ? m[0].replace(/[^\x21-\x7e].*$/, "") : "";
  } catch { return ""; }
}
async function resolveGoogle(url) {
  const id = (url.match(/articles\/([^?/]+)/) || [])[1];
  if (!id) return "";
  const direct = decodeToken(id);
  if (direct && !/google\./.test(direct)) return direct;
  const page = await (await get(`https://news.google.com/articles/${id}?hl=en-GB&gl=GB&ceid=GB:en`)).text();
  const sg = (page.match(/data-n-a-sg="([^"]+)"/) || [])[1], ts = (page.match(/data-n-a-ts="([^"]+)"/) || [])[1];
  if (!sg || !ts) return "";
  const inner = JSON.stringify(["garturlreq", [["X", "X", ["X", "X"], null, null, 1, 1, "GB:en", null, 1, null, null, null, null, null, 0, 1], "X", "X", 1, [1, 1, 1], 1, 1, null, 0, 0, null, 0], id, Number(ts), sg]);
  const r = await fetch("https://news.google.com/_/DotsSplashUi/data/batchexecute", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded;charset=UTF-8", "user-agent": UA },
    body: "f.req=" + encodeURIComponent(JSON.stringify([[["Fbv4je", inner, null, "generic"]]])), signal: AbortSignal.timeout(12000),
  });
  const m = (await r.text()).match(/garturlres\\",\\"(https?:[^"\\]+)/);
  return m ? m[1] : "";
}
async function resolveAll(items) {
  const todo = items.filter((i) => /news\.google\./.test(i.url || ""));
  let idx = 0, ok = 0;
  await Promise.all(Array.from({ length: 3 }, async () => {
    while (idx < todo.length) {
      const it = todo[idx++];
      try { const u = await resolveGoogle(it.url); if (u && !/google\./.test(u)) { it.url = u; it.src = sourceFor(u, it.src); ok++; } } catch {}
    }
  }));
  console.log(`google links resolved: ${ok}/${todo.length}`);
}

// ---- Article previews: read each story's own description, falling back to the feed snippet.
const PAGE = new Map(); // url -> preview read from the page on an earlier run
const meta = (html, names) => {
  for (const n of names) {
    const m = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${n}["'][^>]*>`, "i"));
    const c = m && m[0].match(/content=("([^"]*)"|'([^']*)')/i);
    if (c) { const v = plain(c[2] ?? c[3]); if (v) return v; }
  }
  return "";
};
const clip = (t, n = 420) => { t = t.replace(/\s+/g, " ").trim(); if (t.length <= n) return t; const c = t.slice(0, n); return c.slice(0, Math.max(c.lastIndexOf(" "), 200)).replace(/[,;:\s]+$/, "") + "..."; };
const firstPara = (txt) => { for (const l of txt.split(/\n+/)) { const t = l.replace(/[#*_>\[\]`]|\(https?:[^)]*\)/g, "").trim(); if (t.length > 90 && !/cookie|subscribe|sign in|advert|image:|http/i.test(t)) return t; } return ""; };
async function readerPreview(url) { // fallback for sites that refuse the build server
  const r = await fetch("https://r.jina.ai/" + url, { headers: { accept: "text/plain" }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(String(r.status));
  const txt = (await r.text()).split(/Markdown Content:/i).pop();
  return firstPara(txt);
}
async function pagePreview(url) {
  if (PAGE.has(url)) return PAGE.get(url);
  try { const d = await pagePreview0(url); if (d && d.length >= 60) return d; } catch {}
  return readerPreview(url);
}
async function pagePreview0(url) {
  const r = await fetch(url, { headers: { "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1", accept: "text/html" }, redirect: "follow", signal: AbortSignal.timeout(9000) });
  if (!r.ok) throw new Error(String(r.status));
  const html = (await r.text()).slice(0, 400000);
  let d = meta(html, ["og:description", "twitter:description", "description"]);
  if (d.length < 60) { // fall back to the first real paragraph
    for (const m of html.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)) { const t = plain(m[1]); if (t.length > 90 && !/cookie|subscribe|sign in/i.test(t)) { d = t; break; } }
  }
  return d;
}
async function addPreviews(items) {
  const todo = items.filter((i) => i.url && /^https:/.test(i.url) && !/news\.google\./.test(i.url));
  let idx = 0;
  await Promise.all(Array.from({ length: 3 }, async () => {
    while (idx < todo.length) { // (3 workers keeps the fallback service happy)
      const it = todo[idx++];
      try { const d = await pagePreview(it.url); if (d) { it._pg = d; PAGE.set(it.url, d); } } catch {}
    }
  }));
  // Descriptions repeated across several stories are site-wide blurbs, not previews.
  const count = new Map();
  items.forEach((i) => i._pg && count.set(i._pg, (count.get(i._pg) || 0) + 1));
  const norm = (x) => x.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const out = items.map(({ _pg, ...i }) => {
    const good = _pg && count.get(_pg) < 2 && _pg.length >= 40 && !norm(norm(i.h).slice(0, 40)).includes(norm(_pg).slice(0, 40)) && norm(_pg) !== norm(i.h);
    const best = good && (_pg.length >= (i.s || "").length - 5 || !i.s) ? _pg : i.s;
    if (best && norm(best) !== norm(i.h)) i.s = clip(best);
    else delete i.s;
    return i;
  });
  const withP = out.filter((i) => i.s);
  console.log(`previews: ${withP.length}/${out.length} (page read ok for ${todo.filter((i) => i._pg).length}/${todo.length})`);
  return withP.length >= 4 ? withP : out; // only drop preview-less stories when plenty remain
}

// A story must be about Liverpool FC the football club: a club/player/manager name AND a football word.
// (The source name "Liverpool Echo" alone must never count, or every local story gets through.)
const PEOPLE = /iraola|arne slot|salah|van dijk|alisson|szoboszlai|mac allister|gakpo|konat[eé]|florian wirtz|alexander isak|ekitik|frimpong|kerkez|gravenberch|curtis jones|conor bradley|harvey elliott|wataru endo/i;
const CLUB = /liverpool fc|\blfc\b|\bthe reds\b|\banfield\b/i;
const BALL = /premier league|champions league|europa league|fa cup|carabao|league cup|\bfootball|striker|midfield|defender|goalkeeper|\bwinger\b|transfer|signing|\bloan\b|squad|fixture|kick-?off|injur|team news|line-?up|starting xi|pre-match|post-match|press conference|derby|title race|top four|relegat|\bvar\b|referee|penalty|\bgoals?\b|\bmatch\b/i;
const BALL_H = new RegExp(BALL.source + "|defeat|victory|\\bwin\\b|\\bwins\\b|\\bbeat\\b|\\bdraw\\b|\\bboss\\b|captain|manager|\\bstar\\b|\\bsack", "i");
export const isLFC = (i) => {
  const t = i.h + " " + (i.s || "");
  if (PEOPLE.test(t)) return true;                       // a Liverpool player or manager is named
  if (CLUB.test(t) && BALL.test(t)) return true;         // "Liverpool FC", "the Reds", "Anfield" plus a football word
  return /\bliverpool\b|\breds\b/i.test(i.h) && BALL_H.test(i.h); // bare city name: the headline itself must be football
};
const LFC = { test: (t) => CLUB.test(t) && BALL.test(t) };
const SITES = ["liverpoolfc.com", "bbc.co.uk/sport", "skysports.com", "theathletic.com", "theguardian.com", "premierleague.com", "espn.co.uk", "football365.com"];
const SECTIONS = {
  news: () =>
    collect(
      [...SITES.map((d) => `Liverpool FC site:${d}`), "Liverpool FC news BBC Sport", "Liverpool FC Sky Sports"],
      { days: 3, limit: 14, filter: isLFC, allow: (i) => isAllowed(i) }
    ),
  gossip: async () => {
    const items = await collect(
      ["Liverpool transfer Fabrizio Romano", "Liverpool transfer David Ornstein", ...["skysports.com", "theathletic.com", "bbc.co.uk/sport", "theguardian.com", "football365.com", "espn.co.uk"].map((d) => `Liverpool transfer site:${d}`)],
      { days: 7, limit: 12, filter: isLFC, allow: (i) => isAllowed(i, { named: true }) }
    );
    return items.map((i) => ({ ...i, tag: TRUSTED_SOURCE.test(i.src) || NAMED.test(i.h) ? "TRUSTED" : "RUMOUR" }));
  },
  inj: () =>
    collect(
      ["Liverpool injury update team news", ...["liverpoolfc.com", "skysports.com", "bbc.co.uk/sport", "premierleague.com", "football365.com"].map((d) => `Liverpool injury site:${d}`)],
      { days: 4, limit: 10, filter: (i) => INJURY_WORDS.test(i.h + " " + (i.s || "")) && isLFC(i), allow: (i) => isAllowed(i) }
    ),
  pl: () => espnTable("eng.1", 20),
  cl: () => espnTable("uefa.champions", 8),
  fix: async () => (await schedule()).upcoming,
  res: async () => (await schedule()).results,
};

const stat = (e, n) => e.stats?.find((s) => s.name === n)?.value;

async function espnTable(slug, minRows) {
  const j = await (await get(`https://site.api.espn.com/apis/v2/sports/soccer/${slug}/standings`)).json();
  const entries = j.children?.[0]?.standings?.entries ?? j.standings?.entries ?? [];
  const rows = entries
    .map((e) => ({
      team: e.team?.shortDisplayName || e.team?.displayName || "?",
      p: stat(e, "gamesPlayed"), w: stat(e, "wins"), d: stat(e, "ties"), l: stat(e, "losses"),
      gd: stat(e, "pointDifferential"), pts: stat(e, "points"), rank: stat(e, "rank"),
    }))
    .filter((r) => [r.p, r.gd, r.pts].every(Number.isFinite));
  rows.sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99) || b.pts - a.pts || b.gd - a.gd);
  if (rows.length < minRows || !rows.some((r) => /liverpool/i.test(r.team))) throw new Error(`bad table ${slug}`);
  return rows.map(({ rank, ...r }) => r);
}

let scheduleCache;
export async function schedule() {
  if (scheduleCache) return scheduleCache;
  const comps = [["eng.1", "Premier League"], ["uefa.champions", "Champions League"], ["eng.league_cup", "Carabao Cup"], ["eng.fa", "FA Cup"]];
  const settled = await Promise.allSettled(
    comps.map(async ([slug, label]) => {
      const base = `https://site.api.espn.com/apis/site/v2/sports/soccer/${slug}/teams/364/schedule`;
      // The default call returns played matches; ?fixture=true returns the ones still to come.
      const parts = await Promise.allSettled([get(base), get(base + "?fixture=true")].map(async (p) => (await (await p).json()).events || []));
      if (parts.every((x) => x.status === "rejected")) throw new Error("schedule " + slug);
      const seen = new Set();
      return parts.filter((x) => x.status === "fulfilled").flatMap((x) => x.value)
        .map((ev) => toMatch(ev, label)).filter(Boolean)
        .filter((m) => !seen.has(m.iso + m.h) && seen.add(m.iso + m.h));
    })
  );
  const ok = settled.filter((s) => s.status === "fulfilled");
  if (!ok.length) throw new Error("schedule failed");
  const all = ok.flatMap((s) => s.value);
  const now = Date.now() - 3 * 3600e3;
  const upcoming = all.filter((m) => !m.done && Date.parse(m.iso) >= now).sort((a, b) => a.iso.localeCompare(b.iso)).slice(0, 10)
    .map(({ done, hs, as, r, ...m }) => m);
  const results = all.filter((m) => m.done).sort((a, b) => b.iso.localeCompare(a.iso)).map(({ done, ...m }) => m);
  if (!upcoming.length && !results.length) throw new Error("no fixtures");
  return (scheduleCache = { upcoming, results });
}

export function toMatch(ev, comp) {
  const c = ev.competitions?.[0];
  const home = c?.competitors?.find((x) => x.homeAway === "home");
  const away = c?.competitors?.find((x) => x.homeAway === "away");
  if (!home || !away || !ev.date) return null;
  const hn = home.team?.displayName || "?", an = away.team?.displayName || "?";
  const score = (x) => (typeof x.score === "object" ? Number(x.score?.value) : Number(x.score));
  const done = !!(c.status?.type?.completed ?? ev.status?.type?.completed);
  const isHome = String(home.team?.id) === "364" || /liverpool/i.test(hn);
  const m = { iso: new Date(ev.date).toISOString(), comp, home: isHome, done };
  if (done) {
    const hs = score(home), as = score(away);
    if (!Number.isFinite(hs) || !Number.isFinite(as)) return null;
    const mine = isHome ? hs : as, theirs = isHome ? as : hs;
    Object.assign(m, { h: `${hn} ${hs}-${as} ${an}`, r: mine > theirs ? "W" : mine < theirs ? "L" : "D" });
  } else m.h = `${hn} v ${an}`;
  return m;
}

// ---- Push alerts (OneSignal). At most 3 a day, one per run, none overnight.
const SITE = "https://danielmorning.github.io/LFC-News/";
const APP_ID = process.env.ONESIGNAL_APP_ID || "d23d9ad8-df22-45ee-b718-2422ceb7d8de";
const MAX_PER_DAY = 3;
const london = (d) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(d).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
};
const keys = (data) => [
  ...(data.res || []).map((m) => "res:" + m.iso + m.h),
  ...(data.inj || []).map((i) => "inj:" + (i.url || i.h)),
  ...(data.gossip || []).filter((i) => i.tag === "TRUSTED").map((i) => "gos:" + (i.url || i.h)),
];
// Returns { alert, state } where alert is {title, body, key} or null.
export function pickAlert(data, prevState, now = new Date()) {
  const L = london(now);
  if (!prevState) return { alert: null, state: { day: L.day, count: 0, sent: keys(data).slice(0, 200) } }; // first run: learn what exists, send nothing
  const state = { day: prevState.day, count: prevState.count, sent: [...prevState.sent] };
  if (state.day !== L.day) { state.day = L.day; state.count = 0; }
  if (state.count >= MAX_PER_DAY || L.hour < 7 || L.hour >= 23) return { alert: null, state };
  const fresh = (iso, hrs) => now - Date.parse(iso) < hrs * 3600e3 && Date.parse(iso) <= now.getTime() + 3600e3;
  const cands = [
    ...(data.res || []).filter((m) => fresh(m.iso, 8)).map((m) => ({ key: "res:" + m.iso + m.h, title: "Full time", body: `${m.h} (${m.comp})` })),
    ...(data.inj || []).filter((i) => fresh(i.iso, 12)).map((i) => ({ key: "inj:" + (i.url || i.h), title: "Injury news", body: i.h })),
    ...(data.gossip || []).filter((i) => i.tag === "TRUSTED" && fresh(i.iso, 12)).map((i) => ({ key: "gos:" + (i.url || i.h), title: "Transfer news", body: i.h })),
  ].filter((c) => !state.sent.includes(c.key));
  return { alert: cands[0] || null, state };
}
async function sendAlert(a) {
  const key = process.env.ONESIGNAL_API_KEY;
  if (!key || process.env.ALERTS_DRY) { console.log("alert (not sent):", a.title, "-", a.body); return !!process.env.ALERTS_DRY; }
  // Friends choose what they get; the page stores that as tags res / inj / gos ("1" = on).
  // People with no tag yet (they haven't opened the new page) still receive everything.
  const tagKey = a.key.slice(0, 3);
  const filters = [{ field: "tag", key: tagKey, relation: "=", value: "1" }, { operator: "OR" }, { field: "tag", key: tagKey, relation: "not_exists" }];
  const base = { app_id: APP_ID, headings: { en: a.title }, contents: { en: a.body.slice(0, 180) }, url: SITE };
  const attempts = [{ ...base, filters }, { ...base, included_segments: ["Total Subscriptions"] }, { ...base, included_segments: ["Subscribed Users"] }];
  for (const [n, payload] of attempts.entries()) {
    const r = await fetch("https://api.onesignal.com/notifications?c=push", { method: "POST", headers: { "content-type": "application/json", authorization: `Key ${key}` }, body: JSON.stringify(payload), signal: AbortSignal.timeout(20000) });
    const t = await r.text();
    if (r.ok && !/"errors"/.test(t)) { console.log("alert sent" + (n ? " (everyone, preferences not applied)" : "") + ":", a.title, "-", a.body); return true; }
    console.warn("alert failed", r.status, t.slice(0, 200));
  }
  return false;
}

async function main() {
  let prev = {};
  try { prev = JSON.parse(await readFile(OUT, "utf8")); } catch {}
  for (const k of ["news", "gossip", "inj"]) for (const i of prev[k] || []) if (i.url && i.s && i.s.length > 120) PAGE.set(i.url, i.s);
  const next = { ...prev };
  const errors = [];
  for (const [k, fn] of Object.entries(SECTIONS)) {
    try { next[k] = await fn(); console.log("ok", k, Array.isArray(next[k]) ? next[k].length : ""); }
    catch (e) { errors.push(`${k}: ${e.message}`); console.warn("kept old", k, e.message); }
  }
  try {
    const { alert, state } = pickAlert(next, prev.alerts);
    if (alert && (await sendAlert(alert))) { state.sent.push(alert.key); state.count++; }
    state.sent = state.sent.slice(-300);
    next.alerts = state;
  } catch (e) { console.warn("alerts skipped:", e.message); }
  const strip = ({ updated, errors: _e, ...rest }) => JSON.stringify(rest);
  if (strip(next) === strip(prev) && JSON.stringify(errors) === JSON.stringify(prev.errors || [])) { console.log("No changes."); return; }
  next.updated = strip(next) === strip(prev) ? prev.updated : new Date().toISOString();
  next.errors = errors;
  await writeFile(OUT, JSON.stringify(next, null, 1) + "\n");
  console.log("Wrote data.json");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(e); process.exit(1); });
