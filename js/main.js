import {
  createGame, applyAction, skipTurn, lastTurn, viewFor, formatAnswer, fullDeck, sortTiles, handSize,
  QUESTION_BY_ID, LETTERS, COLOR_NAMES,
} from './engine.js';
import { chooseAction } from './ai.js';
import { rulesHtml } from './rules.js';
import { newCode, hostRoom, joinRoom, isLocalOnly, PROTOCOL } from './net.js';

const app = document.getElementById('app');
const modal = document.getElementById('modal');
const HOST_KEY = 'chiffra-host';
const LOCAL_KEY = 'chiffra-duo';
const SOLO_KEY = 'chiffra-solo';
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
const cleanName = s => String(s ?? '').trim().slice(0, 16);
const myName = () => cleanName(store.get('chiffra-name'));

// Un identifiant par onglet : il permet de retrouver sa place après une coupure.
function myToken() {
  let t = store.get('chiffra-token', sessionStorage);
  if (!t) {
    t = Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('');
    store.set('chiffra-token', t, sessionStorage);
  }
  return t;
}

let session = null; // partie en cours : { mode: 'solo' | 'local' | 'host' | 'guest', view, ... }
const offline = () => session.mode === 'solo' || session.mode === 'local'; // un seul appareil
let toastTimer;

function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3500);
}

/* ---------- Écran allumé et alerte de tour ---------- */

// Un téléphone en veille coupe la connexion : on garde l'écran allumé tant qu'on joue.
let wakeLock = null;
let wakePending = false;
async function syncWakeLock() {
  const playing = () => session && !(offline() && session.view?.over) && !session.hostLeft && document.visibilityState === 'visible';
  if (!playing()) {
    wakeLock?.release().catch(() => {});
    wakeLock = null;
    return;
  }
  if (wakePending || !navigator.wakeLock || (wakeLock && !wakeLock.released)) return;
  wakePending = true;
  try { wakeLock = await navigator.wakeLock.request('screen'); } catch { /* refusé, par exemple batterie faible */ }
  wakePending = false;
  if (!playing()) syncWakeLock();
}
// Le navigateur lâche le verrou quand la page passe en arrière-plan.
document.addEventListener('visibilitychange', syncWakeLock);

const TITLE = document.title;
let audio = null;
const alertsOn = () => store.get('chiffra-alertes') !== false;

// Les navigateurs n'autorisent le son qu'après un appui dans la page.
function unlockAudio() {
  const Audio = window.AudioContext ?? window.webkitAudioContext;
  if (!Audio || !alertsOn()) return;
  audio ??= new Audio();
  if (audio.state !== 'running') audio.resume().catch(() => {});
}

function playNotes(notes, type, length) {
  if (audio?.state !== 'running') return;
  notes.forEach(([freq, delay]) => {
    const at = audio.currentTime + delay;
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.22, at + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
    osc.connect(gain).connect(audio.destination);
    osc.start(at);
    osc.stop(at + length + 0.02);
  });
}

function playAlert() {
  navigator.vibrate?.([120, 80, 120]);
  playNotes([[660, 0], [880, 0.16]], 'sine', 0.3);
}

// Le temps presse : trois coups brefs et graves, comme dans Echo Gemmes.
function playHurry() {
  navigator.vibrate?.([50, 60, 50, 60, 50]);
  playNotes([[392, 0], [392, 0.18], [392, 0.36]], 'square', 0.12);
}

// Alerte une seule fois, au moment où le tour devient le mien.
function announceTurn(v) {
  const mine = session.mode !== 'local' && !v.over && !session.hostLeft && v.turn === v.me;
  const key = mine ? v.round : null;
  document.title = mine ? `🔔 À toi ! — ${TITLE}` : TITLE;
  if (mine && session.announced !== key && session.mode !== 'solo' && alertsOn()) playAlert();
  session.announced = key;
  const last = v.log.at(-1);
  const skipped = last?.type === 'skip' && last.player === v.me ? `${v.round}:${v.log.length}` : null;
  if (skipped && session.mode !== 'local' && session.skipSeen !== skipped) toast('Temps écoulé : ton tour est passé.');
  session.skipSeen = skipped;
  // Une revanche proposée par un autre se signale une seule fois.
  const asker = v.over && !v.rematch?.[v.me] ? v.players.findIndex((_, i) => i !== v.me && v.rematch?.[i]) : -1;
  if (asker >= 0 && session.rematchSeen !== v.round) {
    session.rematchSeen = v.round;
    toast(`${v.players[asker].name} propose une revanche.`);
    if (alertsOn()) playAlert();
  }
}

/* ---------- Temps par tour ---------- */

const LIMITS = [0, 30, 60, 120]; // secondes ; 0 : sans limite
const LIMIT_MIN = 10;
const LIMIT_MAX = 3600;
const validLimit = s => s === 0 || (Number.isInteger(s) && s >= LIMIT_MIN && s <= LIMIT_MAX);
const limitName = s => (!s ? 'Sans' : s < 60 ? `${s} s`
  : `${Math.floor(s / 60)} min${s % 60 ? ` ${String(s % 60).padStart(2, '0')}` : ''}`);
const limitHtml = limit => `<div class="limit"><h2 id="limit-title">Temps par tour</h2>
  <div class="seg" role="group" aria-labelledby="limit-title">${LIMITS.map(s =>
    `<button data-do="limit" data-s="${s}" aria-pressed="${s === limit}">${limitName(s)}</button>`).join('')}
    <button data-do="otherlimit" aria-pressed="${!LIMITS.includes(limit)}">${LIMITS.includes(limit) ? 'Autre' : limitName(limit)}</button></div></div>`;

function limitDialog() {
  const now = session.limit || 90;
  modal.dataset.kind = 'name';
  modal.innerHTML = `
    <form id="limit-form">
      <h2>Temps par tour</h2>
      <p class="hint">De ${LIMIT_MIN} secondes à ${LIMIT_MAX / 60} minutes.</p>
      <div class="row">
        <div class="grow"><label for="limit-min">Minutes</label>
          <input id="limit-min" type="number" inputmode="numeric" min="0" max="${LIMIT_MAX / 60}" value="${Math.floor(now / 60)}"></div>
        <div class="grow"><label for="limit-sec">Secondes</label>
          <input id="limit-sec" type="number" inputmode="numeric" min="0" max="59" value="${now % 60}"></div>
      </div>
      <p class="form-error" role="alert"></p>
      <div class="row spread" style="margin-top:14px">
        <button type="button" class="ghost" data-do="close">Annuler</button>
        <button class="primary">Valider</button>
      </div>
    </form>`;
  if (!modal.open) modal.showModal();
}

function setLimit(seconds) {
  session.limit = seconds;
  store.set('chiffra-temps', seconds);
  if (session.mode === 'local') {
    if (session.state) saveLocal();
    return render();
  }
  if (!session.state) return lobbyChanged();
  saveHost();
  render();
}

// Secondes accordées pour le tour en cours : le double quand un adversaire a déjà trouvé.
const turnLimit = (limit, s) => limit * (lastTurn(s) ? 2 : 1);

// Identifie le tour chronométré par l'hôte, ou null.
// Le temps s'arrête aussi quand personne n'a joué pendant deux tours de table.
function clockKey() {
  const { state: s, limit, round } = session;
  const count = s?.players.length;
  if (!limit || !s || s.over) return null;
  // Sur un seul téléphone, on ne compte que pendant que le joueur réfléchit, écran dévoilé.
  if (session.mode === 'local' && (session.hidden || s.turn !== session.seat)) return null;
  const recent = s.log.slice(-2 * count);
  if (recent.length === 2 * count && recent.every(e => e.type === 'skip')) return null;
  return `${round}:${s.log.length}`;
}

function syncClock() {
  const key = clockKey();
  if (key === (session.clock?.key ?? null)) return;
  clearTimeout(session.clock?.timer);
  session.clock = key && { key };
  if (key) runClock();
}

function runClock(ms = turnLimit(session.limit, session.state) * 1000) {
  const me = session;
  const { clock } = me;
  clearTimeout(clock.timer);
  // Sans autre appareil, quitter la page suspend le temps.
  if (me.mode === 'local' && document.hidden) {
    clock.end = null;
    clock.left = ms;
    return;
  }
  // Un coup d'invité parti à temps peut arriver un peu tard.
  const grace = me.mode === 'local' || me.state.turn === 0 ? 0 : 1500;
  clock.end = Date.now() + ms;
  clock.timer = setTimeout(() => {
    if (session !== me || me.clock !== clock) return;
    // Réveil très tardif : l'appareil dormait et personne ne pouvait jouer, on redonne le temps.
    if (Date.now() > clock.end + grace + 3000) runClock();
    else me.state = skipTurn(me.state);
    refreshLocal();
  }, ms + grace);
}

