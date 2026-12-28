// fiche.js — Fiche d'un film/série avec les notes du groupe (/film et liens Letterboxd collés dans le chat)
const { EmbedBuilder } = require("discord.js");
const { TMDB_API_KEY, tmdbResolve, tmdbSearch, tmdbPosterUrl, formatRuntime, formatTmdbRating } = require("./tmdb");
const { ratingsForMedia, findLinkedMedia } = require("./db");
const { shortRating, avg, fmtAvg, truncate } = require("./format");

// letterboxd.com/film/<slug>/ ou letterboxd.com/<membre>/film/<slug>/ ; boxd.it/<code>
const LB_FILM_RE = /https?:\/\/(?:www\.)?letterboxd\.com\/(?:[\w-]+\/)?film\/([\w-]+)/i;
const BOXD_RE = /https?:\/\/boxd\.it\/[\w]+/i;

function findLetterboxdLink(text) {
  const m = text.match(LB_FILM_RE);
  if (m) return { url: `https://letterboxd.com/film/${m[1]}/`, slug: m[1] };
  const s = text.match(BOXD_RE);
  if (s) return { url: s[0], slug: null };
  return null;
}

/** Trouve l'œuvre TMDb correspondant à un lien Letterboxd. */
async function resolveLetterboxdLink(db, link) {
  if (link.slug) {
    const known = findLinkedMedia(db, link.slug);
    if (known) return { type: known.media_type, id: known.tmdb_id };
  }
  const res = await fetch(link.url, { headers: { "User-Agent": "bot_de_con (Discord bot)" }, redirect: "follow" });
  if (!res.ok) return null;
  const html = await res.text();
  // Les fiches films sur boxd.it peuvent rediriger vers une page de critique : on ne garde que le film
  // Titre de la page (utile pour retrouver un épisode si la fiche TMDb a disparu)
  const og = html.match(/<meta property="og:title" content="([^"]+)"/i)?.[1] || "";
  const ogm = og.replace(/&amp;/g, "&").replace(/&#0?39;/g, "'").match(/^(.*?)(?:\s*\((\d{4})\))?$/);
  const ctx = { title: ogm?.[1]?.trim() || null, year: ogm?.[2] ? Number(ogm[2]) : null };
  const m = html.match(/themoviedb\.org\/(movie|tv)\/(\d+)/i);
  if (m) return { type: m[1].toLowerCase(), id: Number(m[2]), ...ctx };
  const id = html.match(/data-tmdb-id="(\d+)"/i)?.[1];
  const type = html.match(/data-tmdb-type="(movie|tv)"/i)?.[1];
  return id ? { type: type || "movie", id: Number(id), ...ctx } : null;
}

/** Résout la saisie de /film : valeur d'autocomplétion "movie:123" ou texte libre. */
async function resolveQuery(db, guild_id, query) {
  const q = String(query || "").trim();
  const ac = q.match(/^(movie|tv|episode):(\d+)$/);
  if (ac) return { type: ac[1], id: Number(ac[2]) };

  // Titre exact déjà vu dans le groupe → priorité
  const seen = db
    .prepare("SELECT media_type, tmdb_id FROM ratings WHERE guild_id=? AND lower(title)=lower(?) AND tmdb_id IS NOT NULL ORDER BY id DESC LIMIT 1")
    .get(guild_id, q);
  if (seen) return { type: seen.media_type, id: seen.tmdb_id };

  if (!TMDB_API_KEY) return null;
  const y = q.match(/^(.*?)[,\s(]+(\d{4})\)?$/);
  return tmdbSearch(y ? { title: y[1].trim(), year: Number(y[2]) } : { title: q });
}

/** Construit la fiche. */
async function buildFiche(db, guild_id, ref) {
  // Titre connu (lien collé, ou déjà en base) : nécessaire pour les épisodes
  const known = db.prepare("SELECT title, year FROM ratings WHERE media_type=? AND tmdb_id=? ORDER BY id DESC LIMIT 1").get(ref.type, ref.id)
    || (ref.type === "movie" ? db.prepare("SELECT title, year FROM ratings WHERE media_type='episode' AND tmdb_id=? LIMIT 1").get(ref.id) : null);
  const tmdb = await tmdbResolve(ref.type, ref.id, { title: ref.title || known?.title, year: ref.year || known?.year });
  if (!tmdb) return null;
  const isEpisode = tmdb.type === "episode";
  const isTv = tmdb.type === "tv" || isEpisode;
  const group = ratingsForMedia(db, guild_id, { media_type: tmdb.type, tmdb_id: tmdb.id });

  const embed = new EmbedBuilder()
    .setColor(isTv ? 0x40bcf4 : 0xff8000)
    .setTitle(`${isTv ? "📺" : "🎬"} ${tmdb.title}${tmdb.year ? ` (${tmdb.year}${tmdb.type === "tv" && tmdb.inProduction ? "–" : ""})` : ""}`)
    .setURL(group.find((g) => g.link)?.link?.replace(/^(https:\/\/letterboxd\.com\/)[^/]+\/(film\/[^/]+\/).*$/, "$1$2") || tmdb.url)
    .setDescription(isEpisode ? `Épisode de **${tmdb.seriesTitle}**.` : truncate(tmdb.overview, 350) || "*Pas de synopsis.*");

  if (tmdb.poster_path) embed.setThumbnail(tmdbPosterUrl(tmdb.poster_path));

  const info = [];
  if (isTv) {
    if (isEpisode) info.push(`série ${tmdb.seriesTitle}`);
    if (tmdb.seasons) info.push(`${tmdb.seasons} saison${tmdb.seasons > 1 ? "s" : ""}`);
    if (tmdb.creators.length) info.push(`de ${tmdb.creators.slice(0, 2).join(", ")}`);
  } else {
    const rt = formatRuntime(tmdb.runtime);
    if (rt) info.push(rt);
    if (tmdb.creators.length) info.push(`de ${tmdb.creators.slice(0, 2).join(", ")}`);
  }
  if (tmdb.genres.length) info.push(tmdb.genres.slice(0, 3).join(", "));
  if (info.length) embed.addFields({ name: "Infos", value: info.join(" · "), inline: false });

  const tavg = formatTmdbRating(tmdb.vote_average);
  if (tavg) embed.addFields({ name: "Note TMDb", value: tavg, inline: true });

  if (group.length) {
    const groupAvg = avg(group.map((g) => g.rating));
    if (groupAvg !== null) embed.addFields({ name: "Moyenne du groupe", value: fmtAvg(groupAvg), inline: true });
    const lines = group.slice(0, 15).map((g) => {
      const extra = [g.liked ? "❤️" : "", g.views > 1 ? `×${g.views}` : ""].filter(Boolean).join(" ");
      return `<@${g.user_id}> ${shortRating(g.rating)}${extra ? " " + extra : ""}`;
    });
    embed.addFields({ name: `👥 Vu par ${group.length} membre${group.length > 1 ? "s" : ""}`, value: lines.join("\n"), inline: false });
  } else {
    embed.addFields({ name: "👥 Dans le groupe", value: "Personne ne l'a encore vu.", inline: false });
  }

  return embed;
}

module.exports = { findLetterboxdLink, resolveLetterboxdLink, resolveQuery, buildFiche };
