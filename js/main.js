import {
  createGame, applyAction, viewFor, formatAnswer, fullDeck, sortTiles, handSize,
  QUESTION_BY_ID, LETTERS, COLOR_NAMES,
} from './engine.js';
import { chooseAction } from './ai.js';
import { newCode, hostRoom, joinRoom } from './net.js';

const app = document.getElementById('app');
const modal = document.getElementById('modal');
const HOST_KEY = 'chiffra-host';
const LEVELS = { facile: 'Facile', moyen: 'Moyen', difficile: 'Difficile' };

const store = {
  get(k, area = localStorage) {
    try { return JSON.parse(area.getItem(k)); } catch { return null; }
  },
  set(k, v, area = localStorage) {
    try { area.setItem(k, JSON.stringify(v)); } catch { /* stockage indisponible */ }
  },
  del(k, area = localStorage) {
    try { area.removeItem(k); } catch { /* idem */ }
  },
};

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const cleanName = s => String(s ?? '').trim().slice(0, 16) || 'Joueur';

// Un identifiant par onglet : il permet de retrouver sa place après une coupure.
function myToken() {
  let t = store.get('chiffra-token', sessionStorage);
  if (!t) {
    t = Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('');
    store.set('chiffra-token', t, sessionStorage);
  }
  return t;
}

let session = null; // partie en cours : { mode: 'solo' | 'host' | 'guest', view, ... }
let toastTimer;

function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3500);
}

function leave() {
  clearTimeout(session?.aiTimer);
  session?.net?.destroy();
  if (session?.mode === 'host') store.del(HOST_KEY, sessionStorage);
  session = null;
  modal.close();
  history.replaceState(null, '', location.pathname);
  home();
}

/* ---------- Accueil ---------- */

function home(prefill = '') {
  const name = store.get('chiffra-name') ?? '';
  app.innerHTML = `
    <h1>Casse le code</h1>
    <p class="sub">Perce le code avant les autres.<br>
      <small>Inspiré des règles de « Break the Code », de Ryohei Kurahashi. Projet personnel non officiel.</small></p>
    <div class="narrow">
      <div class="panel">
        <label for="name">Ton pseudo</label>
        <input id="name" maxlength="16" value="${esc(name)}" placeholder="Joueur">
      </div>
      <div class="panel">
        <h2>Duel contre l’IA</h2>
        <div class="row">
          <select id="level" class="grow" aria-label="Niveau de l’IA">
            ${Object.entries(LEVELS).map(([k, v]) => `<option value="${k}" ${k === 'moyen' ? 'selected' : ''}>${v}</option>`).join('')}
          </select>
          <button class="primary" data-do="solo">Jouer</button>
        </div>
      </div>
      <div class="panel">
        <h2>Multijoueur (2 à 4)</h2>
        <button class="primary" data-do="host">Créer une partie</button>
        <label for="code">Ou rejoindre avec un code</label>
        <div class="row">
          <input id="code" class="grow" maxlength="5" autocapitalize="characters" autocomplete="off" value="${esc(prefill)}" placeholder="ABCDE">
          <button data-do="join">Rejoindre</button>
        </div>
      </div>
      <button class="ghost" data-do="rules" style="width:100%">Règles du jeu</button>
    </div>`;
}

function playerName() {
  const v = document.getElementById('name')?.value.trim() ?? '';
  store.set('chiffra-name', v);
  return cleanName(v);
}

/* ---------- Solo ---------- */

function startSolo(name, level) {
  session = { mode: 'solo', level, names: [name, `IA (${LEVELS[level]})`], wrong: [] };
  newRound();
}

function newRound() {
  clearTimeout(session.aiTimer);
  session.state = createGame(session.names);
  session.wrong = [];
  session.round = Date.now();
  refreshLocal();
}