const timeLeft = () => (session?.clock && !session.hostLeft ? Math.max(0, session.clock.end === null ? session.clock.left : session.clock.end - Date.now()) : null);
document.addEventListener('visibilitychange', () => session?.mode === 'local' && session.clock && runClock(timeLeft()));

// Met à jour le temps affiché sans redessiner la partie, et prévient une fois quand il reste 10 s.
let hurryTurn = null; // mon tour en cours, tant que le signal n'a pas sonné
function tickClock() {
  const el = app.querySelector('.clock');
  if (!el) return;
  const left = timeLeft();
  const s = Math.ceil(left / 1000);
  const v = session.view;
  const turn = left !== null && !v.over && v.turn === v.me ? `${session.code ?? ''}:${v.round}:${v.log.length}` : null;
  if (turn && left > 10000) hurryTurn = turn;
  else if (turn !== hurryTurn) hurryTurn = null;
  else if (turn && left > 0) {
    hurryTurn = null;
    if (alertsOn()) playHurry();
  }
  el.textContent = left === null ? '' : `⏱ ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  app.querySelector('.clockbar').style.width = left === null ? '0' : `${Math.min(100, left / turnLimit(v.limit, v) / 10)}%`;
  el.parentElement.classList.toggle('late', left !== null && s <= 10);
}
setInterval(tickClock, 250);

// Demande une confirmation ; `then` n'est appelé que si la personne accepte.
let onConfirm = null;
function askConfirm(title, text, stay, go, then) {
  onConfirm = then;
  modal.dataset.kind = 'confirm';
  modal.innerHTML = `
    <h2>${esc(title)}</h2>
    <p>${esc(text)}</p>
    <div class="row">
      <button class="grow" data-do="close" autofocus>${esc(stay)}</button>
      <button class="primary grow" data-do="confirm">${esc(go)}</button>
    </div>`;
  if (!modal.open) modal.showModal();
}

function quitText() {
  if (session.mode === 'host') return 'Ton appareil garde la partie : elle s’arrêtera pour tout le monde.';
  if (session.mode === 'local') return 'La partie en cours sera perdue.';
  return `Les autres seront prévenus. Tu pourras revenir avec le code ${session.code}.`;
}

function leave() {
  clearTimeout(session?.aiTimer);
  clearTimeout(session?.clock?.timer);
  logFilter = 'all';
  session?.net?.destroy();
  if (session?.mode === 'host') store.del(HOST_KEY, sessionStorage);
  if (session?.mode === 'local') store.del(LOCAL_KEY, sessionStorage);
  session = null;
  modal.close();
  history.replaceState(null, '', location.pathname);
  home();
}

/* ---------- Accueil ---------- */

const myLevel = () => (LEVELS[store.get('chiffra-niveau')] ? store.get('chiffra-niveau') : 'moyen');

function home(prefill = '') {
  app.classList.remove('game', 'playing', 'many');
  document.title = TITLE;
  syncWakeLock();
  const saved = savedSolo();
  const asked = saved?.state.log.filter(e => e.type === 'ask').length;
  app.innerHTML = `<div class="home">
    <h1>Casse le code</h1>
    <p class="sub">Perce le code avant les autres.<br>
      <small>Inspiré des règles de « Break the Code », de Ryohei Kurahashi. Projet personnel non officiel.</small></p>
    <div class="narrow">
      <div class="panel">
        <h2>Duel contre l’IA</h2>
        ${saved ? `<button class="primary resume" data-do="resume">Reprendre la partie
          <small>${LEVELS[saved.level]} · ${asked} question${asked > 1 ? 's' : ''}</small></button>` : ''}
        <div class="seg" role="group" aria-label="Niveau de l’IA">${Object.entries(LEVELS).map(([k, v]) =>
          `<button data-do="level" data-level="${k}" aria-pressed="${k === myLevel()}">${v}</button>`).join('')}</div>
        <button class="${saved ? '' : 'primary'} wide" data-do="solo">${saved ? 'Nouvelle partie' : 'Jouer'}</button>
      </div>
      <div class="panel">
        <h2>À deux sur ${touch.matches ? 'ce téléphone' : 'cet appareil'}</h2>
        <button class="primary wide" data-do="local">Jouer à deux</button>
      </div>
      <div class="panel">
        <h2>Multijoueur (2 à 4)</h2>
        <button class="primary wide" data-do="host">Créer une partie</button>
        <label for="code">Ou rejoindre avec un code</label>
        <div class="row">
          <input id="code" class="grow" maxlength="5" autocapitalize="characters" autocomplete="off" value="${esc(prefill)}" placeholder="ABCDE">
          <button data-do="join">Rejoindre</button>
        </div>
      </div>
      <button class="ghost wide" data-do="rules">Règles du jeu</button>
    </div></div>`;
}

// Le nom se tape dans le salon ; cette fenêtre ne sert qu'à reprendre sa place dans une partie commencée.
let afterName = null;
function askName(title, button, then) {
  afterName = then;
  modal.dataset.kind = 'name';
  modal.innerHTML = `
    <form id="name-form">
      <h2>${esc(title)}</h2>
      <label for="name">Ton nom</label>
      <input id="name" maxlength="16" required autofocus autocomplete="nickname" enterkeyhint="go" value="${esc(store.get('chiffra-name') ?? '')}">
      <div class="row spread" style="margin-top:14px">
        <button type="button" class="ghost" data-do="close">Annuler</button>
        <button class="primary">${esc(button)}</button>
      </div>
    </form>`;
  if (!modal.open) modal.showModal();
}

const askPlace = code => askName(`Reprendre ta place dans la partie ${code}`, 'Reprendre', name => startGuest(name, code));

/* ---------- Solo ---------- */

function startSolo(name, level) {
  session = { mode: 'solo', level, names: [name, `IA (${LEVELS[level]})`], wins: [0, 0], wrong: [] };
  enterSolo();
  newRound();
}

// La partie contre l'IA reste enregistrée sur l'appareil jusqu'à sa fin, même navigateur fermé.
function saveSolo() {
  const { level, names, wins, wrong, state, round, counted } = session;
  if (state.over) store.del(SOLO_KEY);
  else store.set(SOLO_KEY, { level, names, wins, wrong, state, round, counted });
}

function savedSolo() {
  const s = store.get(SOLO_KEY);
  return s?.state?.log && !s.state.over && LEVELS[s.level] ? s : null;
}

function resumeSolo() {
  const saved = savedSolo();
  if (!saved) return home();
  session = { ...saved, mode: 'solo' };
  tab = 'cards';
  enterSolo();
  try {
    refreshLocal();
  } catch (e) { // enregistrement illisible, par exemple après un changement de version
    console.error(e);
    store.del(SOLO_KEY);
    leave();
    toast('Cette partie ne peut plus être reprise.');
  }
}

// Le bouton retour du téléphone ramène à l'accueil au lieu de quitter le site.
function enterSolo() {
  if (!history.state?.solo) history.pushState({ solo: true }, '');
}
window.addEventListener('popstate', () => session?.mode === 'solo' && leave());

/* ---------- À deux sur le même téléphone ---------- */

function setupLocal() {
  session = { mode: 'local', names: store.get('chiffra-duo-noms') ?? [myName(), ''], wins: [0, 0], limit: savedLimit() };
  render();
}

// Page de préparation, construite une fois pour ne pas effacer les noms en cours de saisie.
function localSetup() {
  if (!app.querySelector('.duo')) {
    app.innerHTML = `
      <header class="bar"><button class="back" data-do="leave" aria-label="Accueil">‹</button><h1>À deux sur le même ${touch.matches ? 'téléphone' : 'appareil'}</h1></header>
      <section class="lobby duo">
        <div class="part">${[0, 1].map(i => `<div class="name"><label for="duo-${i}">Joueur ${i + 1}</label>
          <input id="duo-${i}" maxlength="16" autocomplete="off" spellcheck="false" enterkeyhint="done" placeholder="Joueur ${i + 1}" value="${esc(session.names[i] ?? '')}"></div>`).join('')}</div>
        <div class="part"><div class="limit-box"></div>
          <p class="hint">Chacun joue à son tour, puis passe ${theDevice()}. Un écran d’attente cache les codes entre les tours.</p>
          <button class="primary wide" data-do="startlocal">Commencer</button></div>
      </section>`;
    window.scrollTo(0, 0);
  }
  putLimit();
}

function startLocal() {
  const typed = [0, 1].map(i => cleanName(document.getElementById(`duo-${i}`).value));
  store.set('chiffra-duo-noms', typed);
  session.names = typed.map((n, i) => n || `Joueur ${i + 1}`);
  if (session.names[0].toLowerCase() === session.names[1].toLowerCase()) session.names[1] += ' (2)';
  newRound();
}

// Page rechargée : on reprend derrière l'écran d'attente, pour ne montrer le code à personne.
function resumeLocal(saved) {
  session = { ...saved, mode: 'local', hidden: !saved.state.over };
  refreshLocal();
}

function saveLocal() {
  const { names, wins, state, round, counted, seat, limit } = session;
  store.set(LOCAL_KEY, { names, wins, state, round, counted, seat, limit }, sessionStorage);
}

// Cache l'écran et attend le joueur dont c'est le tour.
function handOver() {
  session.seat = session.state.turn;
  session.hidden = true;
  tab = 'cards';
  logFilter = 'all';
  modal.close();
  refreshLocal();
  window.scrollTo(0, 0);
}

function passScreen() {
  const s = session.state;
  const name = i => esc(s.players[i].name);
  const to = name(session.seat);
  const last = s.log.at(-1);
  // Seulement ce qui est public : jamais le contenu d'une proposition.
  let news = `C’est ${to} qui commence.`;
  if (last?.type === 'guess') news = `${name(last.player)} a proposé un code : ${last.correct ? 'exact ✅' : 'faux ❌'}`;
  else if (last?.type === 'skip') news = `${name(last.player)} a laissé passer son temps ⏱`;
  else if (last) news = `${name(last.player)} a demandé : ${esc(QUESTION_BY_ID[last.card].text)}<br><b>${esc(formatAnswer(last.card, last.answers[0].value, last.choice))}</b>`;
  app.innerHTML = `
    <div class="pass">
      <div class="panel">
        <div class="pass-icon" aria-hidden="true">📱</div>
        <h2>Passe ${theDevice()} à</h2>
        <p class="pass-name">${to}</p>
        <p class="pass-news">${news}</p>
        <button class="primary" data-do="reveal">Je suis ${to}, voir mon jeu</button>
      </div>
      <button class="ghost" data-do="leave">Quitter</button>
    </div>`;
}

function newRound() {
  clearTimeout(session.aiTimer);
  session.state = createGame(session.names);
  session.wrong = [];
  session.round = Date.now();
  if (session.mode === 'local') handOver();
  else refreshLocal();
}

// Manches gagnées. Chez l'hôte, elles suivent le siège, donc le joueur, d'une manche à l'autre.
const winsList = () => (offline() ? [...session.wins] : session.seats.map(s => s.wins ?? 0));
function countWins() {
  if (!session.state.over || session.counted === session.round) return;
  session.counted = session.round;
  for (const i of session.state.winners) {
    if (offline()) session.wins[i] += 1;
    else session.seats[i].wins = (session.seats[i].wins ?? 0) + 1;
  }
}

// Joueurs absents : 'left' (a quitté), 'lost' (coupure), ou null.
const awayList = () => (offline() ? [] : session.seats.map((s, i) =>
  (i === 0 || session.conns.get(s.token)?.open ? null : s.left ? 'left' : 'lost')));

// Le joueur qui tient l'appareil.
const mySeat = () => (session.mode === 'local' ? session.seat : 0);

function refreshLocal() {
  const s = session.state;
  countWins();
  if (session.mode === 'host' || session.mode === 'local') syncClock();
  session.view = viewFor(s, mySeat());
  session.view.limit = session.limit;
  session.view.round = session.round;
  session.view.wins = winsList();
  session.view.away = awayList();
  session.view.rematch = rematchList();
  if (session.mode === 'host') broadcast();
  if (session.mode === 'local') saveLocal();
  if (session.mode === 'solo') saveSolo();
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

const savedLimit = () => {
  const s = store.get('chiffra-temps');
  return validLimit(s) ? s : 0;
};

function startHost(name, saved) {
  session = saved
    ? { ...saved, mode: 'host', conns: new Map() }
    : { mode: 'host', code: newCode(), seats: [{ token: myToken(), name }], state: null, round: 0, limit: savedLimit(), conns: new Map() };
  const me = session;
  me.ready = false;
  me.net = hostRoom(me.code, {
    onState: up => {
      if (session !== me) return;
      me.ready = up;
      saveHost();
      render();
    },
    onWays: ways => showWays(me, ways),
    onMessage: (conn, msg) => session === me && hostReceive(conn, msg),
    onClose: (conn, left) => {
      if (session !== me) return;
      const token = [...me.conns].find(([, c]) => c === conn)?.[0];
      if (!token) return;
      me.conns.delete(token);
      // Dans le salon, un départ libère la place.
      if (!me.state) {
        me.seats = me.seats.filter(s => s.token !== token);
        return lobbyChanged();
      }
      me.seats.find(s => s.token === token).left = left;
      if (!tryRematch()) refreshLocal();
    },
  });
  if (me.state) refreshLocal();
  else render();
}

function saveHost() {
  const { code, seats, state, round, counted, limit, rematch } = session;
  store.set(HOST_KEY, { code, seats, state, round, counted, limit, rematch }, sessionStorage);
}

function hostReceive(conn, msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'hello') {
    if (msg.v !== PROTOCOL) return conn.send({ type: 'refused', reason: 'Vos deux appareils n’ont pas la même version du jeu. Recharge la page sur chacun.' });
    const token = String(msg.token);
    let seat = session.seats.findIndex(s => s.token === token);
    if (seat < 0 && session.state) {
      // Page rouverte dans un nouvel onglet : le même pseudo reprend sa place restée libre.
      const name = cleanName(msg.name).toLowerCase();
      seat = session.seats.findIndex((s, i) => i > 0 && s.name.toLowerCase() === name && !session.conns.get(s.token)?.open);
      if (seat < 0) return conn.send({ type: 'refused', started: true, reason: 'La partie a déjà commencé. Pour reprendre ta place, attends 10 secondes et utilise le même nom.' });
      session.seats[seat].token = token;
    }
    if (seat < 0) {
      if (session.seats.length >= 4) return conn.send({ type: 'refused', reason: 'La partie est complète.' });
      seat = session.seats.push({ token, name: cleanName(msg.name) }) - 1;
    }
    if (!session.state) session.seats[seat].name = cleanName(msg.name);
    const old = session.conns.get(token);
    session.conns.set(token, conn);
    session.seats[seat].left = false;
    if (old && old !== conn) old.close();
    if (!session.state) lobbyChanged();
    else if (!tryRematch()) refreshLocal();
    return;
  }
  if (msg.type === 'name' && !session.state) {
    const seat = session.seats.find(s => session.conns.get(s.token) === conn);
    if (!seat) return;
    seat.name = cleanName(msg.name);
    return lobbyChanged();
  }
  if (msg.type === 'rematch') {
    const seat = session.seats.find(s => session.conns.get(s.token) === conn);
    if (seat && msg.round === session.round) agreeRematch(seat.token);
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

// Sans nom choisi, on est « Joueur 2 » selon sa place.
const seatNames = () => session.seats.map((s, i) => s.name || `Joueur ${i + 1}`);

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
      conn.send({ type: 'state', code: session.code, left: timeLeft(), view: { ...viewFor(session.state, i), limit: session.limit, round: session.round, wins: winsList(), away: awayList(), rematch: rematchList() } });
    } else {
      conn.send({ type: 'lobby', code: session.code, names: seatNames(), me: i, limit: session.limit });
    }
  });
}

/* Revanche : chacun la propose ou l'accepte, et elle part quand tous ceux qui sont restés sont d'accord. */

const rematchList = () => (offline() ? [] : session.seats.map(s => (session.rematch ?? []).includes(s.token)));

function agreeRematch(token) {
  if (!session.state?.over) return;
  session.rematch = [...new Set([...(session.rematch ?? []), token])];
  if (!tryRematch()) refreshLocal();
}

// Une simple coupure ne fait pas perdre sa place : on attend le retour du joueur.
function tryRematch() {
  if (!session.state?.over) return false;
  const away = awayList();
  const agreed = rematchList();
  const staying = session.seats.map((_, i) => i).filter(i => away[i] !== 'left');
  if (staying.length < 2 || !staying.every(i => agreed[i] && !away[i])) return false;
  hostStartGame();
  return true;
}

// Zone de fin de partie en ligne : proposer, accepter ou attendre.
function rematchHtml(v) {
  if (session.hostLeft) return '';
  const others = v.players.map((_, i) => i).filter(i => i !== v.me && v.away?.[i] !== 'left');
  if (!others.length) return '<span>Il n’y a plus personne pour une revanche.</span>';
  const names = list => list.map(i => esc(v.players[i].name)).join(' et ');
  const agreed = others.filter(i => v.rematch?.[i]);
  const waiting = others.filter(i => !v.rematch?.[i] || v.away?.[i]);
  if (!v.rematch?.[v.me]) {
    return agreed.length
      ? `<p class="ask-again">${names(agreed)} ${agreed.length > 1 ? 'veulent' : 'veut'} une revanche.</p><button class="primary" data-do="rematch">Accepter la revanche</button>`
      : '<button class="primary" data-do="rematch">Proposer une revanche</button>';
  }
  // À 3 ou 4, l'hôte peut partir sans un joueur dont la connexion ne revient pas.
  const lost = waiting.filter(i => v.away?.[i]);
  const without = session.mode === 'host' && lost.length && lost.length === waiting.length && others.length > lost.length;
  return `<button class="primary" disabled>En attente de ${names(waiting)}…</button>
    ${without ? `<button data-do="again">Jouer sans ${names(lost)}</button>` : ''}`;
}

function hostStartGame() {
  if (!session.state) rename();
  // On ne garde que les joueurs réellement connectés.
  session.seats = session.seats.filter((s, i) => i === 0 || session.conns.get(s.token)?.open);
  if (session.seats.length < 2) return toast('Il faut au moins 2 joueurs.');
  seatNames().forEach((name, i) => { session.seats[i].name = name; });
  session.state = createGame(seatNames());
  session.round = Date.now();
  session.rematch = [];
  modal.close();
  refreshLocal();
}

/* ---------- Invité ---------- */

function startGuest(name, code) {
  const me = session = { mode: 'guest', code, online: false, view: null, names: null };
  store.set('chiffra-guest', { code, name }, sessionStorage);
  history.replaceState(null, '', `?code=${code}`);
  me.status = 'connecting';
  me.hello = { type: 'hello', v: PROTOCOL, token: myToken(), name };
  me.net = joinRoom(code, {
    hello: me.hello,
    onWays: ways => showWays(me, ways),
    onStatus: status => {
      if (session !== me) return;
      me.status = status;
      me.online = status === 'open';
      render();
    },
    onBye: () => {
      if (session !== me) return;
      store.del('chiffra-guest', sessionStorage);
      if (me.view) { // on garde la partie à l'écran, avec le bandeau
        me.hostLeft = true;
        me.net.destroy();
        return render();
      }
      leave();
      toast('L’hôte a fermé la partie.');
    },
    onMessage: msg => {
      if (session !== me) return;
      if (msg.type === 'lobby') {
        me.names = msg.names;
        me.seat = msg.me;
        me.limit = msg.limit;
        me.view = null;
        render();
      } else if (msg.type === 'state') {
        me.view = msg.view;
        me.clock = Number.isFinite(msg.left) ? { end: Date.now() + msg.left } : null;
        me.pending = false;
        render();
      } else if (msg.type === 'error') {
        me.pending = false;
        toast(msg.reason);
        render();
      } else if (msg.type === 'refused') {
        store.del('chiffra-guest', sessionStorage);
        leave();
        if (msg.started) askPlace(code);
        toast(msg.reason);
      }
    },
  });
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
    session.state = applyAction(session.state, mySeat(), action);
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

// État des voies de connexion, utile pour comprendre un échec.
const waysText = ways => (ways ? `Directe : ${ways[0]} · Relais 1 : ${ways[1]} · Relais 2 : ${ways[2]}` : '');
function showWays(me, ways) {
  if (session !== me) return;
  me.ways = ways;
  const el = document.getElementById('ways');
  if (el) el.textContent = waysText(ways);
}

const GUEST_STATUS = {
  connecting: 'Connexion… cela peut prendre une vingtaine de secondes.',
  open: 'L’hôte lancera la partie quand tout le monde sera là.',
  lost: 'Connexion perdue, reconnexion…',
  notfound: 'Partie introuvable. Vérifie le code et que l’hôte a bien la page ouverte. Nouvel essai…',
  blocked: 'Liaison bloquée par le réseau. Nouvel essai…',
  offline: 'Pas de connexion Internet ? Nouvel essai…',
};

function inviteHtml() {
  const url = `${location.origin}${location.pathname}?code=${session.code}`;
  let qr = '';
  if (window.qrcode) {
    const q = window.qrcode(0, 'M');
    q.addData(url);
    q.make();
    qr = `<div class="qr">${q.createSvgTag({ cellSize: 4, margin: 0, scalable: true })}</div>`;
  }
  return `${qr}
    <p>Scanne ce code avec l’autre téléphone</p>
    <p class="or">ou entre-le dans « Rejoindre »</p>
    <div class="code">${esc(session.code)}</div>
    <div class="row">
      ${navigator.share ? `<button class="primary grow" data-do="share" data-url="${esc(url)}">Partager</button>` : ''}
      <button class="grow" data-do="copy" data-url="${esc(url)}">Copier le lien</button></div>`;
}

// Ne touche à la page que si le contenu change.
function put(sel, html) {
  const el = app.querySelector(sel);
  if (el.shown !== html) el.innerHTML = el.shown = html;
}

function putLimit() {
  const focused = app.querySelector('.limit-box').contains(document.activeElement);
  put('.limit-box', limitHtml(session.limit ?? 0));
  if (focused && !app.contains(document.activeElement)) app.querySelector('.limit-box [aria-pressed=true]').focus();
}

// Détail des voies, seulement tant que la connexion n'est pas faite.
const waysHtml = () => `<br><span id="ways">${waysText(session.ways)}</span>`;

// Le salon n'est construit qu'une fois, puis mis à jour par morceaux : on peut taper son nom sans être interrompu.
function lobby() {
  const host = session.mode === 'host';
  const key = `${session.mode}-${session.code}`;
  if (app.querySelector('.lobby')?.dataset.key !== key) {
    app.innerHTML = `
      <header class="bar"><button class="back" data-do="leave" aria-label="Accueil">‹</button><h1>${host ? 'Créer une partie' : `Partie ${esc(session.code)}`}</h1></header>
      <section class="lobby ${host ? 'hosting' : ''}" data-key="${esc(key)}">
        ${host ? `<div class="part invite">${inviteHtml()}</div>` : ''}
        <div class="part">
          <div class="roster"></div>
          <div class="name"><label for="lobby-name">Ton nom</label>
            <input id="lobby-name" maxlength="16" autocomplete="nickname" spellcheck="false" enterkeyhint="done" value="${esc(host ? session.seats[0].name : session.hello.name)}"></div>
          ${host ? '' : '<p class="hint lobby-status" role="status"></p>'}
        </div>
        ${host ? `<div class="part"><div class="limit-box"></div>
          <p class="hint">Le temps écoulé, le tour passe au joueur suivant.</p>
          <button class="primary wide" data-do="start"></button>
          <p class="hint lobby-status" role="status"></p></div>` : ''}
      </section>`;
    window.scrollTo(0, 0);
  }
  const names = host ? seatNames() : session.names;
  const seat = host ? 0 : session.seat;
  put('.roster', `<h2>Joueurs${names ? ` (${names.length} sur 4)` : ''}</h2>
    <ol>${(names ?? []).map((n, i) => `<li><b>${esc(n)}</b>${i === 0 ? '<span>hôte</span>' : ''}${i === seat ? '<span>toi</span>' : ''}</li>`).join('')}</ol>`);
  app.querySelector('#lobby-name').placeholder = `Joueur ${(seat ?? 1) + 1}`;
  if (host) {
    putLimit();
    put('.lobby-status', !session.ready ? `Ouverture de la partie…${waysHtml()}`
      : isLocalOnly() ? '⚠️ Adresse de test : les autres appareils ne peuvent pas l’ouvrir.' : '');
    put('[data-do=start]', names.length < 2 ? 'Encore 1 joueur pour commencer' : 'Lancer la partie');
    app.querySelector('[data-do=start]').disabled = names.length < 2;
  } else {
    put('.lobby-status', `${GUEST_STATUS[session.status]}${names ? `<br>Temps par tour : ${session.limit ? limitName(session.limit) : 'sans limite'}.` : ''}${session.status === 'open' ? '' : waysHtml()}`);
  }
}

// Nom tapé dans le salon : gardé pour la prochaine fois et montré aux autres.
let renameTimer;
function rename() {
  clearTimeout(renameTimer);
  const el = document.getElementById('lobby-name');
  if (!el || !session || session.view) return;
  const name = cleanName(el.value);
  store.set('chiffra-name', name);
  if (session.mode === 'host') {
    if (session.seats[0].name === name) return;
    session.seats[0].name = name;
    lobbyChanged();
  } else if (session.hello.name !== name) {
    session.hello.name = name; // sert aussi aux reconnexions
    store.set('chiffra-guest', { code: session.code, name }, sessionStorage);
    session.net.send({ type: 'name', name });
  }
}

// « de Léa », « d’Anne », « de l’IA ».
const isAi = name => session.mode === 'solo' && name.startsWith('IA (');
const ofName = name => (isAi(name) ? `de l’${esc(name)}` : /^[aeiouàâäéèêëîïôöùûü]/i.test(name) ? `d’${esc(name)}` : `de ${esc(name)}`);

// Sur ordinateur, on ne parle pas de téléphone.
const theDevice = () => (touch.matches ? 'le téléphone' : 'l’appareil');

// En fin de duel sur un seul téléphone, les deux regardent : « Toi » ne désigne plus personne.
const shared = v => session.mode === 'local' && v.over;
const nameFor = (v, i) => (i === v.me && !shared(v) ? 'Toi' : esc(v.players[i].name));

function statusLine(v) {
  const name = i => esc(v.players[i].name);
  if (shared(v)) return { text: `${v.winners.length ? `${name(v.winners[0])} gagne` : 'Pas de vainqueur'} — ${esc(v.reason)}`, mine: true };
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
  if (session.mode === 'local') {
    const last = v.log.at(-1);
    if (last.type === 'ask') return { text: `Note la réponse, puis passe ${theDevice()}`, mine: false };
    if (last.type === 'skip') return { text: 'Temps écoulé : ton tour est passé', mine: false };
    return { text: last.correct ? `Code exact ✅ ${name(v.turn)} a une dernière chance` : 'Code faux ❌', mine: false };
  }
  const out = v.players[v.me].out ? (v.players[v.me].won ? 'Tu as trouvé ! ' : 'Tu es éliminé. ') : '';
  return { text: `${out}Tour ${ofName(v.players[v.turn].name)}…`, mine: false };
}

// Bandeau : qui a quitté la partie ou perdu la connexion.
function bannerHtml(v) {
  const names = why => v.players.filter((_, i) => i !== v.me && v.away?.[i] === why).map(p => esc(p.name));
  const lines = [];
  if (session.hostLeft) lines.push(`${esc(v.players[0].name)} (hôte) a quitté : la partie ne peut pas continuer.`);
  else if (session.mode === 'guest' && !session.online) lines.push('Connexion perdue, reconnexion…');
  else {
    const left = names('left');
    const lost = names('lost');
    if (left.length) lines.push(`${left.join(' et ')} ${left.length > 1 ? 'ont' : 'a'} quitté la partie.`);
    if (lost.length) lines.push(`Connexion perdue avec ${lost.join(' et ')}. En attente de retour…`);
  }
  return lines.length ? `<p class="banner" role="status">${lines.join('<br>')}</p>` : '';
}

function winsHtml(v) {
  if (!v.wins) return '';
  const best = Math.max(...v.wins);
  return `<p class="wins"><span>🏆 Manches gagnées</span> ${v.players.map((p, i) =>
    `<span class="${best && v.wins[i] === best ? 'best' : ''}">${nameFor(v, i)} <b>${v.wins[i]}</b></span>`).join(' ')}</p>`;
}

let logFilter = 'all'; // 'all', 'mine' (mes questions), ou le numéro d'un joueur

// Ce qui renseigne sur les tuiles d'un joueur : ses réponses et, en duel, les propositions sur son code.
const concerns = (v, e, i) => (e.type === 'ask' ? e.answers.some(a => a.player === i)
  : e.type === 'guess' && v.players.length === 2 && e.player !== i);

function logHtml(v) {
  const name = i => nameFor(v, i);
  if (!v.log.length) return '<p class="sub">Aucune question pour l’instant.</p>';
  const multi = v.players.length > 2;
  const others = v.players.map((_, i) => i).filter(i => i !== v.me);
  // En duel, mes questions sont exactement celles qui concernent l'adversaire.
  const choices = [['all', 'Toutes'], ...(multi ? [['mine', 'Mes questions']] : []),
    ...[...others, v.me].map(i => [i, `Sur ${i === v.me && !shared(v) ? 'moi' : `${isAi(v.players[i].name) ? 'l’' : ''}${name(i)}`}`])];
  const active = choices.some(([id]) => id === logFilter) ? logFilter : 'all';
  const pick = id => (id === 'all' ? v.log : v.log.filter(e => (id === 'mine' ? e.player === v.me && e.type !== 'skip' : concerns(v, e, id))));
  const shown = pick(active);
  const filter = `<div class="log-filter" role="group" aria-label="Filtrer les réponses">${choices.map(([id, label]) =>
    `<button data-do="logfilter" data-id="${id}" aria-pressed="${id === active}">${label} (${pick(id).length})</button>`).join('')}</div>`;
  if (!shown.length) return `${filter}<p class="sub">Rien pour l’instant avec ce filtre.</p>`;
  return `${filter}<ul class="log" tabindex="0" aria-label="Réponses">${[...shown].reverse().map(e => {
    const own = e.player === v.me ? ' class="own"' : '';
    if (e.type === 'skip') return `<li${own}><b>${name(e.player)}</b> — temps écoulé, tour passé ⏱</li>`;
    if (e.type === 'guess') {
      const result = multi && e.player !== v.me
        ? (e.correct ? 'a trouvé le code ✅' : 's’est trompé ❌')
        : (e.correct ? '— proposition : code exact ✅' : '— proposition : code faux ❌');
      return `<li${own}><b>${name(e.player)}</b> ${result}</li>`;
    }
    const q = QUESTION_BY_ID[e.card];
    const answers = typeof active === 'number' ? e.answers.filter(a => a.player === active) : e.answers;
    return `<li${own}><div class="q">${name(e.player)} : ${esc(q.text)}</div><div class="answers">${answers.map(a =>
      `<div>${name(a.player)} → <b>${esc(formatAnswer(e.card, a.value, e.choice))}</b></div>`).join('')}</div></li>`;
  }).join('')}</ul>`;
}

/* ---------- Carnet de notes ---------- */

// Sur un seul téléphone, chacun a son propre carnet.
const noteKey = () => `chiffra-carnet-${session.mode}${session.mode === 'local' ? `-${session.seat}` : ''}`;
const noteArea = () => (session.mode === 'solo' ? localStorage : sessionStorage); // suit la partie enregistrée
function notes() {
  const v = session.view;
  let n = store.get(noteKey(), noteArea());
  if (!n || n.round !== v.round) n = { round: v.round, marks: {}, cells: {}, colors: {}, memos: {} };
  return n;
}
const saveNotes = n => store.set(noteKey(), n, noteArea());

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

const digitsIn = value => [...new Set(String(value ?? '').match(/\d/g) ?? [])].map(Number).sort((a, b) => a - b);

// Tuiles compatibles avec ce qui est noté dans une case.
function fitsNote(n, key, t) {
  const digits = digitsIn(n.cells[key]);
  if (digits.length && !digits.includes(t.n)) return false;
  if (digits.length === 1 && t.n === 5) return true; // un 5 est forcément vert
  const maybe = ['n', 'v', 'b'].filter(c => n.colors[key + c] === 'maybe');
  return maybe.length ? maybe.includes(t.c) : n.colors[key + t.c] !== 'no';
}

const colorTitle = (c, state) =>
  `${COLOR_NAMES[c]} : ${{ maybe: 'possible', no: 'exclu' }[state] ?? 'non noté'}`;

let memoRow = 'c'; // ligne du carnet dont les indices sont ouverts sur téléphone

function notesHtml(v) {
  const n = notes();
  const multi = v.players.length > 2;
  const cols = LETTERS.slice(0, v.handCount);
  // Téléphone, 3 ou 4 joueurs : un seul champ d'indices ouvert à la fois.
  const others = v.players.map((_, i) => i).filter(i => i !== v.me);
  const open = !multi ? others[0] : others.includes(memoRow) || memoRow === null ? memoRow : 'c';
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
    return `<div class="cell ${cellTint(n, k)}" data-do="cell" data-key="${k}">
      <input id="cell-${k}" class="${String(n.cells[k] ?? '').length > 3 ? 'long' : ''}" data-cell="${k}" maxlength="19" autocomplete="off" inputmode="numeric" ${touch.matches ? 'readonly tabindex="-1"' : ''} aria-label="${esc(label)}, position ${l}" value="${esc(n.cells[k] ?? '')}">
      <div class="dots">${['n', 'v', 'b'].map(c => {
        const st = n.colors[k + c];
        return `<button class="dot ${c} ${st ?? ''}" data-do="color" data-key="${k}" data-c="${c}" title="${colorTitle(c, st)}" aria-label="${colorTitle(c, st)}"></button>`;
      }).join('')}</div></div>`;
  };
  const line = (id, label, badge, extra = '') => `
    <div class="line ${extra} ${id === open ? 'memo-on' : ''}">
      ${multi
        ? `<button class="who" data-do="memo" data-id="${id}" aria-label="Indices sur ${esc(label)}"><span class="who-name">${esc(label)}</span><span>${badge}<i class="memo-mark ${n.memos[id] ? 'filled' : ''}" aria-hidden="true">✎</i></span></button>`
        : `<div class="who">${esc(label)}${badge ? ` <span>${badge}</span>` : ''}</div>`}
      ${cols.map(l => cell(id, label, l)).join('')}
      <textarea id="memo-${id}" data-memo="${id}" rows="2" placeholder="${multi && touch.matches ? `Indices sur ${id === 'c' ? 'le code central' : esc(label)}…` : 'Indices…'}" aria-label="Indices : ${esc(label)}">${esc(n.memos[id] ?? '')}</textarea>
    </div>`;
  const badge = (p, i) => [
    p.won ? '✅' : p.out ? '❌' : '',
    !v.over && v.turn === i ? '⏳' : '',
    v.away?.[i] ? '📴' : '',
  ].filter(Boolean).join(' ');

  return `${digits('n')}${digits('b')}
    <div class="sheet ${multi ? 'many' : ''} ${v.players.length === 4 ? 'four' : ''}" style="--cols:${cols.length};--rows:${multi ? v.players.length : 1}">
      <div class="line head"><div class="who"></div>${cols.map(l => `<b>${l}</b>`).join('')}<b class="memo-head">Indices</b></div>
      ${v.players.map((p, i) => (i === v.me ? '' : line(i, p.name, badge(p, i), multi ? '' : 'target'))).join('')}
      ${multi ? line('c', 'Code central', '', 'target') : ''}
    </div>
    <p class="hint touch-only">Touche une case pour y noter des chiffres et des couleurs. Touche un chiffre du haut pour le barrer, puis le repérer.</p>
    <p class="hint wide-only">Sous chaque case, touche une couleur : une fois = possible, deux fois = exclue, trois fois = effacée. Pareil pour les chiffres du haut : barré, puis repéré.</p>`;
}

// Fin de partie : la bonne réponse, puis chaque proposition avec ses erreurs.
function revealHtml(v) {
  const name = i => nameFor(v, i);
  const guessRows = (player, answer) => {
    const list = v.log.filter(e => e.type === 'guess' && e.player === player);
    if (!list.length) return `<div class="try"><div class="try-name">${name(player)}</div><p>Aucune proposition</p></div>`;
    return list.map((e, k) => `<div class="try">
      <div class="try-name">${name(player)}${list.length > 1 ? ` <small>essai ${k + 1}</small>` : ''} ${e.correct ? '✅' : '❌'}</div>
      ${e.tiles ? `<div class="tiles">${e.tiles.map((t, i) => {
        const ok = t.n === answer[i].n && t.c === answer[i].c;
        return `<div class="slot"><div class="tile ${t.c} ${ok ? '' : 'wrong'}" title="${t.n} ${COLOR_NAMES[t.c]}${ok ? '' : ' : faux'}">${t.n}</div></div>`;
      }).join('')}</div>` : '<p>Détail non enregistré</p>'}</div>`).join('');
  };
  const block = (title, answer, players) => `<div class="panel small">
    <h2>${title}</h2>
    <div class="try answer"><div class="try-name">Réponse</div>${row(answer, answer.length)}</div>
    ${players.map(p => guessRows(p, answer)).join('')}</div>`;
  const everyone = v.players.map((_, i) => i);
  const legend = v.log.some(e => e.type === 'guess' && !e.correct && e.tiles)
    ? '<p class="hint legend">Les tuiles marquées d’une croix rouge étaient fausses à cette position.</p>' : '';
  if (v.players.length === 2) {
    const other = 1 - v.me;
    return `<div class="reveal">${block(`Le code ${ofName(v.players[other].name)}`, v.hands[other], [v.me])}${block(shared(v) ? `Le code ${ofName(v.players[v.me].name)}` : 'Ton code', v.hands[v.me], [other])}</div>${legend}`;
  }
  const first = [v.me, ...everyone.filter(i => i !== v.me)];
  return `<div class="reveal">${block('Code central', v.center, first)}
    <div class="panel small"><h2>Les tuiles de chacun</h2>${first.map(i =>
      `<div class="try"><div class="try-name">${name(i)}</div>${row(v.hands[i], v.handCount)}</div>`).join('')}</div></div>${legend}`;
}

// Petit écran : une seule zone à la fois, choisie par les onglets du bas.
const TABS = { cards: '❓ Questions', notes: '📝 Carnet', log: '💬 Réponses' };
const RESULT_TAB = { result: '🏁 Résultat' };
// Au doigt, les cases du carnet ouvrent le pavé de chiffres, jamais le clavier.
const touch = matchMedia('(max-width: 900px), (max-height: 500px) and (orientation: landscape), (pointer: coarse)');
let tab = 'cards';

// Dernière question qui m'a appris quelque chose, visible depuis tous les onglets.
function lastClueHtml(v) {
  const e = v.log.findLast(x => x.type === 'ask' && x.answers.some(a => a.player !== v.me));
  if (!e) return '';
  return `<div class="clue touch-only"><span>${esc(QUESTION_BY_ID[e.card].text)}</span>
    ${e.answers.filter(a => a.player !== v.me).map(a =>
      `<b>${v.players.length > 2 ? `${esc(v.players[a.player].name)} : ` : ''}${esc(formatAnswer(e.card, a.value, e.choice))}</b>`).join(' ')}</div>`;
}

function game() {
  const v = session.view;
  const multi = v.players.length > 2;
  const status = session.hostLeft && !v.over ? { text: 'Partie interrompue', mine: false } : statusLine(v);
  const myTurn = !v.over && !session.hostLeft && v.turn === v.me && !session.pending;
  // Conserver la saisie en cours et les défilements malgré le réaffichage.
  const focused = document.activeElement;
  const focusSel = focused?.dataset?.cell || focused?.dataset?.memo ? `#${focused.id}` : null;
  const caret = focusSel ? focused.selectionStart : null;
  const scroll = window.scrollY;
  const scrolled = ['.log', '.area-cards', '.area-notes', '.area-log', '.area-result']
    .map(sel => [sel, app.querySelector(sel)?.scrollTop ?? 0]);

  const reveal = v.over ? `<div class="area-result">${revealHtml(v)}</div>` : '';
  // À la fin, l'onglet du résultat apparaît et s'ouvre une première fois.
  if (v.over && session.resultShown !== v.round) {
    session.resultShown = v.round;
    tab = 'result';
  } else if (!v.over && tab === 'result') tab = 'cards';
  if (v.over && tab === 'cards') tab = 'result'; // plus de cartes à la fin

  const cards = v.market.map(id => {
    const q = QUESTION_BY_ID[id];
    const enabled = myTurn && !v.lastChance;
    const text = esc(q.text).replace(/ \?$/, '&nbsp;?');
    if (q.choices) {
      return `<div class="card ${enabled ? '' : 'off'}"><span>${text}</span><div class="row" style="justify-content:center">
        ${q.choices.map(c => `<button class="primary" data-do="ask" data-card="${id}" data-choice="${c}" ${enabled ? '' : 'disabled'}>Les ${c}</button>`).join('')}
      </div></div>`;
    }
    return `<button class="card" data-do="ask" data-card="${id}" ${enabled ? '' : 'disabled'}>${text}</button>`;
  }).join('');

  app.innerHTML = `
    <div class="row spread" style="margin-bottom:8px">
      <button class="ghost" data-do="leave">${session.mode === 'solo' ? '‹ Accueil' : 'Quitter'}</button>
      <strong><span class="game-name ${session.code ? 'with-code' : ''}">Casse le code${session.code ? ' · ' : ''}</span>${esc(session.code ?? '')}</strong>
      <div class="row head-right">
        ${session.mode === 'solo' || (session.mode === 'local' && !session.limit) ? '' : `<button class="ghost" data-do="alerts" aria-pressed="${alertsOn()}" aria-label="Sons de la partie" title="Sons de la partie">${alertsOn() ? '🔔' : '🔕'}</button>`}
        <button class="ghost" data-do="rules">Règles</button>
      </div>
    </div>
    ${bannerHtml(v)}
    <div class="status ${status.mine ? 'mine' : ''}">${status.text}<span class="clock" role="timer"></span><i class="clockbar"></i></div>
    ${session.mode === 'local' && !v.over && !myTurn ? `<button class="primary hand-over" data-do="handover">📱 Passer ${theDevice()} à ${esc(v.players[v.turn].name)}</button>` : ''}
    ${v.over ? '<div class="end-bar">' : ''}
    ${v.over && (session.mode === 'host' || session.mode === 'local') ? `<div class="panel end-limit">${limitHtml(session.limit ?? 0)}</div>` : ''}
    ${v.over ? `${winsHtml(v)}<div class="end-again">
      ${offline() ? `<button class="primary" data-do="again">${session.mode === 'solo' ? 'Rejouer' : 'Revanche'}</button>` : rematchHtml(v)}</div></div>` : ''}
    ${reveal}
    ${v.over ? '' : lastClueHtml(v)}
    <div class="board">
      ${v.over ? '' : `<div class="panel area-cards">
        <h2>Cartes Question · pioche : ${v.deckCount}</h2>
        <div class="market">${cards}</div>
      </div>
      <div class="panel area-hand">
        <h2>${session.mode === 'local' ? `Paravent ${ofName(v.players[v.me].name)}` : 'Ton paravent'}</h2>
        <div class="screen">${row(v.hand, v.handCount)}</div>
        <button class="primary" data-do="guess" ${myTurn ? '' : 'disabled'}>🔓 Proposer un code</button>
      </div>`}
      <div class="panel area-notes"><h2>Carnet ${session.mode === 'local' ? ofName(v.players[v.me].name) : 'de notes'}</h2>${notesHtml(v)}</div>
      <div class="panel area-log"><h2>Réponses</h2>${logHtml(v)}</div>
    </div>
    <nav class="tabs">${Object.entries(v.over ? { ...RESULT_TAB, notes: TABS.notes, log: TABS.log } : TABS).map(([id, label]) =>
      `<button data-do="tab" data-tab="${id}" aria-pressed="${id === tab}">${label}</button>`).join('')}</nav>`;
  app.dataset.tab = tab;

  if (focusSel) {
    const el = app.querySelector(focusSel);
    el?.focus();
    el?.setSelectionRange(caret, caret);
  }
  window.scrollTo(0, scroll);
  for (const [sel, top] of scrolled) {
    const el = app.querySelector(sel);
    if (el) el.scrollTop = top;
  }
  // La fenêtre de proposition n'a plus lieu d'être si ce n'est plus à moi.
  if (!myTurn && modal.open && modal.dataset.kind === 'guess') modal.close();
  if (modal.open && modal.dataset.kind === 'cell' && modal.dataset.round !== String(v.round)) modal.close();
}

