// Test hors ligne : faux flux Letterboxd, fausse API TMDb, faux Discord. Lancer : npm test
process.env.TMDB_API_KEY = "test";
process.env.FILM_CHANNEL_ID = "chan";
const assert = require("assert");

// ---------- Faux flux ----------
const item = ({ guid, title, year, rating, like, rewatch, tv, movie, date, review, slug }) => `
<item><title>${title}, ${year}</title><link>https://letterboxd.com/USER/film/${slug}/</link><guid isPermaLink="false">${guid}</guid>
<letterboxd:watchedDate>${date}</letterboxd:watchedDate><letterboxd:rewatch>${rewatch ? "Yes" : "No"}</letterboxd:rewatch>
<letterboxd:filmTitle>${title}</letterboxd:filmTitle><letterboxd:filmYear>${year}</letterboxd:filmYear>
${rating != null ? `<letterboxd:memberRating>${rating}</letterboxd:memberRating>` : ""}<letterboxd:memberLike>${like ? "Yes" : "No"}</letterboxd:memberLike>
${tv ? `<tmdb:tvId>${tv}</tmdb:tvId>` : ""}${movie ? `<tmdb:movieId>${movie}</tmdb:movieId>` : ""}
<description><![CDATA[ <p><img src="https://a.ltrbxd.com/p.jpg"/></p> ${review || "<p>Watched on Thursday.</p>"} ]]></description></item>`;
const rss = (items) => `<?xml version="1.0"?><rss version="2.0" xmlns:letterboxd="https://letterboxd.com" xmlns:tmdb="https://themoviedb.org"><channel><title>x</title>${items.join("")}</channel></rss>`;

const HER = { title: "Her", year: 2013, movie: 152601, slug: "her" };
const MM = { title: "Midnight Mass", year: 2021, tv: 97400, slug: "midnight-mass" };
const ALIEN = { title: "Alien", year: 1979, movie: 348, slug: "alien" };
const feeds = {
  alice: [item({ ...MM, guid: "a3", rating: 2, date: "2026-03-01" }), item({ ...HER, guid: "a2", rating: 5, like: true, date: "2026-02-01" }), item({ ...ALIEN, guid: "a1", rating: 4, date: "2025-12-01" })],
  bob: [item({ ...ALIEN, guid: "b1", rating: 3.5, date: "2026-01-10" })],
};

const TMDB = {
  "/tv/97400": { id: 97400, name: "Sermons de minuit", first_air_date: "2021-09-24", last_air_date: "2021-09-24", in_production: false, poster_path: "/tv.jpg", vote_average: 8.0, vote_count: 900, genres: [{ name: "Drame" }, { name: "Mystère" }], number_of_seasons: 1, number_of_episodes: 7, episode_run_time: [], last_episode_to_air: { runtime: 65 }, created_by: [{ name: "Mike Flanagan" }], credits: { cast: [{ name: "Kate Siegel" }], crew: [] }, overview: "Une île." },
  "/movie/152601": { id: 152601, title: "Her", release_date: "2013-12-18", runtime: 126, poster_path: "/her.jpg", vote_average: 7.8, vote_count: 10, genres: [{ name: "Romance" }, { name: "Drame" }], credits: { cast: [{ name: "Joaquin Phoenix" }], crew: [{ job: "Director", name: "Spike Jonze" }] }, overview: "Un homme et une IA." },
  "/movie/348": { id: 348, title: "Alien, le huitième passager", release_date: "1979-05-25", runtime: 117, poster_path: "/alien.jpg", vote_average: 8.1, vote_count: 10, genres: [{ name: "Horreur" }, { name: "Science-Fiction" }], credits: { cast: [{ name: "Sigourney Weaver" }], crew: [{ job: "Director", name: "Ridley Scott" }] }, overview: "Dans l'espace…" },
  "/search/tv": { results: [{ id: 42009, name: "Black Mirror", original_name: "Black Mirror" }] },
  "/tv/42009": { id: 42009, name: "Black Mirror", first_air_date: "2011-12-04", in_production: true, poster_path: "/bm.jpg", vote_average: 8.3, vote_count: 5000, genres: [{ name: "Science-Fiction & Fantastique" }, { name: "Drame" }], number_of_seasons: 7, number_of_episodes: 33, episode_run_time: [60], created_by: [{ name: "Charlie Brooker" }], credits: { cast: [], crew: [] }, overview: "Série d'anthologie." },
  "/search/multi": { results: [{ media_type: "movie", id: 348, title: "Alien, le huitième passager", release_date: "1979-05-25" }] },
};
let fetched = [];
global.fetch = async (url) => {
  const u = new URL(url);
  fetched.push(u.hostname + u.pathname);
  if (u.pathname.includes("black-mirror")) return new Response(`<html><head><meta property="og:title" content="Black Mirror: Plaything (2025)" /></head><a href="https://www.themoviedb.org/movie/1458466/">TMDB</a></html>`);
  if (u.hostname === "letterboxd.com" || u.hostname === "boxd.it") return new Response(`<html><a href="https://www.themoviedb.org/tv/97400/">TMDB</a></html>`);
  const body = TMDB[u.pathname.replace("/3", "")];
  return body ? new Response(JSON.stringify(body)) : new Response("{}", { status: 404 });
};