function refreshLocal() {
  const s = session.state;
  session.view = viewFor(s, 0);
  session.view.round = session.round;
  if (session.mode === 'host') broadcast();
  render();
  if (session.mode === 'solo' && !s.over && s.turn === 1) {
    const me = session;
    me.aiTimer = setTimeout(() => {
      if (session !== me) return;
      const action = chooseAction(viewFor(me.state, 1), me.level, me.wrong);
      if (action.type === 'guess') me.wrong.push(action.tiles);
      me.state = applyAction(me.state, 1, action);
      refreshLocal();
    }, 1400);
  }
}

/* ---------- Hôte ---------- */

function startHost(name, saved) {
  session = saved
    ? { ...saved, mode: 'host', conns: new Map() }
    : { mode: 'host', code: newCode(), seats: [{ token: myToken(), name }], state: null, round: 0, conns: new Map() };
  const me = session;
  me.ready = false;
  const open = () => {
    me.net = hostRoom(me.code, {
      onReady: () => {
        if (session !== me) return;
        me.ready = true;
        saveHost();
        me.state ? refreshLocal() : render();
      },
      onMessage: (conn, msg) => session === me && hostReceive(conn, msg),
      onClose: conn => {
        if (session !== me) return;
        const token = [...me.conns].find(([, c]) => c === conn)?.[0];
        if (!token) return;
        me.conns.delete(token);
        // Dans le salon, un départ libère la place.
        if (!me.state) me.seats = me.seats.filter(s => s.token !== token);
        me.state ? render() : lobbyChanged();
      },
      onError: err => {
        if (session !== me) return;
        if (err.type === 'unavailable-id') {
          // Après un rechargement, l'ancien identifiant met un moment à se libérer.
          me.net.destroy();
          setTimeout(() => session === me && open(), 3000);
        } else if (!['peer-unavailable', 'network', 'disconnected'].includes(err.type)) {
          toast(`Erreur réseau : ${err.type || err.message}`);
        }
      },
    });
  };
  try {
    open();
  } catch (e) {
    session = null;
    home();
    return toast(e.message);
  }
  render();
}

function saveHost() {
  const { code, seats, state, round } = session;
  store.set(HOST_KEY, { code, seats, state, round }, sessionStorage);
}

function hostReceive(conn, msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'hello') {
    const token = String(msg.token);
    let seat = session.seats.findIndex(s => s.token === token);
    if (seat < 0) {
      if (session.state) return conn.send({ type: 'refused', reason: 'La partie a déjà commencé.' });
      if (session.seats.length >= 4) return conn.send({ type: 'refused', reason: 'La partie est complète.' });
      seat = session.seats.push({ token, name: cleanName(msg.name) }) - 1;
    }
    const old = session.conns.get(token);
    session.conns.set(token, conn);
    if (old && old !== conn) old.close();
    session.state ? refreshLocal() : lobbyChanged();
    return;
  }
  if (msg.type === 'action' && session.state) {
    // Le siège vient de la connexion, jamais du message.
    const seat = session.seats.findIndex(s => session.conns.get(s.token) === conn);
    if (seat < 0) return;
    try {
      session.state = applyAction(session.state, seat, msg.action);
      refreshLocal();
    } catch (e) {
      conn.send({ type: 'error', reason: e.message });
    }
  }
}

function lobbyChanged() {
  saveHost();
  broadcast();
  render();
}

function broadcast() {
  if (session.state) saveHost();
  session.seats.forEach((seat, i) => {
    const conn = session.conns.get(seat.token);
    if (!conn?.open) return;
    if (session.state) {
      conn.send({ type: 'state', code: session.code, view: { ...viewFor(session.state, i), round: session.round } });
    } else {
      conn.send({ type: 'lobby', code: session.code, names: session.seats.map(s => s.name) });
    }
  });
}

function hostStartGame() {
  // On ne garde que les joueurs réellement connectés.
  session.seats = session.seats.filter((s, i) => i === 0 || session.conns.get(s.token)?.open);
  if (session.seats.length < 2) return toast('Il faut au moins 2 joueurs.');
  session.state = createGame(session.seats.map(s => s.name));
  session.round = Date.now();
  modal.close();
  refreshLocal();
}

