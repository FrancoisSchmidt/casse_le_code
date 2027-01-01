# Casse le code

Jeu de déduction à base de tuiles chiffrées, pour un usage personnel. Nom, visuels et textes sont originaux.

Inspiré des règles de « Break the Code », de Ryohei Kurahashi (édité par IELLO). Projet personnel non officiel.

## Modes

- **Duel contre l'IA** : trois niveaux.
- **Multijoueur (2 à 4)** : l'hôte crée la partie, les autres scannent le QR code ou tapent le code à 5 caractères.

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

- Le multijoueur est en pair à pair (PeerJS) : une connexion Internet est nécessaire et **l'hôte doit garder sa page ouverte**.
- Certains réseaux (4G, Wi-Fi d'entreprise) bloquent le pair à pair : mettre tout le monde sur le même Wi-Fi.

## Fichiers

| Fichier | Rôle |
|---|---|
| `js/engine.js` | Règles et cartes Question |
| `js/ai.js` | IA |
| `js/net.js` | Réseau |
| `js/rules.js` | Règles illustrées |
| `js/main.js` | Interface |
| `css/style.css` | Apparence |
