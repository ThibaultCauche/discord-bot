// stats.js — /stats d'un membre et Wrapped de fin d'année
const { EmbedBuilder } = require("discord.js");
const { userEntries, guildEntries } = require("./db");
const { stars, avg, fmtAvg, plural, topCounts } = require("./format");

const parseJson = (s) => {
  try { return JSON.parse(s || "[]"); } catch { return []; }
};
const workKey = (r) => (r.tmdb_id ? `${r.media_type}:${r.tmdb_id}` : `t:${r.title.toLowerCase()}:${r.year || ""}`);
const isSeries = (r) => r.media_type === "tv" || r.media_type === "episode";
const workLabel = (r) => `${isSeries(r) ? "📺" : "🎬"} ${r.title}${r.year ? ` (${r.year})` : ""}`;

/** Histogramme des notes en texte : une ligne par demi-étoile utilisée. */
function histogram(ratings) {
  const counts = new Map();
  for (const n of ratings) counts.set(n, (counts.get(n) || 0) + 1);
  const max = Math.max(...counts.values());
  return [5, 4.5, 4, 3.5, 3, 2.5, 2, 1.5, 1, 0.5]
    .filter((n) => counts.has(n))
    .map((n) => `\`${stars(n).padEnd(5, " ")}\` ${"█".repeat(Math.max(1, Math.round((counts.get(n) / max) * 12)))} ${counts.get(n)}`)
    .join("\n");
}

function hoursOf(entries) {
  const min = entries.filter((e) => e.media_type === "movie").reduce((s, e) => s + (e.runtime || 0), 0);
  return Math.round(min / 60);
}

// ====== Galerie d'affiches ======
// Discord affiche jusqu'à 4 images dans un même message si plusieurs embeds partagent la même URL.

const { tmdbPosterUrl } = require("./tmdb");

function setPosters(embed, posterPaths, url) {
  const urls = [...new Set(posterPaths.filter(Boolean))].slice(0, 4).map(tmdbPosterUrl);
  Object.defineProperty(embed, "_gallery", { value: { urls, url }, enumerable: false });
  return embed;
}

/** Transforme l'embed principal en liste d'embeds : texte + galerie d'affiches. */
function withGallery(embed) {
  const g = embed._gallery;
  if (!g || !g.urls.length) return [embed];
  embed.setURL(g.url).setImage(g.urls[0]);
  return [embed, ...g.urls.slice(1).map((u) => new EmbedBuilder().setURL(g.url).setImage(u))];
}

/** Affiches d'une liste d'entrées (cherche dans les autres entrées de la même œuvre si besoin). */
function posterFor(db, list) {
  return list.map(
    (e) =>
      e.poster_path ||
      (e.tmdb_id
        ? db.prepare("SELECT poster_path FROM ratings WHERE media_type=? AND tmdb_id=? AND poster_path IS NOT NULL LIMIT 1").get(e.media_type, e.tmdb_id)?.poster_path
        : null)
  );
}

// ====== /stats ======

function buildStats(db, guild_id, member, year = null) {
  const entries = userEntries(db, guild_id, member.id, year);
  const name = member.displayName || member.username;

  const embed = new EmbedBuilder()
    .setColor(0x00e054)
    .setTitle(`📊 Stats de ${name}${year ? ` — ${year}` : ""}`);
  if (member.avatarURL) embed.setThumbnail(member.avatarURL);

  if (!entries.length) {
    return embed.setDescription(year ? `Rien d'enregistré en ${year}.` : "Rien d'enregistré pour l'instant. Utilise `/follow` pour lier ton compte Letterboxd.");
  }

  const movies = entries.filter((e) => !isSeries(e));
  const series = entries.filter(isSeries);
  const rated = entries.filter((e) => e.rating !== null);
  const hours = hoursOf(entries);

  const counts = [plural(movies.length, "film"), plural(series.length, "série")];
  embed.setDescription(
    [
      `**${counts.join(" · ")}**${hours ? ` · ~${hours} h de films` : ""}`,
      `Note moyenne : **${fmtAvg(avg(rated.map((e) => e.rating)))}** sur ${plural(rated.length, "note")}`,
      `❤️ ${plural(entries.filter((e) => e.liked).length, "coup de cœur", "coups de cœur")} · 🔁 ${plural(entries.filter((e) => e.rewatch).length, "revisionnage")}`,
    ].join("\n")
  );

  if (rated.length) embed.addFields({ name: "Répartition des notes", value: histogram(rated.map((e) => e.rating)), inline: false });

  const genres = topCounts(entries.flatMap((e) => parseJson(e.genres)), 3);
  if (genres.length) embed.addFields({ name: "Genres préférés", value: genres.map(([g, n]) => `${g} (${n})`).join("\n"), inline: true });

  const directors = topCounts(movies.flatMap((e) => parseJson(e.creators)), 3).filter(([, n]) => n > 1);
  if (directors.length) embed.addFields({ name: "Réalisateurs les plus vus", value: directors.map(([d, n]) => `${d} (${n})`).join("\n"), inline: true });

  // Mieux notés : une seule fois par œuvre (pas deux fois le même film revu)
  const seenWorks = new Set();
  const best = [...rated]
    .sort((a, b) => b.rating - a.rating || (b.liked - a.liked) || b.id - a.id)
    .filter((e) => !seenWorks.has(workKey(e)) && seenWorks.add(workKey(e)))
    .slice(0, 3);
  if (best.length) embed.addFields({ name: "Ses mieux notés", value: best.map((e) => `${stars(e.rating)} ${workLabel(e)}`).join("\n"), inline: false });

  // Affiches des mieux notés (complétées par d'autres coups de cœur si besoin)
  const lb = db.prepare("SELECT letterboxd_username FROM follows WHERE guild_id=? AND user_id=?").get(guild_id, member.id)?.letterboxd_username
    || entries[entries.length - 1].lb_username;
  setPosters(embed, posterFor(db, best), `https://letterboxd.com/${lb}/`);

  const last = entries[entries.length - 1];
  embed.setFooter({ text: `Dernier : ${last.title}${year ? "" : ` · suivi depuis le ${new Date(entries[0].watched_date || entries[0].created_at).toLocaleDateString("fr-FR")}`}` });
  return embed;
}

