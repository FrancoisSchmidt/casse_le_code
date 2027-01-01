// IA pour le duel. Elle ne reçoit que la « vue » d'un joueur : elle ne triche pas.
import { QUESTION_BY_ID, fullDeck, sortTiles, sameHand } from './engine.js';

const key = hand => hand.map(t => t.n + t.c).join(' ');

// Toutes les mains adverses possibles compte tenu de ses propres tuiles.
function allHands(myHand, size) {
  const pool = fullDeck();
  for (const t of myHand) pool.splice(pool.findIndex(p => p.n === t.n && p.c === t.c), 1);
  const sorted = sortTiles(pool);
  const seen = new Map();
  const pick = (start, acc) => {
    if (acc.length === size) {
      seen.set(key(acc), [...acc]);
      return;
    }
    for (let i = start; i < sorted.length; i++) {
      acc.push(sorted[i]);
      pick(i + 1, acc);
      acc.pop();
    }
  };
  pick(0, []);
  return [...seen.values()];
}

export function candidates(view, wrongGuesses = []) {
  const other = 1 - view.me;
  let list = allHands(view.hand, view.handCount);
  for (const entry of view.log) {
    if (entry.type !== 'ask') continue;
    const given = entry.answers.find(a => a.player === other);
    if (!given) continue;
    const q = QUESTION_BY_ID[entry.card];
    const expected = JSON.stringify(given.value);
    list = list.filter(h => JSON.stringify(q.answer(h, entry.choice)) === expected);
  }
  return list.filter(h => !wrongGuesses.some(w => sameHand(w, h)));
}

// Information moyenne (en bits) apportée par une question.
function entropy(list, q, choice) {
  const buckets = new Map();
  for (const h of list) {
    const k = JSON.stringify(q.answer(h, choice));
    buckets.set(k, (buckets.get(k) || 0) + 1);
  }
  let e = 0;
  for (const c of buckets.values()) e -= (c / list.length) * Math.log2(c / list.length);
  return e;
}

export function chooseAction(view, level, wrongGuesses = [], rng = Math.random) {
  const list = candidates(view, wrongGuesses);
  const guess = () => ({ type: 'guess', tiles: list[Math.floor(rng() * list.length)] });
  const threshold = { facile: 1, moyen: 2, difficile: 2 }[level];
  if (view.lastChance || list.length <= 1) return guess();
  // Tenter sa chance quand il reste très peu de possibilités.
  if (list.length <= threshold && (level !== 'difficile' || view.log.length > 4)) return guess();

  const options = view.market.flatMap(id => {
    const q = QUESTION_BY_ID[id];
    return (q.choices || [null]).map(choice => ({ card: id, choice, score: entropy(list, q, choice) }));
  }).sort((a, b) => b.score - a.score);

  let pick = options[0];
  if (level === 'facile') pick = options[Math.floor(rng() * options.length)];
  else if (level === 'moyen') pick = options[Math.floor(rng() * Math.min(4, options.length))];
  return { type: 'ask', card: pick.card, choice: pick.choice };
}
