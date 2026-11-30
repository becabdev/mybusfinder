# My Bus Finder Network Plugins

Un fichier `.mbf` est un manifeste JSON UTF‑8 partageable, de 16 Kio au maximum. Le Studio le télécharge sous le type MIME `application/vnd.mybusfinder.network+json`. L’import se fonde sur l’extension, le décodage UTF‑8, la signature logique et la version du format. Le type MIME déclaré par le navigateur peut varier selon le système.

- [Schéma JSON v1](mbf-v1.schema.json)
- [Exemple statique](statique.mbf)
- [Exemple GTFS et GTFS-RT](temps-reel.mbf)

Les URL des exemples sont fictives. Remplacez-les par les URL directes des fichiers de votre opérateur avant de tester ou d’installer le plugin.

## Manifeste v1

| Propriété | Type et contraintes | Valeur par défaut |
|---|---|---|
| `format` | **Obligatoire**, chaîne exacte `MyBusFinderNetworkPlugin` | |
| `formatVersion` | **Obligatoire**, entier `1` | |
| `pluginVersion` | **Obligatoire**, trois entiers décimaux sans zéros initiaux, 24 caractères au plus | |
| `id` | **Obligatoire**, identifiant de type DNS inversé en minuscules, 80 caractères au plus. Il reste fixe après installation. | |
| `metadata.name` | **Obligatoire**, 100 caractères au plus | |
| `metadata.description`, `author`, `license`, `attribution` | Texte, respectivement 600, 100, 80 et 300 caractères maximum | Facultatif |
| `metadata.website`, `dataLicense` | URL du site officiel et de la licence des données | Facultatif |
| `network` | **Obligatoire**, objet. Un objet vide est accepté. | |
| `network.shortName`, `city`, `region` | Texte, respectivement 20, 100 et 100 caractères maximum | Facultatif |
| `network.country`, `language`, `timezone` | Code pays de deux lettres majuscules, étiquette de langue, nom de fuseau IANA | Fuseau de l’agence GTFS, ou fuseau à renseigner si les agences diffèrent |
| `network.defaultColor`, `defaultTextColor`, `routeColor` | Couleurs hexadécimales `#RRGGBB` | `#2563EB`, `#FFFFFF`, couleur principale |
| `network.logo` | URL directe d’un PNG de 256 Kio maximum et de 512 × 512 pixels maximum | Monogramme |
| `network.map` | Objet avec `latitude` de −85 à 85, `longitude` de −180 à 180, `zoom` entier de 6 à 19 | Cadrage sur les arrêts si le centre est omis. Zoom 12 si seul le zoom est omis. |
| `feeds.gtfs.url` | **Obligatoire**, URL directe du ZIP statique | |
| `feeds.gtfs.refreshInterval`, `encoding` | Entier de 1 800 à 86 400 secondes, `utf-8` ou `windows-1252` | 3 600, UTF‑8 |
| `feeds.gtfsRealtime` | Objet avec `vehiclePositions`, `tripUpdates`, `serviceAlerts` ou `combined` au choix | Facultatif |
| `feeds.gtfsRealtime.*` | `enabled` booléen, `url` requise si actif, `refreshInterval` entier de 15 à 300 secondes. `combined.entities` est une liste unique et non vide parmi les trois types. | Actif pour une entrée déclarée. 30 secondes, ou 60 pour les alertes dédiées. |
| `options.positionPrediction`, `routeShapes`, `preferGtfsColors` | Booléens. Les options de prédiction et de tracés s’appliquent lorsque les données correspondantes existent. | `true` |
| `options.tripIdPrefix`, `routeIdPrefix`, `stopIdPrefix`, `vehicleIdPrefix` | Préfixes littéraux de 32 caractères maximum (`A–Z a–z 0–9 : . _ -`). Le préfixe est retiré des identifiants temps réel avant l’appariement. | Facultatif |
| `compatibility.minimumPluginFormatVersion` | Entier `1` en v1 | `1` |

Les champs inconnus et les types inattendus sont refusés. Le validateur vérifie aussi les fuseaux disponibles dans le navigateur, les caractères de contrôle et les restrictions d’URL. Les manifestes exportés incluent les valeurs par défaut. `pluginVersion` correspond à la révision publiée par l’auteur. `formatVersion` identifie le schéma. La lecture d’une future version devra commencer par son propre validateur avant toute migration vers la représentation interne. Une version inconnue produit une erreur explicite. L’identifiant et l’auteur déclaré ne prouvent pas la provenance du fichier.

