// index.js — Point d'entrée du bot
require("dotenv").config();

const { Client, Events, GatewayIntentBits } = require("discord.js");
const cron = require("node-cron");

const { openDb, addFeur } = require("./db");
const { pollAll, repairMissingInfo } = require("./letterboxd");
const { pollInstagram, IG_ACCESS_TOKEN, IG_USER_ID } = require("./instagram");
const { findReply } = require("./replies");
const { findLetterboxdLink, resolveLetterboxdLink, buildFiche } = require("./fiche");
const { registerCommands, handleInteraction, buildWrapped, withGallery } = require("./commands");
const { TMDB_API_KEY } = require("./tmdb");

// ====== CONFIG ======
const FILM_CHANNEL_ID    = process.env.FILM_CHANNEL_ID || "";
const CHECK_INTERVAL_MIN = Math.max(1, Number(process.env.CHECK_INTERVAL_MIN || 5));
const LINK_PREVIEW       = process.env.LINK_PREVIEW !== "off"; // fiche auto sur les liens Letterboxd

if (!process.env.DISCORD_TOKEN) {
  console.error("❌ DISCORD_TOKEN manquant dans .env");
  process.exit(1);
}

const db = openDb();

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
});

// ====== BOT PRÊT ======
client.once(Events.ClientReady, async () => {
  console.log(`🤖 Bot connecté en tant que ${client.user.tag}`);

  for (const guild of client.guilds.cache.values()) await registerCommands(guild);

  if (!FILM_CHANNEL_ID) {
    console.warn("⚠️  FILM_CHANNEL_ID non défini : précise le salon où publier les films.");
  } else {
    try {
      const channel = await client.channels.fetch(FILM_CHANNEL_ID);
      const perms = channel?.permissionsFor?.(channel.guild.members.me);
      const missing = ["ViewChannel", "SendMessages", "EmbedLinks"].filter((p) => !perms?.has(p));
      if (missing.length) console.error(`❌ Permissions manquantes dans #${channel?.name} : ${missing.join(", ")}`);
      else console.log(`🎬 Salon film : #${channel.name} (permissions OK)`);
    } catch (err) {
      console.error("❌ Erreur vérification salon film :", err.message);
    }
  }
  if (!TMDB_API_KEY) console.warn("⚠️  TMDB_API_KEY non définie : pas d'infos TMDb, ni de /film.");

  // Letterboxd : complète les infos manquantes, un passage au démarrage, puis toutes les X minutes
  await repairMissingInfo(db).catch((e) => console.error("[REPAIR]", e));
  await pollAll(db, client).catch((e) => console.error("[LETTERBOXD]", e));
  setInterval(() => pollAll(db, client).catch((e) => console.error("[LETTERBOXD]", e)), CHECK_INTERVAL_MIN * 60 * 1000);
  console.log(`📽️  Letterboxd vérifié toutes les ${CHECK_INTERVAL_MIN} min`);

  // Wrapped : le 31 décembre à 18h, dans le salon film
  cron.schedule(
    "0 18 31 12 *",
    async () => {
      try {
        const channel = await client.channels.fetch(FILM_CHANNEL_ID);
        const embed = buildWrapped(db, channel.guild.id, new Date().getFullYear());
        await channel.send({ content: "🎆 **C'est l'heure du Wrapped !**", embeds: withGallery(embed), allowedMentions: { parse: [] } });
      } catch (e) {
        console.error("[WRAPPED]", e?.message || e);
      }
    },
    { timezone: "Europe/Paris" }
  );

  // Instagram : tous les jours à 18h
  if (IG_ACCESS_TOKEN && IG_USER_ID) {
    cron.schedule("0 18 * * *", () => pollInstagram(db, client), { timezone: "Europe/Paris" });
    console.log("📸 Instagram vérifié tous les jours à 18h");
  }
});

client.on(Events.GuildCreate, (guild) => registerCommands(guild));
client.on(Events.InteractionCreate, (i) => handleInteraction(i, db));

// ====== MESSAGES ======
const OLD_COMMANDS = /^!(follow|unfollow|list|aide|help)\b/i;

client.on(Events.MessageCreate, async (message) => {
  if (message.author.bot || !message.guild) return;
  const raw = message.content.trim();

  try {
    // Anciennes commandes "!" → on oriente vers les commandes slash
    if (OLD_COMMANDS.test(raw)) {
      await message.reply("Les commandes passent maintenant par **/** : tape `/follow`, `/list`, `/stats`, `/film`… (`/aide` pour tout voir)");
      return;
    }

    // Lien Letterboxd collé → fiche du film avec les notes du groupe
    if (LINK_PREVIEW && TMDB_API_KEY) {
      const link = findLetterboxdLink(raw);
      if (link) {
        const ref = await resolveLetterboxdLink(db, link).catch(() => null);
        if (ref) {
          const embed = await buildFiche(db, message.guild.id, ref);
          if (embed) {
            await message.reply({ embeds: [embed], allowedMentions: { parse: [], repliedUser: false } });
            // Masque l'aperçu Discord du lien, pour ne pas avoir deux cartes
            if (message.channel.permissionsFor(client.user)?.has("ManageMessages")) await message.suppressEmbeds(true).catch(() => {});
            return;
          }
        }
      }
    }

    const reply = findReply(raw);
    if (reply) {
      await message.reply(reply.text);
      if (reply.feur) addFeur(db, message.guild.id, message.author.id);
    }
  } catch (e) {
    console.error("[MESSAGE]", e?.message || e);
  }
});

// ====== ARRÊT PROPRE (Docker / NAS) ======
function shutdown(signal) {
  console.log(`👋 ${signal} reçu, arrêt du bot...`);
  client.destroy();
  db.close();
  process.exit(0);
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("unhandledRejection", (e) => console.error("[UNHANDLED]", e));

client.login(process.env.DISCORD_TOKEN);