const { openDb, feurBoard, addFeur } = require("../db");
const lb = require("../letterboxd");
lb._internal.parser.parseURL = async (url) => lb._internal.parser.parseString(rss(feeds[url.split("/")[3]]));
const { findReply } = require("../replies");
const fiche = require("../fiche");
const { buildStats, buildWrapped } = require("../stats");
const { handleInteraction, definitions } = require("../commands");

const sent = [];
const client = { channels: { fetch: async () => ({ isTextBased: () => true, send: async (m) => sent.push(m.embeds[0].toJSON()) }) } };
const fieldOf = (e, name) => e.fields?.find((f) => f.name.includes(name))?.value;

// Fausse interaction Discord
function fakeInteraction(commandName, opts = {}, user = "uA") {
  const out = {};
  return {
    out, commandName, guildId: "g", channelId: "chan", user: { id: user, username: user, displayAvatarURL: () => null },
    member: { displayName: user === "uA" ? "Alice" : "Bob", displayAvatarURL: () => null },
    inGuild: () => true, isAutocomplete: () => false, isChatInputCommand: () => true, deferred: false, replied: false,
    options: {
      getString: (k) => opts[k] ?? null, getInteger: (k) => opts[k] ?? null,
      getUser: (k) => (opts[k] ? { id: opts[k], username: opts[k], displayAvatarURL: () => null } : null), getMember: () => null,
    },
    async deferReply() { this.deferred = true; },
    async reply(m) { this.replied = true; out.msg = typeof m === "string" ? { content: m } : m; },
    async editReply(m) { out.msg = typeof m === "string" ? { content: m } : m; },
  };
}

