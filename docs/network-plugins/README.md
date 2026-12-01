# Format MBF 2 — réseaux, véhicules et packs My Bus Finder

My Bus Finder fonctionne comme un moteur universel : il ne connaît aucun réseau à l’avance. Chaque réseau est décrit par un document `.mbf` (JSON UTF‑8). Plusieurs documents sont regroupés dans un **pack** installable en une seule opération. Les réseaux livrés avec l’application forment le pack officiel **My Bus Finder Base**. Ils passent par le même chargeur et les mêmes validateurs que les packs communautaires.

- [Exemples réutilisables](exemples/) : réseau, véhicules, pack sous forme de dossier et archive `.mbfpack`
- [Schéma JSON v2](mbf-v2.schema.json) (aide à la saisie ; le validateur de l’application fait foi)
- [Schéma JSON v1](mbf-v1.schema.json) et exemples v1 ([statique](statique.mbf), [temps réel](temps-reel.mbf)), toujours acceptés
- [Règles Firestore des packs](firestore-packs.rules)

Les URL des exemples sont fictives.

## 1. Vue d’ensemble

| Type | Rôle | Taille maximale |
|---|---|---|
| `network` | Configuration d’un réseau : identité, apparence, flux GTFS et GTFS-RT, options | 16 Kio |
| `vehicles` | Propriétés des véhicules d’un ou plusieurs réseaux | 512 Kio, 500 profils, 5 000 véhicules |
| `pack` | Manifeste qui référence des documents `network` et `vehicles` | 32 Kio, 64 réseaux, 64 fichiers de véhicules |

Tous les documents version 2 partagent l’enveloppe suivante.

| Propriété | Contrainte |
|---|---|
| `formatVersion` | **Obligatoire**, entier `2` |
| `type` | **Obligatoire**, `network`, `vehicles` ou `pack` |
| `id` | **Obligatoire**, identifiant stable de type DNS inversé en minuscules (`org.exemple.reseau`), 80 caractères au plus. Les espaces `mybusfinder.*` et `becab.*` sont réservés. |
| `version` | **Obligatoire**, `MAJEUR.MINEUR.CORRECTIF` (version publiée par l’auteur) |
| `compatibility.minimumPluginFormatVersion` | Facultatif, `1` ou `2` (défaut `2`) |
| `compatibility.minimumAppVersion` | Facultatif, version minimale de My Bus Finder au format `AAAAMMJJ.N` (voir `build.js`). Un document trop récent est refusé avec un message explicite. |

Les propriétés inconnues, les types inattendus, les caractères de contrôle et de direction de texte sont refusés. Un `formatVersion` supérieur à 2 produit l’erreur « ce fichier nécessite une version plus récente de My Bus Finder ». Aucun champ n’est interprété comme du code : il n’existe ni script, ni HTML, ni expression régulière définie par l’utilisateur.

## 2. Document `network`

Le format reprend la structure de la version 1. Un fichier v1 se convertit en v2 en remplaçant `format`/`pluginVersion` par `type: "network"`/`version`.

| Propriété | Contrainte | Défaut |
|---|---|---|
| `metadata.name` | **Obligatoire**, 100 caractères | |
| `metadata.description`, `author`, `license`, `attribution` | 600, 100, 80 et 300 caractères | |
| `metadata.website`, `dataLicense` | URL HTTPS | |
| `network.shortName` | 20 caractères (monogramme) | Nom |
| `network.city`, `area`, `region` | Ville, zone géographique, région (100 caractères) | |
| `network.country`, `language`, `timezone` | Code pays ISO à deux lettres, étiquette de langue, fuseau IANA | Fuseau de l’agence GTFS |
| `network.defaultColor`, `defaultTextColor`, `routeColor` | `#RRGGBB` ou `#RRGGBBAA` | `#2563EB`, `#FFFFFF` |
| `network.logo` | URL HTTPS d’un PNG de 256 Kio et 512 × 512 pixels au plus | Monogramme |
| `network.map` | `latitude` −85…85, `longitude` −180…180, `zoom` entier 6…19 | Cadrage sur les arrêts |
| `network.coverage` | Jusqu’à 16 zones `[sud, ouest, nord, est]` utilisées pour découvrir le réseau avant le chargement de ses arrêts | Calculée à partir des arrêts |
| `network.nightly` | Booléen, réseau en préversion | `false` |
| `feeds.gtfs.url` | **Obligatoire**, URL du ZIP GTFS | |
| `feeds.gtfs.refreshInterval`, `encoding` | 1 800…86 400 s ; `utf-8` ou `windows-1252` | 3 600, `utf-8` |
| `feeds.gtfsRealtime.vehiclePositions`, `tripUpdates`, `serviceAlerts` | `{ "enabled", "url", "refreshInterval" }`, actualisation 15…300 s | 30 s, 60 s pour les alertes |
| `feeds.gtfsRealtime.combined` | Un seul flux qui transporte plusieurs types ; `entities` liste les types fournis | |
| `options.positionPrediction`, `routeShapes`, `preferGtfsColors` | Booléens | `true` |
| `options.tripIdPrefix`, `routeIdPrefix`, `stopIdPrefix`, `vehicleIdPrefix` | Préfixe littéral (32 caractères `A–Z a–z 0–9 : . _ -`) retiré des identifiants temps réel avant l’appariement avec le GTFS | |
| `links.ticketShop` | URL HTTPS de la billetterie (bouton « Boutique ») | |
| `vehicleDefinitions` | Chemins, dans le pack, des fichiers `vehicles` du réseau (8 au plus) | |

