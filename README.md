# MADO PERSONAL AI

Assistant conversationnel WhatsApp basé sur Baileys et Google Gemini.

## Fonctionnement

- Répond automatiquement aux messages privés entrants.
- Répond dans les groupes uniquement lorsque le compte connecté est mentionné.
- Utilise Gemini pour produire des réponses naturelles en français.
- Conserve un historique court par conversation.
- Ne répond pas aux messages envoyés par le compte lui-même.
- Ne publie aucune clé API ni session WhatsApp dans Git.

## Prérequis

- Node.js 22 ou supérieur.
- Une clé API Google Gemini.
- Un numéro WhatsApp que vous êtes autorisé à connecter.
- Pour un hébergement permanent : un service worker avec stockage persistant.

## Configuration locale

1. Clonez le dépôt.
2. Installez les dépendances avec `npm install`.
3. Copiez `.env.example` vers `.env`.
4. Renseignez `GEMINI_API_KEY` et `PAIRING_NUMBER` dans `.env`.
5. Lancez `npm start`.
6. Saisissez le code d'association affiché dans WhatsApp : **Appareils connectés → Associer un appareil → Associer avec un numéro de téléphone**.

Le dossier de session doit être conservé entre les redémarrages. Ne partagez jamais le code d'association.

## Déploiement Render

Le fichier `render.yaml` décrit un service worker avec disque persistant.

1. Importez ce dépôt dans Render via **New → Blueprint**.
2. Ajoutez les variables secrètes `GEMINI_API_KEY` et `PAIRING_NUMBER` dans les paramètres du service.
3. Déployez le service.
4. Ouvrez les logs et récupérez le code d'association.
5. Associez le compte WhatsApp depuis le téléphone.
6. Attendez le journal `MADO PERSONAL AI CONNECTED SUCCESSFULLY`.

Le disque persistant est nécessaire pour conserver les identifiants WhatsApp et l'historique après redémarrage. Un hébergement qui suspend les processus ou efface le disque ne convient pas à un bot WhatsApp toujours actif.

## Variables d'environnement

| Variable | Description |
| --- | --- |
| `GEMINI_API_KEY` | Clé API Google Gemini (secrète) |
| `PAIRING_NUMBER` | Numéro international sans le signe + |
| `BOT_NAME` | Nom affiché dans les journaux |
| `SESSION_DIR` | Dossier des identifiants WhatsApp |
| `DATA_FILE` | Fichier d'historique des conversations |
| `GEMINI_MODEL` | Modèle Gemini, par défaut `gemini-3.5-flash-lite` |

## Sécurité et limites

- Ne mettez jamais `.env`, `session/` ou les fichiers de données dans Git.
- Révoquez toute clé API qui aurait été publiée accidentellement et créez-en une nouvelle.
- Le bot rédige des réponses dans le style demandé, mais ne doit pas inventer les informations personnelles, actions ou engagements de son propriétaire.
- Si quelqu'un demande explicitement s'il parle à une IA, le bot doit répondre honnêtement.
- Baileys est une bibliothèque non officielle ; utilisez-la de manière responsable et respectez les règles WhatsApp.

## Licence

MIT
