# ðŸŽ¬ bot_de_con

Bot Discord centrÃ© sur les notes Letterboxd des membres, avec les rÃ©ponses automatiques du serveur.

## Ce qu'il fait
- **Publie les films et sÃ©ries notÃ©s** sur Letterboxd par les membres inscrits : note en Ã©toiles, â¤ï¸, revisionnage, critique (en spoiler si besoin) et infos TMDb.
- **Â« DÃ©jÃ  vu par Â»** : si d'autres membres ont dÃ©jÃ  vu le film ou la sÃ©rie, leurs notes et la moyenne du groupe apparaissent dans le message.
- **Fiche automatique** : quand quelqu'un colle un lien Letterboxd (letterboxd.com/â€¦ ou boxd.it/â€¦), le bot rÃ©pond avec la fiche du film et les notes du groupe.
- **Wrapped** publiÃ© automatiquement le 31 dÃ©cembre Ã  18h dans le salon film.
- **RÃ©ponses automatiques** (Â« quoi Â» â†’ Â« feur Â»â€¦), dans `replies.js`. Chaque feur est comptÃ©.
- Instagram : relais du dernier post tous les jours Ã  18h, si configurÃ©.

## Stack
Node.js, discord.js, RSS (Letterboxd), API TMDb, SQLite (`bot.db`)

## Commandes slash
| Commande | RÃ´le |
|---|---|
| `/follow pseudo` | lier son compte Letterboxd (importe aussi ses ~50 derniÃ¨res entrÃ©es pour les stats) |
| `/unfollow` | arrÃªter la publication (l'historique reste dans les stats) |
| `/list` | comptes suivis |
| `/film titre` | fiche d'un film ou d'une sÃ©rie + notes du groupe (autocomplÃ©tion sur ce que le groupe a vu) |
| `/stats [membre] [annee]` | stats d'un membre : nombre de films et sÃ©ries, moyenne, rÃ©partition des notes, genres, rÃ©alisateurs, top 3 |
| `/wrapped [annee]` | bilan de l'annÃ©e du serveur : top 5, film le plus clivant, membres les plus actifs, sÃ©vÃ¨res et gÃ©nÃ©reux, genres |
| `/feurboard` | classement de ceux qui se sont fait feur |
| `/aide` | aide |

> âš ï¸ Pour les commandes slash, le bot doit avoir Ã©tÃ© invitÃ© avec les scopes **bot** et **applications.commands**. Si les logs affichent Â« Impossible d'enregistrer les commandes slash Â», rÃ©-invite-le : Developer Portal â†’ OAuth2 â†’ URL Generator, coche les deux scopes et les permissions *Send Messages*, *Embed Links*, *Read Message History* (et *Manage Messages* si tu veux qu'il masque l'aperÃ§u Discord des liens Letterboxd).

## Configuration (.env)
```
DISCORD_TOKEN=xxxx
FILM_CHANNEL_ID=xxxx        # salon oÃ¹ publier les films (et le Wrapped)
TMDB_API_KEY=xxxx
TMDB_LANGUAGE=fr-FR
CHECK_INTERVAL_MIN=5        # frÃ©quence de vÃ©rification Letterboxd
TMDB_CAST_LIMIT=4
MAX_NEW_PER_CHECK=5         # max d'entrÃ©es publiÃ©es d'un coup par compte
# LINK_PREVIEW=off          # dÃ©sactive la fiche automatique sur les liens
# DEFAULT_CHANNEL_ID=       # salon de publication s'il est diffÃ©rent de FILM_CHANNEL_ID
# DB_PATH=                  # chemin de la base (dÃ©faut : ./bot.db)
# IG_ACCESS_TOKEN= / IG_USER_ID= / IG_CHANNEL_ID=   # Instagram (optionnel)
```

## Fichiers
- `index.js` : dÃ©marrage, messages, tÃ¢ches planifiÃ©es
- `commands.js` : commandes slash
- `letterboxd.js` : lecture des flux, enregistrement des notes, messages publiÃ©s
- `fiche.js` : fiche film (`/film` et liens)
- `stats.js` : `/stats` et `/wrapped`
- `db.js` : base SQLite
- `tmdb.js`, `format.js`, `replies.js`, `instagram.js`

## Lancer en local
```bash
npm install
npm start      # ou lancer_bot.bat sous Windows
npm test       # test hors ligne (faux Letterboxd, faux TMDb, faux Discord)
```

## Installer sur le NAS (TrueNAS)
1. **ArrÃªte le bot sur le PC.** Sinon il tourne en double : messages et rÃ©ponses en double.
2. CrÃ©e un dataset, par exemple `TON_POOL/apps/bot_de_con`, puis copies-y tout le dossier **sauf `node_modules`**. Garde bien `.env` et `bot.db`.
3. Dans TrueNAS : **Apps â†’ Discover Apps â†’ â‹® â†’ Install via YAML**. Colle `docker-compose.yml` en remplaÃ§ant `TON_POOL`.
4. Au premier dÃ©marrage, l'appli installe les dÃ©pendances (environ 1 minute). VÃ©rifie les **Logs**.

Pour une mise Ã  jour : remplace les fichiers dans le dataset, puis **Restart** l'appli.