## Créer, installer et mettre à jour

Dans **Paramètres → Mes réseaux personnalisés**, ouvrez **Créer un réseau** ou importez un fichier `.mbf`. Vous pouvez aussi déposer le fichier sur la fenêtre du gestionnaire. Pour créer manuellement un plugin, copiez l’exemple statique, choisissez un nouvel identifiant, remplacez les URL et enregistrez le JSON avec l’extension `.mbf`.

Le Studio permet de choisir le centre sur la carte ou de reprendre les informations du GTFS. **Vérifier les sources** affiche les agences, fuseaux, périodes de service, tracés, statistiques, types de véhicules GTFS, couleurs, horodatages et résultats d’appariement statique/temps réel. Les erreurs du GTFS statique bloquent l’installation. Les problèmes temporaires du temps réel sont signalés séparément. Un instantané vide et frais peut être opérationnel.

L’export fonctionne à partir d’un manifeste structurellement valide. L’installation nécessite BecabConnect, la validation du ZIP de la configuration affichée et une confirmation. Une nouvelle version portant le même identifiant affiche les changements à confirmer, y compris une éventuelle modification d’auteur. Une réimportation identique ne crée pas de doublon. Les plugins installés apparaissent dans « Mes réseaux ». Leurs véhicules, arrêts et horaires sont proposés dans les zones qu’ils desservent lorsqu’ils sont activés. La désactivation conserve les préférences. La désinstallation du réseau supprime aussi ses préférences et favoris sur le compte.

## Sources, restrictions et compatibilité

- Les sources sont des URL **HTTPS publiques et directes** sur un nom DNS, sans port explicite, identifiants, paramètres ni fragment. Le navigateur exige CORS et refuse les redirections. Les requêtes sont envoyées sans cookies, authentification ou référent HTTP. Les proxys PHP des réseaux officiels conservent leurs URL fixes.
- Le GTFS travaille avec `agency.txt`, `routes.txt`, `stops.txt`, `trips.txt`, `stop_times.txt` et `calendar.txt` ou `calendar_dates.txt`. Les fichiers pourront être à la racine ou dans un dossier unique. Les formes et fréquences sont facultatives. Plusieurs agences peuvent partager un même fuseau horaire de service. Un seul fuseau s’applique à l’ensemble des horaires.
- Le ZIP peut utiliser les méthodes stockée ou DEFLATE. Le worker vérifie la taille déclarée et réelle, le CRC, les colonnes nécessaires et les références GTFS. Il traite au plus 256 entrées d’archive, 32 Mio compressés, 40 Mio par fichier décompressé, 64 Mio au total pour les tables reconnues, 450 000 lignes par table et 100 000 courses. Les fréquences sont limitées à 96 plages par course et à 200 000 départs générés sur l’ensemble du flux. Le navigateur doit prendre en charge `DecompressionStream('deflate-raw')` pour les ZIP compressés.
- Le GTFS-RT utilise le schéma Protocol Buffers embarqué, en instantané complet, jusqu’à 2 Mio et 12 000 entités par réponse. Le type dédié actif a priorité sur le flux combiné pour la même capacité. Les règles existantes de fraîcheur (90 secondes pour les positions et les courses et 600 pour les alertes) et l’animation TimeFeels s’appliquent. Les tracés affichés et les tracés par course sont plafonnés pour préserver les performances.
- Une source avec secret, en-tête personnalisé ou paramètre d’authentification nécessite une évolution dédiée. Les sources authentifiées et le stockage de secrets sont hors périmètre v1. N’incluez aucune clé dans le chemin d’une URL ni dans les champs libres.
- Les configurations MBF ne contiennent ni script, HTML exécutable ni expression régulière définie par l’utilisateur. Le navigateur charge les réseaux actifs à la demande selon la zone visible. Il détermine la couverture d’un plugin à partir de ses arrêts GTFS, y compris si le manifeste ne précise pas de centre de carte. L’état d’un réseau communautaire est séparé du catalogue officiel par le préfixe interne `mbf:`. Les flux GTFS ne sont jamais transférés vers BecabConnect.
- Les horaires et alertes d’un réseau privé s’ouvrent depuis l’application, en conservant le contexte de compte et la source du réseau actif. La base officielle des modèles de véhicules, le suivi des services et les signalements publics ne s’appliquent pas aux plugins.

## BecabConnect et exploitation