function render() {
  if (!session) return;
  const hidden = session.mode === 'local' && session.hidden;
  app.classList.toggle('game', Boolean(session.view) && !hidden);
  app.classList.toggle('playing', Boolean(session.view) && !hidden && !session.view.over);
  app.classList.toggle('many', session.view?.players.length > 2);
  if (hidden) {
    document.title = TITLE;
    passScreen();
  } else if (session.view) {
    game();
    tickClock();
    announceTurn(session.view);
  } else {
    document.title = TITLE;
    if (session.mode === 'local') localSetup();
    else lobby();
  }
  syncWakeLock();
}

/* ---------- Fenêtres ---------- */

let draft = null; // { slots, options, labels, active }

// Pavé tactile d'une case du carnet : évite le clavier du téléphone.
function cellDialog(key) {
  const v = session.view;
  const n = notes();
  const id = key.slice(0, -1);
  const letter = key.slice(-1);
  const label = id === 'c' ? 'Code central' : v.players[id].name;
  const chosen = digitsIn(n.cells[key]);
  const cols = LETTERS.slice(0, v.handCount);
  modal.dataset.kind = 'cell';
  modal.dataset.round = v.round;
  modal.innerHTML = `
    <h2>${esc(label)}</h2>
    <div class="pad-tabs">${cols.map(l => `<button data-do="cell" data-key="${id}${l}" aria-pressed="${l === letter}">
      ${l}<small>${digitsIn(n.cells[id + l]).join('/') || '–'}</small></button>`).join('')}</div>
    <div class="pad">${Array.from({ length: 10 }, (_, d) =>
      `<button data-do="digit" data-key="${key}" data-n="${d}" aria-pressed="${chosen.includes(d)}">${d}</button>`).join('')}</div>
    <div class="pad-colors">${['n', 'v', 'b'].map(c => {
      const st = n.colors[key + c];
      return `<button class="${c} ${st ?? ''}" data-do="padcolor" data-key="${key}" data-c="${c}">
        ${COLOR_NAMES[c]}<small>${{ maybe: '✓ possible', no: '✕ exclu' }[st] ?? '·'}</small></button>`;
    }).join('')}</div>
    <div class="row spread">
      <button class="ghost" data-do="clearcell" data-key="${key}">Effacer</button>
      <button class="primary" data-do="close">Terminé</button>
    </div>`;
  if (!modal.open) modal.showModal();
}

