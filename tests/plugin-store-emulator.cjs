'use strict';

const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { createRequire } = require('node:module');
const fromStore = createRequire(require.resolve('../functions/plugin-store/service.cjs'));
const { initializeApp } = fromStore('firebase-admin/app');
const { getAuth } = fromStore('firebase-admin/auth');
const { FieldPath, getFirestore } = fromStore('firebase-admin/firestore');
const { createStore } = require('../functions/plugin-store/service.cjs');
const { MBF } = require('../functions/plugin-store/model.cjs');

const projectId = 'demo-mbf-store';
const authOrigin = 'http://127.0.0.1:19014';
const firestoreOrigin = 'http://127.0.0.1:19015';
const functionsOrigin = 'http://127.0.0.1:19016/' + projectId + '/europe-west1';
Object.assign(process.env, {
    GCLOUD_PROJECT: projectId, FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:19014',
    FIRESTORE_EMULATOR_HOST: '127.0.0.1:19015'
});
initializeApp({ projectId });
const db = getFirestore();
const store = createStore(db, {
    documentId: () => FieldPath.documentId(),
    validateFeeds: async () => ({ logo: null, warnings: [] })
});

async function http(action, input = {}, token, expected = 200) {
    const response = await fetch(functionsOrigin + '/mbfPluginStore' + (action === 'publish' ? 'Publish' : ''), {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
        body: JSON.stringify({ action, input }), signal: AbortSignal.timeout(70000)
    });
    const data = await response.json();
    assert.equal(response.status, expected, JSON.stringify(data));
    if (expected !== 200) return data;
    assert.ok(Object.hasOwn(data, 'result'));
    return data.result;
}

async function checkPreflight() {
    const origins = ['https://mybusfinder.fr', 'https://www.mybusfinder.fr', 'https://nightly.mybusfinder.fr'];
    const denied = 'https://other.mbf.test';
    for (const endpoint of ['mbfPluginStore', 'mbfPluginStorePublish']) {
        for (const origin of [...origins, denied]) {
            const response = await fetch(functionsOrigin + '/' + endpoint, {
                method: 'OPTIONS',
                headers: {
                    Origin: origin,
                    'Access-Control-Request-Method': 'POST',
                    'Access-Control-Request-Headers': 'authorization,content-type'
                },
                signal: AbortSignal.timeout(15000)
            });
            const allowed = origin !== denied;
            assert.equal(response.status, allowed ? 204 : 403, endpoint + ' · ' + origin);
            assert.equal(response.headers.get('access-control-allow-origin'), allowed ? origin : null);
            if (allowed) {
                assert.match(response.headers.get('access-control-allow-methods'), /\bPOST\b/);
                assert.match(response.headers.get('access-control-allow-headers'), /\bAuthorization\b/i);
                assert.match(response.headers.get('access-control-allow-headers'), /\bContent-Type\b/i);
            }
        }
    }
}

async function person(tag, { admin = false, verified = true } = {}) {
    const email = tag + '-' + randomBytes(5).toString('hex') + '@mbf.test';
    const password = 'local-fixture-password';
    const user = await getAuth().createUser({ email, password, emailVerified: verified, displayName: 'Prénom Privé' });
    if (admin) await getAuth().setCustomUserClaims(user.uid, { mbfStoreAdmin: true });
    const response = await fetch(authOrigin + '/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=local', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, returnSecureToken: true })
    });
    assert.equal(response.status, 200);
    const { idToken } = await response.json();
    return { uid: user.uid, email, password, token: idToken, email_verified: verified };
}