/* ---------- Invité ---------- */

function startGuest(name, code) {
  const me = session = { mode: 'guest', code, online: false, view: null, names: null };
  store.set('chiffra-guest', { code, name }, sessionStorage);
  history.replaceState(null, '', `?code=${code}`);
  try {
    me.net = joinRoom(code, {
      hello: { type: 'hello', token: myToken(), name },
      onState: online => {
        if (session !== me) return;
        me.online = online;
        render();
      },
      onError: err => {
        if (session === me && err.type === 'peer-unavailable' && !me.view && !me.names) {
          toast(`Aucune partie trouvée avec le code ${code}. Nouvel essai…`);
        }
      },
      onMessage: msg => {
        if (session !== me) return;
        if (msg.type === 'lobby') {
          me.names = msg.names;
          me.view = null;
          render();
        } else if (msg.type === 'state') {
          me.view = msg.view;
          me.pending = false;
          render();
        } else if (msg.type === 'error') {
          me.pending = false;
          toast(msg.reason);
          render();
        } else if (msg.type === 'refused') {
          leave();
          toast(msg.reason);
        }
      },
    });
  } catch (e) {
    session = null;
    home(code);
    return toast(e.message);
  }
  render();
}

/* ---------- Actions ---------- */

function act(action) {
  if (!session?.view) return;
  if (session.mode === 'guest') {
    if (session.pending) return;
    if (!session.net.send({ type: 'action', action })) return toast('Connexion perdue, reconnexion…');
    session.pending = true;
    render();
    return;
  }
  try {
    session.state = applyAction(session.state, 0, action);
    refreshLocal();
  } catch (e) {
    toast(e.message);
  }
}

/* ---------- Affichage ---------- */

function tileHtml(t, label) {
  const inner = t
    ? `<div class="tile ${t.c}" title="${t.n} ${COLOR_NAMES[t.c]}">${t.n}</div>`
    : '<div class="tile hidden">?</div>';
  return `<div class="slot">${inner}${label ? `<small>${label}</small>` : ''}</div>`;
}
const row = (tiles, count) =>
  `<div class="tiles">${Array.from({ length: count }, (_, i) => tileHtml(tiles?.[i], LETTERS[i])).join('')}</div>`;

function lobby() {
  const host = session.mode === 'host';
  const names = host ? session.seats.map(s => s.name) : session.names;
  const url = `${location.origin}${location.pathname}?code=${session.code}`;
  let qr = '';
  if (host && session.ready && window.qrcode) {
    const q = window.qrcode(0, 'M');
    q.addData(url);
    q.make();
    qr = `<div class="qr">${q.createSvgTag({ cellSize: 4, margin: 0, scalable: true })}</div>`;
  }
  app.innerHTML = `
    <div class="narrow">
      <div class="panel" style="text-align:center">
        <h2>Code de la partie</h2>
        <div class="code">${esc(session.code)}</div>
        ${host ? (session.ready ? `${qr}<button class="ghost" data-do="copy" data-url="${esc(url)}">Copier le lien</button>` : '<p>Ouverture de la partie…</p>') : ''}
      </div>
      <div class="panel">
        <h2>Joueurs</h2>
        ${names ? names.map((n, i) => `<p>${i === 0 ? '👑 ' : '👤 '}${esc(n)}</p>`).join('') : '<p>Connexion à l’hôte…</p>'}
        ${host
          ? `<button class="primary" data-do="start" ${names.length < 2 ? 'disabled' : ''}>Lancer la partie (${names.length}/4)</button>`
          : `<p class="sub">${session.online ? 'En attente de l’hôte…' : 'Connexion…'}</p>`}
      </div>
      <button class="ghost" data-do="leave">Quitter</button>
    </div>`;
}

