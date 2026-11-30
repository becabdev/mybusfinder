const { test } = require('node:test');
const assert = require('node:assert/strict');
const Prediction = require('../app/vehicle-prediction.js');
const Transit = require('../app/transit.js');

const origin = 1700000000;
const degree = 180 / (Math.PI * 6371008.8);
const coord = (x, y = 0) => ({ latitude: y * degree, longitude: x * degree });
const points = xs => xs.map(([x, y, units]) => [y * degree, x * degree, units]);
const straight = Prediction.buildShape(points([[0, 0, 0], [500, 0, 0.5], [1000, 0, 1]]));
const progress = position => position.longitude / degree;
const near = (actual, expected, tolerance = 0.05) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} ≈ ${expected}`);

function record(x, t, options = {}) {
    const { y, identity = 'vehicle', measuredAt = origin + t, receivedAt = origin + t + 2,
        feedTimestamp = origin + t, speed = 10, bearing = 90, sequence, status, stopId } = options;
    return { ...coord(x, y), identity, timestamp: origin + t, measuredAt, receivedAt, feedTimestamp,
        vehicle: { currentStatus: status, currentStopSequence: sequence, stopId, position: { speed, bearing } } };
}

function fixture({ shape = straight, route, stops = [], instance = 'trip', updateTimestamp, settings } = {}) {
    const engine = Prediction.createEngine(settings);
    const update = (sample, context = {}, id = 'bus', now = sample.receivedAt) => engine.update(id,
        { record: sample, shape, route, stops, instance, updateTimestamp, ...context }, now);
    return { engine, update, at: (t, id = 'bus') => engine.at(id, origin + t) };
}

function stopsOn(shape, specs) {
    const coordinates = Object.fromEntries(specs.map(({ id, x, y }) => [id, { lat: coord(x, y).latitude, lon: coord(x, y).longitude }]));
    const raw = specs.map(({ id, sequence, units }) => ({ stop_id: id, stop_sequence: sequence, shape_dist_traveled: units }));
    const stops = specs.map(({ id, sequence, arrival, departure, realtime }) => ({ stopId: id, sequence, arrivalTime: arrival,
        departureTime: departure, realtime }));
    return { route: Prediction.locateStops(shape, raw, coordinates), stops };
}

test('compensation ancrée sur le GPS, en mètres par seconde', () => {
    const { update, at, engine } = fixture();
    const raw = record(200, 0, { receivedAt: origin + 10 });
    Object.freeze(raw);
    update(raw);
    const position = at(10);
    assert.equal(position.mode, 'estimated');
    near(progress(engine.referenceAt('bus', origin + 10, false)), 300);
    near(progress(position), 300 + 10 * position.lead);
    near(raw.longitude / degree, 200);
    assert.equal(engine.get('bus').record, raw);
});

test('vitesse absente ou aberrante et adaptation à une accélération puis un ralentissement', () => {
    const { update, at } = fixture();
    update(record(0, 0, { speed: NaN }));
    assert.equal(at(6).mode, 'gps');
    update(record(40, 10, { speed: 250 }));
    near(at(12).speed, 4);
    update(record(140, 20, { speed: 11 }));
    const accelerated = at(22).speed;
    assert.ok(accelerated > 7 && accelerated < 12);
    update(record(170, 30, { speed: 3 }));
    assert.ok(at(32).speed < accelerated);
});

test('timestamp répété ne transforme pas un mouvement en immobilisation', () => {
    const { update, at, engine } = fixture();
    update(record(120, 0));
    update(record(120, 10, { measuredAt: origin, speed: 0 }));
    near(progress(at(10)), 220);
    assert.equal(engine.profile.cadence, null);
    update(record(120, 15));
    assert.equal(at(20).mode, 'gps');
    update(record(120, 25, { speed: 12 }));
    assert.equal(at(30).mode, 'gps');
    update(record(120, 30, { measuredAt: origin + 29, speed: 12 }));
    assert.ok(at(35).confidence > 0);
});

test('arrêt commercial et régulation prolongée malgré le départ GTFS dépassé', () => {
    const geometry = stopsOn(straight, [{ id: 'a', sequence: 5, x: 200, departure: origin + 10 }, { id: 'b', sequence: 6, x: 900 }]);
    const { at, update } = fixture(geometry);
    update(record(197, 0, { sequence: 5, status: 'STOPPED_AT' }));
    assert.equal(at(50).mode, 'gps');
    near(progress(at(50)), 197);
    update(record(220, 54, { sequence: 6, status: 2, speed: 5 }));
    assert.ok(progress(at(58)) > 220);
});

test('ralentit à l’approche, s’arrête et respecte le terminus avant la fin de la shape', () => {
    const geometry = stopsOn(straight, [{ id: 'a', sequence: 5, x: 800, units: 0.8 }]);
    const { at, update } = fixture(geometry);
    update(record(700, 0, { status: 0, sequence: 5, speed: 15 }));
    assert.ok(at(8).speed < at(2).speed);
    assert.ok(progress(at(5)) < 800);
    near(progress(at(35)), 800);
    near(progress(at(85)), 800);
});

test('un arrêt technique ne prolonge pas le déplacement au-delà du terminus voyageurs', () => {
    const locations = { last: {lat:0, lon:800 * degree}, depot: {lat:0, lon:1000 * degree} };
    const route = Prediction.locateStops(straight, [
        { stop_id: 'last', stop_sequence: 7, drop_off_type: '0' },
        { stop_id: 'depot', stop_sequence: 8, drop_off_type: '1' }
    ], locations);
    const { at, update } = fixture({ route });
    update(record(770, 0, { sequence: 7, speed: 12 }));
    near(progress(at(40)), 800);
});

test('une arrivée temps réel récente contribue à la vitesse avec un poids borné', () => {
    const geometry = stopsOn(straight, [{ id: 'b', sequence: 6, x: 400, arrival: origin + 25, realtime: true }]);
    const recent = fixture({ ...geometry, updateTimestamp: origin + 16 });
    const expired = fixture({ ...geometry, updateTimestamp: origin - 90 });
    for (const f of [recent, expired]) f.update(record(100, 0, { sequence: 6, receivedAt: origin + 17 }));
    const difference = progress(recent.at(18)) - progress(expired.at(18));
    assert.ok(difference > 0 && difference < 12);
});

test('l’horizon dégrade progressivement la vitesse et reste immobile après une longue veille', () => {
    const { update, at } = fixture();
    update(record(0, 0));
    assert.ok(at(17).confidence < at(5).confidence);
    const long = at(100);
    assert.equal(long.mode, 'limited');
    assert.equal(long.speed, 0);
    assert.equal(long.confidence, 0);
    near(progress(at(1000)), progress(long));
    update(record(310, 101, { speed: 5 }));
    assert.ok(progress(at(105)) > 310);
});

test('changement de course ou d’identité réinitialise la vitesse et la progression', () => {
    const { update, at, engine } = fixture();
    update(record(400, 0));
    update(record(500, 10));
    update(record(20, 12, { speed: NaN }), { instance: 'new trip' });
    near(progress(at(18)), 20);
    update(record(35, 20, { speed: NaN, identity: 'other' }), { instance: 'new trip' });
    assert.equal(engine.get('bus').prior, null);
    assert.equal(at(22).mode, 'gps');
    engine.remove('bus');
    assert.equal(at(25), null);
});

test('conserve les historiques indépendants et réinitialise le profil lors du changement de réseau', () => {
    const { update, at, engine } = fixture();
    update(record(10, 0, { speed: 15 }), {}, 'bus A');
    update(record(40, 10, { speed: NaN, identity: 'A' }), {}, 'bus A');
    update(record(850, 10, { speed: 0 }), {}, 'bus B');
    near(progress(at(20, 'bus A')), 40);
    near(progress(at(20, 'bus B')), 850);
    assert.equal(engine.get('bus B').prior, null);
    assert.equal(fixture().at(20, 'bus B'), null);
});

test('une déviation rend la latitude GPS sans projeter vers une autre rue puis se recale', () => {
    const { update, at } = fixture();
    update(record(300, 0));
    update(record(385, 10, { y: 110 }));
    assert.equal(at(13).mode, 'gps');
    near(at(13).latitude / degree, 110);
    update(record(450, 20));
    assert.ok(progress(at(23)) > 450);
});

test('boucle et arrêt répété en utilisant les unités de shape de l’opérateur', () => {
    const shape = Prediction.buildShape(points([[0, 0, 0], [200, 0, 20], [200, 200, 40], [0, 200, 60], [0, 0, 80], [200, 0, 100]]));
    const geometry = stopsOn(shape, [{ id: 'a', sequence: 2, x: 60, units: 6 },
        { id: 'b', sequence: 4, x: 200, y: 200, units: 40 }, { id: 'a', sequence: 6, x: 60, units: 86 },
        { id: 'c', sequence: 8, x: 200, units: 100 }]);
    near(geometry.route.locations.get(6).progress, 860);
    const { at, update } = fixture({ ...geometry, shape });
    update(record(50, 0, { sequence: 6 }));
    assert.ok(at(6).progress >= 855 && at(6).progress <= 860);
});

test('segments superposés sans indice cohérent, puis désambiguïsation par l’orientation', () => {
    const shape = Prediction.buildShape(points([[0, 0], [200, 0], [0, 0]]));
    const { at, update } = fixture({ shape });
    update(record(80, 0, { bearing: NaN }));
    assert.equal(at(5).mode, 'gps');
    update(record(60, 10, { bearing: 270 }));
    assert.ok(at(15).progress > 340);
    assert.ok(progress(at(15)) < 60);
});

test('GPS bruité et relèvement opposé au trajet', () => {
    const { at, update } = fixture();
    update(record(150, 0, { y: 11 }));
    assert.equal(at(7).mode, 'estimated');
    near(at(7).latitude, 0);
    update(record(180, 11, { y: 10, bearing: 270 }), { instance: 'opposite' });
    assert.equal(at(15).mode, 'gps');
    near(at(15).latitude / degree, 10);
});

test('timestamp de flux seul, date future, date incohérente et shape absente', () => {
    const { update, at, engine } = fixture();
    update(record(150, 0, { measuredAt: null }));
    assert.equal(at(5).reason, 'heure du flux seule');
    assert.equal(at(5).lead, 0);
    assert.equal(at(15).mode, 'limited');
    update(record(160, 3, { measuredAt: origin + 20 }));
    assert.equal(engine.get('bus').observation, 'heure GPS incohérente');
    update(record(190, 20, { measuredAt: origin + 20, feedTimestamp: origin + 4 }));
    assert.equal(engine.get('bus').observation, 'heure GPS incohérente');
    update(record(200, 30), { shape: null });
    assert.equal(at(35).method, 'GPS + cap');
    update(record(260, 36, { speed: NaN }));
    assert.ok(progress(at(40)) > 260);
});

test('retour de position hors ordre, arrêt sauté et Trip Update contradictoire', () => {
    const geometry = stopsOn(straight, [{ id: 'a', sequence: 5, x: 200 }, { id: 'b', sequence: 6, x: 500, realtime: true, arrival: origin + 3 }]);
    const { at, update } = fixture({ ...geometry, updateTimestamp: origin });
    update(record(190, 0, { sequence: 5 }), { stops: geometry.stops.slice(1) });
    assert.ok(progress(at(9)) > 250);
    const message = (header, measurement, lon) => ({ header: { timestamp: header }, entity: [{
        id: 'id', vehicle: { vehicle: { id: 'bus' }, timestamp: measurement, position: { latitude: 0, longitude: lon } }
    }] });
    const first = Transit.acceptVehiclePositions(null, message(origin + 10, origin + 10, 0.001), origin + 12);
    const delayed = Transit.acceptVehiclePositions(first, message(origin + 12, origin + 9, 0), origin + 12);
    assert.equal(delayed.vehicles.get('bus'), first.vehicles.get('bus'));
    assert.throws(() => Transit.acceptVehiclePositions(delayed, message(origin + 11, origin + 11, 0), origin + 12));
});

test('la correction GPS apprend l’erreur à l’heure de mesure et autorise un recul plausible', () => {
    const { at, update, engine } = fixture();
    update(record(0, 0));
    const predicted = at(12);
    update(record(70, 12, { speed: 5 }));
    const corrected = at(14);
    assert.ok(progress(corrected) < progress(predicted));
    near(engine.get('bus').error, progress(predicted) - 70);
    assert.ok(engine.profile.error > 20);
});

test('mesure, génération du flux, collecte serveur, cache et arrivée navigateur restent distincts', () => {
    const message = { header: { timestamp: origin + 20 }, entity: [{
        id: 'a', vehicle: { timestamp: origin, position: { latitude: 0, longitude: 1 } }
    }, { id: 'b', vehicle: { position: { latitude: 0, longitude: 2 } } }] };
    const got = Transit.acceptVehiclePositions(null, message, origin + 26, { receivedAt: origin + 25, proxyFetchedAt: origin + 23, cacheAge: 2 });
    const a = got.vehicles.get('feed-entity:a'), b = got.vehicles.get('feed-entity:b');
    assert.equal(a.timestamp, origin);
    assert.equal(a.measuredAt, origin);
    assert.equal(a.feedTimestamp, origin + 20);
    assert.equal(a.receivedAt, origin + 25);
    assert.equal(a.proxyFetchedAt, origin + 23);
    assert.equal(a.cacheAge, 2);
    assert.equal(b.timestamp, origin + 20);
    assert.equal(b.measuredAt, null);
});

test('une cadence observée de 30 ou 60 secondes conserve une progression entre deux relevés fiables', () => {
    const shape = Prediction.buildShape(points([[0, 0], [2600, 0]]));
    for (const cadence of [30, 60]) {
        const { at, update } = fixture({ shape });
        update(record(40, 0, { speed: 8 }));
        update(record(40 + 8 * cadence, cadence, { speed: 8 }));
        const first = at(cadence + 2);
        const end = at(cadence * 2 + 2);
        assert.ok(end.confidence > 0.45, `cadence ${cadence} : ${end.confidence}`);
        assert.ok(end.speed > 7.5);
        near(end.progress - first.progress, cadence * 8, 0.5);
        const faded = at(cadence + 100);
        assert.equal(faded.mode, 'limited');
        assert.equal(faded.speed, 0);
    }
});

test('la trajectoire s’évalue directement à n’importe quelle image, y compris dans un virage', () => {
    const shape = Prediction.buildShape(points([[0, 0], [70, 0], [70, 700]]));
    const { update, at } = fixture({ shape });
    update(record(60, 0));
    near(at(0.5).progress, 65);
    const corner = at(1.5);
    near(corner.longitude / degree, 70);
    near(corner.latitude / degree, 5);
    near(at(5).progress, 110);
    assert.equal(at(90).active, false);
});

test('les observations répétées et les lectures de position ne redémarrent pas une correction', () => {
    const { engine, update, at } = fixture();
    update(record(100, 0, { receivedAt: origin + 10, speed: 8 }));
    engine.initialPosition('bus', origin + 10);
    const before = at(30);
    const next = record(246, 20, { receivedAt: origin + 30, speed: 8 });
    update(next);
    const correction = engine.get('bus').correction;
    near(at(30).progress, before.progress);
    near(at(30).speed, before.speed);
    update({ ...next, receivedAt: origin + 31 });
    assert.equal(engine.get('bus').correction, correction);
    assert.ok(Math.abs(at(31).correction) < Math.abs(at(30).correction));
    near(at(36.1).progress, engine.referenceAt('bus', origin + 36.1).progress);
});

test('le premier marqueur peut compenser trente secondes à partir d’un seul GPS', () => {
    const shape = Prediction.buildShape(points([[0, 0], [2000, 0]]));
    const { engine, update, at } = fixture({ shape });
    const raw = record(130, 0, { receivedAt: origin + 30 });
    update(raw);
    assert.equal(engine.get('bus').prior, null);
    const start = engine.initialPosition('bus', origin + 30);
    assert.equal(start.mode, 'estimated');
    near(start.progress, 430 + start.lead * 10);
    assert.ok(start.lead < 1);
    near(at(30).progress, start.progress);
    near(at(31).progress, 440 + at(31).lead * 10);
    assert.equal(at(30).measuredAt, origin);
});

test('le premier calcul conserve le GPS si la mesure est trop vieille ou le véhicule arrêté', () => {
    const { engine, update, at } = fixture();
    update(record(120, 0));
    const old = engine.initialPosition('bus', origin + 80);
    assert.equal(old.mode, 'gps');
    assert.equal(at(81).mode, 'gps');
    const stopped = record(125, 82, { status: 'STOPPED_AT' });
    update(stopped);
    assert.equal(engine.initialPosition('bus', origin + 84).reason, 'immobilisation mesurée');
});

test('un tracé fiable chargé après un affichage GPS permet un recalage sans nouveau flux', () => {
    const { engine, update, at } = fixture({ shape: null });
    const first = record(200, 0, { receivedAt: origin + 30 });
    update(first);
    assert.equal(engine.initialPosition('bus', origin + 30).mode, 'gps');
    update(first, { shape: straight }, 'bus', origin + 31);
    near(progress(at(31)), 200);
    assert.equal(at(31).mode, 'estimated');
    assert.ok(Prediction.distance(at(31.016), at(31)) < 0.5);
    update({ ...first, receivedAt: origin + 34 }, { shape: straight });
    assert.ok(progress(at(34)) > 200);
    const before = at(36);
    update(record(540, 34), { shape: straight });
    assert.equal(at(36).mode, 'estimated');
    near(progress(at(36)), progress(before));
    assert.ok(progress(at(45)) > 200 && progress(at(45)) < engine.referenceAt('bus', origin + 45).progress);
    near(at(66).progress, engine.referenceAt('bus', origin + 66).progress);
});

test('le cap traverse le nord en suivant le plus court angle', () => {
    near(Prediction.turnTowards(359, 1, 0.5), 360);
    near(Prediction.turnTowards(1, 359, 0.5), 0);
    near(Prediction.turnTowards(1079, 1), 1081);
});

test('un léger bruit au même timestamp et le retour d’un ancien point conservent le mouvement', () => {
    const { at, update, engine } = fixture();
    update(record(120, 0));
    update(record(121, 5, { measuredAt: origin, speed: 0 }));
    near(progress(at(9)), 210);
    update(record(99, -5));
    near(progress(at(10)), 220);
    assert.equal(engine.profile.cadence, null);
    update(record(135, 10, { measuredAt: origin }));
    near(progress(at(11)), 230);
    assert.equal(engine.get('bus').observation, 'coordonnées contradictoires au même timestamp');
    assert.equal(engine.get('bus').record.measuredAt, origin);
});

test('le moteur conserve la position et la vitesse au raccord avant de rejoindre la référence', () => {
    const { engine, update, at } = fixture();
    update(record(100, 0, { receivedAt: origin + 10, speed: 8 }));
    engine.initialPosition('bus', origin + 10);
    const before = at(30);
    update(record(268, 20, { receivedAt: origin + 30, speed: 10 }));
    near(at(30).progress, before.progress);
    near((at(30.001).progress - before.progress) * 1000, before.speed, 0.08);
    near(at(37).speed, engine.referenceAt('bus', origin + 37).speed);
});

test('l’expiration progressive d’un Trip Update conserve la progression déjà calculée', () => {
    const shape = Prediction.buildShape(points([[0, 0], [2500, 0]]));
    const geometry = stopsOn(shape, [{ id: 'b', sequence: 6, x: 2100, arrival: origin + 170, realtime: true }]);
    const { at, update } = fixture({ ...geometry, shape, updateTimestamp: origin + 59 });
    update(record(40, 0, { sequence: 6 }));
    update(record(640, 60, { sequence: 6 }));
    let previous = at(113).progress;
    for (let second = 114; second <= 142; second++) {
        const current = at(second).progress;
        assert.ok(current >= previous - 0.0001, `progression ${second}: ${current} >= ${previous}`);
        previous = current;
    }
});

test('une petite correction vers l’arrière réduit l’avance sans inverser le marqueur', () => {
    const { engine, update, at } = fixture();
    update(record(100, 0, { receivedAt: origin + 10, speed: 8 }));
    engine.initialPosition('bus', origin + 10);
    let previous = at(30).progress;
    update(record(250, 20, { receivedAt: origin + 30, speed: 8 }));
    for (let t = 30.02; t <= 34; t += 0.02) {
        const frame = at(t);
        assert.ok(frame.progress >= previous - 0.001 && frame.speed >= 0);
        previous = frame.progress;
    }
    near(at(34).progress, engine.referenceAt('bus', origin + 34).progress);
});

test('la réconciliation d’un relevé retardé compare les positions au même instant', () => {
    const { engine, update, at } = fixture();
    update(record(160, 0, { speed: 8 }));
    const oldPresent = at(40);
    update(record(320, 20, { speed: 16.5, receivedAt: origin + 40 }));
    const state = engine.get('bus');
    assert.equal(state.reconciliation.measuredAt, origin + 20);
    near(state.reconciliation.expected.progress, 320);
    near(state.reconciliation.error, 0);
    const present = engine.referenceAt('bus', origin + 40, false);
    assert.ok(present.progress > 480 && present.progress - oldPresent.progress < 25);
    assert.ok(state.speed > 8 && state.speed < 9);
});

test('un horodatage incohérent après un relevé valide conserve la mesure et la trajectoire acceptées', () => {
    const { update, at, engine } = fixture();
    const good = record(150, 0, { speed: 8 });
    update(good);
    const curve = engine.get('bus').trajectory;
    update(record(240, 10, { measuredAt: null }));
    assert.equal(engine.get('bus').record, good);
    assert.equal(engine.get('bus').trajectory, curve);
    assert.equal(engine.get('bus').observation, 'heure GPS manquante');
    near(at(10).progress, 230);
});

test('un grand retard sur le tracé est rattrapé progressivement', () => {
    const { engine, update, at } = fixture();
    update(record(100, 0, { speed: 8 }));
    engine.initialPosition('bus', origin + 2);
    const before = at(22);
    update(record(450, 20, { speed: 8 }));
    assert.equal(at(22).origin, 'recalage progressif du modèle');
    near(at(22).progress, before.progress);
    const reference = engine.referenceAt('bus', origin + 22);
    assert.ok(reference.progress - before.progress > 150);
    let previous = before;
    for (let frame = 1; frame <= 30 * 30; frame++) {
        const current = at(22 + frame / 30);
        assert.ok(current.progress >= previous.progress - 0.001 && current.progress - previous.progress < 1.5);
        previous = current;
    }
    near(at(52).progress, engine.referenceAt('bus', origin + 52).progress);
});

test('une nouvelle mesure raccorde la position corrigée quand un recalage est déjà en cours', () => {
    const { engine, update, at } = fixture();
    update(record(100, 0, { speed: 8 }));
    engine.initialPosition('bus', origin + 2);
    update(record(450, 20, { speed: 8 }));
    const before = at(27);
    assert.ok(Math.abs(before.correction) > 30);
    update(record(500, 25, { speed: 9 }));
    near(at(27).progress, before.progress);
    assert.ok(Prediction.distance(at(27.033), before) < 1.5);
});

test('une avance importante diminue sans recul quand le modèle peut la rattraper', () => {
    const { engine, update, at } = fixture();
    update(record(100, 0, { speed: 16 }));
    engine.initialPosition('bus', origin + 2);
    const before = at(22);
    update(record(280, 20, { speed: 9 }));
    assert.ok(before.progress - engine.referenceAt('bus', origin + 22).progress > 100);
    near(at(22).progress, before.progress);
    let previous = before;
    for (let frame = 1; frame <= 30 * 30; frame++) {
        const current = at(22 + frame / 30);
        assert.ok(current.progress >= previous.progress - 0.001 && current.speed >= -0.001);
        previous = current;
    }
    near(at(52).progress, engine.referenceAt('bus', origin + 52).progress);
});

test('une position confirmée hors tracé rejoint le GPS sans saut', () => {
    const { engine, update, at } = fixture();
    update(record(100, 0, { speed: 8 }));
    engine.initialPosition('bus', origin + 2);
    const previous = at(22);
    const raw = record(490, 20, { y: 180, speed: 8 });
    update(raw);
    near(Prediction.distance(at(22), previous), 0);
    assert.equal(at(22).mode, 'estimated');
    assert.ok(Prediction.distance(at(28), raw) < Prediction.distance(previous, raw));
    assert.ok(Prediction.distance(at(22.033), previous) < 0.1);
    assert.equal(at(52).mode, 'gps');
    near(Prediction.distance(at(52), raw), 0);
});

test('un GPS isolé impliquant une vitesse impossible ne contamine pas la trajectoire', () => {
    const { engine, update, at } = fixture();
    update(record(100, 0, { speed: 8 }));
    engine.initialPosition('bus', origin + 2);
    const recent = record(180, 10, { speed: 8 });
    update(recent);
    const suspect = record(780, 12, { speed: 8 });
    update(suspect);
    update({ ...suspect, receivedAt: origin + 15 });
    assert.equal(engine.get('bus').record, recent);
    assert.equal(engine.get('bus').observation, 'position GPS incohérente, confirmation attendue');
    near(at(15).progress, 220);
    const confirmed = record(804, 15, { speed: 8 });
    update(confirmed);
    assert.equal(engine.get('bus').record, confirmed);
    assert.ok(Prediction.distance(at(17), confirmed) > 500);
});

test('les vitesses récentes concordantes modèrent une extrapolation après un intervalle irrégulier', () => {
    const fresh = fixture(), delayed = fixture();
    for (const test of [fresh, delayed]) test.update(record(100, 0, { speed: 8 }));
    fresh.update(record(450, 20, { speed: 8 }));
    delayed.update(record(450, 20, { speed: 8, receivedAt: origin + 40 }));
    assert.ok(fresh.at(22).speed > 8 && fresh.at(22).speed < 15);
    near(delayed.engine.get('bus').speed, 17.5);
});

test('une cadence établie garde une extrapolation utile quand les relevés arrivent tard', () => {
    const shape = Prediction.buildShape(points([[0, 0], [3000, 0]]));
    const { update, at } = fixture({ shape });
    for (let t = 0; t <= 90; t += 30) {
        update(record(100 + t * 8, t, { receivedAt: origin + t + 44, speed: 8 }));
    }
    const delayed = at(155);
    assert.ok(delayed.speed > 5 && delayed.progress > 1300);
    assert.equal(at(190).speed, 0);
});

test('l’horodatage d’une mise à jour sans arrivée en temps réel ne relance pas le raccord', () => {
    const geometry = stopsOn(straight, [{ id: 'b', sequence: 6, x: 800, arrival: origin + 90 }]);
    const { engine, update } = fixture(geometry);
    update(record(100, 0, { sequence: 6, speed: 8 }));
    engine.initialPosition('bus', origin + 2);
    const measurement = record(300, 20, { sequence: 6, speed: 8 });
    update(measurement);
    const { correction, trajectory } = engine.get('bus');
    assert.ok(correction);
    update(measurement, { updateTimestamp: origin + 25 }, 'bus', origin + 25);
    assert.equal(engine.get('bus').correction, correction);
    assert.equal(engine.get('bus').trajectory, trajectory);
});

test('les champs facultatifs du descripteur peuvent évoluer sans changer de course', () => {
    const full = { tripId: 'train', routeId: 'line', directionId: '0', startDate: '20271129', startTime: '06:30:00' };
    assert.ok(Prediction.sameJourney(full, { tripId: 'train', directionId: 0, startTime: '6:30:00' }));
    assert.ok(!Prediction.sameJourney(full, { ...full, startDate: '20271130' }));
    assert.ok(!Prediction.sameJourney(full, { ...full, tripId: 'another' }));
});

test('une mesure utilisable n’empêche pas le repli sur le flux après son expiration', () => {
    const { update, at, engine } = fixture();
    update(record(150, 0, { speed: 8 }));
    const latest = record(280, 95, { measuredAt: null });
    update(latest);
    assert.equal(engine.get('bus').record, latest);
    assert.equal(at(98).reason, 'heure du flux seule');
    assert.ok(progress(at(98)) > 280 && at(98).lead === 0);
});


test('une correction positive est bornée au terminus calculé par le moteur', () => {
    const geometry = stopsOn(straight, [{ id: 'z', sequence: 5, x: 410 }]);
    const { engine, update, at } = fixture(geometry);
    update(record(130, 0, { speed: 9 }));
    engine.initialPosition('bus', origin + 2);
    update(record(270, 15, { speed: 10, sequence: 5 }));
    for (let t = 17; t < 64; t += 0.1) assert.ok(at(t).progress <= 410.01);
});

test('la requête, le proxy et le cache décrivent des intervalles déjà compris dans l’âge du GPS', () => {
    const { engine, update, at } = fixture({ settings: { maxLeadSeconds: 0 } });
    const raw = { ...record(100, 0, { receivedAt: origin + 12, feedTimestamp: origin + 8 }),
        proxyFetchedAt: origin + 10, cacheAge: 4, requestDuration: 5 };
    update(raw);
    const { publication, delivery, afterProxy, cache, latency, request } = engine.get('bus').timing;
    assert.deepEqual({ publication, delivery, afterProxy, cache, latency, request },
        { publication: 8, delivery: 4, afterProxy: 2, cache: 2, latency: 12, request: 5 });
    near(at(14).progress, 240);
    assert.equal(at(14).horizon, 14);
});

test('l’avance adaptative augmente en marche régulière, puis baisse avec le freinage, le retard irrégulier et l’âge', () => {
    const shape = Prediction.buildShape(points([[0, 0], [4000, 0]]));
    const regular = fixture({ shape }), irregular = fixture({ shape }), disabled = fixture({ shape, settings: { maxLeadSeconds: 0 } });
    for (const [t, x] of [[0, 100], [10, 200], [20, 300]]) {
        for (const system of [regular, irregular, disabled]) {
            const lag = system === irregular && t === 10 ? 20 : 12;
            system.update(record(x, t, { receivedAt: origin + t + lag }));
        }
    }
    const lead = regular.at(32).lead;
    assert.ok(lead > 1 && lead <= 3);
    assert.ok(irregular.at(32).lead < lead);
    assert.equal(disabled.at(32).lead, 0);
    assert.equal(regular.at(120).lead, 0);
    regular.update(record(360, 30, { speed: 3, receivedAt: origin + 42 }));
    assert.ok(regular.at(42).lead < lead);
    regular.update(record(360, 40, { speed: 3, receivedAt: origin + 52 }));
    assert.equal(regular.at(54).lead, 0);
    near(progress(regular.at(54)), 360);
});

test('le premier affichage sans tracé utilise prudemment le cap et se raccorde au tracé sans saut', () => {
    const { engine, update, at } = fixture({ shape: null });
    const raw = record(220, 0, { receivedAt: origin + 5, speed: 8 });
    update(raw);
    const initial = engine.initialPosition('bus', origin + 5);
    assert.equal(initial.method, 'GPS + cap');
    assert.ok(initial.displacement > 0 && initial.displacement < 42);
    near(progress(at(20)), 252);
    const before = at(6);
    update(raw, { shape: straight }, 'bus', origin + 6);
    near(Prediction.distance(before, at(6)), 0);
    assert.ok(Prediction.distance(at(6), at(6.016)) < 0.3);
    near(at(25).progress, engine.referenceAt('bus', origin + 25).progress);
});

test('un arrêt proche borne l’extrapolation au cap et une réactivation conserve la position affichée', () => {
    const { engine, update, at } = fixture({ shape: null });
    update(record(220, 0, { stopId: 'next' }), { stopCoordinates: { next: { lat: 0, lon: 234 * degree } } });
    const initial = engine.initialPosition('bus', origin + 2, coord(220));
    near(progress(initial), 220);
    near(progress(at(12)), 231);
    assert.equal(at(12).reason, 'arrêt proche sans tracé');
});

test('une position sans heure GPS répétée ne rajeunit jamais le même point', () => {
    const { engine, update, at } = fixture();
    const first = record(100, 0, { measuredAt: null });
    update(first);
    const frozen = at(10);
    update(record(100.5, 10, { measuredAt: null }));
    assert.equal(engine.get('bus').record, first);
    near(at(20).progress, frozen.progress);
    assert.equal(at(20).speed, 0);
});

test('une vitesse nulle cohérente avec un freinage immobilise le véhicule dès sa réception', () => {
    const { update, at } = fixture();
    update(record(180, 0, { speed: 10 }));
    update(record(280, 10, { speed: 10 }));
    update(record(330, 20, { speed: 0 }));
    near(progress(at(24)), 330);
    assert.equal(at(24).reason, 'immobilisation mesurée');
});

test('un ancien relevé associé à une autre course ne réinitialise pas le véhicule', () => {
    const { engine, update } = fixture();
    const latest = record(200, 20);
    update(latest);
    update(record(150, 15, { receivedAt: origin + 25 }), { instance: 'ancienne course' });
    assert.equal(engine.get('bus').record, latest);
    assert.match(engine.get('bus').observation, /hors ordre/);
});