function editCell(key, change) {
  const n = notes();
  change(n);
  saveNotes(n);
  render();
  cellDialog(key);
}

const sameTile = (a, b) => a.n === b.n && a.c === b.c;
const without = (tiles, used) => {
  const left = [...tiles];
  for (const t of used) {
    const i = left.findIndex(a => sameTile(a, t));
    if (i >= 0) left.splice(i, 1);
  }
  return left;
};

// Prépare la proposition à partir du carnet, position par position.
function draftFromNotes() {
  const v = session.view;
  const n = notes();
  const id = v.players.length > 2 ? 'c' : 1 - v.me;
  const keys = LETTERS.slice(0, v.handCount).map(l => id + l);
  const free = without(sortTiles(fullDeck()), v.hand);

  // Codes possibles selon les notes : l'ordre croissant départage par exemple deux 3 voisins.
  const found = keys.map(() => new Map());
  const walk = (from, acc) => {
    if (acc.length === keys.length) {
      acc.forEach((t, i) => found[i].set(t.n + t.c, t));
      return;
    }
    for (let i = from; i < free.length; i++) {
      if (fitsNote(n, keys[acc.length], free[i])) walk(i + 1, [...acc, free[i]]);
    }
  };
  walk(0, []);
  const coherent = found[0].size > 0;

  const noted = keys.map(k => digitsIn(n.cells[k]).length > 0);
  const touched = keys.map((k, i) => noted[i] || ['n', 'v', 'b'].some(c => n.colors[k + c]));
  const options = keys.map((k, i) => (!touched[i] ? null
    : coherent ? [...found[i].values()] : free.filter(t => fitsNote(n, k, t))));
  const slots = [];
  options.forEach((o, i) => {
    const t = noted[i] && o.length === 1 ? o[0] : null;
    slots.push(t && without(free, slots.filter(Boolean)).some(a => sameTile(a, t)) ? t : null);
  });
  return {
    slots,
    options,
    labels: keys.map((k, i) => (touched[i] ? { text: digitsIn(n.cells[k]).join('/') || '?', tint: cellTint(n, k) } : null)),
    active: slots.indexOf(null),
    coherent,
  };
}