function fixture(label, feed = 'https://feeds.mbf-fixtures.net/gtfs.zip') {
    const suffix = randomBytes(5).toString('hex');
    const manifest = { format: 'MyBusFinderNetworkPlugin', formatVersion: 1, id: 'fr.fixture.' + suffix, pluginVersion: '1.0.0',
        metadata: { name: 'Réseau privé', author: 'contact@mbf.test' }, network: { defaultColor: '#245719', city: 'Sète', country: 'FR' },
        feeds: { gtfs: { url: feed } } };
    const fields = {
        name: label + ' ' + suffix, networkName: 'Réseau des Étangs', city: 'Sète', region: 'Occitanie',
        country: 'FR', modes: ['bus'], creator: 'Pseudonyme public', shortDescription: 'Horaires du réseau',
        description: '<img src=placeholder> Horaires et lignes du réseau.', keywords: ['Thau', suffix],
        license: 'CC BY 4.0', sources: 'Opérateur du réseau de démonstration', notes: 'Version initiale', version: '1.0.0'
    };
    return { manifest, fields, suffix };
}

async function firestore(path, token, options = {}) {
    return fetch(firestoreOrigin + '/v1/projects/' + projectId + '/databases/(default)/documents/' + path,
        { ...options, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) } });
}

function fieldsForFirestore(data) {
    function encode(value) {
        if (typeof value === 'string') return { stringValue: value };
        if (typeof value === 'boolean') return { booleanValue: value };
        if (Number.isInteger(value)) return { integerValue: String(value) };
        if (typeof value === 'number') return { doubleValue: value };
        if (Array.isArray(value)) return { arrayValue: { values: value.map(encode) } };
        return { mapValue: { fields: fieldsForFirestore(value) } };
    }
    return Object.fromEntries(Object.entries(data).map(([name, value]) => [name, encode(value)]));
}

async function createPrivatePlugin(user, slot, plugin) {
    const database = 'projects/' + projectId + '/databases/(default)';
    const response = await fetch(firestoreOrigin + '/v1/' + database + '/documents:commit', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + user.token },
        body: JSON.stringify({ writes: [{
            update: { name: database + '/documents/mbfPluginAccounts/' + user.uid + '/networks/' + slot,
                fields: fieldsForFirestore({ manifest: plugin, instance: randomUUID(), revision: 1, enabled: true, preferences: {} }) },
            currentDocument: { exists: false }, updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }]
        }] })
    });
    assert.equal(response.status, 200, await response.text());
}

async function installed(uid, id) {
    const docs = await db.collection('mbfPluginAccounts').doc(uid).collection('networks').get();
    return docs.docs.find(doc => doc.get('store.id') === id);
}

async function waitFor(operation, predicate) {
    const end = Date.now() + 10000;
    let value;
    do {
        value = await operation();
        if (predicate(value)) return value;
        await new Promise(resolve => setTimeout(resolve, 200));
    } while (Date.now() < end);
    assert.fail('L’état attendu n’a pas été synchronisé.');
}

