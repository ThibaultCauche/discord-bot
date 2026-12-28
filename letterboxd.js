// letterboxd.js — Lit les flux RSS Letterboxd, enregistre chaque note et la publie sur Discord
const Parser = require("rss-parser");
const { EmbedBuilder } = require("discord.js");
const { TMDB_API_KEY, tmdbPosterUrl, tmdbGetDetails, tmdbResolve, tmdbSearch, formatRuntime, formatTmdbRating } = require("./tmdb");
const { saveRating, hasRating, countRatings, ratingsForMedia } = require("./db");
const { ratingText, shortRating, avg, fmtAvg } = require("./format");

const TMDB_CAST_LIMIT = Number(process.env.TMDB_CAST_LIMIT || 4);
const MAX_NEW_PER_CHECK = Number(process.env.MAX_NEW_PER_CHECK || 5);

const parser = new Parser({
  timeout: 15000,
  headers: { "User-Agent": "bot_de_con (Discord bot)" },
  customFields: {
    item: [
      ["letterboxd:filmTitle", "lbFilmTitle"],
      ["letterboxd:filmYear", "lbFilmYear"],
      ["letterboxd:memberRating", "lbMemberRating"],
      ["letterboxd:memberLike", "lbMemberLike"],
      ["letterboxd:rewatch", "lbRewatch"],
      ["letterboxd:watchedDate", "lbWatchedDate"],
      ["tmdb:movieId", "tmdbMovieId"],
      ["tmdb:tvId", "tmdbTvId"],
    ],
  },
});

function letterboxdRssUrl(username) {
  return `https://letterboxd.com/${encodeURIComponent(username)}/rss/`;
}

async function fetchFeed(username) {
  return parser.parseURL(letterboxdRssUrl(username));
}

function itemGuid(item) {
  return item.guid || item.id || item.link || null;
}

function isWatchEntry(item) {
  return !String(itemGuid(item) || "").startsWith("letterboxd-list-");
}

// ====== Lecture d'une entrée RSS ======

function decodeEntities(s) {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;|&rsquo;/g, "'")
    .replace(/&#(\d+);/g, (_, c) => String.fromCharCode(Number(c)));
}

/** Texte de la critique (null si aucune). Renvoie { text, spoiler }. */
function extractReview(item) {
  const html = item.content || "";
  const paragraphs = [...html.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)]
    .map((m) => m[1])
    .filter((p) => !/<img/i.test(p))
    .map((p) => decodeEntities(p.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "")).trim())
    .filter(Boolean);

  let spoiler = false;
  const text = paragraphs
    .filter((p) => {
      if (/^(re)?watched on /i.test(p)) return false;
      if (/^this review may contain spoilers/i.test(p)) { spoiler = true; return false; }
      return true;
    })
    .join("\n\n")
    .trim();

  return text ? { text, spoiler } : null;
}

/** Transforme une entrée RSS en objet simple. */
function parseEntry(item) {
  let title = item.lbFilmTitle ? String(item.lbFilmTitle).trim() : null;
  let year = item.lbFilmYear ? Number(item.lbFilmYear) || null : null;
  if (!title) {
    // Ancien format : "Titre, 2010 - ★★★½"
    const head = (item.title || "Film").split(" - ")[0];
    const m = head.match(/^(.*?),\s*(\d{4})$/);
    title = (m ? m[1] : head).trim();
    year = year || (m ? Number(m[2]) : null);
  }

  const r = item.lbMemberRating;
  const rating = r === undefined || r === null || String(r).trim() === "" || Number.isNaN(Number(r)) ? null : Number(r);
  const yes = (v) => String(v || "").toLowerCase() === "yes";

  const watched = item.lbWatchedDate || (item.pubDate ? new Date(item.pubDate).toISOString().slice(0, 10) : null);
  const poster = item.enclosure?.url || (item.content || "").match(/<img[^>]+src="([^"]+)"/i)?.[1] || null;

  return {
    guid: itemGuid(item),
    title,
    year,
    rating,
    liked: yes(item.lbMemberLike),
    rewatch: yes(item.lbRewatch),
    review: extractReview(item),
    watchedDate: watched,
    link: item.link || null,
    rssTmdb: item.tmdbTvId ? { type: "tv", id: Number(item.tmdbTvId) } : item.tmdbMovieId ? { type: "movie", id: Number(item.tmdbMovieId) } : null,
    rssPoster: poster,
  };
}