function statusLine(v) {
  const name = i => esc(v.players[i].name);
  if (v.over) {
    const won = v.winners.includes(v.me);
    const head = !v.winners.length ? 'Pas de vainqueur'
      : won ? (v.winners.length > 1 ? 'Victoire partagée !' : 'Victoire !')
      : `${v.winners.map(name).join(' et ')} ${v.winners.length > 1 ? 'gagnent' : 'gagne'}`;
    return { text: `${head} — ${esc(v.reason)}`, mine: won };
  }
  if (v.turn === v.me) {
    return { text: v.lastChance ? 'Dernière chance : ton code a été percé, propose le sien !' : 'À toi de jouer', mine: true };
  }
  const out = v.players[v.me].out ? (v.players[v.me].won ? 'Tu as trouvé ! ' : 'Tu es éliminé. ') : '';
  return { text: `${out}Tour de ${name(v.turn)}…`, mine: false };
}

function logHtml(v) {
  const name = i => (i === v.me ? 'Toi' : esc(v.players[i].name));
  if (!v.log.length) return '<p class="sub">Aucune question pour l’instant.</p>';
  return `<ul class="log">${[...v.log].reverse().map(e => {
    if (e.type === 'guess') {
      const result = v.players.length > 2 && e.player !== v.me
        ? (e.correct ? 'a trouvé le code ✅' : 's’est trompé ❌')
        : (e.correct ? ': code exact ✅' : ': code faux ❌');
      return `<li><b>${name(e.player)}</b> — proposition ${result}</li>`;
    }
    const q = QUESTION_BY_ID[e.card];
    return `<li><div class="q">${name(e.player)} : ${esc(q.text)}</div>${e.answers.map(a =>
      `<div>${name(a.player)} → <b>${esc(formatAnswer(e.card, a.value, e.choice))}</b></div>`).join('')}</li>`;
  }).join('')}</ul>`;
}

/* ---------- Carnet de notes ---------- */

const noteKey = () => `chiffra-carnet-${session.mode}`;
function notes() {
  const v = session.view;
  let n = store.get(noteKey(), sessionStorage);
  if (!n || n.round !== v.round) n = { round: v.round, marks: {}, cells: {}, colors: {}, memos: {} };
  return n;
}
const saveNotes = n => store.set(noteKey(), n, sessionStorage);

// Cycle d'une marque : rien → première → seconde → rien.
function cycle(marks, key, first, second) {
  const next = { [first]: second, [second]: null }[marks[key]];
  if (next === null) delete marks[key];
  else marks[key] = next ?? first;
  return marks[key];
}

// Couleur de fond d'une case quand une seule couleur y reste possible.
function cellTint(n, key) {
  const state = c => n.colors[key + c];
  const yes = ['n', 'v', 'b'].filter(c => state(c) === 'maybe');
  if (yes.length) return yes.length === 1 ? yes[0] : '';
  const left = ['n', 'v', 'b'].filter(c => state(c) !== 'no');
  return left.length === 1 ? left[0] : '';
}

const colorTitle = (c, state) =>
  `${COLOR_NAMES[c]} : ${{ maybe: 'possible', no: 'exclu' }[state] ?? 'non noté'}`;