async function run() {
    await checkPreflight();
    const [author, installer, moderator, outsider, limited, manual] = await Promise.all([
        person('auteur'), person('installation'), person('moderateur', { admin: true }), person('autre', { verified: false }),
        person('limite'), person('association')
    ]);
    const liveFeed = process.env.MBF_STORE_LIVE_FIXTURE;
    const source = fixture('Étangs', liveFeed);
    const { manifest, fields, suffix } = source;
    const draft = await http('draftSave', { manifest, fields }, author.token);
    assert.equal((await http('draftGet', { id: draft.id }, author.token)).id, draft.id);
    await http('draftGet', { id: draft.id }, installer.token, 404);
    await http('publish', { manifest, fields, confirm: false }, author.token, 400);
    await http('publish', { manifest, fields: { ...fields, creator: author.email }, confirm: true }, author.token, 400);
    await http('publish', { manifest, fields, confirm: true }, outsider.token, 403);
    const publish = (input, owner) => liveFeed ? http('publish', input, owner.token) : store.publish(input, owner);
    const pub = await publish({ manifest, fields, confirm: true, draftUpdatedAt: draft.updatedAt }, author);
    const { id } = pub;
    assert.equal((await publish({ manifest, fields, confirm: true }, author)).id, id);
    const catalogRef = db.collection('mbfStoreCatalog').doc(id);
    assert.equal((await http('creator', {}, author.token)).drafts.length, 0);
    const found = await http('search', { q: 'sete reseau pseudonyme France ' + suffix, country: 'FR', region: 'Occitanie',
        mode: 'bus', live: 'no', sort: 'name', rating: '', published: '', updated: '' });
    assert.deepEqual(found.items.map(value => value.id), [id]);
    const entry = await http('detail', { id });
    assert.equal(entry.description, fields.description);
    assert.ok(!JSON.stringify(entry).includes(author.uid) && !JSON.stringify(entry).includes(author.email));
    assert.ok((await http('discover')).newest.some(item => item.id === id));
    assert.equal((await firestore('mbfStoreCatalog/' + id, installer.token)).status, 403);
    assert.equal((await firestore('mbfStoreCreators/' + author.uid, author.token)).status, 403);
    assert.equal((await firestore('mbfStoreAvailability/' + id)).status, 403);
    assert.equal((await firestore('mbfStoreAvailability/' + id, installer.token)).status, 200);
    await http('install', { id, action: 'install', version: '1.0.0' }, null, 401);
    await http('install', { id, action: 'install', version: '1.0.0' }, outsider.token, 403);
    await http('candidate', { id, action: 'install' }, installer.token);
    await http('rate', { id, stars: 4 }, installer.token, 403);
    await http('install', { id, action: 'install', version: '1.0.0' }, installer.token);
    await http('install', { id, action: 'install', version: '1.0.0' }, installer.token, 409);
    let slot = await installed(installer.uid, id);
    assert.equal(slot.get('enabled'), false);
    assert.equal(slot.get('store.sourceId'), manifest.id);
    const slotPath = 'mbfPluginAccounts/' + installer.uid + '/networks/' + slot.id;
    assert.equal((await firestore(slotPath, author.token)).status, 403);
    assert.equal((await firestore(slotPath, installer.token)).status, 200);
    for (const [field, value] of [['store.version', { stringValue: '9.9.9' }], ['manifest.metadata.name', { stringValue: 'Changement' }]]) {
        const response = await firestore(slotPath + '?updateMask.fieldPaths=' + field, installer.token, {
            method: 'PATCH', body: JSON.stringify({ fields: field.startsWith('store') ?
                { store: { mapValue: { fields: { version: value } } } } :
                { manifest: { mapValue: { fields: { metadata: { mapValue: { fields: { name: value } } } } } } } })
        });
        assert.equal(response.status, 403);
    }
    const stats = await firestore('mbfStoreCatalog/' + id + '?updateMask.fieldPaths=installs', installer.token, {
        method: 'PATCH', body: JSON.stringify({ fields: { installs: { integerValue: '9999' } } })
    });
    assert.equal(stats.status, 403);
    await http('favorite', { id, value: true }, installer.token);
    assert.deepEqual((await http('listFavorites', {}, installer.token)).items.map(item => item.id), [id]);
    await http('rate', { id, stars: 4, comment: 'Merci <b>beaucoup</b>' }, installer.token);
    await http('rate', { id, stars: 5, comment: 'Merci' }, installer.token);
    await http('rate', { id, stars: 1 }, author.token, 403);
    let reviews = await http('reviewList', { id });
    assert.equal(reviews.items.length, 1);
    assert.equal((await http('detail', { id })).rating, 5);
    assert.ok(!JSON.stringify(reviews).includes(installer.uid));
    const reviewId = reviews.items[0].id;
    await http('report', { id, review: reviewId, reason: 'inappropriate' }, author.token);
    await http('report', { id, review: reviewId, reason: 'inappropriate' }, author.token, 409);
    await http('listModeration', {}, author.token, 403);
    await http('moderate', { id, action: 'verify', note: 'Test' }, author.token, 403);
    const incidents = (await http('listModeration', {}, moderator.token)).items;
    const reportId = incidents.find(item => item.reviewId === reviewId).id;
    assert.equal((await http('moderationTarget', { id, reviewId }, moderator.token)).review.comment, 'Merci');
    await http('moderate', { id, reportId, action: 'hide-review', note: 'Modération de test' }, moderator.token);
    assert.equal((await http('detail', { id })).reviewCount, 0);
    await http('rate', { id, stars: 3 }, installer.token, 403);
    await http('moderate', { id, reportId, action: 'restore-review', note: 'Restauration de test' }, moderator.token);
    await http('moderate', { id, reportId, action: 'resolve', note: 'Signalement traité' }, moderator.token);
    await http('rate', { id, stars: null }, installer.token);
    assert.equal((await http('detail', { id })).reviewCount, 0);
    await http('moderate', { id, action: 'verify', note: 'Vérification de test' }, moderator.token);
    await http('moderate', { id, action: 'recommend', note: 'Sélection de test' }, moderator.token);
    assert.equal((await http('discover')).recommended.some(item => item.id === id), true);
    assert.equal((await http('listModeration', { log: true }, moderator.token)).items.some(item => item.pluginId === id), true);

    const editor = await http('editor', { id }, author.token);
    await http('editMetadata', { id, fields: { ...fields, name: fields.name + ' actualisé' }, basedOn: editor.updatedAt }, author.token);
    const modified = await http('editor', { id }, author.token);
    const nextVersion = { ...fields, version: '1.1.0', notes: 'Modifications de test' };
    await publish({ manifest, fields: nextVersion, confirm: true, basedOn: modified.updatedAt }, author);
    assert.equal((await http('history', { id })).items[0].version, '1.1.0');
    assert.equal((await http('updates', { ids: [id] }, installer.token))[0].version, '1.1.0');
    const preference = await firestore(slotPath + '?updateMask.fieldPaths=preferences.favoriteLines', installer.token, {
        method: 'PATCH', body: JSON.stringify({ fields: { preferences: { mapValue: { fields: {
            favoriteLines: { stringValue: '["r"]' }
        } } } } })
    });
    assert.equal(preference.status, 200);
    const base = { instance: slot.get('instance'), revision: slot.get('revision') };
    await http('install', { id, action: 'update', version: '1.1.0', base }, installer.token);
    slot = await installed(installer.uid, id);
    assert.equal(slot.get('store.previous'), '1.0.0');
    assert.equal(slot.get('preferences.favoriteLines'), '["r"]');
    assert.equal((await http('candidate', { id, action: 'restore' }, installer.token)).version, '1.0.0');
    await http('install', { id, action: 'restore', version: '1.0.0', base: {
        instance: slot.get('instance'), revision: slot.get('revision')
    } }, installer.token);

    await http('moderate', { id, action: 'suspend', note: 'Test du blocage de sécurité' }, moderator.token);
    await http('detail', { id }, null, 409);
    await http('candidate', { id }, installer.token, 409);
    assert.equal((await db.collection('mbfStoreAvailability').doc(id).get()).get('blocked'), true);
    assert.equal((await http('search', { q: suffix })).items.length, 0);
    await http('moderate', { id, action: 'republish', note: 'Test de rétablissement' }, moderator.token);
    const latest = await http('editor', { id }, author.token);
    await http('authorState', { id, state: 'unlisted', basedOn: latest.updatedAt }, author.token);
    await http('detail', { id }, null, 404);
    assert.equal((await installed(installer.uid, id)).exists, true);
    const unlisted = await http('editor', { id }, author.token);
    await http('authorState', { id, state: 'published', basedOn: unlisted.updatedAt }, author.token);
    assert.equal((await firestore(slotPath, installer.token, { method: 'DELETE' })).status, 200);
    const concurrent = await Promise.allSettled([
        store.install({ id, action: 'install', version: '1.1.0' }, installer),
        store.install({ id, action: 'install', version: '1.1.0' }, installer)
    ]);
    assert.equal(concurrent.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal((await catalogRef.get()).get('installs'), 1);
    const manualSlots = db.collection('mbfPluginAccounts').doc(manual.uid).collection('networks');
    const legacy = { manifest: MBF.validate(manifest), enabled: true, instance: randomUUID(), revision: 1,
        updatedAt: new Date(), preferences: { favoriteLines: '["r"]' } };
    await manualSlots.doc('0').set(legacy);
    const complete = MBF.validate({
        ...manifest, id: manifest.id + '.complet',
        metadata: { name: 'Réseau MBF', author: 'Auteur privé', license: 'CC BY 4.0', description: 'Un réseau',
            attribution: 'Données GTFS', website: 'https://data.example.com', dataLicense: 'https://data.example.com/license' },
        network: { shortName: 'MBF', city: 'Sète', region: 'Occitanie', country: 'FR', language: 'fr-FR',
            timezone: 'Europe/Paris', defaultColor: '#245719', defaultTextColor: '#FFFFFF', routeColor: '#245719',
            map: { latitude: 43.4, longitude: 3.8, zoom: 12 }, logo: 'https://data.example.com/logo.png' },
        feeds: { ...manifest.feeds, gtfsRealtime: {
            vehiclePositions: { url: 'https://data.example.com/vehicles' },
            tripUpdates: { url: 'https://data.example.com/trips' },
            serviceAlerts: { url: 'https://data.example.com/alerts' },
            combined: { url: 'https://data.example.com/rt', entities: ['vehiclePositions', 'tripUpdates', 'serviceAlerts'] }
        } },
        options: { positionPrediction: true, routeShapes: true, preferGtfsColors: true, tripIdPrefix: 'rt:',
            routeIdPrefix: 'rt:', stopIdPrefix: 'rt:', vehicleIdPrefix: 'rt:' }
    });
    await createPrivatePlugin(manual, 1, complete);
    await http('install', { id, version: '1.1.0', action: 'install' }, manual.token, 409);
    await http('install', { id, version: '1.1.0', action: 'attach', base: { instance: legacy.instance, revision: 1 } }, manual.token);
    const attached = await installed(manual.uid, id);
    assert.equal(attached.id, '0');
    assert.equal(attached.get('manifest.id'), manifest.id);
    assert.equal(attached.get('preferences.favoriteLines'), '["r"]');
    const full = db.collection('mbfPluginAccounts').doc(limited.uid).collection('networks');
    const batch = db.batch();
    for (let index = 0; index < MBF.MAX_PLUGINS; index++) {
        batch.create(full.doc(String(index)), { ...legacy, instance: randomUUID(),
            manifest: { ...legacy.manifest, id: 'fr.fixture.full' + index } });
    }
    await batch.commit();
    const limit = await http('install', { id, version: '1.1.0', action: 'install' }, limited.token, 409);
    assert.match(limit.message, /limite de 20/);
    await http('moderate', { id, action: 'ban', note: 'Limite de test' }, moderator.token);
    const current = await http('editor', { id }, author.token);
    await http('publish', { manifest, fields: { ...fields, version: '1.2.0' }, confirm: true, basedOn: current.updatedAt }, author.token, 403);
    await http('moderate', { id, action: 'unban', note: 'Fin du test' }, moderator.token);
    await getAuth().deleteUser(author.uid);
    await waitFor(() => catalogRef.get(), doc => doc.get('state') === 'unlisted');
    assert.equal((await installed(installer.uid, id)).exists, true);
    console.log('Store Auth, Firestore, Functions, Rules, publication, recherche, mise à jour, avis et modération validés.');
    console.log('Publication testée avec ' + (liveFeed ? 'le téléchargement réel d’un GTFS public.' : 'un validateur de flux injecté.'));
}

module.exports = { db, http, person, fixture, store, installed, projectId, authOrigin, firestoreOrigin, waitFor };
if (require.main === module) run().then(() => db.terminate()).catch(error => {
    console.error(error);
    process.exitCode = 1;
    return db.terminate();
});