Propriétés réservées au pack officiel, refusées dans un fichier externe :

| Propriété | Rôle |
|---|---|
| `network.code` | Code interne historique (nom des bases locales de l’appareil) |
| `network.logoWhite`, `network.logo` en chemin relatif | Ressources servies par l’application |
| `feeds.geojson` | Tracés préparés par le proxy de l’application |
| `integrations.busTracker.networkId`, `integrations.database.networkId` | Identifiants des services liés (historique des véhicules) |
| Actualisation temps réel inférieure à 15 s | Flux servis par les proxys de l’application |

Les réseaux communautaires sont interrogés directement par le navigateur. Les sources doivent donc être des URL **HTTPS publiques** sur un nom DNS, sans port, identifiants ni fragment, avec CORS et sans redirection. Les requêtes partent sans cookie, en-tête d’authentification ni référent. Les limites du GTFS (ZIP de 32 Mio, tables bornées) et du GTFS-RT (2 Mio, 12 000 entités, instantané complet) restent celles de la version 1.

## 3. Document `vehicles`

Un fichier de véhicules enrichit un ou plusieurs réseaux sans modifier leur document `network`. Il peut être mis à jour indépendamment.

```json
{
  "formatVersion": 2,
  "type": "vehicles",
  "id": "org.example.citybus.vehicles",
  "version": "1.0.0",
  "networks": ["org.example.citybus"],
  "profiles": {
    "citaro-gnv": { "name": "Mercedes-Benz Citaro NGT", "manufacturer": "Mercedes-Benz", "model": "Citaro NGT",
      "propulsion": "cng", "features": { "naturalGas": true, "airConditioning": true } }
  },
  "vehicles": {
    "101": { "profile": "citaro-gnv", "commissioningYear": 2021, "aliases": ["CB-4101"] },
    "301": { "name": "Véhicule de réserve" }
  }
}
```

- `networks` (ou `networkId` pour un seul réseau) indique les réseaux décrits. Ce sont les identifiants des documents `network`, sans le préfixe interne `mbf:`.
- `profiles` regroupe les propriétés communes à une série. Un véhicule les reçoit par `profile` et peut en surcharger certaines.
- `vehicles` est indexé par l’identifiant attendu dans le flux temps réel : le **numéro de parc** (`vehicle.label`), à défaut l’identifiant du véhicule (`vehicle.id`). `aliases` liste les autres identifiants transmis par les flux (16 au plus). Un alias ne peut désigner qu’un seul véhicule.

Propriétés disponibles pour un profil ou un véhicule (toutes facultatives) :

| Propriété | Contrainte |
|---|---|
| `name` | Nom affiché (100) |
| `manufacturer`, `model` | Constructeur et modèle (80) |
| `propulsion` | `diesel`, `electric`, `hybrid`, `cng`, `hydrogen`, `biofuel`, `trolley`, `other` |
| `vehicleType` | `bus`, `minibus`, `midibus`, `articulated-bus`, `double-decker`, `coach`, `tram`, `trolleybus`, `train`, `metro`, `ferry`, `other` |
| `commissioningYear`, `length` | Année 1900…2100 ; longueur 2…40 m |
| `operator`, `depot` | Exploitant et dépôt (100) |
| `registration` | Immatriculation (20), uniquement si elle est publique et appropriée |
| `accessibility` | Booléens `wheelchair`, `ramp`, `lowFloor`, `audioAnnouncements`, `visualAnnouncements` |
| `features` | Booléens `electric`, `hybrid`, `naturalGas`, `usbChargers`, `airConditioning`, `heating` (badges de la fiche véhicule) |
| `livery` | `name`, `primaryColor`, `secondaryColor` (`#RRGGBB`) |
| `icon`, `thumbnail` | URL HTTPS d’une image |
| `photo` | `{ "url", "author", "license" }`, uniquement si la diffusion est autorisée |
| `properties` | Jusqu’à 32 propriétés libres (`nom`: texte, nombre ou booléen) |
| `fleetNumber` | Numéro de parc, s’il diffère de la clé |

