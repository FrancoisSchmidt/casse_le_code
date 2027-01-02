// Règles illustrées. Les exemples utilisent les vraies tuiles et le vrai moteur du jeu :
// les réponses affichées sont donc toujours celles que donnerait une partie.
import { QUESTIONS, LETTERS, COLOR_NAMES, formatAnswer, fullDeck } from './engine.js';

const hand = s => s.split(' ').map(x => ({ n: Number(x[0]), c: x[1] }));
const tile = (t, letter, mark = '') => `<div class="slot"><div class="tile ${t ? t.c : 'hidden'} ${mark}"
  ${t ? `title="${t.n} ${COLOR_NAMES[t.c]}"` : ''}>${t ? t.n : '?'}</div>${letter ? `<small>${letter}</small>` : ''}</div>`;
const tiles = (list, marks = []) =>
  `<div class="tiles small">${list.map((t, i) => tile(t, LETTERS[i], marks.includes(i) ? 'active' : '')).join('')}</div>`;
const figure = (content, caption) => `<figure>${content}<figcaption>${caption}</figcaption></figure>`;
const section = (title, body, open = false) =>
  `<details ${open ? 'open' : ''}><summary>${title}</summary><div>${body}</div></details>`;

const SAMPLE = hand('2b 3b 4n 7n 7b');
const answerFor = (q, choice) => formatAnswer(q.id, q.answer(SAMPLE, choice), choice);
const ask = (id, choice) => {
  const q = QUESTIONS.find(x => x.id === id);
  const value = q.answer(SAMPLE, choice);
  const marks = ['positions', 'groupes'].includes(q.type) ? value.flat() : [];
  return figure(
    `<div class="card">${q.text}</div>${tiles(SAMPLE, marks)}`,
    `${choice ? `On choisit le ${choice}. ` : ''}Réponse : <b>${answerFor(q, choice)}</b>`,
  );
};

// Une case du carnet, telle qu'elle apparaît en jeu.
const noteCell = (text, tint, states = {}) => `<div class="cell ${tint}">
  <input value="${text}" readonly tabindex="-1" aria-hidden="true">
  <div class="dots">${['n', 'v', 'b'].map(c => `<span class="dot ${c} ${states[c] ?? ''}"></span>`).join('')}</div></div>`;

const deckRow = color => {
  const fives = fullDeck().filter(t => t.n === 5);
  return Array.from({ length: 10 }, (_, n) => tile(n === 5 ? fives[0] : { n, c: color })).join('');
};

