# 🎬 Discord Letterboxd Bot

Bot Discord qui publie automatiquement les films regardés sur Letterboxd,
avec enrichissement TMDb (durée, genres, acteurs, note moyenne).

## Fonctionnalités
- Suivi de comptes Letterboxd via RSS
- Commandes Discord :
  - `!follow <username>`
  - `!unfollow`
  - `!list`
- Embed enrichi (TMDb)
- Cache TMDb
- Salon dédié configurable

## Stack
Node.js, discord.js, RSS (Letterboxd), API TMDb, SQLite (`bot.db`)

## Installation
```bash
npm install
```

## Configuration (.env)
```
DISCORD_TOKEN=xxxx
FILM_CHANNEL_ID=xxxx
TMDB_API_KEY=xxxx
CHECK_INTERVAL_MIN=1
```

## Lancement
```bash
node index.js
```