function guessDialog() {
  const v = session.view;
  const multi = v.players.length > 2;
  const { slots, options, labels, active, coherent } = draft;
  const remaining = without(sortTiles(fullDeck()), [...v.hand, ...slots.filter(Boolean)]);
  const full = !slots.includes(null);
  const wanted = active >= 0 ? options[active] : null;
  modal.dataset.kind = 'guess';
  modal.innerHTML = `
    <h2>${multi ? 'Ta proposition pour le code central' : `Le code ${ofName(v.players[1 - v.me].name)}`}</h2>
    <p>${multi ? 'Attention : une seule tentative. Une erreur t’élimine.' : 'Il faut les bons numéros et les bonnes couleurs.'}</p>
    ${labels.some(Boolean) ? `<p class="hint">${coherent
      ? 'Repris de ton carnet. Touche une case pour la changer ; les tuiles pâles ne correspondent pas à tes notes.'
      : '⚠️ Tes notes se contredisent : vérifie les cases avant de valider.'}</p>` : ''}
    <div class="tiles">${slots.map((t, i) => {
      const l = labels[i];
      const look = t ? t.c : `empty ${l?.tint ? `hint-${l.tint}` : ''}`;
      const text = t ? t.n : l?.text ?? '';
      return `<div class="slot"><button class="tile ${look} ${i === active ? 'active' : ''} ${String(text).length > 1 ? 'long' : ''}"
        data-do="slot" data-i="${i}" aria-label="Position ${LETTERS[i]} : ${t ? `${t.n} ${COLOR_NAMES[t.c]}` : 'à compléter'}">${text}</button><small>${LETTERS[i]}</small></div>`;
    }).join('')}</div>
    <div class="palette small">${remaining.map(t =>
      `<button class="tile ${t.c} ${wanted?.length && !wanted.some(o => sameTile(o, t)) ? 'unlikely' : ''}" data-do="pick" data-n="${t.n}" data-c="${t.c}" aria-label="${t.n} ${COLOR_NAMES[t.c]}" ${full ? 'disabled' : ''}>${t.n}</button>`).join('')}</div>
    <div class="row spread">
      <button class="ghost" data-do="close">Annuler</button>
      <button class="primary" data-do="submit" ${full ? '' : 'disabled'}>Valider</button>
    </div>`;
  if (!modal.open) modal.showModal();
}

