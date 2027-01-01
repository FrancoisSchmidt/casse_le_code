// Moteur de règles, sans dépendance au DOM ni au réseau.
// Couleurs : 'n' noir, 'b' blanc, 'v' vert (les deux 5).

export const COLOR_NAMES = { n: 'noir', b: 'blanc', v: 'vert' };
export const LETTERS = ['A', 'B', 'C', 'D', 'E'];

export function fullDeck() {
  const tiles = [];
  for (let n = 0; n <= 9; n++) {
    if (n === 5) tiles.push({ n, c: 'v' }, { n, c: 'v' });
    else tiles.push({ n, c: 'n' }, { n, c: 'b' });
  }
  return tiles;
}

// Ordre croissant ; à numéro égal, le noir se place à gauche du blanc.
const rank = t => t.n * 2 + (t.c === 'b' ? 1 : 0);
export const sortTiles = tiles => [...tiles].sort((a, b) => rank(a) - rank(b));
export const sameHand = (a, b) =>
  a.length === b.length && a.every((t, i) => t.n === b[i].n && t.c === b[i].c);

const sum = tiles => tiles.reduce((s, t) => s + t.n, 0);
const positions = (hand, test) => hand.map((t, i) => (test(t) ? i : -1)).filter(i => i >= 0);

// Groupes de tuiles voisines liées deux à deux.
function groups(hand, linked) {
  const out = [];
  let cur = [0];
  for (let i = 1; i <= hand.length; i++) {
    if (i < hand.length && linked(hand[i - 1], hand[i])) cur.push(i);
    else {
      if (cur.length > 1) out.push(cur);
      cur = [i];
    }
  }
  return out;
}

const count = (id, text, fn) => ({ id, text, type: 'nombre', answer: fn });
const where = (id, numbers) => ({
  id,
  type: 'positions',
  choices: numbers.length > 1 ? numbers : null,
  number: numbers[0],
  text: `Où se trouvent tes ${numbers.join(' ou tes ')} ?`,
  answer: (hand, choice) => positions(hand, t => t.n === (numbers.length > 1 ? choice : numbers[0])),
});

export const QUESTIONS = [
  count('impairs', 'Combien de tes tuiles sont impaires ?', h => h.filter(t => t.n % 2 === 1).length),
  count('pairs', 'Combien de tes tuiles sont paires (0 compris) ?', h => h.filter(t => t.n % 2 === 0).length),
  count('noires', 'Combien de tuiles noires as-tu ?', h => h.filter(t => t.c === 'n').length),
  count('blanches', 'Combien de tuiles blanches as-tu ?', h => h.filter(t => t.c === 'b').length),
  count('total', 'Quelle est la somme de toutes tes tuiles ?', h => sum(h)),
  count('somme-noires', 'Quelle est la somme de tes tuiles noires ?', h => sum(h.filter(t => t.c === 'n'))),
  count('somme-blanches', 'Quelle est la somme de tes tuiles blanches ?', h => sum(h.filter(t => t.c === 'b'))),
  count('gauche', 'Quelle est la somme de tes 3 tuiles les plus à gauche ?', h => sum(h.slice(0, 3))),
  { ...count('milieu', 'Quelle est la somme de tes 3 tuiles du milieu (B, C, D) ?', h => sum(h.slice(1, 4))), fiveOnly: true },
  count('droite', 'Quelle est la somme de tes 3 tuiles les plus à droite ?', h => sum(h.slice(-3))),
  count('ecart', 'Quel est l’écart entre ta plus grande et ta plus petite tuile ?', h => h[h.length - 1].n - h[0].n),
  count('doubles', 'Combien de paires de tuiles de même numéro as-tu ?', h => h.filter((t, i) => i > 0 && h[i - 1].n === t.n).length),
  { id: 'centrale', type: 'centrale', fiveOnly: true, text: 'Ta tuile centrale (C) est-elle de 5 ou plus ?', answer: h => h[2].n >= 5 },
  { id: 'couleurs', type: 'groupes', label: 'même couleur', text: 'Où as-tu des tuiles voisines de même couleur ?', answer: h => groups(h, (a, b) => a.c === b.c) },
  { id: 'suites', type: 'groupes', label: 'numéros qui se suivent', text: 'Où as-tu des tuiles voisines dont les numéros se suivent ?', answer: h => groups(h, (a, b) => b.n - a.n === 1) },
  where('ou-0', [0]),
  where('ou-5', [5]),
  where('ou-12', [1, 2]),
  where('ou-34', [3, 4]),
  where('ou-67', [6, 7]),
  where('ou-89', [8, 9]),
];

export const QUESTION_BY_ID = Object.fromEntries(QUESTIONS.map(q => [q.id, q]));

const joinLetters = idx => {
  const l = idx.map(i => LETTERS[i]);
  return l.length === 1 ? l[0] : `${l.slice(0, -1).join(', ')} et ${l[l.length - 1]}`;
};

export function formatAnswer(id, value, choice) {
  const q = QUESTION_BY_ID[id];
  if (q.type === 'nombre') return String(value);
  if (q.type === 'centrale') return value ? '5 ou plus' : '4 ou moins';
  if (q.type === 'positions') {
    const n = q.choices ? choice : q.number;
    return value.length ? `${n} en ${joinLetters(value)}` : `Aucun ${n}`;
  }
  return value.length ? value.map(joinLetters).join(' · ') : 'Aucune';
}

export function shuffle(list, rng = Math.random) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export const handSize = players => (players === 4 ? 4 : 5);