/** Fiche TMDb : d'abord via l'ID donné par Letterboxd, sinon par recherche du titre. */
async function resolveTmdb(entry) {
  if (!TMDB_API_KEY) return null;
  try {
    if (entry.rssTmdb) {
      const d = await tmdbResolve(entry.rssTmdb.type, entry.rssTmdb.id, { title: entry.title, year: entry.year });
      if (d) return d;
    }
    const found = await tmdbSearch({ title: entry.title, year: entry.year });
    if (found) return await tmdbGetDetails(found.type, found.id);
  } catch (e) {
    console.warn(`[TMDB-ERR] ${entry.title}`, e?.message || e);
  }
  return null;
}

/** Enregistre l'entrée en base (avec les infos TMDb utiles aux stats). */
function storeEntry(db, follow, entry, tmdb) {
  return saveRating(db, {
    guild_id: follow.guild_id,
    user_id: follow.user_id,
    lb_username: follow.letterboxd_username,
    guid: entry.guid,
    media_type: tmdb?.type || entry.rssTmdb?.type || null,
    tmdb_id: tmdb?.id || entry.rssTmdb?.id || null,
    title: tmdb?.title || entry.title,
    year: tmdb?.year ? Number(tmdb.year) : entry.year,
    rating: entry.rating,
    liked: entry.liked,
    rewatch: entry.rewatch,
    review: entry.review?.text || null,
    watched_date: entry.watchedDate,
    link: entry.link,
    poster_path: tmdb?.poster_path || null,
    runtime: tmdb?.runtime || null,
    genres: tmdb?.genres || [],
    creators: tmdb?.creators || [],
  });
}

// ====== Embed ======

function displayYear(tmdb, entry) {
  if (!tmdb || tmdb.type === "episode") return entry.year ? String(entry.year) : tmdb?.year || null;
  if (tmdb.type !== "tv" || !tmdb.year) return tmdb.year;
  if (tmdb.inProduction) return `${tmdb.year}–`;
  return tmdb.endYear && tmdb.endYear !== tmdb.year ? `${tmdb.year}–${tmdb.endYear}` : tmdb.year;
}

/** Champ "Déjà vu par" : les autres membres qui ont vu la même œuvre. */
function seenByField(others) {
  if (!others.length) return null;
  const lines = others.slice(0, 8).map((o) => {
    const extra = [o.liked ? "❤️" : "", o.views > 1 ? `×${o.views}` : ""].filter(Boolean).join(" ");
    return `<@${o.user_id}> ${shortRating(o.rating)}${extra ? " " + extra : ""}`;
  });
  if (others.length > 8) lines.push(`…et ${others.length - 8} autres`);
  return { name: `👥 Déjà vu par ${others.length === 1 ? "1 membre" : `${others.length} membres`}`, value: lines.join("\n"), inline: false };
}