function rulesDialog() {
  modal.dataset.kind = 'rules';
  modal.innerHTML = rulesHtml();
  modal.showModal();
  modal.scrollTop = 0;
}

/* ---------- Événements ---------- */

const actions = {
  solo: () => {
    const start = () => startSolo('Toi', myLevel());
    if (!savedSolo()) return start();
    askConfirm('Nouvelle partie ?', 'Ta partie en cours contre l’IA sera remplacée.', 'Annuler', 'Nouvelle partie', start);
  },
  level: el => {
    store.set('chiffra-niveau', el.dataset.level);
    for (const b of app.querySelectorAll('[data-level]')) b.setAttribute('aria-pressed', b === el);
  },
  resume: resumeSolo,
  local: setupLocal,
  startlocal: startLocal,
  handover: handOver,
  reveal: () => {
    session.hidden = false;
    refreshLocal(); // lance aussi le temps
    window.scrollTo(0, 0);
  },
  host: () => startHost(myName()),
  join: () => {
    const code = document.getElementById('code').value.trim().toUpperCase();
    if (!/^[A-Z0-9]{5}$/.test(code)) return toast('Le code contient 5 caractères.');
    startGuest(myName(), code);
  },
  limit: el => setLimit(Number(el.dataset.s)),
  otherlimit: limitDialog,
  start: hostStartGame,
  rematch: () => {
    if (session.mode === 'host') return agreeRematch(myToken());
    if (!session.net.send({ type: 'rematch', round: session.view.round })) toast('Connexion perdue, reconnexion…');
  },
  again: () => (session.mode === 'host' ? hostStartGame() : newRound()),
  leave: () => {
    // Contre l'IA, rien n'est perdu : la partie se reprend depuis l'accueil.
    if (session.mode === 'solo') return history.state?.solo ? history.back() : leave();
    const quit = () => {
      store.del('chiffra-guest', sessionStorage);
      leave();
    };
    if (!session.view || session.view.over || session.hostLeft) return quit();
    askConfirm('Quitter la partie ?', quitText(), 'Rester', 'Quitter', quit);
  },
  copy: el => navigator.clipboard.writeText(el.dataset.url).then(() => toast('Lien copié'), () => toast(el.dataset.url)),
  share: el => navigator.share({
    title: 'Casse le code',
    text: `Rejoins ma partie de Casse le code ! Code : ${session.code}`,
    url: el.dataset.url,
  }).catch(e => e.name !== 'AbortError' && toast('Partage impossible. Copie plutôt le lien.')),
  alerts: () => {
    const on = !alertsOn();
    store.set('chiffra-alertes', on);
    toast(on ? 'Sons activés' : 'Sons coupés');
    if (on) {
      unlockAudio();
      playAlert();
    }
    render();
  },
  rules: rulesDialog,
  close: () => modal.close(),
  confirm: () => {
    modal.close();
    onConfirm();
  },
  ask: el => act({ type: 'ask', card: el.dataset.card, choice: el.dataset.choice ? Number(el.dataset.choice) : null }),
  guess: () => {
    draft = draftFromNotes();
    guessDialog();
  },
  logfilter: el => {
    logFilter = /^\d$/.test(el.dataset.id) ? Number(el.dataset.id) : el.dataset.id;
    app.querySelectorAll('.log, .area-log').forEach(x => x.scrollTo(0, 0));
    render();
  },
  tab: el => {
    tab = el.dataset.tab;
    app.dataset.tab = tab;
    app.querySelectorAll('.tabs button').forEach(b => b.setAttribute('aria-pressed', b === el));
    window.scrollTo(0, 0);
  },
  cell: el => touch.matches && cellDialog(el.dataset.key),
  digit: el => {
    const { key } = el.dataset;
    const d = Number(el.dataset.n);
    editCell(key, n => {
      const list = digitsIn(n.cells[key]);
      const next = list.includes(d) ? list.filter(x => x !== d) : [...list, d].sort((a, b) => a - b);
      n.cells[key] = next.join('/');
    });
  },
  padcolor: el => {
    const { key, c } = el.dataset;
    editCell(key, n => cycle(n.colors, key + c, 'maybe', 'no'));
  },
  clearcell: el => {
    const { key } = el.dataset;
    editCell(key, n => {
      delete n.cells[key];
      for (const c of ['n', 'v', 'b']) delete n.colors[key + c];
    });
  },
  pick: el => {
    const { slots } = draft;
    slots[draft.active] = { n: Number(el.dataset.n), c: el.dataset.c };
    // Case vide suivante, sinon la première restante.
    const next = slots.indexOf(null, draft.active);
    draft.active = next >= 0 ? next : slots.indexOf(null);
    // Proposition complète : on la range comme sur un paravent.
    if (draft.active < 0) draft.slots = sortTiles(slots);
    guessDialog();
  },
  slot: el => {
    const i = Number(el.dataset.i);
    draft.slots[i] = null;
    draft.active = i;
    guessDialog();
  },
  submit: () => {
    modal.close();
    act({ type: 'guess', tiles: draft.slots });
  },
  memo: el => {
    const { id } = el.dataset;
    const row = id === 'c' ? 'c' : Number(id);
    memoRow = touch.matches && el.closest('.memo-on') ? null : row; // retoucher le nom replie ses indices
    render();
    if (!touch.matches) document.getElementById(`memo-${id}`).focus();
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
  unlockAudio();
  const el = e.target.closest('[data-do]');
  if (el && !el.disabled) actions[el.dataset.do](el);
});

