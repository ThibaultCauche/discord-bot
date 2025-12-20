// index.js
require("dotenv").config();
const { Client, GatewayIntentBits, EmbedBuilder } = require("discord.js");
const Parser = require("rss-parser");
const Database = require("better-sqlite3");

const FILM_CHANNEL_ID = process.env.FILM_CHANNEL_ID;

const TMDB_API_KEY = process.env.TMDB_API_KEY || "";
const TMDB_LANGUAGE = process.env.TMDB_LANGUAGE || "fr-FR";
const TMDB_CAST_LIMIT = Number(process.env.TMDB_CAST_LIMIT || 4);

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
});

const parser = new Parser({
  customFields: {
    item: [
      ["letterboxd:memberRating", "lbMemberRating"],
      ["letterboxd:rating", "lbRating"],
      ["letterboxd:rewatch", "lbRewatch"],
      ["letterboxd:watchedDate", "lbWatchedDate"],
      ["tmdb:movieId", "tmdbMovieId"],
    ],
  },
});

const db = new Database("bot.db");

// ====== CONFIG ======
const CHECK_INTERVAL_MIN = Number(process.env.CHECK_INTERVAL_MIN || 1);
// Si vide → le bot postera dans le salon où la commande !follow a été tapée
const DEFAULT_CHANNEL_ID = process.env.DEFAULT_CHANNEL_ID || "";

// ====== DB INIT ======
db.exec(`
  CREATE TABLE IF NOT EXISTS follows (
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    letterboxd_username TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    PRIMARY KEY (guild_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS last_seen (
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    last_guid TEXT,
    PRIMARY KEY (guild_id, user_id)
  );
`);

function letterboxdRssUrl(username) {
  return `https://letterboxd.com/${encodeURIComponent(username)}/rss/`;
}

// --- Helpers Letterboxd parsing ---
function extractFilmTitle(item) {
  const t = item.title || "Film";
  return t
    .split(" - ")[0]
    .replace(/^watched\s+/i, "")
    .replace(/^rewatched\s+/i, "")
    .trim();
}

function extractTitleAndYear(rawTitle) {
  // Exemple fréquent: "Wake Up Dead Man, 2025"
  const s = (rawTitle || "").trim();
  const m = s.match(/^(.*?),\s*(\d{4})$/);
  if (m) return { title: m[1].trim(), year: Number(m[2]) };
  return { title: s, year: null };
}

function extractRating(item) {
  // 0) Le plus fiable : champs Letterboxd du RSS
  // memberRating est généralement un nombre /5 (ex: "4.0")
  const member = item.lbMemberRating ?? item.lbRating;
  if (member !== undefined && member !== null && String(member).trim() !== "") {
    const n = Number(member);
    if (!Number.isNaN(n)) return `${n}/5`;
    return String(member);
  }

  // Fallback : essayer de trouver des étoiles dans le texte/html
  const html = item.content || "";
  const text = `${item.title || ""} ${item.contentSnippet || ""} ${html}`;

  const starText = text.match(/rated\s+([★½]+)/i);
  if (starText) return starText[1];

  const num = text.match(/rated\s+(\d+(?:\.\d+)?)(?:\/5)?/i);
  if (num) return `${num[1]}/5`;

  const altStar = html.match(/alt="([★]{1,5}½?)"/i);
  if (altStar) return altStar[1];

  const starHtml = html.match(/([★]{1,5}½?|[★]{1,5})/);
  if (starHtml) return starHtml[1];

  return null;
}

function extractPosterFromRss(item) {
  if (item.enclosure?.url) return item.enclosure.url;
  const html = item.content || "";
  const m = html.match(/<img[^>]+src="([^"]+)"/i);
  return m ? m[1] : null;
}

