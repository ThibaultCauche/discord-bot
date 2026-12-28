// replies.js — Réponses automatiques du serveur
// Pour ajouter une réponse : ajoute une règle dans RULES (la première qui correspond gagne).
// feur: true → compte dans le /feurboard.

function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}

const RULES = [
  {
    match: (t) => t.includes("un quoi"),
    reply: () => "un feur je pense",
    feur: true,
  },
  {
    match: (t) => t.includes("une quoi"),
    reply: () => "une feur je pense",
    feur: true,
  },
  {
    match: (t) => t.endsWith("quoi"),
    reply: () =>
      pick([
        "feur",
        "feuse",
        "coubeh",
        "https://tenor.com/view/feur-meme-gif-24407942",
        "FEUR CONNARD",
        "cOuHbEh ahah du con",
        "tu veux savoir ? demande à ma mère cte folle",
      ]),
    feur: true,
  },
  {
    match: (t) => t.includes("ça vient d'où") || t.includes("ca vient d'où") || t.includes("ca vient d'ou"),
    reply: () => "Du 92 pourquoi?",
  },
];

/** Normalise le message : minuscules, apostrophes de téléphone (’) → ', ponctuation finale retirée. */
function normalize(content) {
  return content
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .trim()
    .replace(/[?!.,;:\s]+$/g, "")
    .trim();
}

/** Renvoie { text, feur } ou null. */
function findReply(content) {
  const text = normalize(content);
  if (!text) return null;
  const rule = RULES.find((r) => r.match(text));
  return rule ? { text: rule.reply(text), feur: !!rule.feur } : null;
}

module.exports = { findReply, normalize };
