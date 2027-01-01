// Multijoueur pair à pair (PeerJS / WebRTC) : l'hôte fait autorité, les invités envoient leurs actions.
const PREFIX = 'chiffra-jeu-';
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export const newCode = () => {
  const r = crypto.getRandomValues(new Uint8Array(5));
  return [...r].map(x => ALPHABET[x % ALPHABET.length]).join('');
};

function makePeer(id) {
  if (!window.Peer) throw new Error('La bibliothèque réseau n’a pas pu être chargée (connexion Internet ?).');
  return id ? new window.Peer(id) : new window.Peer();
}

export function hostRoom(code, { onReady, onMessage, onClose, onError }) {
  const peer = makePeer(PREFIX + code);
  let retry;
  peer.on('open', () => onReady?.());
  peer.on('connection', conn => {
    conn.on('data', data => onMessage(conn, data));
    conn.on('close', () => onClose(conn));
  });
  peer.on('disconnected', () => {
    if (!peer.destroyed) retry = setTimeout(() => !peer.destroyed && peer.reconnect(), 1500);
  });
  peer.on('error', err => onError(err));
  return {
    destroy() {
      clearTimeout(retry);
      peer.destroy();
    },
  };
}

// L'invité se reconnecte tout seul (téléphone mis en veille, réseau instable…).
export function joinRoom(code, { hello, onMessage, onState, onError }) {
  let peer, conn, timer, stopped = false;
  const later = () => {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(open, 2500);
  };
  function open() {
    if (stopped) return;
    clearTimeout(timer);
    peer?.destroy();
    const current = makePeer();
    peer = current;
    const stale = () => stopped || peer !== current;
    current.on('open', () => {
      conn = current.connect(PREFIX + code, { reliable: true });
      conn.on('open', () => {
        clearTimeout(timer);
        onState(true);
        conn.send(hello);
      });
      conn.on('data', d => !stale() && onMessage(d));
      conn.on('close', () => {
        if (stale()) return;
        onState(false);
        later();
      });
    });
    current.on('error', err => {
      if (stale()) return;
      onState(false);
      onError(err);
      later();
    });
    // Si rien ne s'ouvre, on retente.
    timer = setTimeout(open, 10000);
  }
  open();
  return {
    send(msg) {
      if (!conn?.open) return false;
      conn.send(msg);
      return true;
    },
    destroy() {
      stopped = true;
      clearTimeout(timer);
      peer?.destroy();
    },
  };
}