Firebase Auth fournit l’UID. Firestore conserve jusqu’à 20 documents par compte, aux emplacements `mbfPluginAccounts/{uid}/networks/{0...19}`. Un document contient un manifeste validé, l’état d’activation, une identité d’installation, une révision, la date de modification et les préférences. La position de carte et les catégories de favoris sont privées. Les favoris sont plafonnés à 100 par catégorie et à 24 000 caractères par valeur stockée. Le Studio conserve un brouillon par compte ou pour le mode invité, dans le stockage local de cet appareil.

Une seule écoute par compte synchronise la liste. Une installation lit les 20 emplacements en transaction pour choisir une place libre et éviter une double installation concurrente. Les modifications et suppressions vérifient l’identité et la révision du document. Une préférence modifie uniquement sa catégorie. Une écriture concurrente sur la même catégorie est refusée si sa valeur a changé. Les opérations du compte requièrent une connexion. Une session ouverte peut conserver les derniers manifestes en mémoire pendant une coupure, et le formulaire reste ouvert après un échec. Le ZIP bénéficie du cache HTTP du fournisseur et son index est conservé en mémoire tant que le réseau reste actif. La carte, les horaires et les alertes partagent cette source dans la session. Il n’y a aucun stockage mutualisé côté serveur.

Avant activation sur BecabConnect, fusionnez le bloc `match /mbfPluginAccounts/{uid}/networks/{slot}` de l’[exemple de règles](firestore.rules) dans le ruleset réel. Vérifiez l’absence de règles générales qui accorderaient un droit plus large sur le même chemin, puis testez les règles combinées sur un projet de préproduction. Le fichier fourni seul est adapté à l’émulateur des plugins. Il ne contient pas les droits des collections existantes. Si BecabConnect implémente la suppression d’un compte, incluez la suppression récursive de `mbfPluginAccounts/{uid}` dans ce flux, y compris les sous-collections.

Le [Store communautaire](STORE.md) publie des copies distinctes des manifestes privés, conserve les versions et permet de les installer depuis BecabConnect. Le guide couvre les fonctions Firebase, les index, les règles et la mise en production.

### Accès au Store depuis Nightly

Le Store autorise par défaut `https://mybusfinder.fr`, `https://www.mybusfinder.fr` et `https://nightly.mybusfinder.fr`. Si `MBF_STORE_ORIGINS` est déjà défini dans `functions/plugin-store/.env` ou `functions/plugin-store/.env.<projet>`, ajoutez l’origine Nightly à la liste avant le déploiement. Pour les émulateurs, vérifiez aussi `functions/plugin-store/.env.local` s’il existe.

Après la fusion et le déploiement des règles et index BecabConnect, déployez le codebase du Store.

```sh
firebase deploy --config firebase.store.json --project mybusfinder-becabdev --only functions:mbf-store
```

Le prévol HTTP `OPTIONS` envoyé depuis Nightly doit répondre `204` avec `Access-Control-Allow-Origin: https://nightly.mybusfinder.fr`. Si l’URL de la fonction renvoie `404`, vérifiez le projet, la région et le nom de la fonction déployée.

## Tests locaux

Lancez les tests Node avec Node.js 24 ou ultérieur.

```sh
node --test --test-isolation=none tests/*.test.cjs
```

Le test navigateur utilise Brave ou Chromium, Python avec `websocket-client`, OpenSSL et les SDK Firebase compat de la version chargée par `app/index.html`. Démarrez les émulateurs Auth sur `127.0.0.1:19014` et Firestore sur `127.0.0.1:19015` avec le projet fictif `demo-mbf-plugins`. Le test charge les règles de cette page dans l’émulateur Firestore et intercepte l’initialisation Firebase de l’application pour la brancher sur les deux émulateurs. Les ports locaux 19018 et 19019 doivent être libres.

```sh
MBF_FIREBASE_SDK=/chemin/vers/les-trois-scripts-compat python3 tests/network-plugins-browser.py
```

Le test sert les flux GTFS et GTFS-RT depuis un hôte HTTPS de test redirigé vers la boucle locale du navigateur. Il vérifie la création, l’import invalide et incompatible, l’export, la réimportation, la confirmation, les horaires, la prédiction, le scénario statique, les changements rapides de réseau, la synchronisation, la coupure réseau, les conflits entre sessions et l’isolation entre comptes. Les identifiants de compte sont générés pour les tests et restent dans l’émulateur.