function buildEmbed({ entry, tmdb, username, userId, others = [] }) {
  const isEpisode = tmdb?.type === "episode";
  const isTv = tmdb ? tmdb.type === "tv" || isEpisode : entry.rssTmdb?.type === "tv";
  const title = tmdb?.title || entry.title;
  const what = isEpisode ? "cet épisode" : isTv ? "cette série" : "ce film";
  const year = displayYear(tmdb, entry);

  const embed = new EmbedBuilder()
    .setColor(isTv ? 0x40bcf4 : 0xff8000)
    .setTitle(`${isTv ? "📺" : "🎬"} ${title}${year ? ` (${year})` : ""}`)
    .setURL(entry.link || `https://letterboxd.com/${username}/`)
    .setDescription(
      `${userId ? `<@${userId}>` : `**${username}**`} ${entry.rewatch ? "a revu" : "vient de regarder"} ${what}.${entry.liked ? " ❤️" : ""}`
    );

  if (entry.rating !== null) embed.addFields({ name: "Sa note", value: ratingText(entry.rating), inline: true });

  const poster = tmdb?.poster_path ? tmdbPosterUrl(tmdb.poster_path) : entry.rssPoster;
  if (poster) embed.setThumbnail(poster);

  const d = entry.watchedDate ? new Date(entry.watchedDate) : null;
  if (d && !Number.isNaN(d.getTime())) embed.setTimestamp(d);

  if (tmdb) {
    const tavg = formatTmdbRating(tmdb.vote_average);
    if (tavg) embed.addFields({ name: "Note TMDb", value: tavg, inline: true });

    if (isEpisode) {
      embed.addFields({ name: "Série", value: tmdb.seriesTitle, inline: true });
      if (tmdb.creators.length) embed.addFields({ name: "Créée par", value: tmdb.creators.slice(0, 3).join(", "), inline: true });
    } else if (isTv) {
      const parts = [];
      if (tmdb.seasons) parts.push(`${tmdb.seasons} saison${tmdb.seasons > 1 ? "s" : ""}`);
      if (tmdb.episodes) parts.push(`${tmdb.episodes} épisodes`);
      if (parts.length) embed.addFields({ name: "Format", value: parts.join(" · "), inline: true });
      const ep = formatRuntime(tmdb.runtime);
      if (ep) embed.addFields({ name: "Épisode", value: `~${ep}`, inline: true });
      if (tmdb.creators.length) embed.addFields({ name: "Créée par", value: tmdb.creators.slice(0, 3).join(", "), inline: true });
    } else {
      const rt = formatRuntime(tmdb.runtime);
      if (rt) embed.addFields({ name: "Durée", value: rt, inline: true });
      if (tmdb.creators.length) embed.addFields({ name: "Réalisation", value: tmdb.creators.slice(0, 2).join(", "), inline: true });
    }

    if (tmdb.genres.length) embed.addFields({ name: "Genres", value: tmdb.genres.slice(0, 4).join(", "), inline: false });
    if (tmdb.cast.length && !isEpisode) embed.addFields({ name: "Avec", value: tmdb.cast.slice(0, TMDB_CAST_LIMIT).join(", "), inline: false });
  }

  if (entry.review) {
    const t = entry.review.text.length > 900 ? entry.review.text.slice(0, 899) + "…" : entry.review.text;
    embed.addFields({ name: "Sa critique", value: entry.review.spoiler ? `||${t}||` : t, inline: false });
  }

  const seen = seenByField(others);
  if (seen) {
    embed.addFields(seen);
    const groupAvg = avg([entry.rating, ...others.map((o) => o.rating)]);
    const rated = [entry.rating, ...others.map((o) => o.rating)].filter((n) => n !== null).length;
    if (rated >= 2) embed.addFields({ name: "Moyenne du groupe", value: fmtAvg(groupAvg), inline: true });
  }

  return embed;
}

// ====== Vérification d'un compte ======

function saveLastSeen(db, guild_id, user_id, guid) {
  db.prepare(
    `INSERT INTO last_seen (guild_id, user_id, last_guid) VALUES (?, ?, ?)
     ON CONFLICT(guild_id, user_id) DO UPDATE SET last_guid=excluded.last_guid`
  ).run(guild_id, user_id, guid);
}

/** Nouvelles entrées depuis la dernière vue, de la plus ancienne à la plus récente. */
function newEntriesSince(items, lastGuid) {
  const entries = items.filter(isWatchEntry);
  if (!entries.length) return [];
  if (!lastGuid) return [entries[0]];
  const idx = entries.findIndex((it) => itemGuid(it) === lastGuid);
  const fresh = idx === -1 ? [entries[0]] : entries.slice(0, idx);
  return fresh.slice(0, MAX_NEW_PER_CHECK).reverse();
}

/**
 * Enregistre en silence (sans publier) les entrées déjà présentes dans le flux.
 * Sert au premier lancement et à chaque !follow, pour que "Déjà vu par" et les stats aient de l'historique.
 * @param upToGuid  n'importe que les entrées de ce guid et plus anciennes (les plus récentes seront publiées normalement)
 */
async function importHistory(db, follow, items, upToGuid = null) {
  let entries = items.filter(isWatchEntry);
  if (upToGuid) {
    const idx = entries.findIndex((it) => itemGuid(it) === upToGuid);
    if (idx > 0) entries = entries.slice(idx);
  }
  let added = 0;
  for (const item of entries.reverse()) {
    if (hasRating(db, follow.guild_id, follow.user_id, itemGuid(item))) continue;
    const entry = parseEntry(item);
    const tmdb = await resolveTmdb(entry);
    if (storeEntry(db, follow, entry, tmdb)) added++;
  }
  if (added) console.log(`[LETTERBOXD] Historique importé pour ${follow.letterboxd_username} : ${added} entrées`);
  return added;
}

