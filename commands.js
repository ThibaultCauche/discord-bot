// commands.js — Commandes slash du bot
const { SlashCommandBuilder, EmbedBuilder, MessageFlags } = require("discord.js");
const { setupFollow } = require("./letterboxd");
const { searchSeenTitles, feurBoard } = require("./db");
const { resolveQuery, buildFiche } = require("./fiche");
const { buildStats, buildWrapped, withGallery } = require("./stats");
const { TMDB_API_KEY, tmdbSearchMany } = require("./tmdb");

const FILM_CHANNEL_ID = process.env.FILM_CHANNEL_ID || "";
const DEFAULT_CHANNEL_ID = process.env.DEFAULT_CHANNEL_ID || "";

const currentYear = () => new Date().getFullYear();

const definitions = [
  new SlashCommandBuilder()
    .setName("follow")
    .setDescription("Lier ton compte Letterboxd : tes films et séries notés seront publiés")
    .addStringOption((o) => o.setName("pseudo").setDescription("Ton pseudo Letterboxd ou le lien de ton profil").setRequired(true)),
  new SlashCommandBuilder().setName("unfollow").setDescription("Arrêter de publier tes films Letterboxd"),
  new SlashCommandBuilder().setName("list").setDescription("Voir les comptes Letterboxd suivis"),
  new SlashCommandBuilder()
    .setName("stats")
    .setDescription("Les stats ciné d'un membre")
    .addUserOption((o) => o.setName("membre").setDescription("Le membre (toi par défaut)"))
    .addIntegerOption((o) => o.setName("annee").setDescription("Limiter à une année").setMinValue(2000).setMaxValue(2100)),
  new SlashCommandBuilder()
    .setName("film")
    .setDescription("La fiche d'un film ou d'une série, avec les notes du groupe")
    .addStringOption((o) => o.setName("titre").setDescription("Titre (avec l'année si besoin : Dune 2021)").setRequired(true).setAutocomplete(true)),
  new SlashCommandBuilder()
    .setName("wrapped")
    .setDescription("Le bilan ciné de l'année du serveur")
    .addIntegerOption((o) => o.setName("annee").setDescription("L'année (actuelle par défaut)").setMinValue(2000).setMaxValue(2100)),
  new SlashCommandBuilder().setName("feurboard").setDescription("Le classement de ceux qui se sont fait feur"),
  new SlashCommandBuilder().setName("aide").setDescription("Ce que sait faire le bot"),
].map((c) => c.toJSON());

/** Enregistre les commandes sur un serveur (instantané, contrairement aux commandes globales). */
async function registerCommands(guild) {
  try {
    await guild.commands.set(definitions);
    console.log(`⌨️  Commandes slash enregistrées sur « ${guild.name} »`);
  } catch (e) {
    console.error(
      `❌ Impossible d'enregistrer les commandes slash sur « ${guild.name} » (${e?.message}).\n` +
        "   → Ré-invite le bot avec les scopes « bot » ET « applications.commands » (Developer Portal > OAuth2 > URL Generator)."
    );
  }
}

// ====== Handlers ======

