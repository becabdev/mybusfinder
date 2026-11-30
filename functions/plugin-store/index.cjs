'use strict';

const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore, FieldPath } = require('firebase-admin/firestore');
const { onRequest } = require('firebase-functions/v2/https');
const { defineString } = require('firebase-functions/params');
const v1 = require('firebase-functions/v1');
const { createStore } = require('./service.cjs');
const { verifyFeeds } = require('./feed-check.cjs');
const { StoreError, shape } = require('./model.cjs');

const region = 'europe-west1';
const origins = defineString('MBF_STORE_ORIGINS', {
    default: ['https://mybusfinder.fr', 'https://www.mybusfinder.fr', 'https://nightly.mybusfinder.fr'].join(',')
});
initializeApp();
const db = getFirestore();
const documentId = () => FieldPath.documentId();
// The request handler applies the CORS policy in both Firebase and the emulator.
const options = { region, cors: false, maxInstances: 6, concurrency: 12, timeoutSeconds: 30, memory: '256MiB' };
const fields = {
    discover: [], search: ['q', 'country', 'region', 'mode', 'live', 'sort', 'rating', 'published', 'updated', 'cursor'],
    detail: ['id', 'personal'], history: ['id', 'cursor'], reviewList: ['id', 'cursor'],
    candidate: ['id', 'action'], install: ['id', 'action', 'version', 'base'], updates: ['ids'],
    favorite: ['id', 'value'], listFavorites: ['cursor'], rate: ['id', 'stars', 'comment'],
    report: ['id', 'review', 'reason', 'comment'], creator: ['cursor'], editor: ['id', 'sourceId'],
    draftSave: ['manifest', 'fields', 'basedOn', 'id'], draftGet: ['id'], draftDelete: ['id', 'basedOn'],
    editMetadata: ['id', 'fields', 'basedOn'], authorState: ['id', 'state', 'basedOn'],
    listModeration: ['cursor', 'state', 'log'], moderationTarget: ['id', 'reviewId'],
    moderate: ['id', 'reportId', 'reviewId', 'action', 'note'],
    publish: ['manifest', 'fields', 'confirm', 'basedOn', 'draftUpdatedAt']
};
const privateActions = new Set(['candidate', 'install', 'updates', 'favorite', 'listFavorites', 'rate', 'report', 'creator',
    'editor', 'draftSave', 'draftGet', 'draftDelete', 'editMetadata', 'authorState', 'listModeration', 'moderationTarget', 'moderate', 'publish']);

async function authenticate(req, action) {
    const header = req.get('authorization');
    if (!header && !privateActions.has(action)) return null;
    if (!header || !/^Bearer [\w.-]{10,8192}$/.test(header)) {
        throw new StoreError(401, 'sign-in', 'Connectez-vous à BecabConnect.');
    }
    try {
        return await getAuth().verifyIdToken(header.slice(7), true);
    } catch { throw new StoreError(401, 'sign-in', 'Session BecabConnect expirée. Reconnectez-vous.'); }
}

function handle(onlyPublish) {
    return async (req, res) => {
        const permitted = origins.value().split(',').map(value => value.trim()).filter(Boolean);
        const origin = req.get('origin');
        const emulator = process.env.FUNCTIONS_EMULATOR === 'true';
        const loopback = /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/;
        const allowed = origin && (permitted.includes(origin) || (emulator && loopback.test(origin)));
        res.set('X-Content-Type-Options', 'nosniff').set('Cache-Control', 'no-store').vary('Origin');
        if (allowed) res.set('Access-Control-Allow-Origin', origin);
        if (origin && !allowed) return res.status(403).json({ code: 'origin', message: 'Origine du Store non autorisée.' });
        if (req.method === 'OPTIONS') {
            return res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
                .set('Access-Control-Allow-Headers', 'Authorization, Content-Type').set('Access-Control-Max-Age', '600')
                .status(204).end();
        }

        try {
            const feedOrigin = permitted.includes(origin) ? origin : permitted[0];
            const store = createStore(db, { documentId, validateFeeds: plugin => verifyFeeds(plugin, feedOrigin) });
            if (!onlyPublish && req.method === 'GET') {
                const image = /^\/logo\/([a-f0-9-]+)\/([.0-9]+)$/.exec(req.path);
                if (!image) throw new StoreError(404, 'missing', 'Ressource introuvable.');
                const bytes = await store.logo(image[1], image[2]);
                return res.set('Cache-Control', 'public, max-age=60').type('png').send(bytes);
            }
            if (req.method !== 'POST' || !req.is('application/json')) {
                throw new StoreError(405, 'method', 'Cette opération attend une requête JSON.');
            }
            if (req.rawBody?.length > 32 * 1024) throw new StoreError(413, 'size', 'Requête trop volumineuse.');
            const { action, input } = shape(req.body, ['action', 'input']);
            if (typeof action !== 'string' || !Object.hasOwn(fields, action) || onlyPublish !== (action === 'publish')) {
                throw new StoreError(404, 'missing', 'Opération Store inconnue.');
            }
            const args = shape(input ?? {}, fields[action]);
            if (action === 'install' && args.base != null) shape(args.base, ['instance', 'revision']);
            const user = await authenticate(req, action);
            const result = await store[action](args, user);
            return res.json({ result });
        } catch (error) {
            if (error instanceof StoreError) return res.status(error.status).json({ code: error.code, message: error.message });
            // Avoid logging community payloads or credentials.
            console.error('My Bus Finder Store request failed', { code: error.code, name: error.name });
            return res.status(503).json({ code: 'unavailable', message: 'Le Store est momentanément indisponible.' });
        }
    };
}

exports.mbfPluginStore = onRequest(options, handle(false));
exports.mbfPluginStorePublish = onRequest({ ...options, maxInstances: 3, concurrency: 1, memory: '1GiB', timeoutSeconds: 65 }, handle(true));
exports.mbfPluginStoreAccountDeleted = v1.region(region).runWith({ failurePolicy: true, timeoutSeconds: 120 })
    .auth.user().onDelete(user => createStore(db, { documentId }).removeAccount(user.uid));