**Aucune caractéristique inconnue ne doit être inventée.** Une propriété absente reste inconnue et n’est pas affichée. Un `false` explicite signifie « non ».

### Priorité entre données statiques et temps réel

| Information | Priorité |
|---|---|
| Numéro de parc | `vehicle.label` du flux, puis `fleetNumber`, puis la clé du véhicule trouvé par alias, puis `vehicle.id` |
| Immatriculation | `vehicle.license_plate` du flux s’il est présent, sinon `registration` |
| Accessibilité fauteuil | `wheelchair_accessible` du flux s’il est connu (accessible ou non accessible), sinon `accessibility.wheelchair` |
| Position, course, ligne, occupation, retards | Exclusivement temps réel |
| Modèle, motorisation, équipements, livrée, dépôt | Exclusivement statiques |

Une donnée statique ne remplace jamais une valeur temps réel valide.

Lorsque plusieurs fichiers décrivent le même réseau, le premier fichier listé fournit la valeur et les suivants complètent seulement les propriétés encore inconnues. Les index sont propres à chaque réseau : un même numéro dans deux réseaux ne crée pas de collision.

## 4. Document `pack`

```json
{
  "formatVersion": 2,
  "type": "pack",
  "id": "org.example.exempleville",
  "name": "Exempleville",
  "description": "Bus et tramway d’Exempleville.",
  "author": "Équipe CityBus",
  "version": "1.0.0",
  "license": "CC-BY-4.0",
  "icon": "https://example.org/exempleville/icone.png",
  "homepage": "https://example.org/exempleville",
  "networks": ["networks/org.example.citybus.mbf", "networks/org.example.citytram.mbf"],
  "vehicleDefinitions": [
    { "path": "vehicles/org.example.citybus.vehicles.mbf", "networks": ["org.example.citybus"] }
  ],
  "dependencies": [{ "id": "org.example.autrepack", "minimumVersion": "1.2.0" }],
  "compatibility": { "minimumPluginFormatVersion": 2, "minimumAppVersion": "20261201.1" },
  "update": { "url": "https://example.org/exempleville/exempleville.mbfpack" }
}
```

| Propriété | Contrainte |
|---|---|
| `name` | **Obligatoire**, 100 caractères |
| `networks` | **Obligatoire**, 1 à 64 chemins de documents `network` |
| `vehicleDefinitions` | Chemins de documents `vehicles`, ou objets `{ "path", "networks" }` qui associent le fichier à des réseaux sans modifier leurs documents |
| `description`, `author`, `license` | 600, 100 et 80 caractères |
| `icon`, `homepage` | URL HTTPS |
| `dependencies` | 8 au plus : `id` d’un autre pack, `minimumVersion` facultative. Les dépendances manquantes ou circulaires bloquent l’installation. |
| `update.url` | URL HTTPS d’une archive `.mbfpack` plus récente (bouton « Rechercher une mise à jour ») |

### Structure des fichiers et chemins

Les chemins sont **relatifs à la racine du pack**, avec au plus quatre niveaux. Chaque segment commence par une lettre ou un chiffre, et seuls `A–Z a–z 0–9 _ - .` sont admis. Les chemins absolus, `..`, `.`, `\` et les doublons sont donc impossibles. Un pack ne peut référencer que des documents `network` et `vehicles` : un pack imbriqué ou une auto-référence est refusé, ce qui exclut les références circulaires.

```text
exempleville/
├── pack.mbf
├── networks/
│   ├── org.example.citybus.mbf
│   └── org.example.citytram.mbf
└── vehicles/
    └── org.example.citybus.vehicles.mbf