async function cmdFollow(i, db) {
  let username = i.options.getString("pseudo", true).trim().toLowerCase();
  const m = username.match(/letterboxd\.com\/([^/?#]+)/);
  if (m) username = m[1];
  username = username.replace(/^@/, "");

  await i.deferReply();
  const follow = {
    guild_id: i.guildId,
    user_id: i.user.id,
    letterboxd_username: username,
    channel_id: DEFAULT_CHANNEL_ID || FILM_CHANNEL_ID || i.channelId,
  };

  let added;
  try {
    added = await setupFollow(db, follow);
  } catch {
    return i.editReply(`❌ Je ne trouve pas le compte Letterboxd **${username}**. Vérifie le pseudo.`);
  }

  db.prepare(
    `INSERT INTO follows (guild_id, user_id, letterboxd_username, channel_id) VALUES (@guild_id, @user_id, @letterboxd_username, @channel_id)
     ON CONFLICT(guild_id, user_id) DO UPDATE SET letterboxd_username=excluded.letterboxd_username, channel_id=excluded.channel_id`
  ).run(follow);

  return i.editReply(
    `✅ C'est noté, je suis maintenant **${username}**. Tes prochains films et séries arriveront dans <#${follow.channel_id}>.` +
      (added ? `\n📥 J'ai récupéré tes ${added} dernières entrées pour les stats.` : "")
  );
}

async function cmdUnfollow(i, db) {
  const r = db.prepare("DELETE FROM follows WHERE guild_id=? AND user_id=?").run(i.guildId, i.user.id);
  db.prepare("DELETE FROM last_seen WHERE guild_id=? AND user_id=?").run(i.guildId, i.user.id);
  return i.reply({
    content: r.changes ? "🛑 Ok, je ne publie plus tes films. Ton historique reste dans les stats." : "Tu n'étais pas suivi.",
    flags: MessageFlags.Ephemeral,
  });
}

async function cmdList(i, db) {
  const rows = db.prepare("SELECT user_id, letterboxd_username FROM follows WHERE guild_id=?").all(i.guildId);
  if (!rows.length) return i.reply("Personne n'est suivi pour l'instant. Utilise `/follow` !");
  const lines = rows.map((r) => `• <@${r.user_id}> → [${r.letterboxd_username}](https://letterboxd.com/${r.letterboxd_username}/)`).join("\n");
  return i.reply({ content: `👀 Comptes suivis :\n${lines}`, allowedMentions: { parse: [] }, flags: MessageFlags.SuppressEmbeds });
}

async function cmdStats(i, db) {
  const user = i.options.getUser("membre") || i.user;
  const member = i.options.getMember("membre") || (user.id === i.user.id ? i.member : null);
  const year = i.options.getInteger("annee");
  const embed = buildStats(db, i.guildId, {
    id: user.id,
    displayName: member?.displayName || user.globalName || user.username,
    avatarURL: (member || user).displayAvatarURL?.() || null,
  }, year);
  return i.reply({ embeds: withGallery(embed), allowedMentions: { parse: [] } });
}

async function cmdFilm(i, db) {
  const query = i.options.getString("titre", true);
  await i.deferReply();
  try {
    const ref = await resolveQuery(db, i.guildId, query);
    if (!ref) return i.editReply(`🤷 Je ne trouve rien pour **${query}**.`);
    const embed = await buildFiche(db, i.guildId, ref);
    if (!embed) return i.editReply(`🤷 Je ne trouve pas d'infos pour **${query}**.`);
    return i.editReply({ embeds: [embed], allowedMentions: { parse: [] } });
  } catch (e) {
    console.error("[/film]", e?.message || e);
    return i.editReply("❌ Erreur en récupérant la fiche. Réessaie.");
  }
}

async function cmdWrapped(i, db) {
  const year = i.options.getInteger("annee") || currentYear();
  return i.reply({ embeds: withGallery(buildWrapped(db, i.guildId, year)), allowedMentions: { parse: [] } });
}

async function cmdFeurboard(i, db) {
  const { rows, total } = feurBoard(db, i.guildId, 10);
  const embed = new EmbedBuilder().setColor(0xfee75c).setTitle("🪤 Feurboard");
  if (!rows.length) {
    embed.setDescription("Personne ne s'est encore fait avoir. Pour l'instant…");
  } else {
    const medals = ["🥇", "🥈", "🥉"];
    embed.setDescription(rows.map((r, idx) => `${medals[idx] || `**${idx + 1}.**`} <@${r.user_id}> — ${r.n} fois`).join("\n"));
    embed.setFooter({ text: `${total} feur au total sur le serveur` });
  }
  return i.reply({ embeds: [embed], allowedMentions: { parse: [] } });
}

async function cmdAide(i) {
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle("🎬 Ce que je sais faire")
    .setDescription(
      [
        "**Letterboxd**",
        "`/follow` — lier ton compte : je publie chaque film ou série que tu notes",
        "`/unfollow` · `/list`",
        "",
        "**Ciné du groupe**",
        "`/film` — fiche d'un film ou d'une série + les notes du groupe",
        "Colle un lien Letterboxd dans le chat → j'affiche la fiche",
        "`/stats` — tes stats (ou celles d'un membre, ou d'une année)",
        "`/wrapped` — le bilan de l'année (publié aussi automatiquement le 31 décembre)",
        "",
        "**Le reste**",
        "`/feurboard` — qui s'est fait feur le plus souvent",
      ].join("\n")
    );
  return i.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
}

const handlers = {
  follow: cmdFollow,
  unfollow: cmdUnfollow,
  list: cmdList,
  stats: cmdStats,
  film: cmdFilm,
  wrapped: cmdWrapped,
  feurboard: cmdFeurboard,
  aide: cmdAide,
};

// ====== Autocomplétion de /film ======

async function autocompleteFilm(i, db) {
  const q = i.options.getFocused().trim();
  const choices = [];

  // 1) Ce que le groupe a déjà vu
  for (const r of searchSeenTitles(db, i.guildId, q, 15)) {
    if (!r.tmdb_id) continue;
    const label = `${r.media_type === "tv" || r.media_type === "episode" ? "📺" : "🎬"} ${r.title}${r.year ? ` (${r.year})` : ""} · vu par ${r.viewers}`;
    choices.push({ name: label.slice(0, 100), value: `${r.media_type}:${r.tmdb_id}` });
  }

  // 2) Compléter avec TMDb
  if (q.length >= 2 && TMDB_API_KEY && choices.length < 10) {
    try {
      for (const r of await tmdbSearchMany(q, 10)) {
        const value = `${r.type}:${r.id}`;
        if (choices.some((c) => c.value === value)) continue;
        choices.push({ name: `${r.type === "tv" ? "📺" : "🎬"} ${r.title}${r.year ? ` (${r.year})` : ""}`.slice(0, 100), value });
      }
    } catch {}
  }

  return i.respond(choices.slice(0, 25)).catch(() => {});
}

async function handleInteraction(i, db) {
  if (!i.inGuild()) return;

  if (i.isAutocomplete()) {
    if (i.commandName === "film") return autocompleteFilm(i, db);
    return;
  }
  if (!i.isChatInputCommand()) return;

  const handler = handlers[i.commandName];
  if (!handler) return;
  try {
    await handler(i, db);
  } catch (e) {
    console.error(`[/${i.commandName}]`, e);
    const msg = { content: "❌ Une erreur est survenue.", flags: MessageFlags.Ephemeral };
    if (i.deferred || i.replied) await i.editReply(msg).catch(() => {});
    else await i.reply(msg).catch(() => {});
  }
}

module.exports = { definitions, registerCommands, handleInteraction, buildWrapped, withGallery };