function extractLetterboxdFilmSlug(item) {
  // On tente d’extraire /film/<slug>/ depuis le link (souvent présent)
  const link = item.link || "";
  const m = link.match(/\/film\/([^/]+)\//i);
  return m ? m[1] : null;
}

// ====== TMDb helpers ======
const tmdbCache = new Map(); // key -> { ts, data }
const TMDB_CACHE_MS = 1000 * 60 * 60 * 24; // 24h

function tmdbPosterUrl(path) {
  if (!path) return null;
  return `https://image.tmdb.org/t/p/w500${path}`;
}

async function tmdbGetJson(url) {
  const res = await fetch(url, {
    headers: { accept: "application/json" },
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`TMDb ${res.status} ${res.statusText} ${txt}`.slice(0, 300));
  }
  return res.json();
}

async function tmdbSearchMovie({ title, year }) {
  const q = new URLSearchParams({
    api_key: TMDB_API_KEY,
    query: title,
    include_adult: "false",
    language: TMDB_LANGUAGE,
  });
  if (year) q.set("year", String(year));

  const url = `https://api.themoviedb.org/3/search/movie?${q.toString()}`;
  const data = await tmdbGetJson(url);
  return data?.results?.[0] || null;
}

async function tmdbGetMovieDetails(movieId) {
  const cacheKey = `movie:${movieId}:${TMDB_LANGUAGE}`;
  const cached = tmdbCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < TMDB_CACHE_MS) return cached.data;

  const q = new URLSearchParams({
    api_key: TMDB_API_KEY,
    language: TMDB_LANGUAGE,
    append_to_response: "credits",
  });

  const url = `https://api.themoviedb.org/3/movie/${movieId}?${q.toString()}`;
  const data = await tmdbGetJson(url);

  tmdbCache.set(cacheKey, { ts: Date.now(), data });
  return data;
}

function formatRuntime(min) {
  if (!min || typeof min !== "number") return null;
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h <= 0) return `${m} min`;
  return `${h}h${String(m).padStart(2, "0")}`;
}

function formatTmdbRating(voteAverage) {
  if (typeof voteAverage !== "number") return null;
  // TMDb is /10
  return `${voteAverage.toFixed(1)}/10`;
}

// ====== Core ======
async function checkOneFollow(row) {
  const { guild_id, user_id, letterboxd_username, channel_id } = row;

  let feed;
  try {
    feed = await parser.parseURL(letterboxdRssUrl(letterboxd_username));
  } catch (e) {
    console.error(`[RSS-ERR] ${letterboxd_username}`, e?.message || e);
    return;
  }

  if (!feed.items?.length) return;

  // Ignore les items "list"
  const latest = feed.items.find((it) => {
    const guid = it.guid || it.id || it.link || "";
    return !String(guid).startsWith("letterboxd-list-");
  });

  if (!latest) return;

  const latestGuid = latest.guid || latest.id || latest.link || null;

  const last = db
    .prepare("SELECT last_guid FROM last_seen WHERE guild_id=? AND user_id=?")
    .get(guild_id, user_id);

  if (last?.last_guid === latestGuid) return;

  db.prepare(
    `INSERT INTO last_seen (guild_id, user_id, last_guid)
     VALUES (?, ?, ?)
     ON CONFLICT(guild_id, user_id) DO UPDATE SET last_guid=excluded.last_guid`
  ).run(guild_id, user_id, latestGuid);

  const rawTitle = extractFilmTitle(latest);
  const { title: filmTitleForSearch, year } = extractTitleAndYear(rawTitle);

  const rating = extractRating(latest);
  const letterboxdLink = latest.link || `https://letterboxd.com/${letterboxd_username}/`;

  // --- TMDb enrichment ---
  let tmdb = null;
  let tmdbDetails = null;

  if (TMDB_API_KEY) {
    try {
      // 1) search by title/year
      tmdb = await tmdbSearchMovie({ title: filmTitleForSearch, year });
      if (tmdb?.id) {
        tmdbDetails = await tmdbGetMovieDetails(tmdb.id);
      }
    } catch (e) {
      console.warn(`[TMDB-ERR] ${filmTitleForSearch}`, e?.message || e);
    }
  }

  const poster =
    tmdbDetails?.poster_path
      ? tmdbPosterUrl(tmdbDetails.poster_path)
      : extractPosterFromRss(latest);

  const runtime = formatRuntime(tmdbDetails?.runtime);
  const genres = Array.isArray(tmdbDetails?.genres) ? tmdbDetails.genres.map((g) => g.name).filter(Boolean) : [];
  const cast = Array.isArray(tmdbDetails?.credits?.cast)
    ? tmdbDetails.credits.cast.slice(0, TMDB_CAST_LIMIT).map((c) => c.name).filter(Boolean)
    : [];

  const tmdbAvg = formatTmdbRating(tmdbDetails?.vote_average);

  // --- Embed ---
  const embed = new EmbedBuilder()
    .setTitle(tmdbDetails?.title ? (tmdbDetails.release_date ? `${tmdbDetails.title} (${tmdbDetails.release_date.slice(0, 4)})` : tmdbDetails.title) : rawTitle)
    .setURL(letterboxdLink)
    .setDescription(`🎬 **${letterboxd_username}** vient de regarder ce film${rating ? `` : ""}.`)

  if (rating) embed.addFields({ name: "Sa note", value: rating, inline: true });
  if (poster) embed.setThumbnail(poster);
  if (latest.pubDate) embed.setTimestamp(new Date(latest.pubDate));

  // Champs TMDb (si dispo)
  if (tmdbDetails) {
    if (tmdbAvg) embed.addFields({ name: "Note moyenne (TMDb)", value: tmdbAvg, inline: true });
    if (runtime) embed.addFields({ name: "Durée", value: runtime, inline: true });
    if (genres.length) embed.addFields({ name: "Genres", value: genres.slice(0, 4).join(", "), inline: false });
    if (cast.length) embed.addFields({ name: "Acteurs principaux", value: cast.join(", "), inline: false });
  } else if (!TMDB_API_KEY) {
    embed.addFields({ name: "TMDb", value: "TMDB_API_KEY manquante dans .env", inline: false });
  }

  const channel = await client.channels.fetch(channel_id).catch(() => null);
  if (!channel) return;

  await channel.send({ embeds: [embed] });
}

