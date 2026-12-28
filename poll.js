// poll.js — Sondage films du vendredi
const { EmbedBuilder, ThreadAutoArchiveDuration } = require("discord.js");
const { tmdbPosterUrl, tmdbSearchMovie, tmdbGetMovieDetails, formatRuntime, formatTmdbRating, extractTitleAndYear, TMDB_API_KEY } = require("./tmdb");

const POLL_CHANNEL_ID = process.env.POLL_CHANNEL_ID || process.env.FILM_CHANNEL_ID || "";
const POLL_ADMIN_ID   = process.env.POLL_ADMIN_ID   || "";
const POLL_HOUR       = process.env.POLL_HOUR       || "10";

const POLL_EMOJIS = ["1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣", "6️⃣", "7️⃣", "8️⃣"];

function truncateText(s, n) {
  if (!s) return "";
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

// ====== TMDb enrichissement ======

async function getFilmInfo(rawTitle) {
  const { title, year } = extractTitleAndYear(rawTitle.trim());
  let tmdbDetails = null;

  if (TMDB_API_KEY) {
    try {
      const tmdb = await tmdbSearchMovie({ title, year });
      if (tmdb?.id) tmdbDetails = await tmdbGetMovieDetails(tmdb.id);
    } catch (e) {
      console.warn(`[TMDB-ERR sondage] ${title}`, e?.message || e);
    }
  }

  return { rawTitle: rawTitle.trim(), tmdbDetails };
}

function buildFilmEmbed(filmInfo, index) {
  const { rawTitle, tmdbDetails } = filmInfo;
  const emoji = POLL_EMOJIS[index] || `${index + 1}.`;

  const title = tmdbDetails?.title
    ? tmdbDetails.release_date
      ? `${tmdbDetails.title} (${tmdbDetails.release_date.slice(0, 4)})`
      : tmdbDetails.title
    : rawTitle;

  const embed = new EmbedBuilder()
    .setTitle(`${emoji}  ${title}`)
    .setColor(0xe50914);

  if (tmdbDetails?.poster_path) embed.setImage(tmdbPosterUrl(tmdbDetails.poster_path));

  const overview = tmdbDetails?.overview;
  embed.setDescription(overview ? truncateText(overview, 400) : "*Aucun synopsis disponible.*");

  if (tmdbDetails) {
    const runtime  = formatRuntime(tmdbDetails.runtime);
    const tmdbAvg  = formatTmdbRating(tmdbDetails.vote_average);
    const genres   = Array.isArray(tmdbDetails.genres)
      ? tmdbDetails.genres.map((g) => g.name).filter(Boolean).slice(0, 3).join(", ")
      : null;
    const director = Array.isArray(tmdbDetails.credits?.crew)
      ? tmdbDetails.credits.crew.find((c) => c.job === "Director")?.name
      : null;
    const cast     = Array.isArray(tmdbDetails.credits?.cast)
      ? tmdbDetails.credits.cast.slice(0, 3).map((c) => c.name).join(", ")
      : null;

    if (tmdbAvg)  embed.addFields({ name: "⭐ Note TMDb",   value: tmdbAvg,   inline: true });
    if (runtime)  embed.addFields({ name: "⏱️ Durée",       value: runtime,   inline: true });
    if (genres)   embed.addFields({ name: "🎭 Genres",      value: genres,    inline: true });
    if (director) embed.addFields({ name: "🎬 Réalisateur", value: director,  inline: true });
    if (cast)     embed.addFields({ name: "🎭 Acteurs",     value: cast,      inline: false });
  }

  embed.setFooter({ text: "Votez avec les réactions sur le message de vote !" });
  return embed;
}

// ====== Mise à jour du message de vote ======

async function updateVoteMessage(films, client) {
  if (!client._currentPoll?.voteMessageId || !client._currentPoll?.threadId) return;

  const thread = await client.channels.fetch(client._currentPoll.threadId).catch(() => null);
  if (!thread) return;

  const voteMsg = await thread.messages.fetch(client._currentPoll.voteMessageId).catch(() => null);
  if (!voteMsg) return;

  const lines = films.map((f, i) => `${POLL_EMOJIS[i]} — **${f.tmdbDetails?.title || f.rawTitle}**`).join("\n");

  await voteMsg.edit({
    content: [
      "━━━━━━━━━━━━━━━━━━━━━━",
      "🗳️ **C'est l'heure de voter !**",
      "",
      lines,
      "",
      "Cliquez sur l'emoji de votre film préféré 👆",
      "━━━━━━━━━━━━━━━━━━━━━━",
      "💡 Proposer un film : `!suggest Nom du film`",
    ].join("\n"),
  });

  const newIndex = films.length - 1;
  try {
    await voteMsg.react(POLL_EMOJIS[newIndex]);
  } catch (e) {
    console.warn(`[POLL] Impossible d'ajouter la réaction ${POLL_EMOJIS[newIndex]}:`, e?.message);
  }
}

// ====== Envoi du sondage ======

async function sendWeeklyPoll(films, client) {
  if (!POLL_CHANNEL_ID) {
    console.error("[POLL] POLL_CHANNEL_ID non défini !");
    return false;
  }

  const channel = await client.channels.fetch(POLL_CHANNEL_ID).catch(() => null);
  if (!channel || !channel.isTextBased()) {
    console.error("[POLL] Channel introuvable ou non textuel");
    return false;
  }

  console.log(`[POLL] Envoi du sondage pour ${films.length} films...`);

  client._currentPoll = {
    films: [...films],
    nextEmojiIndex: films.length,
    threadId: null,
    voteMessageId: null,
    channelId: POLL_CHANNEL_ID,
  };

  // 1) Message d'annonce dans le channel (point d'entrée du thread)
  const announceMsg = await channel.send({
    content: [
      "🎬 **C'est vendredi, c'est ciné !** 🍿",
      "",
      films.map((f, i) => `${POLL_EMOJIS[i]} **${f.tmdbDetails?.title || f.rawTitle}**`).join("\n"),
      "",
      "👇 Ouvrez le fil ci-dessous pour voter et proposer vos films !",
    ].join("\n"),
  });

  // 2) Création du thread sur le message d'annonce
  let thread;
  try {
    thread = await announceMsg.startThread({
      name: "🎬 Ciné du vendredi — votes & suggestions",
      autoArchiveDuration: ThreadAutoArchiveDuration.OneDay,
      reason: "Sondage hebdomadaire film du vendredi",
    });
    client._currentPoll.threadId = thread.id;
    console.log(`[POLL] Thread créé : ${thread.id}`);
  } catch (e) {
    console.error("[POLL] Impossible de créer le thread :", e?.message);
    return false;
  }

  // 3) Embeds des films dans le thread
  for (let i = 0; i < films.length; i++) {
    await thread.send({ embeds: [buildFilmEmbed(films[i], i)] });
  }

  // 4) Message de vote unique dans le thread, avec toutes les réactions
  const voteMsg = await thread.send({
    content: [
      "━━━━━━━━━━━━━━━━━━━━━━",
      "🗳️ **C'est l'heure de voter !**",
      "",
      films.map((f, i) => `${POLL_EMOJIS[i]} — **${f.tmdbDetails?.title || f.rawTitle}**`).join("\n"),
      "",
      "Cliquez sur l'emoji de votre film préféré 👆",
      "━━━━━━━━━━━━━━━━━━━━━━",
      "💡 Proposer un film : `!suggest Nom du film`",
    ].join("\n"),
  });

  client._currentPoll.voteMessageId = voteMsg.id;

  for (let i = 0; i < films.length; i++) {
    try {
      await voteMsg.react(POLL_EMOJIS[i]);
    } catch (e) {
      console.warn(`[POLL] Impossible d'ajouter la réaction ${POLL_EMOJIS[i]}:`, e?.message);
    }
  }

  return true;
}

// ====== Parsing de la commande !sondage ======

function parsePollCommand(raw) {
  const prefixes = ["!sondage", "!poll", "!films", "!cinéma", "!cinema"];
  let content = raw.trim();

  for (const prefix of prefixes) {
    if (content.toLowerCase().startsWith(prefix)) {
      content = content.slice(prefix.length).trim();
      break;
    }
  }

  if (!content) return null;

  let films;
  if (content.includes("|"))      films = content.split("|");
  else if (content.includes("/")) films = content.split("/");
  else if (content.includes(",")) films = content.split(",");
  else return null;

  films = films.map((f) => f.trim()).filter(Boolean);
  if (films.length < 2 || films.length > 4) return null;

  while (films.length < 4) films.push(films[films.length - 1]);

  return films;
}

// ====== Traitement de la commande ======

async function handlePollCommand(message, raw, db, client) {
  const films = parsePollCommand(raw);

  if (!films) {
    await message.reply(
      "❌ Format invalide. Utilise :\n`!sondage Film 1 | Film 2 | Film 3 | Film 4`\n\nSéparateurs acceptés : `|` `/` `,`"
    );
    return;
  }

  const confirmMsg = await message.reply(
    `✅ Films enregistrés :\n${films.map((f, i) => `${POLL_EMOJIS[i]} ${f}`).join("\n")}\n\n⏳ Récupération des infos sur chaque film...`
  );

  try {
    const filmInfos = await Promise.all(films.map((f) => getFilmInfo(f)));
    db.prepare("INSERT INTO weekly_poll (films) VALUES (?)").run(JSON.stringify(films));

    const isDm = !message.guild;

    if (isDm) {
      await message.reply(
        `🎬 Super ! Le sondage est prêt.\n\nRéponds \`!envoyer\` pour l'envoyer immédiatement, ou il partira automatiquement vendredi à ${POLL_HOUR}h.`
      );
      client._pendingPoll = filmInfos;
    } else {
      await sendWeeklyPoll(filmInfos, client);
      await confirmMsg.delete().catch(() => {});
    }
  } catch (e) {
    console.error("[POLL] Erreur lors de la création du sondage:", e);
    await message.reply("❌ Une erreur est survenue lors de la récupération des informations. Réessaie.");
  }
}

// ====== Gestion des suggestions dans le thread ======

async function handleThreadMessage(message, client) {
  const raw    = message.content.trim();
  const rawLow = raw.toLowerCase();

  // !suggest
  if (rawLow.startsWith("!suggest")) {
    const filmTitle = raw.slice("!suggest".length).trim();

    if (!filmTitle) {
      await message.reply("❌ Précise un titre ! Ex: `!suggest Parasite`");
      return;
    }

    const nextIndex = client._currentPoll.nextEmojiIndex;
    if (nextIndex >= POLL_EMOJIS.length) {
      await message.reply("❌ Maximum de suggestions atteint (8 films au total) !");
      return;
    }

    const searching = await message.reply(`⏳ Recherche de **${filmTitle}** en cours...`);

    try {
      const filmInfo = await getFilmInfo(filmTitle);
      const embed    = buildFilmEmbed(filmInfo, nextIndex);

      await message.channel.send({
        content: `➕ Suggestion de **${message.member?.displayName || message.author.username}** :`,
        embeds: [embed],
      });

      client._currentPoll.films.push(filmInfo);
      client._currentPoll.nextEmojiIndex++;

      await updateVoteMessage(client._currentPoll.films, client);
      await searching.delete().catch(() => {});
      await message.channel.send(
        `✅ **${filmInfo.tmdbDetails?.title || filmTitle}** ajouté ! Votez avec ${POLL_EMOJIS[nextIndex]} sur le message de vote.`
      );
    } catch (e) {
      console.error("[SUGGEST] Erreur:", e?.message || e);
      await searching.delete().catch(() => {});
      await message.reply("❌ Erreur lors de la récupération du film. Réessaie.");
    }

    return;
  }

  // !clear
  if (rawLow === "!clear") {
    await message.reply("🧹 Nettoyage en cours...");
    try {
      let deleted = 0;
      let lastId;

      while (true) {
        const options = { limit: 100 };
        if (lastId) options.before = lastId;

        const msgs = await message.channel.messages.fetch(options);
        if (!msgs.size) break;

        const botMsgs = msgs.filter((m) => m.author.id === message.client.user.id);
        for (const m of botMsgs.values()) {
          await m.delete().catch(() => {});
          deleted++;
        }

        lastId = msgs.last()?.id;
        if (msgs.size < 100) break;
      }

      await message.channel.send(`✅ ${deleted} message(s) du bot supprimé(s).`);
    } catch (e) {
      console.error("[CLEAR] Erreur:", e?.message || e);
      await message.reply("❌ Erreur lors du nettoyage.");
    }
  }
}

module.exports = {
  sendWeeklyPoll,
  handlePollCommand,
  handleThreadMessage,
  getFilmInfo,
  POLL_CHANNEL_ID,
  POLL_ADMIN_ID,
  POLL_HOUR,
  POLL_EMOJIS,
};