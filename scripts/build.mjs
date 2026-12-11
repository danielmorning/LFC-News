// Builds data.json for the Liverpool inbox. Runs in GitHub Actions (Node 20+), no dependencies.
// Each section is fetched on its own: if one fails, the previous copy of that section is kept.
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const OUT = new URL("../data.json", import.meta.url);
const UA = "Mozilla/5.0 (compatible; LFCInbox/1.0)";

const HOSTS = {
  "liverpoolfc.com": "Liverpool FC", "liverpoolecho.co.uk": "Liverpool Echo",
  "skysports.com": "Sky Sports", "theathletic.com": "The Athletic", "nytimes.com": "The Athletic",
};
const TRUSTED_SOURCE = /liverpool fc|liverpool echo|sky sports|the athletic|ornstein|romano/i;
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

async function collect(queries, { days, limit, filter }) {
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
  const out = [...byKey.values()].sort((a, b) => b.iso.localeCompare(a.iso)).slice(0, limit);
  if (!out.length) throw new Error("no items");
  return out;
}

const LFC = /liverpool|reds|anfield|iraola/i;
const SECTIONS = {
  news: () =>
    collect(
      ["Liverpool FC site:liverpoolfc.com", "Liverpool FC site:liverpoolecho.co.uk", "Liverpool FC site:skysports.com", "Liverpool FC site:theathletic.com"],
      { days: 3, limit: 14, filter: (i) => LFC.test(i.h + " " + i.src) }
    ),
  gossip: async () => {
    const items = await collect(
      ["Liverpool transfer Fabrizio Romano", "Liverpool transfer David Ornstein", "Liverpool transfer news site:skysports.com", "Liverpool transfer site:liverpoolecho.co.uk", "Liverpool transfer site:theathletic.com"],
      { days: 7, limit: 12, filter: (i) => LFC.test(i.h) }
    );
    return items.map((i) => ({ ...i, tag: TRUSTED_SOURCE.test(i.src) || /romano|ornstein/i.test(i.h) ? "TRUSTED" : "RUMOUR" }));
  },
  inj: () =>
    collect(
      ["Liverpool injury update team news", "Liverpool injury site:liverpoolfc.com", "Liverpool injury site:liverpoolecho.co.uk"],
      { days: 4, limit: 10, filter: (i) => INJURY_WORDS.test(i.h + " " + (i.s || "")) && LFC.test(i.h + " " + i.src + " " + (i.s || "")) }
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
      const j = await (await get(`https://site.api.espn.com/apis/site/v2/sports/soccer/${slug}/teams/364/schedule`)).json();
      return (j.events || []).map((ev) => toMatch(ev, label)).filter(Boolean);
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

async function main() {
  let prev = {};
  try { prev = JSON.parse(await readFile(OUT, "utf8")); } catch {}
  const next = { ...prev };
  const errors = [];
  for (const [k, fn] of Object.entries(SECTIONS)) {
    try { next[k] = await fn(); console.log("ok", k, Array.isArray(next[k]) ? next[k].length : ""); }
    catch (e) { errors.push(`${k}: ${e.message}`); console.warn("kept old", k, e.message); }
  }
  const strip = ({ updated, errors: _e, ...rest }) => JSON.stringify(rest);
  if (strip(next) === strip(prev) && JSON.stringify(errors) === JSON.stringify(prev.errors || [])) { console.log("No changes."); return; }
  next.updated = strip(next) === strip(prev) ? prev.updated : new Date().toISOString();
  next.errors = errors;
  await writeFile(OUT, JSON.stringify(next, null, 1) + "\n");
  console.log("Wrote data.json");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(e); process.exit(1); });
