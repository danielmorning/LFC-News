// Builds data.json for the Liverpool inbox. Runs in GitHub Actions (Node 20+), no dependencies.
// Each section is fetched on its own: if one fails, the previous copy of that section is kept.
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const OUT = new URL("../data.json", import.meta.url);
const UA = "Mozilla/5.0 (compatible; LFCInbox/1.0)";

const TRUSTED_SOURCE = /liverpool fc|liverpoolfc|liverpool echo|sky sports|the athletic|ornstein|romano/i;
const INJURY_WORDS = /injur|fitness|ruled out|team news|suspen|back in training|return(s|ed)? to training|doubt|sidelin|knock|illness|setback|comeback/i;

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

// Parses a Google News RSS document into [{h, src, url, iso}].
export function parseRss(xml) {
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

async function gnews(query) {
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-GB&gl=GB&ceid=GB:en`;
  return parseRss(await (await get(url)).text());
}

async function collect(queries, { maxAgeHours, limit, filter }) {
  const settled = await Promise.allSettled(queries.map(gnews));
  const ok = settled.filter((s) => s.status === "fulfilled");
  if (!ok.length) throw new Error("all feeds failed");
  const cutoff = Date.now() - maxAgeHours * 3600e3;
  const seen = new Set(), out = [];
  for (const it of ok.flatMap((s) => s.value).sort((a, b) => b.iso.localeCompare(a.iso))) {
    const key = it.h.toLowerCase().replace(/[^a-z0-9]+/g, " ").slice(0, 60);
    if (seen.has(key) || Date.parse(it.iso) < cutoff) continue;
    if (filter && !filter(it)) continue;
    seen.add(key);
    out.push(it);
    if (out.length >= limit) break;
  }
  if (!out.length) throw new Error("no items");
  return out;
}

const SECTIONS = {
  news: () =>
    collect(
      [
        "site:liverpoolfc.com when:3d",
        "Liverpool FC site:liverpoolecho.co.uk when:3d",
        "Liverpool FC site:skysports.com when:3d",
        "Liverpool FC site:theathletic.com when:3d",
      ],
      { maxAgeHours: 72, limit: 14, filter: (i) => /liverpool|reds|anfield|iraola/i.test(i.h + " " + i.src) }
    ),
  gossip: async () => {
    const items = await collect(
      [
        "Liverpool transfer Fabrizio Romano when:7d",
        "Liverpool transfer David Ornstein when:7d",
        "Liverpool transfer news site:skysports.com when:7d",
        "Liverpool transfer site:liverpoolecho.co.uk when:7d",
        "Liverpool transfer site:theathletic.com when:7d",
      ],
      { maxAgeHours: 24 * 7, limit: 12, filter: (i) => /liverpool|reds|anfield/i.test(i.h) }
    );
    return items.map((i) => ({
      ...i,
      tag: TRUSTED_SOURCE.test(i.src) || /romano|ornstein/i.test(i.h) ? "TRUSTED" : "RUMOUR",
    }));
  },
  inj: () =>
    collect(
      ["Liverpool injury update team news when:3d", "site:liverpoolfc.com injury update when:3d", "Liverpool FC injury site:liverpoolecho.co.uk when:3d"],
      { maxAgeHours: 96, limit: 10, filter: (i) => INJURY_WORDS.test(i.h) && /liverpool|reds|anfield/i.test(i.h + " " + i.src) }
    ),
  pl: () => espnTable("eng.1", 20),
  cl: () => espnTable("uefa.champions", 8),
  fix: fixtures,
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

async function fixtures() {
  const comps = [["eng.1", "Premier League"], ["uefa.champions", "Champions League"], ["eng.league_cup", "Carabao Cup"], ["eng.fa", "FA Cup"]];
  const settled = await Promise.allSettled(
    comps.map(async ([slug, label]) => {
      const j = await (await get(`https://site.api.espn.com/apis/site/v2/sports/soccer/${slug}/teams/364/schedule`)).json();
      return (j.events || []).map((ev) => {
        const c = ev.competitions?.[0];
        const home = c?.competitors?.find((x) => x.homeAway === "home")?.team?.displayName;
        const away = c?.competitors?.find((x) => x.homeAway === "away")?.team?.displayName;
        return { iso: new Date(ev.date).toISOString(), h: home && away ? `${home} v ${away}` : ev.name, comp: label, home: /liverpool/i.test(home || "") };
      });
    })
  );
  const ok = settled.filter((s) => s.status === "fulfilled");
  if (!ok.length) throw new Error("fixtures failed");
  const now = Date.now() - 3 * 3600e3;
  const list = ok.flatMap((s) => s.value).filter((f) => Date.parse(f.iso) >= now).sort((a, b) => a.iso.localeCompare(b.iso));
  if (!list.length) throw new Error("no fixtures");
  return list.slice(0, 8);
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
  if (strip(next) === strip(prev)) { console.log("No changes."); return; }
  next.updated = new Date().toISOString();
  next.errors = errors;
  await writeFile(OUT, JSON.stringify(next, null, 1) + "\n");
  console.log("Wrote data.json");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(e); process.exit(1); });
