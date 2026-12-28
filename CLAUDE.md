# bot_de_con

Bot Discord (Node >= 20, discord.js 14, SQLite via better-sqlite3) : publie les films/series notes sur Letterboxd par les membres, fiches TMDb, stats, Wrapped annuel et reponses automatiques.

## Commandes
- `npm install`, `npm start` (ou `lancer_bot.bat` sous Windows)
- `npm test` : test hors ligne (faux Letterboxd, faux TMDb, faux Discord). A lancer apres toute modification.

## Structure
- `index.js` : demarrage, messages, taches planifiees (node-cron)
- `commands.js` : commandes slash ; `letterboxd.js` : flux RSS et publication ; `fiche.js` : fiche film ; `stats.js` : /stats et /wrapped
- `db.js` : SQLite ; `tmdb.js`, `format.js`, `replies.js`, `instagram.js`

## Regles
- Ne jamais committer `.env` ni `bot.db` (ignores). Variables dans le README (DISCORD_TOKEN, TMDB_API_KEY, FILM_CHANNEL_ID...).
- Le bot tourne sur le NAS (TrueNAS, docker-compose.yml). Ne pas le lancer en local en meme temps : messages en double.
- Textes et messages du bot en francais.