```

### Distribution

Un pack se distribue de trois façons, importables en une seule opération depuis **Mes réseaux → Gérer les packs et réseaux personnalisés** :

1. L’archive `.mbfpack` : un ZIP qui contient `pack.mbf` à la racine ou dans un dossier unique, avec ses documents. C’est le format exporté par le Studio.
2. Le dossier du pack (« Importer un dossier de pack »).
3. Plusieurs fichiers `.mbf` sélectionnés ensemble, dont `pack.mbf`. Les noms de fichiers doivent alors être uniques.

Pour une archive, l’application vérifie : 2 Mio au plus, 160 entrées, 6 Mio décompressés, méthodes « stockée » ou DEFLATE uniquement, aucun chiffrement, tailles et CRC exacts, chemins sûrs, noms en double refusés. Les fichiers qui ne sont pas `.mbf` sont ignorés et signalés.

## 5. Validation, sécurité et installation

- **Validation stricte et transactionnelle.** Le manifeste et chaque document référencé sont validés avant toute écriture. Un fichier manquant ou invalide refuse le pack entier.
- **Identifiants.** Les réseaux communautaires vivent dans l’espace interne `mbf:`. Ils ne peuvent donc jamais remplacer un réseau officiel, même avec le même identifiant. Avant l’installation, l’application liste les réseaux inclus et les conflits avec les réseaux individuels ou les autres packs installés ; ces conflits bloquent l’installation.
- **Statut officiel.** Il est déterminé uniquement par le registre interne de l’application (`NetworkPacks.OFFICIAL`). Aucune propriété JSON ne peut rendre un pack officiel, et les identifiants `mybusfinder.*` sont refusés.
- **Données affichées.** Tous les textes sont insérés comme du texte, jamais comme du HTML. Les URL sont validées : HTTPS public uniquement, sans adresse locale ni identifiant. Le serveur n’utilise jamais une URL provenant d’un pack communautaire : seuls les réseaux du pack officiel passent par les proxys de l’application, et ceux-ci lisent l’URL dans le document de leur propre dossier.
- **Isolation des erreurs.** Un document illisible, un réseau mal configuré ou une source en panne n’affectent que ce réseau ; le reste de l’application continue de fonctionner.
- **Compte.** L’installation d’un pack communautaire nécessite BecabConnect. Les packs sont stockés dans `mbfPluginAccounts/{uid}/packs/{0…9}` (10 packs, document de 900 Kio au plus), avec l’état d’activation et les préférences de chaque réseau. Les opérations sont transactionnelles.
- **Mises à jour.** Installer une nouvelle version d’un pack conserve l’activation et les préférences des réseaux qui restent. Un réseau désactivé reste désactivé. Un nouveau réseau suit l’état du pack : il est désactivé si tous les réseaux du pack l’étaient. Les réseaux retirés sont listés avant confirmation.

## 6. Versions et compatibilité

- Les fichiers v1 (`"format": "MyBusFinderNetworkPlugin", "formatVersion": 1`) restent acceptés à l’import et sur le compte. Ils sont convertis en mémoire, sans modification du document stocké ; la conversion est idempotente.
- Les réseaux individuels du compte restent enregistrés au format v1, lisible par les versions antérieures de l’application. Un réseau qui utilise des propriétés propres au format 2 (zone, couverture, fichiers de véhicules…) s’installe dans un pack.
- Le Studio exporte au format 2.
- `formatVersion` identifie le schéma, `version` la révision publiée par l’auteur.

## 7. Créer un réseau, un pack et des propriétés de véhicules

**Sans écrire de JSON.** Dans **Mes réseaux → Gérer les packs et réseaux personnalisés** :

- **Créer un réseau** ouvre le Studio : formulaire, choix du centre sur la carte, vérification des sources (GTFS, GTFS-RT, appariement), puis export `.mbf` ou installation sur le compte.
- **Créer un pack** ouvre l’éditeur de pack, qui permet de :
  - renseigner les informations du pack ;
  - ajouter, modifier, retirer ou importer des réseaux ;
  - ajouter des propriétés de véhicules : modèles, cases d’équipements et listes de numéros, associés aux réseaux voulus ;
  - vérifier le pack, l’exporter en `.mbfpack` ou l’installer.
- **Importer un fichier** accepte un réseau `.mbf`, une archive `.mbfpack` ou plusieurs fichiers à la fois. Un fichier de véhicules isolé ouvre un nouveau brouillon de pack.
- Les utilisateurs avancés peuvent coller une configuration JSON, ou modifier le JSON d’un fichier de véhicules depuis son éditeur.

**À la main.** Partez des [exemples](exemples/) :

1. Copiez `exemples/pack-exemple/`.
2. Choisissez des identifiants uniques.
3. Remplacez les URL.
4. Ajoutez vos documents et listez-les dans `pack.mbf`.
5. Importez le dossier, ou compressez-le en ZIP et renommez-le en `.mbfpack`.

## 8. Publication

My Bus Finder n’a pas de catalogue public. Un pack se partage sous forme d’archive `.mbfpack`, de dossier, ou par un lien HTTPS public déclaré dans `update.url`. Les utilisateurs l’importent eux-mêmes. Pour publier une mise à jour :

1. Augmentez `version`.
2. Mettez l’archive en ligne à l’adresse `update.url` (CORS requis).
3. Les utilisateurs l’obtiennent avec « Rechercher une mise à jour ».

## 9. Pack officiel (mainteneurs)

Le pack **My Bus Finder Base** se trouve dans `app/networks/` :

- `pack.mbf` : le manifeste ;
- `{id}/network.mbf` : un document par réseau ;
- `{id}/vehicles.mbf` : les propriétés des véhicules ;
- `{id}/src/` : les logos et vignettes ;
- `{id}/proxy-cors/` : les proxys PHP.

Les chemins des ressources de ce pack sont relatifs à `app/networks/`.

- **Ajouter un réseau officiel** :
  1. Créez `app/networks/{id}/network.mbf` et listez-le dans `pack.mbf`.
  2. Copiez les cinq proxys `proxy_*.php` d’un autre réseau, ainsi que `track_vehicule.php` et `update_vehicle_service.php`.
  3. Ajoutez les logos dans `{id}/src/`.

  Le moteur ne nécessite aucune modification.
- **Modifier un flux** : modifiez l’URL dans `network.mbf`. Les proxys la lisent via `app/networks/mbf-feed.php`.
- **Identifiants d’accès** (clé d’API, jeton) : ne les écrivez pas dans le document public. Placez-les dans `app/networks/mbf-secrets.php`, sous la forme `id réseau → flux → paramètres`. Le serveur les ajoute à l’URL et le navigateur ne les reçoit jamais.
- **Ajouter des véhicules** : modifiez `{id}/vehicles.mbf` (et `vehicleDefinitions`).
- Le pack officiel est livré et mis à jour avec l’application, sans compte ni téléchargement manuel. Il ne peut pas être désinstallé, mais chacun de ses réseaux peut être désactivé dans « Mes réseaux ». Les choix d’activation restent synchronisés avec BecabConnect, comme auparavant (`officialNetworkActivation`).

## 10. BecabConnect, règles Firestore et exploitation

Les réseaux individuels utilisent toujours `mbfPluginAccounts/{uid}/networks/{0…19}`. Les packs utilisent la nouvelle collection `mbfPluginAccounts/{uid}/packs/{0…9}`.

- **Avant de proposer les packs communautaires**, fusionnez le bloc de [firestore-packs.rules](firestore-packs.rules) dans le ruleset réel, puis testez-le en préproduction.
- **Tant que ces règles ne sont pas déployées**, l’application l’indique (« Les règles BecabConnect n’autorisent pas encore les packs communautaires ») et les réseaux individuels continuent de fonctionner.
- **Si la suppression de compte est implémentée**, elle doit inclure récursivement `mbfPluginAccounts/{uid}`.

**Performances**

- Seuls les documents `network` du pack officiel sont lus au démarrage. Ce sont de petits fichiers mis en cache HTTP, plus une copie de secours locale pour un démarrage hors connexion.
- Les flux, le GTFS et les fichiers de véhicules sont chargés à la demande, uniquement pour les réseaux activés et visibles.
- Un fichier de véhicules (une requête au lieu d’une par modèle) est indexé une fois. Chaque actualisation GTFS-RT y trouve un véhicule en temps constant.
- Les fichiers de véhicules analysés sont partagés entre les demandes simultanées et les moins récents sont libérés.

## 11. Tests

Avec Node.js 24 ou ultérieur :

```sh
node --test --test-isolation=none tests/*.test.cjs
MBF_BROWSER=/usr/bin/brave-browser node tests/multi-network-browser.cjs
```

`tests/mbf-packs.test.cjs` couvre :

- le pack de base ;
- la migration comparée à la configuration historique (commit `101e60a6`) ;
- les documents v1 et v2 ;
- les véhicules ;
- les packs, archives, conflits et dépendances ;
- le stockage BecabConnect (Firestore simulé).