async function pollAll() {
  const rows = db.prepare("SELECT * FROM follows").all();
  console.log(`[POLL] follows=${rows.length}`);
  for (const row of rows) {
    await checkOneFollow(row);
  }
}

// ====== BOT READY ======
client.once("ready", async () => {
  console.log(`🤖 Bot connecté en tant que ${client.user.tag}`);

  if (!FILM_CHANNEL_ID) {
    console.warn("⚠️ FILM_CHANNEL_ID non défini dans .env");
  } else {
    try {
      const channel = await client.channels.fetch(FILM_CHANNEL_ID);

      if (!channel || !channel.isTextBased()) {
        console.error("❌ Salon film introuvable ou non textuel");
      } else {
        console.log(`🎬 Salon film détecté : #${channel.name}`);

        const botMember = channel.guild.members.me;
        const perms = channel.permissionsFor(botMember);

        if (!perms) {
          console.error("❌ Impossible de lire les permissions du bot");
        } else {
          const required = ["ViewChannel", "SendMessages", "EmbedLinks"];
          const missing = required.filter((p) => !perms.has(p));

          if (missing.length === 0) {
            console.log(`✅ Permissions OK dans #${channel.name}`);
          } else {
            console.error(`❌ Permissions manquantes dans #${channel.name} : ${missing.join(", ")}`);
          }
        }
      }
    } catch (err) {
      console.error("❌ Erreur lors de la vérification du salon film :", err.message);
    }
  }

  if (!TMDB_API_KEY) console.warn("⚠️ TMDB_API_KEY non définie : enrichissement TMDb désactivé.");

  await pollAll();
  setInterval(pollAll, CHECK_INTERVAL_MIN * 60 * 1000);
});