(async () => {
  const db = openDb(":memory:");

  // ===== /follow : Alice, import silencieux de son historique =====
  let i = fakeInteraction("follow", { pseudo: "https://letterboxd.com/alice/" }, "uA");
  await handleInteraction(i, db);
  assert.match(i.out.msg.content, /je suis maintenant \*\*alice\*\*/);
  assert.match(i.out.msg.content, /3 dernières entrées/);
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM ratings").get().n, 3);
  assert.strictEqual(db.prepare("SELECT media_type FROM ratings WHERE guid='a3'").get().media_type, "tv");

  // Bob suivi "à l'ancienne" (comme dans le bot.db actuel : last_seen rempli, aucune note en base)
  db.prepare("INSERT INTO follows VALUES ('g','uB','bob','chan')").run();
  db.prepare("INSERT INTO last_seen VALUES ('g','uB','b1')").run();

  await lb.pollAll(db, client);
  assert.strictEqual(sent.length, 0, "rien à publier : tout est déjà connu");
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM ratings WHERE user_id='uB'").get().n, 1, "historique de Bob importé au 1er passage");

  // ===== Bob regarde Her et Midnight Mass → "Déjà vu par" Alice =====
  feeds.bob.unshift(item({ ...HER, guid: "b2", rating: 3, date: "2026-04-01" }), );
  feeds.bob.unshift(item({ ...MM, guid: "b3", rating: 4.5, like: true, date: "2026-04-02", review: "<p>This review may contain spoilers.</p><p>Le prêtre &amp; l&#039;île !</p>" }));
  await lb.pollAll(db, client);
  assert.strictEqual(sent.length, 2);
  const [her, mm] = sent;
  assert.match(her.title, /🎬 Her \(2013\)/);
  assert.match(fieldOf(her, "Déjà vu par"), /<@uA> ★★★★★ ❤️/);
  assert.strictEqual(fieldOf(her, "Moyenne du groupe"), "4/5");
  assert.match(mm.title, /📺 Sermons de minuit \(2021\)/);
  assert.match(fieldOf(mm, "Déjà vu par"), /<@uA> ★★$/);
  assert.strictEqual(fieldOf(mm, "Sa critique"), "||Le prêtre & l'île !||");
  assert.strictEqual(fieldOf(mm, "Format"), "1 saison · 7 épisodes");
  await lb.pollAll(db, client);
  assert.strictEqual(sent.length, 2, "pas de doublon");

  // ===== Fiche : lien Letterboxd collé =====
  let link = fiche.findLetterboxdLink("regarde ça https://letterboxd.com/bob/film/her/ trop bien");
  assert.deepStrictEqual(link, { url: "https://letterboxd.com/film/her/", slug: "her" });
  fetched = [];
  let ref = await fiche.resolveLetterboxdLink(db, link);
  assert.deepStrictEqual(ref, { type: "movie", id: 152601 });
  assert.ok(!fetched.some((f) => f.startsWith("letterboxd")), "film déjà connu : pas besoin d'aller sur Letterboxd");
  ref = await fiche.resolveLetterboxdLink(db, fiche.findLetterboxdLink("https://boxd.it/abc"));
  assert.deepStrictEqual({ type: ref.type, id: ref.id }, { type: "tv", id: 97400 }, "lien court résolu via la page");
  let f = (await fiche.buildFiche(db, "g", { type: "movie", id: 152601 })).toJSON();
  assert.match(fieldOf(f, "Vu par 2"), /<@uA> ★★★★★ ❤️\n<@uB> ★★★/);
  assert.strictEqual(f.url, "https://letterboxd.com/film/her/");

  // ===== /film =====
  i = fakeInteraction("film", { titre: "alien" });
  await handleInteraction(i, db);
  f = i.out.msg.embeds[0].toJSON();
  assert.match(f.title, /Alien, le huitième passager \(1979\)/);
  assert.strictEqual(fieldOf(f, "Moyenne du groupe"), "3.75/5");
  i = fakeInteraction("film", { titre: "movie:152601" });
  await handleInteraction(i, db);
  assert.match(i.out.msg.embeds[0].toJSON().title, /Her/);

  // ===== /stats =====
  i = fakeInteraction("stats", {}, "uA");
  await handleInteraction(i, db);
  const st = i.out.msg.embeds[0].toJSON();
  console.log("\n--- /stats Alice ---\n" + st.description + "\n" + st.fields.map((x) => `[${x.name}]\n${x.value}`).join("\n"));
  assert.match(st.title, /Stats de Alice/);
  assert.strictEqual(i.out.msg.embeds.length, 3, "galerie des 3 mieux notés");
  assert.strictEqual(i.out.msg.embeds[0].toJSON().url, "https://letterboxd.com/alice/");
  assert.match(st.description, /2 films · 1 série/);
  assert.match(st.description, /3.67\/5/);
  assert.match(fieldOf(st, "mieux notés"), /★★★★★ 🎬 Her/);
  i = fakeInteraction("stats", { annee: 2025 }, "uA");
  await handleInteraction(i, db);
  assert.match(i.out.msg.embeds[0].toJSON().description, /1 film · 0 série/);

  // ===== /wrapped =====
  const w = buildWrapped(db, "g", 2026).toJSON();
  console.log("\n--- /wrapped 2026 ---\n" + w.description + "\n" + w.fields.map((x) => `[${x.name}]\n${x.value}`).join("\n"));
  assert.match(w.description, /5 visionnages\*\* par 2 membres/);
  assert.match(fieldOf(w, "Top 5"), /🥇 🎬 Her \(2013\) — 4\/5/);
  assert.match(fieldOf(w, "clivant"), /Sermons de minuit/);
  assert.match(buildWrapped(db, "g", 2019).toJSON().description, /Aucun/);
  // Galerie d'affiches : plusieurs embeds avec la même URL
  const { withGallery } = require("../stats");
  const wg = withGallery(buildWrapped(db, "g", 2026)).map((e) => e.toJSON());
  assert.strictEqual(wg.length, 3, "3 affiches pour le podium");
  assert.ok(wg.every((e) => e.url === wg[0].url && e.image?.url.startsWith("https://image.tmdb.org/")));
  assert.strictEqual(wg[0].image.url, "https://image.tmdb.org/t/p/w500/her.jpg");

  // ===== Réponses auto + /feurboard =====
  assert.ok(findReply("tu fais quoi ?!").feur);
  assert.strictEqual(findReply("c'est un quoi").text, "un feur je pense");
  assert.deepStrictEqual(findReply("ça vient d’où ?"), { text: "Du 92 pourquoi?", feur: false });
  assert.strictEqual(findReply("quoicoubeh"), null);
  addFeur(db, "g", "uB"); addFeur(db, "g", "uB"); addFeur(db, "g", "uA");
  i = fakeInteraction("feurboard");
  await handleInteraction(i, db);
  const fb = i.out.msg.embeds[0].toJSON();
  assert.match(fb.description, /🥇 <@uB> — 2 fois\n🥈 <@uA> — 1 fois/);
  assert.strictEqual(feurBoard(db, "g").total, 3);

  // ===== /unfollow garde l'historique =====
  i = fakeInteraction("unfollow", {}, "uB");
  await handleInteraction(i, db);
  assert.match(i.out.msg.content, /historique reste/);
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM ratings WHERE user_id='uB'").get().n, 3);

  // ===== Épisodes Black Mirror (ID film mort sur TMDb) =====
  const USS = { title: "Black Mirror: USS Callister", year: 2017, movie: 495281, slug: "black-mirror-uss-callister" };
  // Entrée déjà importée "cassée" par l'ancienne version (sans infos)
  db.prepare("INSERT INTO ratings (guild_id,user_id,lb_username,guid,media_type,tmdb_id,title,year,rating,genres,creators) VALUES ('g','uA','alice','a9','movie',495281,'Black Mirror: USS Callister',2017,3,'[]','[]')").run();
  const fixed = await lb.repairMissingInfo(db);
  assert.strictEqual(fixed, 1);
  const repaired = db.prepare("SELECT * FROM ratings WHERE guid='a9'").get();
  assert.strictEqual(repaired.media_type, "episode");
  assert.match(repaired.genres, /Science-Fiction/);
  assert.strictEqual(await lb.repairMissingInfo(db), 0, "rien à refaire");

  db.prepare("INSERT INTO follows VALUES ('g','uB','bob','chan')").run();
  feeds.bob.unshift(item({ ...USS, guid: "b9", rating: 4, date: "2026-05-01" }));
  sent.length = 0;
  await lb.pollAll(db, client);
  const ep = sent[0];
  console.log("\n--- épisode ---\n" + JSON.stringify(ep, null, 1));
  assert.match(ep.title, /📺 Black Mirror: USS Callister \(2017\)/);
  assert.match(ep.description, /cet épisode/);
  assert.strictEqual(fieldOf(ep, "Série"), "Black Mirror");
  assert.match(fieldOf(ep, "Déjà vu par"), /<@uA> ★★★$/);
  assert.ok(!fieldOf(ep, "Note TMDb"), "pas la note de la série");

  // Lien collé vers un épisode jamais vu par le groupe
  ref = await fiche.resolveLetterboxdLink(db, fiche.findLetterboxdLink("https://letterboxd.com/film/black-mirror-plaything/"));
  f = (await fiche.buildFiche(db, "g", ref)).toJSON();
  assert.match(f.title, /Black Mirror: Plaything \(2025\)/);
  assert.match(f.description, /Épisode de \*\*Black Mirror\*\*/);
  // /stats compte les épisodes comme des séries
  i = fakeInteraction("stats", {}, "uB");
  await handleInteraction(i, db);
  assert.match(i.out.msg.embeds[0].toJSON().description, /2 films · 2 séries/);

  assert.strictEqual(definitions.length, 8);
  console.log("\n✅ Tous les tests passent");
})().catch((e) => { console.error(e); process.exit(1); });