modal.addEventListener('submit', e => {
  if (e.target.id === 'limit-form') {
    e.preventDefault();
    const seconds = Number(document.getElementById('limit-min').value) * 60 + Number(document.getElementById('limit-sec').value);
    if (!seconds || !validLimit(seconds)) {
      modal.querySelector('.form-error').textContent = `Choisis entre ${LIMIT_MIN} secondes et ${LIMIT_MAX / 60} minutes.`;
      return;
    }
    modal.close();
    return setLimit(seconds);
  }
  if (e.target.id !== 'name-form') return;
  e.preventDefault();
  const name = document.getElementById('name').value.trim();
  if (!name) return toast('Entre un nom.');
  store.set('chiffra-name', name);
  modal.close();
  afterName(cleanName(name));
});

// Toucher à côté de la fenêtre la ferme.
modal.addEventListener('click', e => {
  if (e.target !== modal) return;
  const r = modal.getBoundingClientRect();
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) modal.close();
});

document.addEventListener('change', e => e.target.id === 'lobby-name' && rename());
document.addEventListener('keydown', e => e.target.id === 'lobby-name' && e.key === 'Enter' && e.target.blur());

document.addEventListener('input', e => {
  if (e.target.id === 'lobby-name') {
    clearTimeout(renameTimer);
    renameTimer = setTimeout(rename, 400);
    return;
  }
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
const savedLocal = store.get(LOCAL_KEY, sessionStorage);
const savedGuest = store.get('chiffra-guest', sessionStorage);

if (savedHost && !linkCode) startHost(null, savedHost);
else if (savedLocal && !linkCode) resumeLocal(savedLocal);
else if (savedGuest && savedGuest.code === linkCode) startGuest(savedGuest.name, linkCode);
else if (/^[A-Z0-9]{5}$/.test(linkCode)) startGuest(myName(), linkCode); // QR code ou lien
else home(linkCode);

// Rotation de l'écran ou changement de taille : adapter la saisie du carnet.
touch.addEventListener('change', render);
