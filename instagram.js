// instagram.js — Surveillance des nouveaux posts Instagram
const { EmbedBuilder } = require("discord.js");

const IG_ACCESS_TOKEN = process.env.IG_ACCESS_TOKEN || "";
const IG_USER_ID      = process.env.IG_USER_ID      || "";
const IG_CHANNEL_ID   = process.env.IG_CHANNEL_ID   || "";
const FILM_CHANNEL_ID = process.env.FILM_CHANNEL_ID  || "";

function truncateText(s, n) {
  if (!s) return "";
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

async function igFetchJson(url) {
  const res = await fetch(url, { headers: { accept: "application/json" } });
  const json = await res.json().catch(() => ({}));
  if (!res.ok)
    throw new Error(`IG ${res.status} ${res.statusText} ${JSON.stringify(json)}`.slice(0, 300));
  return json;
}

async function igGetLatestMedia() {
  const fields = ["id", "media_type", "media_url", "thumbnail_url", "permalink", "caption", "timestamp", "username"].join(",");
  const url = `https://graph.facebook.com/v19.0/${IG_USER_ID}/media?fields=${fields}&limit=5&access_token=${IG_ACCESS_TOKEN}`;
  const data = await igFetchJson(url);
  const items = data?.data || [];
  return items.length ? items[0] : null;
}

async function igGetChildren(mediaId) {
  const fields = ["id", "media_type", "media_url", "thumbnail_url"].join(",");
  const url = `https://graph.facebook.com/v19.0/${mediaId}/children?fields=${fields}&access_token=${IG_ACCESS_TOKEN}`;
  const data = await igFetchJson(url);
  return data?.data || [];
}

async function igExtractImageUrls(media) {
  if (!media) return [];
  if (media.media_type === "IMAGE" && media.media_url) return [media.media_url];
  if (media.media_type === "VIDEO") {
    if (media.thumbnail_url) return [media.thumbnail_url];
    if (media.media_url) return [media.media_url];
    return [];
  }
  if (media.media_type === "CAROUSEL_ALBUM") {
    const children = await igGetChildren(media.id);
    return children.map((c) => c.media_url || c.thumbnail_url).filter(Boolean).slice(0, 10);
  }
  return [];
}

async function postInstagramToDiscord(media, imageUrls, client) {
  const targetChannelId = IG_CHANNEL_ID || FILM_CHANNEL_ID;
  if (!targetChannelId) return;

  const channel = await client.channels.fetch(targetChannelId).catch(() => null);
  if (!channel || !channel.isTextBased()) return;

  const link = media.permalink || "https://instagram.com/";
  const caption = truncateText(media.caption, 800);

  const embeds = [];
  const base = new EmbedBuilder()
    .setTitle("📸 Nouveau post Instagram")
    .setURL(link)
    .setDescription(caption || null)
    .setFooter({ text: media.username ? `@${media.username}` : "Instagram" })
    .setTimestamp(media.timestamp ? new Date(media.timestamp) : new Date());

  if (imageUrls.length) {
    embeds.push(base.setImage(imageUrls[0]));
    for (const url of imageUrls.slice(1, 10)) {
      embeds.push(new EmbedBuilder().setURL(link).setImage(url));
    }
  } else {
    embeds.push(base);
  }

  const mention = "📣 Nouveau post sur Instagram ! Allez jeter un œil 👀👇";
  await channel.send({ content: `${mention}\n${link}`, embeds });
}

async function pollInstagram(db, client) {
  if (!IG_ACCESS_TOKEN || !IG_USER_ID) return;
  try {
    const latest = await igGetLatestMedia();
    if (!latest?.id) return;

    const row = db.prepare("SELECT last_media_id FROM ig_state WHERE key=?").get("main");
    const lastId = row?.last_media_id || null;

    if (!lastId) {
      db.prepare(`INSERT INTO ig_state (key, last_media_id) VALUES (?, ?)
                  ON CONFLICT(key) DO UPDATE SET last_media_id=excluded.last_media_id`)
        .run("main", latest.id);
      return;
    }

    if (latest.id === lastId) return;

    const urls = await igExtractImageUrls(latest);
    await postInstagramToDiscord(latest, urls, client);

    db.prepare(`INSERT INTO ig_state (key, last_media_id) VALUES (?, ?)
                ON CONFLICT(key) DO UPDATE SET last_media_id=excluded.last_media_id`)
      .run("main", latest.id);
  } catch (e) {
    console.error("[IG-POLL] error:", e?.message || e);
  }
}

module.exports = { pollInstagram, IG_ACCESS_TOKEN, IG_USER_ID };