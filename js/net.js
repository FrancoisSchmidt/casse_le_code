// Multijoueur : l'hôte fait autorité, les invités envoient leurs actions.
// Deux voies : directe (WebRTC, via PeerJS), puis par relais chiffré (relay.js)
// quand le réseau bloque la première. L'hôte écoute sur toutes à la fois ;
// l'invité les essaie l'une après l'autre et insiste.
import { Relay, RELAYS } from './relay.js';

const PREFIX = 'casse-le-code-1-';
/** À augmenter quand les messages échangés changent de forme. */
export const PROTOCOL = 2;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const BEAT = 3000; // signal de présence
const LOST_AFTER = 10000; // silence au-delà duquel la liaison est considérée coupée
const RETRY = 3000;
const DIRECT_TIMEOUT = 6000;
const WELCOME_TIMEOUT = 5000;

export const newCode = () => {
  const r = crypto.getRandomValues(new Uint8Array(5));
  return [...r].map(x => ALPHABET[x % ALPHABET.length]).join('');
};

/** Vrai si un autre appareil ne peut pas ouvrir cette adresse (test sur PC). */
export const isLocalOnly = () => /^(localhost|127\.|\[::1\])/.test(location.hostname);

const sleep = ms => new Promise(r => setTimeout(r, ms));
const failure = status => Object.assign(new Error(status), { status });
const isMessage = m => m && typeof m === 'object';

// Chargé à la demande, et retenté si le téléchargement échoue.
let loading = null;
function loadPeerJS() {
  loading ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = new URL('../vendor/peerjs.min.js', import.meta.url);
    const fail = () => {
      clearTimeout(timer);
      loading = null;
      s.remove();
      reject(failure('offline'));
    };
    // Un téléchargement figé ne doit pas empêcher de passer au relais.
    const timer = setTimeout(fail, DIRECT_TIMEOUT);
    s.onload = () => {
      clearTimeout(timer);
      resolve(window.Peer);
    };
    s.onerror = fail;
    document.head.append(s);
  });
  return loading;
}

// Réveille la liaison au retour sur la page ou du réseau.
function heartbeat(pulse) {
  const timer = setInterval(pulse, BEAT);
  const wake = () => document.visibilityState === 'visible' && pulse();
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('online', wake);
  return () => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', wake);
    window.removeEventListener('online', wake);
  };
}

/** Liaison vers un joueur, quelle que soit la voie empruntée. */
class Link {
  constructor(conn) {
    this.conn = conn;
    this.heard = Date.now();
  }
  get open() { return !this.gone && this.conn.open; }
  get silent() { return Date.now() - this.heard > LOST_AFTER; }
  raw(m) { if (this.open) this.conn.send(m); }
  send(data) { this.raw({ t: 'msg', d: data }); }
  close() { this.conn.close(); }
}

/* ---------- Hôte ---------- */

/** onWays reçoit l'état de chaque voie : [directe, relais 1, relais 2], en ok / non. */
export function hostRoom(code, { onState, onWays, onMessage, onClose }) {
  const links = new Set();
  const relays = [];
  let peer = null;
  let closed = false;
  let up = null;

  const listening = () => {
    if (!closed) onWays([peer?.open, ...RELAYS.map((_, i) => relays[i]?.ready)].map(w => (w ? 'ok' : 'non')));
    const now = Boolean(peer?.open || relays.some(r => r?.ready));
    if (closed || now === up) return;
    up = now;
    onState(now);
  };

  function accept(conn) {
    const link = new Link(conn);
    links.add(link);
    // left : départ annoncé, et non simple coupure
    const drop = (left = false) => {
      if (link.gone) return;
      link.gone = true;
      links.delete(link);
      if (!closed) onClose(link, left);
    };
    link.drop = drop;
    conn.on('close', () => drop());
    conn.on('error', () => drop());
    conn.on('data', m => {
      if (closed || link.gone || !isMessage(m)) return;
      link.heard = Date.now();
      if (m.t === 'hello' || m.t === 'msg') onMessage(link, m.d);
      else if (m.t === 'bye') {
        drop(true);
        link.close();
      }
    });
  }

  let starting = false;
  async function listenDirect() {
    if (closed || starting) return;
    starting = true;
    const Peer = await loadPeerJS().catch(() => null);
    starting = false;
    if (closed || !Peer) return; // pulse() relance
    peer?.destroy();
    const current = new Peer(PREFIX + code);
    peer = current;
    current.on('open', listening);
    current.on('connection', accept);
    // Service injoignable, ou identifiant pas encore libéré après un rechargement :
    // pulse() relance.
    current.on('disconnected', listening);
    current.on('error', listening);
  }

  async function listenRelay(i) {
    if (closed) return;
    const relay = new Relay(RELAYS[i], code, 'host');
    relays[i] = relay;
    relay.onconnection = accept;
    relay.onclose = () => {
      listening();
      if (!closed) setTimeout(() => listenRelay(i), RETRY);
    };
    try {
      await relay.open();
      listening();
    } catch {
      relay.close();
    }
  }

  const stop = heartbeat(() => {
    for (const link of [...links]) {
      if (link.silent) {
        link.drop();
        link.close();
      } else link.raw({ t: 'ping' });
    }
    // L'hôte doit rester joignable auprès du service de mise en relation.
    if (!peer || peer.destroyed) listenDirect();
    else if (peer.disconnected) peer.reconnect();
  });

  listenDirect();
  RELAYS.forEach((_, i) => listenRelay(i));

  return {
    destroy() {
      for (const link of links) link.raw({ t: 'bye' });
      closed = true;
      stop();
      setTimeout(() => { // laisse partir le dernier message
        peer?.destroy();
        for (const r of relays) r?.close();
      }, 500);
    },
  };
}