// ====== Wrapped ======

function buildWrapped(db, guild_id, year) {
  const entries = guildEntries(db, guild_id, year);
  const embed = new EmbedBuilder().setColor(0xff8000).setTitle(`🎁 Le Wrapped ciné ${year} du serveur`);

  if (!entries.length) return embed.setDescription(`Aucun film ni série enregistré en ${year}.`);

  const members = new Set(entries.map((e) => e.user_id));
  const movies = entries.filter((e) => !isSeries(e)).length;
  const series = entries.length - movies;
  const hours = hoursOf(entries);

  embed.setDescription(
    [
      `**${plural(entries.length, "visionnage")}** par ${plural(members.size, "membre")} : ${plural(movies, "film")} et ${plural(series, "série")}.`,
      hours ? `Soit environ **${hours} heures** de films. 🍿` : null,
    ].filter(Boolean).join("\n")
  );

  // Regroupe par œuvre : dernière note de chaque membre
  const works = new Map();
  for (const e of entries) {
    const k = workKey(e);
    if (!works.has(k)) works.set(k, { sample: e, byUser: new Map(), views: 0, poster: null });
    const w = works.get(k);
    w.views++;
    w.poster = w.poster || e.poster_path;
    if (e.rating !== null) w.byUser.set(e.user_id, e.rating);
  }
  const workList = [...works.values()].map((w) => {
    const notes = [...w.byUser.values()];
    const m = avg(notes);
    const sd = notes.length >= 2 ? Math.sqrt(avg(notes.map((n) => (n - m) ** 2))) : 0;
    return { ...w, notes, avg: m, sd };
  });

  // Top 5 : vus par au moins 2 membres en priorité, sinon tout
  const shared = workList.filter((w) => w.notes.length >= 2);
  const pool = shared.length >= 3 ? shared : workList.filter((w) => w.notes.length);
  const top = pool.sort((a, b) => b.avg - a.avg || b.notes.length - a.notes.length).slice(0, 5);
  if (top.length) {
    const medals = ["🥇", "🥈", "🥉", "4.", "5."];
    embed.addFields({
      name: "🏆 Top 5 du groupe",
      value: top.map((w, i) => `${medals[i]} ${workLabel(w.sample)} — ${fmtAvg(w.avg)}${w.notes.length > 1 ? ` (${w.notes.length} notes)` : ""}`).join("\n"),
      inline: false,
    });
  }

  const divisive = workList.filter((w) => w.notes.length >= 2 && w.sd > 0).sort((a, b) => b.sd - a.sd)[0];
  if (divisive) {
    const detail = [...divisive.byUser.entries()].map(([u, n]) => `<@${u}> ${stars(n)}`).join(" · ");
    embed.addFields({ name: "🥊 Le plus clivant", value: `${workLabel(divisive.sample)}\n${detail}`, inline: false });
  }

  const mostSeen = workList.filter((w) => w.views >= 2).sort((a, b) => b.views - a.views)[0];
  if (mostSeen) embed.addFields({ name: "👀 Le plus vu", value: `${workLabel(mostSeen.sample)} — ${plural(mostSeen.views, "visionnage")}`, inline: false });

  // Membres
  const perUser = [...members].map((u) => {
    const mine = entries.filter((e) => e.user_id === u);
    return { u, n: mine.length, avg: avg(mine.map((e) => e.rating)), rated: mine.filter((e) => e.rating !== null).length };
  });
  const active = [...perUser].sort((a, b) => b.n - a.n)[0];
  const ratedUsers = perUser.filter((p) => p.rated >= 5);
  const lines = [`🎞️ Le plus actif : <@${active.u}> (${plural(active.n, "visionnage")})`];
  if (ratedUsers.length >= 2) {
    const sorted = [...ratedUsers].sort((a, b) => a.avg - b.avg);
    lines.push(`🧐 Le plus sévère : <@${sorted[0].u}> (${fmtAvg(sorted[0].avg)} de moyenne)`);
    lines.push(`🥰 Le plus généreux : <@${sorted[sorted.length - 1].u}> (${fmtAvg(sorted[sorted.length - 1].avg)})`);
  }
  embed.addFields({ name: "🏅 Les membres", value: lines.join("\n"), inline: false });

  const genres = topCounts(entries.flatMap((e) => parseJson(e.genres)), 3);
  if (genres.length) embed.addFields({ name: "🎭 Genres de l'année", value: genres.map(([g, n]) => `${g} (${n})`).join(" · "), inline: false });

  embed.setFooter({ text: "Ton bilan perso : /stats annee:" + year });
  setPosters(embed, top.slice(0, 4).map((w) => w.poster || posterFor(db, [w.sample])[0]), `https://letterboxd.com/?wrapped=${year}`);
  return embed;
}

module.exports = { buildStats, buildWrapped, withGallery, _internal: { histogram } };
