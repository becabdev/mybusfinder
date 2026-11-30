'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { isPublicIP, resolvePublic, verifyLogo } = require('../functions/plugin-store/feed-check.cjs');
const M = require('../functions/plugin-store/model.cjs');
const { pageOptions } = require('../functions/plugin-store/service.cjs');

const config = {
    format: 'MyBusFinderNetworkPlugin', formatVersion: 1, pluginVersion: '1.0.0', id: 'fr.fixture.bus',
    metadata: { name: 'Réseau privé', author: 'contact@placeholder.net', attribution: 'Données GTFS de la ville' },
    network: { city: 'Sète', country: 'FR' }, feeds: { gtfs: { url: 'https://data.example.com/gtfs.zip' } }
};
const fields = {
    name: 'Étoile des Étangs', networkName: 'Les Mouettes', creator: 'Sillage', city: 'Sète', region: 'Occitanie',
    country: 'FR', modes: ['bus', 'tram'], shortDescription: 'Horaires', description: 'Horaires du réseau.',
    license: 'CC BY 4.0', sources: 'Opérateur du réseau', attribution: 'Données GTFS de la ville', keywords: ['Thau'], version: '1.1.0'
};

test('la copie publique utilise un pseudonyme explicite et laisse la configuration privée intacte', () => {
    const data = M.publication(fields, true);
    const pub = M.publicManifest(config, data);
    assert.equal(pub.pluginVersion, '1.1.0');
    assert.equal(pub.metadata.attribution, config.metadata.attribution);
    assert.equal(pub.metadata.author, 'Sillage');
    assert.equal(config.metadata.author, 'contact@placeholder.net');
    assert.equal(config.metadata.name, 'Réseau privé');
    assert.equal(M.publicManifest(config, M.publication({ ...fields, attribution: '' }, true)).metadata.attribution, undefined);
    assert.equal(pub.metadata.name, fields.name);
    assert.equal(M.sameConfiguration(config, pub), true);
    assert.equal(M.sameConfiguration(config, { ...pub, feeds: { gtfs: { url: 'https://data.example.com/autre.zip' } } }), false);
});

test('la publication refuse les sources authentifiées, données privées et champs inattendus', () => {
    assert.throws(() => M.publication({ ...fields, creator: 'contact@placeholder.net' }, true), /privé/);
    assert.throws(() => M.publication({ ...fields, sources: 'https://data.example.com/gtfs.zip?secret=test' }, true), /secret apparent/);
    assert.throws(() => M.publication({ ...fields, sources: 'https://data.example.com/gtfs.zip?other=test' }, true), /HTTPS publique/);
    assert.throws(() => M.publication({ ...fields, official: true }, true), /inconnus/);
    assert.throws(() => M.publicManifest({ ...config, feeds: { gtfs: { url: 'https://data.example.com/token/private.zip' } } },
        M.publication(fields, true)), /privée/);
    assert.throws(() => M.publicManifest({ ...config, feeds: { gtfs: { url: 'https://app.mybusfinder.fr/gtfs.zip' } } },
        M.publication(fields, true)), /privée/);
    assert.throws(() => M.publication({ ...fields, version: '1.01.0' }, true), /format/);
    assert.throws(() => M.publication({ ...fields, description: 'é'.repeat(4001) }, true), /4000/);
});

test('les clés de recherche couvrent les préfixes des champs géographiques et des auteurs', () => {
    const data = M.publication(fields, true);
    const keys = M.searchKeys(data);
    for (const token of ['eto', 'mouet', 'sete', 'occit', 'france', 'silla', 'thau']) assert.ok(keys.includes(token), token);
    const search = pageOptions({ q: 'Sète France', country: 'fr', region: 'Occitanie', mode: 'tram', live: 'no', sort: 'rated' });
    assert.ok(M.facets(data, false).includes(search.facet));
    assert.deepEqual(search.terms, ['france', 'sete']);
    assert.throws(() => pageOptions({ sort: 'constructor' }), /Filtres/);
    assert.throws(() => pageOptions({ updated: '2026-02-31' }), /Date/);
});

test('la comparaison de versions est numérique et l’installation conserve l’identité et les préférences', () => {
    assert.ok(M.compareVersions('1.10.0', '1.9.9') > 0);
    const id = 'dbc416b8-ab14-4148-87c0-36713508e0f9';
    const publication = M.publicManifest(config, M.publication(fields, true));
    assert.equal(M.MBF.customId(M.MBF.runtimeId(M.installationId(id))), true);
    const old = { instance: 'installation', revision: 3, enabled: true, preferences: { favoriteLines: '["A"]' }, manifest: config };
    const installed = M.installedDocument({ exists: true, data: () => old }, publication, { id, version: '1.1.0' });
    assert.equal(installed.revision, 4);
    assert.equal(installed.instance, old.instance);
    assert.equal(installed.manifest.id, old.manifest.id);
    assert.deepEqual(installed.preferences, old.preferences);
    assert.equal(M.installedDocument({ exists: false }, publication, { id, version: '1.1.0' }).enabled, false);
});

test('le contrôle de résolution exclut les plages locales, privées et réservées en IPv4 et IPv6', async () => {
    for (const ip of ['127.1.2.3', '10.42.0.1', '100.64.0.5', '169.254.169.254', '172.20.1.1', '192.168.10.1', '198.18.0.5',
        '192.0.2.2', '198.51.100.2', '203.0.113.2', '239.0.0.1', '255.255.255.255', '::', '::1', '::ffff:127.0.0.1',
        '64:ff9b::a00:1', '2001:db8::1', '3fff::1', 'fe80::1', 'fd00::1']) assert.equal(isPublicIP(ip), false, ip);
    for (const ip of ['93.184.215.14', '2606:4700::1111']) assert.equal(isPublicIP(ip), true, ip);
    await assert.rejects(resolvePublic('domain.example.com', {
        resolve4: async () => ['93.184.215.14'], resolve6: async () => ['::1']
    }), /interdite/);
    assert.equal(await resolvePublic('domain.example.com', {
        resolve4: async () => ['93.184.215.14'], resolve6: async () => []
    }), '93.184.215.14');
});

test('le logo doit annoncer un PNG de dimensions bornées', () => {
    const png = Buffer.alloc(33);
    Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(png);
    png.writeUInt32BE(200, 16);
    png.writeUInt32BE(200, 20);
    assert.doesNotThrow(() => verifyLogo(png));
    png.writeUInt32BE(800, 16);
    assert.throws(() => verifyLogo(png), /512/);
});