async function checkOneFollow(row, db, client) {
  const { guild_id, user_id, letterboxd_username, channel_id } = row;

  let feed;
  try {
    feed = await fetchFeed(letterboxd_username);
  } catch (e) {
    console.error(`[RSS-ERR] ${letterboxd_username}`, e?.message || e);
    return;
  }
  if (!feed.items?.length) return;

  const last = db.prepare("SELECT last_guid FROM last_seen WHERE guild_id=? AND user_id=?").get(guild_id, user_id);

  // Premier passage avec la nouvelle version : on récupère l'historique disponible
  if (countRatings(db, guild_id, user_id) === 0) {
    await importHistory(db, row, feed.items, last?.last_guid || itemGuid(feed.items.find(isWatchEntry) || {}));
    if (!last?.last_guid) {
      const latest = feed.items.find(isWatchEntry);
      if (latest) saveLastSeen(db, guild_id, user_id, itemGuid(latest));
      return;
    }
  }

  const fresh = newEntriesSince(feed.items, last?.last_guid || null);
  if (!fresh.length) return;

  const channel = await client.channels.fetch(channel_id).catch(() => null);
  if (!channel?.isTextBased()) {
    console.error(`[LETTERBOXD] Salon ${channel_id} introuvable pour ${letterboxd_username}`);
    return;
  }

  for (const item of fresh) {
    const guid = itemGuid(item);
    try {
      const entry = parseEntry(item);
      const tmdb = await resolveTmdb(entry);

      // Les autres membres qui ont vu la même chose (avant d'enregistrer la nouvelle entrée)
      const key = { media_type: tmdb?.type || entry.rssTmdb?.type, tmdb_id: tmdb?.id || entry.rssTmdb?.id, title: tmdb?.title || entry.title, year: tmdb?.year ? Number(tmdb.year) : entry.year };
      const others = ratingsForMedia(db, guild_id, key).filter((o) => o.user_id !== user_id);

      if (!hasRating(db, guild_id, user_id, guid)) {
        await channel.send({ embeds: [buildEmbed({ entry, tmdb, username: letterboxd_username, userId: user_id, others })] });
        storeEntry(db, row, entry, tmdb);
        console.log(`[LETTERBOXD] ${letterboxd_username} → ${entry.title}`);
      }
      saveLastSeen(db, guild_id, user_id, guid);
    } catch (e) {
      console.error(`[LETTERBOXD] Envoi impossible (${letterboxd_username}):`, e?.message || e);
      return; // sera retenté au prochain passage
    }
  }
}

/** Utilisé par /follow : vérifie le compte, importe son historique et mémorise la dernière entrée. */
async function setupFollow(db, follow) {
  const feed = await fetchFeed(follow.letterboxd_username);
  const items = feed.items || [];
  const added = await importHistory(db, follow, items);
  const latest = items.find(isWatchEntry);
  saveLastSeen(db, follow.guild_id, follow.user_id, latest ? itemGuid(latest) : null);
  return added;
}

/**
 * Répare les entrées enregistrées sans infos TMDb (ex : épisodes dont la fiche film a disparu de TMDb).
 * Lancé au démarrage ; sans effet si tout est déjà complet.
 */
async function repairMissingInfo(db) {
  if (!TMDB_API_KEY) return 0;
  const works = db
    .prepare(
      `SELECT media_type, tmdb_id, title, year FROM ratings
       WHERE tmdb_id IS NOT NULL AND (genres IS NULL OR genres = '[]') AND poster_path IS NULL
       GROUP BY media_type, tmdb_id LIMIT 200`
    )
    .all();
  let fixed = 0;
  for (const w of works) {
    try {
      const d = await tmdbResolve(w.media_type, w.tmdb_id, { title: w.title, year: w.year });
      if (!d) continue;
      db.prepare(
        `UPDATE ratings SET media_type=@type, title=@title, poster_path=@poster, runtime=@runtime, genres=@genres, creators=@creators
         WHERE media_type=@old_type AND tmdb_id=@id`
      ).run({
        type: d.type, title: d.title, poster: d.poster_path || null, runtime: d.runtime || null,
        genres: JSON.stringify(d.genres || []), creators: JSON.stringify(d.creators || []),
        old_type: w.media_type, id: w.tmdb_id,
      });
      fixed++;
    } catch (e) {
      console.warn(`[REPAIR] ${w.title}`, e?.message || e);
    }
  }
  if (fixed) console.log(`[LETTERBOXD] Infos complétées pour ${fixed} œuvre(s) (épisodes, etc.)`);
  return fixed;
}

let running = false;
async function pollAll(db, client) {
  if (running) return;
  running = true;
  try {
    const rows = db.prepare("SELECT * FROM follows").all();
    for (const row of rows) await checkOneFollow(row, db, client);
  } finally {
    running = false;
  }
}

module.exports = {
  pollAll,
  setupFollow,
  repairMissingInfo,
  _internal: { parser, parseEntry, buildEmbed, newEntriesSince, importHistory, checkOneFollow },
};