/* ---------- Invité ---------- */

/** status : connecting, open, lost, notfound, blocked, offline */
export function joinRoom(code, { hello, onMessage, onStatus, onWays, onBye }) {
  const relays = [];
  let peer = null;
  let link = null;
  let closed = false;
  let seeking = false;
  let way = 0; // voie qui a marché en dernier
  let status = 'connecting';

  const tried = ['…', ...RELAYS.map(() => '…')];
  const note = (w, text) => {
    tried[w] = text;
    if (!closed) onWays([...tried]);
  };

  const set = next => {
    if (closed || next === status) return;
    status = next;
    onStatus(next);
  };

  function lose() {
    const old = link;
    link = null;
    if (closed) return;
    set('lost');
    old?.close();
    seek();
  }

  async function guestPeer() {
    if (peer?.open) return peer;
    const Peer = await loadPeerJS();
    if (closed) throw failure('offline');
    peer?.destroy();
    const current = new Peer();
    peer = current;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(failure('offline')), DIRECT_TIMEOUT);
      current.on('open', () => { clearTimeout(timer); resolve(); });
      current.on('error', () => { clearTimeout(timer); reject(failure('offline')); });
    });
    return current;
  }

  async function dialDirect() {
    const p = await guestPeer();
    const conn = p.connect(PREFIX + code, { reliable: true, serialization: 'json' });
    if (!conn) throw failure('offline');
    let onerror;
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(failure('blocked')), DIRECT_TIMEOUT);
        const fail = s => { clearTimeout(timer); reject(failure(s)); };
        onerror = e => fail(e.type === 'peer-unavailable' ? 'notfound' : 'blocked');
        p.on('error', onerror);
        conn.on('open', () => { clearTimeout(timer); resolve(); });
        conn.on('error', () => fail('blocked'));
        conn.on('close', () => fail('blocked'));
      });
    } catch (e) {
      conn.close();
      throw e;
    } finally {
      p.off('error', onerror);
    }
    return conn;
  }

  async function dialRelay(i) {
    let relay = relays[i];
    if (!relay?.ready) {
      relay = new Relay(RELAYS[i], code, 'guest');
      relays[i] = relay;
      try {
        await relay.open();
      } catch {
        relay.close();
        throw failure('offline');
      }
    }
    return relay.connect();
  }

  // Se présente à l'hôte ; son premier message vaut accueil.
  const greet = conn => new Promise((resolve, reject) => {
    const mine = new Link(conn);
    const timer = setTimeout(() => {
      reject(failure('notfound'));
      conn.close();
    }, WELCOME_TIMEOUT);
    const drop = () => {
      clearTimeout(timer);
      mine.gone = true;
      reject(failure('blocked'));
      if (link === mine) lose();
    };
    conn.on('close', drop);
    conn.on('error', drop);
    conn.on('data', m => {
      if (closed || mine.gone || !isMessage(m)) return;
      mine.heard = Date.now();
      if (m.t === 'bye') {
        if (link === mine) onBye();
        return;
      }
      if (m.t !== 'msg') return;
      if (link !== mine) {
        clearTimeout(timer);
        link = mine;
        set('open');
        resolve();
      }
      onMessage(m.d);
    });
    if (closed) conn.close();
    else mine.raw({ t: 'hello', d: hello });
  });

  async function seek() {
    if (seeking) return;
    seeking = true;
    const ways = [dialDirect, ...RELAYS.map((_, i) => () => dialRelay(i))];
    while (!closed && !link) {
      const seen = [];
      for (const w of new Set([way, ...ways.keys()])) {
        try {
          note(w, 'essai');
          await greet(await ways[w]());
          way = w;
          note(w, 'ok');
          break;
        } catch (e) {
          seen.push(e.status ?? 'offline');
          note(w, { notfound: 'hôte absent', blocked: 'bloqué' }[e.status] ?? 'injoignable');
        }
        if (closed || link) break;
      }
      if (closed || link) break;
      if (status !== 'lost') set(['notfound', 'blocked', 'offline'].find(s => seen.includes(s)) ?? 'offline');
      await sleep(RETRY);
    }
    seeking = false;
    // Coupure survenue juste après l'accueil : on repart.
    if (!closed && !link) seek();
  }

  const stop = heartbeat(() => {
    if (!link) return;
    if (link.silent || !link.open) lose();
    else link.raw({ t: 'ping' });
  });
  seek();

  return {
    send(msg) {
      if (!link?.open) return false;
      link.send(msg);
      return true;
    },
    destroy() {
      link?.raw({ t: 'bye' });
      closed = true;
      stop();
      setTimeout(() => {
        peer?.destroy();
        for (const r of relays) r?.close();
      }, 500);
    },
  };
}