// ====== MESSAGE HANDLER (TON BOT + COMMANDES) ======
client.on("messageCreate", async (message) => {
  if (message.author.bot) return;

  const raw = message.content.trim();

  const isLetterboxdCommand =
    raw.toLowerCase().startsWith("!follow") ||
    raw.toLowerCase() === "!unfollow" ||
    raw.toLowerCase() === "!list";

  const isFilmChannel = !!message.guild && message.channel.id === FILM_CHANNEL_ID;

  if (isLetterboxdCommand) {
    console.log(
      "[CMD]",
      raw,
      "| channel:",
      message.channel?.name,
      message.channel?.id,
      "| allowed:",
      isFilmChannel,
      "| env:",
      FILM_CHANNEL_ID
    );
  }

  if (isLetterboxdCommand && !isFilmChannel) return;

  if (raw.toLowerCase().startsWith("!follow") && isFilmChannel) {
    const [, usernameRaw] = raw.split(/\s+/);
    const username = (usernameRaw || "").trim().toLowerCase();

    if (!username) {
      await message.reply("Usage: `!follow <username_letterboxd>`");
      return;
    }

    const channelId = DEFAULT_CHANNEL_ID || message.channel.id;

    db.prepare(
      `INSERT INTO follows (guild_id, user_id, letterboxd_username, channel_id)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(guild_id, user_id) DO UPDATE SET
         letterboxd_username=excluded.letterboxd_username,
         channel_id=excluded.channel_id`
    ).run(message.guild.id, message.author.id, username, channelId);

    // évite de spam l'historique : set last_seen sur le dernier item "non-liste"
    try {
      const feed = await parser.parseURL(letterboxdRssUrl(username));
      const latest = feed.items?.find((it) => {
        const guid = it.guid || it.id || it.link || "";
        return !String(guid).startsWith("letterboxd-list-");
      });
      const latestGuid = latest?.guid || latest?.id || latest?.link || null;

      db.prepare(
        `INSERT INTO last_seen (guild_id, user_id, last_guid)
         VALUES (?, ?, ?)
         ON CONFLICT(guild_id, user_id) DO UPDATE SET last_guid=excluded.last_guid`
      ).run(message.guild.id, message.author.id, latestGuid);
    } catch {}

    await message.reply(`✅ Ok, je follow maintenant **${username}**`);
    return;
  }

  if (raw.toLowerCase() === "!unfollow" && isFilmChannel) {
    db.prepare("DELETE FROM follows WHERE guild_id=? AND user_id=?").run(message.guild.id, message.author.id);
    db.prepare("DELETE FROM last_seen WHERE guild_id=? AND user_id=?").run(message.guild.id, message.author.id);
    await message.reply("🛑 Ok, je ne te suis plus.");
    return;
  }

  if (raw.toLowerCase() === "!list" && isFilmChannel) {
    const rows = db.prepare("SELECT letterboxd_username, channel_id FROM follows WHERE guild_id=?").all(message.guild.id);
    if (!rows.length) {
      await message.reply("Personne n’est suivi pour l’instant.");
      return;
    }
    const lines = rows.map((r) => `• **${r.letterboxd_username}** → <#${r.channel_id}>`).join("\n");
    await message.reply(`👀 Comptes suivis :\n${lines}`);
    return;
  }

  // ----- TON BOT "quoi" (inchangé) -----
  const contenu = message.content
    .toLowerCase()
    .replace(/’/g, "'")
    .trim();

  const nettoye = contenu.replace(/[?!.,;:]+$/g, "").trim();

  if (nettoye.includes("un quoi")) {
    message.reply("un feur je pense");
    return;
  }

  if (nettoye.includes("une quoi")) {
    message.reply("une feur je pense");
    return;
  }

  if (nettoye.endsWith("quoi")) {
    const reponses = [
      "feur",
      "feuse",
      "coubeh",
      "https://tenor.com/view/feur-meme-gif-24407942",
      "FEUR CONNARD",
      "cOuHbEh ahah du con",
      "tu veux savoir ? demande à ma mère cte folle",
    ];
    const aleatoire = reponses[Math.floor(Math.random() * reponses.length)];
    message.reply(aleatoire);
    return;
  }

  if (nettoye.includes("ça vient d'où")) {
    message.reply("Du 92 pourquoi?");
    return;
  }
});

client.login(process.env.DISCORD_TOKEN);
