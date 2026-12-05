# Positions estimées (`tools/mbf-realtime`)

Convertisseur centralisé qui produit des positions **estimées** pour les réseaux du catalogue publiant des horaires temps réel (GTFS-RT TripUpdates) mais aucune position GPS, c'est-à-dire le niveau C.

Un seul processus traite tout le catalogue :
- un pool de workers (`worker_threads`) se partage les réseaux, avec une répartition stable : un réseau reste sur le même worker, donc son modèle reste en mémoire ;
- chaque réseau est planifié à son propre intervalle, 15 s par défaut ;
- un réseau en échec ralentit (jusqu'à 5 min) au lieu de solliciter son producteur en boucle.

Sortie : `app/networks/catalog/estimated/{id}.pb` (GTFS-RT VehiclePositions), écrit de façon atomique. `networks/catalog/proxy.php` le sert pour `f=vehpos` avec l'en-tête `X-MBF-Position-Source: estimated`, et seulement s'il a moins de 120 s.

## Règles d'estimation

- **Pas de véhicule inventé** : seules les courses présentes et non annulées dans le flux TripUpdates du producteur sont placées. Aucune course n'est déduite des seuls horaires théoriques.
- **Temps GTFS** :
  - le jour de service commence à « midi moins 12 h » dans le fuseau du réseau, ce qui reste correct les jours de changement d'heure ;
  - les heures au-delà de 24:00:00 sont prises en charge ;
  - sans `start_date`, une course est cherchée sur le jour de service courant puis sur la veille (courses après minuit) ;
  - les calendriers (`calendar.txt` et `calendar_dates.txt`) sont respectés.
- **Retards** : un retard s'applique aux arrêts suivants jusqu'à la mise à jour suivante. Les heures absolues du producteur priment. Les arrêts supprimés (`SKIPPED`) sont ignorés.
- **Position** : elle est interpolée entre l'arrêt précédent et le suivant, le long du tracé (`shapes.txt`) ou en ligne droite sans tracé. Le cap suit le tracé. Une course pas encore partie ou déjà terminée n'est pas affichée.
- **Signalement** :
  - dans l'application, la popup du véhicule indique « position estimée » et le sélecteur de réseaux affiche le badge « Position estimée » ;
  - la position n'est jamais présentée comme une position GPS réelle ;
  - si les horaires temps réel ne peuvent pas être lus, rien n'est écrit : le fichier vieillit et le proxy répond 503 au-delà de 120 s.
- **Mémoire** : le modèle GTFS d'un réseau ne contient que les dates de service de la veille au surlendemain. Il est reconstruit toutes les 12 h. Les `stop_times` sont rangés dans des colonnes typées. Exemple : VBB (Berlin-Brandenburg, 5,6 M de `stop_times`) occupe environ 230 Mo dans un worker.

## Utilisation

```sh
# Essai sur tous les réseaux de niveau C, sortie dans un répertoire de test, un seul passage :
node tools/mbf-realtime/estimate.mjs --level-c --once --out /tmp/estimated

# Service (tous les réseaux de niveau C ; sans --level-c : seulement ceux dont le document déclare l'estimation) :
node tools/mbf-realtime/estimate.mjs --level-c --workers 2
```

Options :
- **Sélection** : `--networks id1,id2`, `--level-c`.
- **Exécution** : `--workers N`, `--interval 15`, `--once` (avec `--timeout 600`), `--verbose`.
- **Chemins** : `--out`, `--cache`, `--app`, `--secrets` (par défaut `tools/mbf-catalog/.cache/catalog-secrets.json`, qui contient les paramètres d'accès retirés des documents publics).
- **Limites** : `--gtfs-max-age 12` (heures), `--max-gtfs-mb 150`, `--max-stop-times 6000000`, `--worker-memory 1536` (Mo).

Mesure du 5 décembre 2026, sur les 47 réseaux de niveau C du catalogue avec 3 workers : 2 781 véhicules estimés en un passage de 48 s (téléchargement des GTFS compris), mémoire résidente maximale de 1,7 Go.

## Déploiement

1. Copier `deploy/mbf-estimated.service` dans `/etc/systemd/system/` et adapter `User` et `WorkingDirectory`.
2. Activer le service : `systemctl daemon-reload && systemctl enable --now mbf-estimated.service`.
3. Vérifier que les fichiers `app/networks/catalog/estimated/*.pb` se mettent à jour (journal : `journalctl -u mbf-estimated`). Le service tourne avec `--level-c` : il produit les fichiers de tous les réseaux de niveau C, mais le proxy ne les sert qu'aux réseaux dont le document déclare l'estimation.
4. Passer `"enabled": true` dans `tools/mbf-catalog/config/estimated.json`, puis régénérer avec `node tools/mbf-catalog/cli.mjs generate`. Les réseaux de niveau C annoncent alors des positions estimées : drapeau `v` dans l'index, et `vehicleLocation: "estimated"` dans leur document.

Si le service est arrêté, les fichiers vieillissent et le proxy répond 503 pour ces réseaux : l'application affiche « Données momentanément indisponibles » sans montrer de position périmée. Pour revenir en arrière, repasser `enabled` à `false` puis régénérer.
