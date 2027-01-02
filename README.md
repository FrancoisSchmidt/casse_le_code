# Casse le code

Jeu de déduction à base de tuiles chiffrées, pour un usage personnel. Nom, visuels et textes sont originaux.

Inspiré des règles de « Break the Code », de Ryohei Kurahashi (édité par IELLO). Projet personnel non officiel.

## Modes

- **Duel contre l'IA** : trois niveaux. On peut revenir à l'accueil et reprendre la partie plus tard, sur le même appareil et le même navigateur.
- **À deux sur le même téléphone** : chacun joue à son tour, avec un écran d'attente qui cache les codes et un carnet par joueur. Aucune connexion entre appareils.
- **Multijoueur (2 à 4)** : l'hôte crée la partie, les autres scannent le QR code ou tapent le code à 5 caractères. En fin de partie, chacun peut proposer une revanche : elle commence quand tous les joueurs restés l'ont acceptée.

## Temps par tour

L'hôte choisit dans le salon (ou en fin de manche), et à deux sur le même téléphone, le choix se fait avant de commencer : sans limite, 30 s, 1 ou 2 min, ou une durée libre de 10 s à 60 min. Le temps écoulé, le tour passe au joueur suivant. Un signal sonore prévient le joueur quand il lui reste 10 secondes. Quand un code exact a été proposé, les joueurs qui peuvent encore jouer ont le double du temps. Sur un seul téléphone, le temps ne compte ni pendant le passage du téléphone, ni pendant la prise de notes après le coup, ni quand on quitte la page. Le temps s'arrête si personne ne joue pendant deux tours de table.

## Mise en ligne sur GitHub Pages

1. Créer un dépôt sur GitHub et y pousser ce dossier.
2. Dans le dépôt : **Settings → Pages → Build and deployment**, choisir **Deploy from a branch**, puis la branche poussée et le dossier `/ (root)`.
3. Ouvrir l'adresse affichée (`https://<pseudo>.github.io/<dépôt>/`).

## Tester en local

```
python -m http.server 8765
```

Puis ouvrir http://localhost:8765. Ouvrir `index.html` par double-clic ne fonctionne pas (modules JavaScript).

## Bon à savoir

- Une connexion Internet est nécessaire et **l'hôte doit garder sa page ouverte**.
- Les appareils communiquent directement (WebRTC, mis en relation par [PeerJS](https://peerjs.com)). Si le réseau bloque cette liaison, le jeu passe au bout de quelques secondes par un relais public gratuit (MQTT : EMQX, puis HiveMQ), avec des messages chiffrés par une clé tirée du code de la partie.

- À chaque mise en ligne, le jeu détecte la nouvelle version et se met à jour tout seul. Tous les appareils d'une partie doivent avoir la même version ; sinon, un message demande de recharger la page. Tout nouveau fichier est à ajouter à la liste `FILES` d'`index.html`.

## Fichiers

| Fichier | Rôle |
|---|---|
| `js/engine.js` | Règles et cartes Question |
| `js/ai.js` | IA |
| `js/net.js` | Connexion entre appareils |
| `js/relay.js` | Relais de secours |
| `js/rules.js` | Règles illustrées |
| `js/main.js` | Interface |
| `css/style.css` | Apparence |
| `vendor` | PeerJS 1.5.5 et qrcode-generator 2.0.4 (licence MIT) |