function notesHtml(v) {
  const n = notes();
  const multi = v.players.length > 2;
  const cols = LETTERS.slice(0, v.handCount);
  // Mes propres tuiles sont barrées d'office.
  let myFives = v.hand.filter(t => t.n === 5).length;
  const digits = color => `<div class="digits">${Array.from({ length: 10 }, (_, d) => {
    const c = d === 5 ? 'v' : color;
    const mine = d === 5 ? myFives-- > 0 : v.hand.some(t => t.n === d && t.c === c);
    const k = `${d}${color}`;
    return `<button class="${c} ${mine ? 'out' : n.marks[k] ?? ''}" data-do="mark" data-key="${k}"
      aria-label="${d} ${COLOR_NAMES[c]}" ${mine ? 'disabled title="Dans ta main"' : ''}>${d}</button>`;
  }).join('')}</div>`;

  const cell = (id, label, l) => {
    const k = id + l;
    return `<div class="cell ${cellTint(n, k)}" data-key="${k}">
      <input id="cell-${k}" data-cell="${k}" maxlength="6" autocomplete="off" aria-label="${esc(label)}, position ${l}" value="${esc(n.cells[k] ?? '')}">
      <div class="dots">${['n', 'v', 'b'].map(c => {
        const st = n.colors[k + c];
        return `<button class="dot ${c} ${st ?? ''}" data-do="color" data-key="${k}" data-c="${c}" title="${colorTitle(c, st)}" aria-label="${colorTitle(c, st)}"></button>`;
      }).join('')}</div></div>`;
  };
  const line = (id, label, badge, extra = '') => `
    <div class="line ${extra}">
      <div class="who">${esc(label)}${badge ? ` <span>${badge}</span>` : ''}</div>
      ${cols.map(l => cell(id, label, l)).join('')}
      <textarea id="memo-${id}" data-memo="${id}" rows="2" placeholder="Indices…" aria-label="Indices : ${esc(label)}">${esc(n.memos[id] ?? '')}</textarea>
    </div>`;
  const badge = (p, i) => [
    p.won ? '✅' : p.out ? '❌' : '',
    !v.over && v.turn === i ? '⏳' : '',
    session.mode === 'host' && !session.conns.get(session.seats[i].token)?.open ? '(déconnecté)' : '',
  ].filter(Boolean).join(' ');

  return `${digits('n')}${digits('b')}
    <div class="sheet" style="--cols:${cols.length}">
      <div class="line head"><div class="who"></div>${cols.map(l => `<b>${l}</b>`).join('')}<b class="memo-head">Indices</b></div>
      ${v.players.map((p, i) => (i === v.me ? '' : line(i, p.name, badge(p, i), multi ? '' : 'target'))).join('')}
      ${multi ? line('c', 'Code central', '', 'target') : ''}
    </div>
    <p class="hint">Sous chaque case, touche une couleur : une fois = possible, deux fois = exclue, trois fois = effacée. Pareil pour les chiffres du haut : barré, puis repéré.</p>`;
}

function game() {
  const v = session.view;
  const multi = v.players.length > 2;
  const status = statusLine(v);
  const myTurn = !v.over && v.turn === v.me && !session.pending;
  // Conserver la saisie en cours et les défilements malgré le réaffichage.
  const focused = document.activeElement;
  const focusSel = focused?.dataset?.cell || focused?.dataset?.memo ? `#${focused.id}` : null;
  const caret = focusSel ? focused.selectionStart : null;
  const scroll = window.scrollY;

  const reveal = !v.over ? '' : `<div class="reveal">${
    v.players.map((p, i) => (i === v.me ? '' : `<div class="panel small"><h2>${esc(p.name)}</h2>${row(v.hands[i], v.handCount)}</div>`)).join('')
  }${multi ? `<div class="panel small"><h2>Code central</h2>${row(v.center, v.centerCount)}</div>` : ''}</div>`;

  const cards = v.market.map(id => {
    const q = QUESTION_BY_ID[id];
    const enabled = myTurn && !v.lastChance;
    if (q.choices) {
      return `<div class="card"><span>${esc(q.text)}</span><div class="row" style="justify-content:center">
        ${q.choices.map(c => `<button class="primary" data-do="ask" data-card="${id}" data-choice="${c}" ${enabled ? '' : 'disabled'}>Les ${c}</button>`).join('')}
      </div></div>`;
    }
    return `<button class="card" data-do="ask" data-card="${id}" ${enabled ? '' : 'disabled'}>${esc(q.text)}</button>`;
  }).join('');

  const canRestart = session.mode !== 'guest';
  app.innerHTML = `
    <div class="row spread" style="margin-bottom:8px">
      <button class="ghost" data-do="leave">Quitter</button>
      <strong>Casse le code${session.code ? ` · ${esc(session.code)}` : ''}</strong>
      <button class="ghost" data-do="rules">Règles</button>
    </div>
    ${session.mode === 'guest' && !session.online ? '<div class="status">Connexion perdue, reconnexion…</div>' : ''}
    <div class="status ${status.mine ? 'mine' : ''}">${status.text}</div>
    ${v.over ? `<div class="row" style="justify-content:center;margin-bottom:12px">
      ${canRestart ? '<button class="primary" data-do="again">Rejouer</button>' : '<span>L’hôte peut relancer une manche.</span>'}</div>` : ''}
    ${reveal}
    <div class="panel">
      <h2>Cartes Question · pioche : ${v.deckCount}</h2>
      <div class="market">${cards}</div>
    </div>
    <div class="board">
      <div class="panel area-hand">
        <h2>Ton paravent</h2>
        <div class="screen">${row(v.hand, v.handCount)}</div>
        <p style="text-align:center;margin-bottom:0"><button class="primary" data-do="guess" ${myTurn ? '' : 'disabled'}>🔓 Proposer un code</button></p>
      </div>
      <div class="panel area-notes"><h2>Carnet de notes</h2>${notesHtml(v)}</div>
      <div class="panel area-log"><h2>Réponses</h2>${logHtml(v)}</div>
    </div>`;

  if (focusSel) {
    const el = app.querySelector(focusSel);
    el?.focus();
    el?.setSelectionRange(caret, caret);
  }
  window.scrollTo(0, scroll);
  // La fenêtre de proposition n'a plus lieu d'être si ce n'est plus à moi.
  if (!myTurn && modal.open && modal.dataset.kind === 'guess') modal.close();
}