export function rulesHtml() {
  return `
    <h2 tabindex="-1" autofocus>Règles du jeu</h2>
    ${section('🎯 Le but', `
      <p>Chaque joueur cache une suite de tuiles derrière son paravent. Pose des questions, recoupe les réponses et sois le premier à trouver le code secret : <b>les bons numéros, avec les bonnes couleurs</b>.</p>
      <ul>
        <li><b>À 2 joueurs</b>, le code à trouver est celui de ton adversaire.</li>
        <li><b>À 3 ou 4 joueurs</b>, c’est le code posé face cachée au centre de la table.</li>
      </ul>
      ${figure(`${tiles([null, null, null, null, null])}<div class="arrow">⬇</div>${tiles(hand('0b 3n 5v 6b 9n'))}`,
        'Au début tu ne vois rien ; à la fin, tu dois connaître chaque tuile.')}`, true)}

    ${section('🔢 Les 20 tuiles', `
      <p>Chaque chiffre de 0 à 9 existe en deux exemplaires : un <b>noir</b> et un <b>blanc</b>. Exception : les deux <b>5</b> sont <b>verts</b>.</p>
      ${figure(`<div class="tiles small deck">${deckRow('n')}${deckRow('b')}</div>`, 'Toutes les tuiles du jeu.')}
      <p>Les tuiles sont toujours rangées <b>du plus petit au plus grand</b>, de gauche à droite. Si un chiffre est présent deux fois, <b>le noir se place à gauche du blanc</b>. Chaque position porte une lettre, de A à E.</p>
      ${figure(tiles(hand('1b 4n 4b 5v 8n'), [1, 2]), 'Deux 4 : le noir en B, le blanc en C. Le jeu range les tuiles pour toi.')}
      <p>Cet ordre est un indice précieux : si B est un 4, alors A vaut 4 ou moins, et C vaut 4 ou plus.</p>`)}

    ${section('🎲 La mise en place', `
      <table>
        <tr><th>Joueurs</th><th>Tuiles chacun</th><th>Au centre</th><th>Qui répond ?</th></tr>
        <tr><td>2</td><td>5</td><td>aucune</td><td>l’adversaire</td></tr>
        <tr><td>3</td><td>5</td><td>5 cachées</td><td>les deux autres</td></tr>
        <tr><td>4</td><td>4</td><td>4 cachées</td><td>tout le monde, toi compris</td></tr>
      </table>
      <p>À 2 joueurs, les 10 tuiles restantes sont écartées : personne ne sait lesquelles.</p>
      <p>Six cartes Question sont visibles. Le premier joueur est tiré au sort.</p>`)}

    ${section('▶️ Ton tour', `
      <p>À ton tour, fais <b>une seule</b> de ces deux actions :</p>
      <ol>
        <li><b>Poser une question.</b> Choisis une des cartes visibles. Le jeu donne la réponse exacte, et <b>tout le monde la voit</b>. La carte est ensuite retirée et remplacée par une nouvelle : chaque question ne sert qu’une fois.</li>
        <li><b>Proposer un code.</b> Annonce toutes les tuiles, avec leurs couleurs.</li>
      </ol>
      <p>Puis c’est au joueur suivant.</p>
      <p class="tip">💡 Une carte que tu laisses peut servir à ton adversaire au tour suivant.</p>`)}

    ${section('❓ Les questions, avec exemples', `
      <p>Pour tous les exemples, le joueur interrogé possède ces tuiles :</p>
      ${figure(tiles(SAMPLE), 'La main de l’exemple.')}
      <h3>Où se trouve un numéro ?</h3>
      <p>La réponse donne les positions, jamais la couleur. Quand la carte propose deux numéros, tu en choisis <b>un seul</b>.</p>
      ${ask('ou-67', 7)}
      <h3>Tuiles voisines de même couleur</h3>
      <p>On annonce chaque groupe, sans dire de quelle couleur il s’agit. Deux 5 voisins comptent : ils sont verts tous les deux.</p>
      ${ask('couleurs')}
      <h3>Tuiles voisines qui se suivent</h3>
      <p>Les numéros doivent augmenter de 1 exactement. Deux chiffres identiques ne se suivent pas.</p>
      ${ask('suites')}
      <h3>Sommes et quantités</h3>
      <p>La réponse est un simple nombre. Les 5 verts ne sont <b>ni noirs ni blancs</b>, et le 0 est <b>pair</b>.</p>
      ${ask('gauche')}
      <h3>Toutes les cartes</h3>
      <p>Les ${QUESTIONS.length} cartes du jeu, et la réponse pour la même main :</p>
      <table class="cards-list">${QUESTIONS.map(q => {
        const choice = q.choices?.find(c => SAMPLE.some(t => t.n === c)) ?? q.choices?.[0];
        return `<tr><td>${q.text}${q.fiveOnly ? ' <small>(absente à 4 joueurs)</small>' : ''}</td><td>${answerFor(q, choice)}</td></tr>`;
      }).join('')}</table>`)}

    ${section('🧠 Un exemple de déduction', `
      <p>Tu as le <b>1 noir</b> dans ta main. Tu demandes la somme des 3 tuiles les plus à gauche. Réponse : <b>1</b>.</p>
      <p>Trois tuiles qui font 1, ce ne peut être que 0 + 0 + 1. Les deux 0 sont donc là, le noir en premier. Et puisque le 1 noir est chez toi, l’autre est forcément blanc :</p>
      ${figure(tiles([...hand('0n 0b 1b'), null, null], [0, 1, 2]), 'Une seule question, trois tuiles trouvées.')}
      <p class="tip">💡 Commence toujours par éliminer tes propres tuiles : personne d’autre ne peut les avoir.</p>`)}

    ${section('🔓 Proposer un code', `
      <p>Tout doit être exact. Une seule couleur fausse suffit à rater, et le jeu <b>ne dit pas</b> où est l’erreur.</p>
      ${figure(`<p>Ta proposition</p>${tiles(hand('1n 3b 5v 6n 8b'), [3])}<p>Le vrai code</p>${tiles(hand('1n 3b 5v 6b 8b'), [3])}`,
        '❌ Raté : le 6 était blanc.')}
      <ul>
        <li><b>À 2 joueurs</b>, une erreur te coûte seulement ton tour. Tu pourras réessayer.</li>
        <li><b>À 3 ou 4 joueurs</b>, tu n’as <b>qu’une tentative</b>. Si tu te trompes, tu ne joues plus, mais tes tuiles servent encore à répondre.</li>
      </ul>`)}

    ${section('🏁 La fin de partie', `
      <h3>À 2 joueurs</h3>
      <ul>
        <li>Si le <b>second</b> joueur trouve, il gagne aussitôt.</li>
        <li>Si le <b>premier</b> joueur trouve, l’autre a une dernière chance : il doit proposer un code. S’il réussit, c’est une égalité.</li>
      </ul>
      <h3>À 3 ou 4 joueurs</h3>
      <ul>
        <li>Quand quelqu’un trouve, on termine le tour de table pour que chacun ait joué autant de fois. Tous ceux qui ont trouvé gagnent.</li>
        <li>Si tout le monde s’est trompé, personne ne gagne.</li>
      </ul>
      <p>Dans tous les cas, si la dernière carte Question est jouée, la partie s’arrête sans vainqueur.</p>`)}

    ${section('⏱ Le temps par tour', `
      <p>En multijoueur, l’hôte peut limiter le temps de chaque tour dans le salon. À deux sur le même téléphone, le choix se fait avant de commencer. Le temps écoulé, le tour passe au joueur suivant.</p>
      <p>Un signal sonore te prévient quand il te reste 10 secondes. Le bouton 🔔 coupe les sons.</p>
      <p>Quand un joueur trouve le code, ceux qui peuvent encore proposer le leur ont deux fois plus de temps.</p>`)}

    ${section('📝 Le carnet de notes', `
      <p>Le carnet est privé : personne d’autre ne le voit. Sous chaque chiffre, les pastilles indiquent les couleurs possibles.</p>
      ${figure(`<div class="note-demo">
          <div>${noteCell('2', 'n', { n: 'maybe' })}<small>2 noir, sûr</small></div>
          <div>${noteCell('3/4', '', { n: 'maybe', b: 'maybe' })}<small>3 ou 4, noir ou blanc</small></div>
          <div>${noteCell('7', 'b', { n: 'no', v: 'no' })}<small>7, ni noir ni vert</small></div>
        </div>`, 'Cadre jaune : possible. Croix : exclue. La case se colore quand il ne reste qu’une couleur.')}
      <ul>
        <li><b>Sur téléphone</b>, touche une case pour ouvrir le pavé de chiffres et de couleurs.</li>
        <li><b>Sur ordinateur</b>, écris dans la case et clique sur les pastilles.</li>
        <li>En haut, touche un chiffre pour le <b>barrer</b>, une deuxième fois pour le <b>repérer</b>. Tes propres tuiles sont déjà barrées.</li>
        <li>« Proposer un code » reprend tes notes automatiquement.</li>
        <li><b>À deux sur le même téléphone</b>, chacun a son carnet. Note ce que tu as appris avant de passer le téléphone.</li>
      </ul>`)}
    <div class="rules-close"><button class="primary" data-do="close">Fermer</button></div>`;
}
