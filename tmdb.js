// tmdb.js — Récupération des infos films ET séries via l'API TMDb
const TMDB_API_KEY  = process.env.TMDB_API_KEY  || "";
const TMDB_LANGUAGE = process.env.TMDB_LANGUAGE || "fr-FR";

const tmdbCache = new Map();
const TMDB_CACHE_MS = 1000 * 60 * 60 * 24; // 24h

function tmdbPosterUrl(path) {
  if (!path) return null;
  return `https://image.tmdb.org/t/p/w500${path}`;
}

async function tmdbGetJson(path, params = {}) {
  const q = new URLSearchParams({ api_key: TMDB_API_KEY, language: TMDB_LANGUAGE, ...params });
  const res = await fetch(`https://api.themoviedb.org/3${path}?${q}`, { headers: { accept: "application/json" } });
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    const err = new Error(`TMDb ${res.status} ${res.statusText} ${txt}`.slice(0, 300));
    err.status = res.status;
    throw err;
  }
  return res.json();
}

/**
 * Détails d'un film ou d'une série, normalisés dans le même format.
 * @param {"movie"|"tv"} type
 */
async function tmdbGetDetails(type, id) {
  const cacheKey = `${type}:${id}:${TMDB_LANGUAGE}`;
  const cached = tmdbCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < TMDB_CACHE_MS) return cached.data;

  let data;
  try {
    data = normalize(type, await tmdbGetJson(`/${type}/${id}`, { append_to_response: "credits" }));
  } catch (e) {
    if (e.status !== 404) throw e;
    data = null; // fiche supprimée de TMDb : on retient l'échec pour ne pas redemander
  }

  tmdbCache.set(cacheKey, { ts: Date.now(), data });
  return data;
}

const simplify = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Épisode rangé comme un "film" par Letterboxd (ex : "Black Mirror: USS Callister")
 * dont la fiche film n'existe plus sur TMDb → on retrouve la série et on renvoie un objet "episode".
 * L'ID gardé est celui donné par Letterboxd, pour que tous les membres tombent sur la même clé.
 */
async function tmdbEpisodeFallback({ id, title, year }) {
  const m = String(title || "").match(/^(.+?)\s*:\s+(.+)$/);
  if (!m) return null;
  const [, seriesName, episodeTitle] = m;

  const cacheKey = `episode:${id}:${TMDB_LANGUAGE}`;
  const cached = tmdbCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < TMDB_CACHE_MS) return cached.data;

  let data = null;
  const found = await tmdbGetJson("/search/tv", { query: seriesName });
  const results = found?.results || [];
  const best = results.find((r) => simplify(r.name) === simplify(seriesName) || simplify(r.original_name) === simplify(seriesName)) || null;
  if (best) {
    const series = await tmdbGetDetails("tv", best.id);
    if (series) {
      data = {
        ...series,
        type: "episode",
        id: Number(id),
        title,
        episodeTitle,
        seriesTitle: series.title,
        seriesId: series.id,
        year: year ? String(year) : null,
        endYear: null,
        inProduction: false,
        vote_average: null, // la note de la série n'est pas celle de l'épisode
        runtime: null,
        seasons: null,
        episodes: null,
      };
    }
  }

  tmdbCache.set(cacheKey, { ts: Date.now(), data });
  return data;
}

/**
 * Point d'entrée unique : film, série ou épisode.
 * @param ctx { title, year } nécessaires pour retrouver un épisode
 */
async function tmdbResolve(type, id, ctx = {}) {
  if (type === "episode") return tmdbEpisodeFallback({ id, ...ctx });
  const d = await tmdbGetDetails(type, id);
  if (d) return d;
  if (type === "movie") return tmdbEpisodeFallback({ id, ...ctx });
  return null;
}

function normalize(type, d) {
  const isTv = type === "tv";
  const date = isTv ? d.first_air_date : d.release_date;
  const crew = Array.isArray(d.credits?.crew) ? d.credits.crew : [];

  let creators;
  if (isTv) {
    creators = (d.created_by || []).map((c) => c.name).filter(Boolean);
  } else {
    creators = crew.filter((c) => c.job === "Director").map((c) => c.name).filter(Boolean);
  }

  // Durée : films → runtime, séries → durée moyenne d'un épisode (souvent vide sur TMDb)
  const runtime = isTv
    ? (Array.isArray(d.episode_run_time) && d.episode_run_time[0]) || d.last_episode_to_air?.runtime || null
    : d.runtime || null;

  return {
    type,
    id: d.id,
    title: isTv ? d.name : d.title,
    year: date ? date.slice(0, 4) : null,
    endYear: isTv && d.last_air_date ? d.last_air_date.slice(0, 4) : null,
    inProduction: isTv ? !!d.in_production : false,
    poster_path: d.poster_path || null,
    overview: d.overview || "",
    vote_average: typeof d.vote_average === "number" && d.vote_count > 0 ? d.vote_average : null,
    genres: (d.genres || []).map((g) => g.name).filter(Boolean),
    cast: (d.credits?.cast || []).map((c) => c.name).filter(Boolean),
    creators,
    runtime,
    seasons: isTv ? d.number_of_seasons || null : null,
    episodes: isTv ? d.number_of_episodes || null : null,
    url: `https://www.themoviedb.org/${type}/${d.id}`,
  };
}

/** Recherche de secours quand le flux RSS ne donne pas d'identifiant TMDb. */
async function tmdbSearch({ title, year }) {
  const params = { query: title, include_adult: "false" };
  const data = await tmdbGetJson("/search/multi", params);
  let results = (data?.results || []).filter((r) => r.media_type === "movie" || r.media_type === "tv");
  if (year) {
    const sameYear = results.filter((r) => (r.release_date || r.first_air_date || "").startsWith(String(year)));
    if (sameYear.length) results = sameYear;
  }
  const best = results[0];
  return best ? { type: best.media_type, id: best.id } : null;
}

/** Plusieurs résultats (pour l'autocomplétion de /film). */
async function tmdbSearchMany(query, limit = 10) {
  const data = await tmdbGetJson("/search/multi", { query, include_adult: "false" });
  return (data?.results || [])
    .filter((r) => r.media_type === "movie" || r.media_type === "tv")
    .slice(0, limit)
    .map((r) => ({
      type: r.media_type,
      id: r.id,
      title: r.media_type === "tv" ? r.name : r.title,
      year: (r.release_date || r.first_air_date || "").slice(0, 4) || null,
    }));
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
  return `${voteAverage.toFixed(1)}/10`;
}

module.exports = {
  TMDB_API_KEY,
  tmdbPosterUrl,
  tmdbGetDetails,
  tmdbResolve,
  tmdbSearch,
  tmdbSearchMany,
  formatRuntime,
  formatTmdbRating,
};