function render() {
  if (!session) return;
  if (session.view) game();
  else lobby();
}

/* ---------- Fenêtres ---------- */

let draft = [];

function guessDialog() {
  const v = session.view;
  const multi = v.players.length > 2;
  const size = multi ? v.centerCount : v.handCount;
  const available = sortTiles(fullDeck());
  for (const t of v.hand) available.splice(available.findIndex(a => a.n === t.n && a.c === t.c), 1);
  const remaining = [...available];
  for (const t of draft) remaining.splice(remaining.findIndex(a => a.n === t.n && a.c === t.c), 1);
  const sorted = sortTiles(draft);
  modal.dataset.kind = 'guess';
  modal.innerHTML = `
    <h2>${multi ? 'Ta proposition pour le code central' : `Le code de ${esc(v.players[1 - v.me].name)}`}</h2>
    <p>${multi ? 'Attention : une seule tentative. Une erreur t’élimine.' : 'Il faut les bons numéros et les bonnes couleurs.'} Les tuiles se rangent toutes seules.</p>
    <div class="tiles">${Array.from({ length: size }, (_, i) => `<div class="slot">${
      sorted[i]
        ? `<button class="tile ${sorted[i].c}" data-do="unpick" data-n="${sorted[i].n}" data-c="${sorted[i].c}">${sorted[i].n}</button>`
        : '<div class="tile empty"></div>'
    }<small>${LETTERS[i]}</small></div>`).join('')}</div>
    <div class="palette small">${remaining.map(t =>
      `<button class="tile ${t.c}" data-do="pick" data-n="${t.n}" data-c="${t.c}" aria-label="${t.n} ${COLOR_NAMES[t.c]}" ${draft.length >= size ? 'disabled' : ''}>${t.n}</button>`).join('')}</div>
    <div class="row spread">
      <button class="ghost" data-do="close">Annuler</button>
      <button class="primary" data-do="submit" ${draft.length === size ? '' : 'disabled'}>Valider</button>
    </div>`;
  if (!modal.open) modal.showModal();
}