export function createGame(names, rng = Math.random) {
  const n = names.length;
  if (n < 2 || n > 4) throw new Error('Il faut 2 à 4 joueurs.');
  const size = handSize(n);
  const tiles = shuffle(fullDeck(), rng);
  const deck = shuffle(QUESTIONS.filter(q => !(n === 4 && q.fiveOnly)).map(q => q.id), rng);
  const starter = Math.floor(rng() * n);
  return {
    players: names.map(name => ({ name, out: false, won: false })),
    hands: names.map((_, i) => sortTiles(tiles.slice(i * size, (i + 1) * size))),
    center: n === 2 ? [] : sortTiles(tiles.slice(n * size, (n + 1) * size)),
    market: deck.slice(0, 6),
    deck: deck.slice(6),
    starter,
    turn: starter,
    lastChance: false,
    over: false,
    winners: [],
    reason: '',
    log: [],
  };
}

function finish(s, winners, reason) {
  s.over = true;
  s.winners = winners;
  s.reason = reason;
}

// 3-4 joueurs : on termine le tour de table dès que quelqu'un a trouvé.
function advanceMulti(s) {
  const n = s.players.length;
  const winners = () => s.players.map((p, i) => (p.won ? i : -1)).filter(i => i >= 0);
  let next = s.turn;
  for (let step = 0; step < n; step++) {
    next = (next + 1) % n;
    if (next === s.starter && winners().length) return finish(s, winners(), 'Le code central a été trouvé.');
    if (!s.players[next].out) {
      s.turn = next;
      return;
    }
  }
  const w = winners();
  finish(s, w, w.length ? 'Le code central a été trouvé.' : 'Tout le monde s’est trompé : le code reste secret.');
}

// Applique une action et renvoie le nouvel état (l'état d'origine n'est pas modifié).
export function applyAction(state, player, action) {
  if (state.over) throw new Error('La partie est terminée.');
  if (player !== state.turn) throw new Error('Ce n’est pas ton tour.');
  const s = structuredClone(state);
  const n = s.players.length;

  if (action.type === 'ask') {
    if (s.lastChance) throw new Error('Dernière chance : tu dois proposer un code.');
    const at = s.market.indexOf(action.card);
    if (at < 0) throw new Error('Cette carte n’est pas disponible.');
    const q = QUESTION_BY_ID[action.card];
    const choice = q.choices ? action.choice : null;
    if (q.choices && !q.choices.includes(choice)) throw new Error('Choisis un des deux numéros.');
    const answerers = s.hands.map((_, i) => i).filter(i => n === 4 || i !== player);
    s.log.push({
      type: 'ask',
      player,
      card: q.id,
      choice,
      answers: answerers.map(i => ({ player: i, value: q.answer(s.hands[i], choice) })),
    });
    if (s.deck.length) s.market[at] = s.deck.shift();
    else s.market.splice(at, 1);
    if (!s.market.length) finish(s, [], 'Toutes les cartes Question ont été utilisées.');
    else if (n === 2) s.turn = 1 - player;
    else advanceMulti(s);
    return s;
  }

  if (action.type === 'guess') {
    const target = n === 2 ? s.hands[1 - player] : s.center;
    const tiles = action.tiles;
    if (!Array.isArray(tiles) || tiles.length !== target.length ||
        !tiles.every(t => t && Number.isInteger(t.n) && ['n', 'b', 'v'].includes(t.c))) {
      throw new Error('Proposition incomplète.');
    }
    const sorted = sortTiles(tiles.map(({ n, c }) => ({ n, c })));
    const correct = sameHand(sorted, target);
    s.log.push({ type: 'guess', player, correct, tiles: sorted });

    if (n === 2) {
      const other = 1 - player;
      if (s.lastChance) {
        if (correct) finish(s, [], 'Les deux codes ont été percés : égalité.');
        else finish(s, [other], 'Le premier code percé l’emporte.');
      } else if (!correct) {
        s.turn = other;
      } else {
        s.players[player].won = true;
        if (player === s.starter) {
          s.lastChance = true;
          s.turn = other;
        } else {
          finish(s, [player], 'Code percé !');
        }
      }
      return s;
    }

    s.players[player].out = true;
    s.players[player].won = correct;
    advanceMulti(s);
    return s;
  }

  throw new Error('Action inconnue.');
}

// Dernier tour : plus que cette chance de trouver le code.
export const lastTurn = s => s.lastChance || s.players.some(p => p.won);

// Temps écoulé : le tour passe sans rien jouer. Réservé à l'hôte, ce n'est pas une action de joueur.
export function skipTurn(state) {
  if (state.over) return state;
  const s = structuredClone(state);
  const player = s.turn;
  s.log.push({ type: 'skip', player });
  if (s.players.length > 2) advanceMulti(s);
  else if (s.lastChance) finish(s, [1 - player], 'Le premier code percé l’emporte.');
  else s.turn = 1 - player;
  return s;
}

// Ce qu'un joueur a le droit de voir.
export function viewFor(state, me) {
  const { hands, center, deck, ...pub } = state;
  const view = structuredClone(pub);
  // Le contenu des propositions des autres reste secret jusqu'à la fin.
  if (!state.over) for (const e of view.log) if (e.type === 'guess' && e.player !== me) delete e.tiles;
  return {
    ...view,
    me,
    deckCount: deck.length,
    hand: hands[me],
    hands: state.over ? hands : null,
    center: state.over ? center : null,
    centerCount: center.length,
    handCount: hands[0].length,
  };
}
