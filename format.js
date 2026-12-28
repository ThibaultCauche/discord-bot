// format.js — Petites fonctions d'affichage partagées

function stars(n) {
  if (n === null || n === undefined) return "";
  const full = Math.floor(n);
  return "★".repeat(full) + (n - full >= 0.5 ? "½" : "");
}

function ratingText(n) {
  if (n === null || n === undefined) return null;
  return `${stars(n)}  (${n % 1 === 0 ? n.toFixed(0) : n}/5)`;
}

/** Une note courte pour les listes : "★★★½" ou "sans note". */
function shortRating(n) {
  return n === null || n === undefined ? "*sans note*" : stars(n);
}

function avg(nums) {
  const v = nums.filter((n) => typeof n === "number");
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}

function fmtAvg(n) {
  return n === null ? "—" : `${n.toFixed(2).replace(/\.?0+$/, "")}/5`;
}

function truncate(s, n) {
  if (!s) return "";
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

function plural(n, word, pluralWord = word + "s") {
  return `${n} ${n > 1 ? pluralWord : word}`;
}

/** Top N des valeurs les plus fréquentes : [[valeur, compte], ...] */
function topCounts(values, n = 3) {
  const m = new Map();
  for (const v of values) if (v) m.set(v, (m.get(v) || 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);
}

module.exports = { stars, ratingText, shortRating, avg, fmtAvg, truncate, plural, topCounts };