function rulesDialog() {
  modal.dataset.kind = 'rules';
  modal.innerHTML = `
    <h2>Règles</h2>
    <p><b>Tuiles :</b> 20 tuiles. Les chiffres 0 à 9 existent en noir et en blanc, sauf les deux 5 qui sont verts. Chacun range les siennes par ordre croissant ; à chiffre égal, le noir est à gauche.</p>
    <p><b>À ton tour :</b> pose une des 6 questions visibles <i>ou</i> propose un code (numéros et couleurs). Une carte utilisée est remplacée.</p>
    <p><b>2 joueurs :</b> 5 tuiles chacun. Trouve celles de l’adversaire, qui seul répond à tes questions. Une erreur ne t’élimine pas. Si le premier joueur trouve, l’autre a une dernière chance d’égaliser.</p>
    <p><b>3 joueurs :</b> 5 tuiles chacun et 5 au centre. Les deux autres répondent. <b>4 joueurs :</b> 4 tuiles chacun et 4 au centre ; tout le monde répond, même celui qui demande.</p>
    <p><b>À 3 ou 4 :</b> trouve le code central. Une seule tentative : si elle est fausse, tu ne joues plus mais tu continues à répondre. Quand quelqu’un trouve, on finit le tour de table ; tous ceux qui ont trouvé gagnent.</p>
    <p><b>Fin :</b> s’il n’y a plus de cartes Question, personne ne gagne.</p>
    <p style="text-align:right"><button class="primary" data-do="close">Fermer</button></p>`;
  modal.showModal();
}

/* ---------- Événements ---------- */

const actions = {
  solo: () => startSolo(playerName(), document.getElementById('level').value),
  host: () => startHost(playerName()),
  join: () => {
    const code = document.getElementById('code').value.trim().toUpperCase();
    if (!/^[A-Z0-9]{5}$/.test(code)) return toast('Le code contient 5 caractères.');
    startGuest(playerName(), code);
  },
  start: hostStartGame,
  again: () => (session.mode === 'host' ? hostStartGame() : newRound()),
  leave: () => {
    if (session.view && !session.view.over && !confirm('Quitter la partie en cours ?')) return;
    store.del('chiffra-guest', sessionStorage);
    leave();
  },
  copy: el => navigator.clipboard.writeText(el.dataset.url).then(() => toast('Lien copié'), () => toast(el.dataset.url)),
  rules: rulesDialog,
  close: () => modal.close(),
  ask: el => act({ type: 'ask', card: el.dataset.card, choice: el.dataset.choice ? Number(el.dataset.choice) : null }),
  guess: () => { draft = []; guessDialog(); },
  pick: el => {
    draft.push({ n: Number(el.dataset.n), c: el.dataset.c });
    guessDialog();
  },
  unpick: el => {
    draft.splice(draft.findIndex(t => t.n === Number(el.dataset.n) && t.c === el.dataset.c), 1);
    guessDialog();
  },
  submit: () => {
    modal.close();
    act({ type: 'guess', tiles: draft });
  },
  mark: el => {
    const n = notes();
    const state = cycle(n.marks, el.dataset.key, 'out', 'sure');
    el.classList.remove('out', 'sure');
    if (state) el.classList.add(state);
    saveNotes(n);
  },
  color: el => {
    const n = notes();
    const { key, c } = el.dataset;
    const state = cycle(n.colors, key + c, 'maybe', 'no');
    el.classList.remove('maybe', 'no');
    if (state) el.classList.add(state);
    el.title = colorTitle(c, state);
    el.setAttribute('aria-label', el.title);
    el.closest('.cell').className = `cell ${cellTint(n, key)}`;
    saveNotes(n);
  },
};

document.addEventListener('click', e => {
  const el = e.target.closest('[data-do]');
  if (el && !el.disabled) actions[el.dataset.do](el);
});

document.addEventListener('input', e => {
  const { cell, memo } = e.target.dataset;
  if (!session?.view || (!cell && !memo)) return;
  const n = notes();
  if (cell) n.cells[cell] = e.target.value;
  else n.memos[memo] = e.target.value;
  saveNotes(n);
});

/* ---------- Démarrage ---------- */

const linkCode = (new URLSearchParams(location.search).get('code') ?? '').toUpperCase().slice(0, 5);
const savedHost = store.get(HOST_KEY, sessionStorage);
const savedGuest = store.get('chiffra-guest', sessionStorage);

if (savedHost && !linkCode) startHost(null, savedHost);
else if (savedGuest && savedGuest.code === linkCode) startGuest(savedGuest.name, linkCode);
else home(linkCode);
