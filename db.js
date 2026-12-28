// db.js — Base SQLite : comptes suivis, notes enregistrées, compteur feur
const path = require("path");
const fs = require("fs");
const Database = require("better-sqlite3");

function openDb(file = process.env.DB_PATH || path.join(__dirname, "bot.db")) {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  if (file !== ":memory:") db.pragma("journal_mode = WAL");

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

    CREATE TABLE IF NOT EXISTS ig_state (
      key TEXT PRIMARY KEY,
      last_media_id TEXT
    );

    -- Une ligne par entrée Letterboxd (un visionnage)
    CREATE TABLE IF NOT EXISTS ratings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      lb_username TEXT NOT NULL,
      guid TEXT NOT NULL,
      media_type TEXT,            -- 'movie' | 'tv' | NULL si inconnu
      tmdb_id INTEGER,
      title TEXT NOT NULL,
      year INTEGER,
      rating REAL,                -- 0.5 → 5, NULL si pas noté
      liked INTEGER DEFAULT 0,
      rewatch INTEGER DEFAULT 0,
      review TEXT,
      watched_date TEXT,          -- YYYY-MM-DD
      link TEXT,
      poster_path TEXT,
      runtime INTEGER,
      genres TEXT,                -- JSON
      creators TEXT,              -- JSON
      created_at TEXT DEFAULT (datetime('now')),
      UNIQUE (guild_id, user_id, guid)
    );
    CREATE INDEX IF NOT EXISTS idx_ratings_media ON ratings (guild_id, media_type, tmdb_id);
    CREATE INDEX IF NOT EXISTS idx_ratings_user ON ratings (guild_id, user_id);

    CREATE TABLE IF NOT EXISTS feur_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_feur ON feur_events (guild_id, user_id);
  `);

  return db;
}

// ====== Notes ======

/** Enregistre une entrée. Renvoie true si elle est nouvelle. */
function saveRating(db, r) {
  const info = db
    .prepare(
      `INSERT OR IGNORE INTO ratings
       (guild_id, user_id, lb_username, guid, media_type, tmdb_id, title, year, rating, liked, rewatch,
        review, watched_date, link, poster_path, runtime, genres, creators)
       VALUES (@guild_id, @user_id, @lb_username, @guid, @media_type, @tmdb_id, @title, @year, @rating, @liked, @rewatch,
        @review, @watched_date, @link, @poster_path, @runtime, @genres, @creators)`
    )
    .run({
      review: null, watched_date: null, link: null, poster_path: null, runtime: null,
      media_type: null, tmdb_id: null, year: null, rating: null,
      ...r,
      liked: r.liked ? 1 : 0,
      rewatch: r.rewatch ? 1 : 0,
      genres: JSON.stringify(r.genres || []),
      creators: JSON.stringify(r.creators || []),
    });
  return info.changes > 0;
}

function hasRating(db, guild_id, user_id, guid) {
  return !!db.prepare("SELECT 1 FROM ratings WHERE guild_id=? AND user_id=? AND guid=?").get(guild_id, user_id, guid);
}

function countRatings(db, guild_id, user_id) {
  return db.prepare("SELECT COUNT(*) n FROM ratings WHERE guild_id=? AND user_id=?").get(guild_id, user_id).n;
}

/**
 * Dernière entrée de chaque membre pour une même œuvre.
 * On identifie l'œuvre par son ID TMDb, sinon par titre + année.
 */
function ratingsForMedia(db, guild_id, { media_type, tmdb_id, title, year }) {
  const where = tmdb_id
    ? "media_type = @media_type AND tmdb_id = @tmdb_id"
    : "tmdb_id IS NULL AND lower(title) = lower(@title) AND IFNULL(year, 0) = IFNULL(@year, 0)";
  const rows = db
    .prepare(`SELECT * FROM ratings WHERE guild_id = @guild_id AND ${where} ORDER BY id`)
    .all({ guild_id, media_type: media_type || null, tmdb_id: tmdb_id || null, title: title || "", year: year || null });

  // Garde la dernière entrée de chaque membre ; on retient aussi s'il l'a vu plusieurs fois
  const byUser = new Map();
  for (const r of rows) {
    const prev = byUser.get(r.user_id);
    byUser.set(r.user_id, { ...r, views: (prev?.views || 0) + 1, rating: r.rating ?? prev?.rating ?? null });
  }
  return [...byUser.values()].sort((a, b) => (b.rating ?? -1) - (a.rating ?? -1));
}

/** Titres déjà vus dans le serveur, pour l'autocomplétion de /film. */
function searchSeenTitles(db, guild_id, query, limit = 25) {
  return db
    .prepare(
      `SELECT title, year, media_type, tmdb_id, COUNT(DISTINCT user_id) viewers, MAX(id) last
       FROM ratings WHERE guild_id = ? AND title LIKE ? ESCAPE '\\'
       GROUP BY IFNULL(media_type,'') || ':' || IFNULL(tmdb_id, lower(title) || IFNULL(year,''))
       ORDER BY viewers DESC, last DESC LIMIT ?`
    )
    .all(guild_id, `%${String(query).replace(/[\\%_]/g, (c) => "\\" + c)}%`, limit);
}

function findLinkedMedia(db, slug) {
  return db
    .prepare("SELECT media_type, tmdb_id FROM ratings WHERE link LIKE ? AND tmdb_id IS NOT NULL ORDER BY id DESC LIMIT 1")
    .get(`%/film/${slug}/%`);
}

/** Toutes les entrées d'un membre (optionnellement sur une année). */
function userEntries(db, guild_id, user_id, year = null) {
  return db
    .prepare(
      `SELECT * FROM ratings WHERE guild_id = ? AND user_id = ?
       ${year ? "AND substr(IFNULL(watched_date, created_at), 1, 4) = ?" : ""} ORDER BY id`
    )
    .all(...[guild_id, user_id, ...(year ? [String(year)] : [])]);
}

function guildEntries(db, guild_id, year = null) {
  return db
    .prepare(
      `SELECT * FROM ratings WHERE guild_id = ?
       ${year ? "AND substr(IFNULL(watched_date, created_at), 1, 4) = ?" : ""} ORDER BY id`
    )
    .all(...[guild_id, ...(year ? [String(year)] : [])]);
}

// ====== Feur ======

function addFeur(db, guild_id, user_id) {
  db.prepare("INSERT INTO feur_events (guild_id, user_id) VALUES (?, ?)").run(guild_id, user_id);
}

function feurBoard(db, guild_id, limit = 10) {
  const rows = db
    .prepare("SELECT user_id, COUNT(*) n FROM feur_events WHERE guild_id = ? GROUP BY user_id ORDER BY n DESC LIMIT ?")
    .all(guild_id, limit);
  const total = db.prepare("SELECT COUNT(*) n FROM feur_events WHERE guild_id = ?").get(guild_id).n;
  return { rows, total };
}

module.exports = {
  openDb,
  saveRating,
  hasRating,
  countRatings,
  ratingsForMedia,
  searchSeenTitles,
  findLinkedMedia,
  userEntries,
  guildEntries,
  addFeur,
  feurBoard,
};
