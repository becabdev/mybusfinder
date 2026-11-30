'use strict';

const { randomUUID } = require('node:crypto');
const M = require('./model.cjs');

const HOUR = 3600000;
const DAY = 24 * HOUR;
const PAGE = 16;
const SECTIONS = { popular: 'popular', newest: 'recent', updated: 'updated', rated: 'rated', recommended: 'updated' };
const REPORT_STATES = ['open', 'resolved', 'dismissed'];
const CARD_FIELDS = ['summary', 'state', 'latest', 'publishedAt', 'updatedAt', 'installs', 'rating', 'reviewCount', 'verified', 'recommended'];

function signed(user, verified = false) {
    if (!user?.uid) M.reject('Connectez-vous à BecabConnect.', 'sign-in', 401);
    if (verified && !user.email_verified) M.reject('Vérifiez votre adresse BecabConnect avant cette action.', 'verify-email', 403);
    return user.uid;
}

function admin(user) {
    signed(user);
    if (user.mbfStoreAdmin !== true) M.reject('Accès réservé à la modération.', 'forbidden', 403);
}

const conflict = message => M.reject(message, 'conflict', 409);
const missing = () => M.reject('Cette publication est indisponible.', 'missing', 404);
const suspended = () => M.reject('Ce plugin est suspendu pour des raisons de sécurité.', 'suspended', 409);
const draftId = value => {
    if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) M.reject('Brouillon invalide.');
    return value;
};
const recordId = value => {
    if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) M.reject('Identifiant invalide.');
    return value;
};

function card(id, data) {
    if (!data?.summary || typeof data.summary.name !== 'string' || typeof data.latest !== 'string' ||
        !Array.isArray(data.summary.modes)) return null;
    const { name, networkName, creator, shortDescription, city, region, country, modes, color, textColor, realtime, realtimeVerified, hasLogo } = data.summary;
    const { state, latest, publishedAt, updatedAt, installs, rating, reviewCount, verified, recommended } = data;
    return { id, name, networkName, creator, shortDescription, city, region, country, modes, color, textColor, realtime, realtimeVerified, hasLogo,
        state, version: latest, publishedAt, updatedAt, installs, rating, reviewCount, verified, recommended };
}

function cursor(value, orderedBy) {
    if (value == null) return null;
    if (!Array.isArray(value) || value.length !== 2 ||
        (orderedBy === 'nameKey' ? typeof value[0] !== 'string' || value[0].length > 120 : !Number.isFinite(value[0]))) {
        M.reject('Curseur invalide.');
    }
    return value;
}

function pageOptions(input) {
    const data = M.shape(input, ['q', 'country', 'region', 'mode', 'live', 'sort', 'rating', 'published', 'updated', 'cursor']);
    const query = M.text(data.q, 100, 'Recherche', { privacy: false });
    const terms = [...new Set(M.words(query).map(token => Array.from(token).slice(0, 28).join('')))]
        .sort((a, b) => b.length - a.length);
    if (terms.length > 10) M.reject('Utilisez jusqu’à dix mots.');
    const country = M.text(data.country, 2, 'Pays').toUpperCase();
    const region = M.regionKey(M.text(data.region, 100, 'Région'));
    const mode = data.mode || '';
    const live = data.live || '';
    const sort = data.sort || 'recent';
    if ((country && !/^[A-Z]{2}$/.test(country)) || (mode && !M.MODES.includes(mode)) ||
        !['', 'yes', 'no'].includes(live) || !Object.hasOwn(M.SORTS, sort)) M.reject('Filtres du catalogue invalides.');
    const rating = Number(data.rating ?? 0);
    if (!Number.isInteger(rating) || rating < 0 || rating > 5) M.reject('Filtre de note invalide.');
    function since(value) {
        if (value == null || value === '') return 0;
        if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) ||
            new Date(value).toISOString().slice(0, 10) !== value) M.reject('Date de filtre invalide.');
        return Date.parse(value);
    }
    const field = M.SORTS[sort];
    const next = cursor(data.cursor, field);
    if (next) M.id(next[1]);
    return { terms, facet: M.facet(country, region, mode, live), field, sort, next, rating,
        published: since(data.published), updated: since(data.updated) };
}

function validRelease(doc, version) {
    if (!doc.exists) missing();
    const data = doc.data();
    const manifest = M.manifest(data.manifest);
    if (manifest.pluginVersion !== version) M.reject('Version publiée incohérente.', 'invalid-release', 422);
    return { ...data, manifest };
}

function reviewView(doc) {
    const { stars, comment, editedAt } = doc.data();
    return { id: doc.id, stars, comment, editedAt };
}

function createStore(db, { documentId, validateFeeds, now = Date.now }) {
    const catalog = db.collection('mbfStoreCatalog');
    const details = db.collection('mbfStoreDetails');
    const owners = db.collection('mbfStoreCreators');
    const availability = db.collection('mbfStoreAvailability');
    const reviews = db.collection('mbfStoreReviews');
    const favorites = db.collection('mbfStoreFavorites');
    const receipts = db.collection('mbfStoreInstalls');
    const reports = db.collection('mbfStoreReports');
    const audit = db.collection('mbfStoreModeration');
    const quotas = db.collection('mbfStoreQuotas');
    const canonicalReview = (id, uid) => reviews.doc(M.key('review', id, uid));
    const favoriteRef = (id, uid) => favorites.doc(M.key('favorite', id, uid));
    const releases = id => catalog.doc(id).collection('mbfStoreReleases');

    function ordered(query, field, direction = 'desc') {
        return query.orderBy(field, direction).orderBy(documentId(), direction);
    }

    async function applyQuota(tx, uid, action, max, duration = HOUR) {
        const ref = quotas.doc(M.key('quota', uid, action));
        const doc = await tx.get(ref);
        const previous = doc.data();
        const time = now();
        const current = previous && previous.until > time ? previous : { count: 0, until: time + duration };
        if (current.count >= max) M.reject('Trop de demandes. Réessayez plus tard.', 'rate-limit', 429);
        return () => tx.set(ref, { count: current.count + 1, until: current.until, expiresAt: new Date(current.until + DAY) });
    }

    async function access(id, user) {
        const doc = await catalog.doc(id).get();
        const data = doc.data();
        if (M.publicState(data) || (data && (user?.uid === data.owner || user?.mbfStoreAdmin === true))) return data;
        if (M.blocked(data)) suspended();
        missing();
    }

    async function discover() {
        const result = await Promise.all(Object.entries(SECTIONS).map(async ([section, sort]) => {
            let query = catalog.where('state', '==', 'published');
            if (section === 'popular') query = query.where('installs', '>', 0);
            if (section === 'rated') query = query.where('rating', '>', 0);
            if (section === 'recommended') query = query.where('recommended', '==', true);
            const docs = await ordered(query, M.SORTS[sort]).select(...CARD_FIELDS).limit(4).get();
            return [section, docs.docs.map(doc => card(doc.id, doc.data())).filter(Boolean)];
        }));
        return Object.fromEntries(result);
    }

    async function search(input) {
        const f = pageOptions(input);
        const key = f.terms[0];
        let query = catalog.where('state', '==', 'published')
            .where(key ? 'searchKeys' : 'facetKeys', 'array-contains', key || f.facet);
        if (f.sort === 'rated' && f.rating) query = query.where('rating', '>=', f.rating);
        if (f.sort === 'recent' && f.published) query = query.where('publishedAt', '>=', f.published);
        if (f.sort === 'updated' && f.updated) query = query.where('updatedAt', '>=', f.updated);
        query = ordered(query, f.field, f.sort === 'name' ? 'asc' : 'desc');
        if (f.next) query = query.startAfter(...f.next);
        const fields = new Set([...CARD_FIELDS, f.field]);
        if (key) fields.add('facetKeys');
        if (f.terms.length > 1) fields.add('searchKeys');
        const refine = key || (f.rating && f.sort !== 'rated') || (f.published && f.sort !== 'recent') || (f.updated && f.sort !== 'updated');
        const bound = refine ? 60 : PAGE;
        const docs = await query.select(...fields).limit(bound + 1).get();
        const items = [];
        let index = 0;
        while (index < Math.min(bound, docs.size) && items.length < PAGE) {
            const doc = docs.docs[index++];
            const data = doc.data();
            if ((key && (!data.facetKeys?.includes(f.facet) || !f.terms.slice(1).every(term => data.searchKeys?.includes(term)))) ||
                data.rating < f.rating || data.publishedAt < f.published || data.updatedAt < f.updated) continue;
            const result = card(doc.id, data);
            if (result) items.push(result);
        }
        const last = docs.docs[index - 1];
        return { items, next: index < docs.size ? [last.get(f.field), last.id] : null };
    }

    async function detail({ id, personal }, user) {
        id = M.id(id);
        const data = await access(id, user);
        const summary = card(id, data);
        if (!summary) M.reject('La fiche de ce plugin est incomplète.', 'invalid-release', 422);
        const member = personal === true && user?.uid;
        const [more, mine, favorite, receipt] = await Promise.all([
            details.doc(id).get(),
            member ? canonicalReview(id, member).get() : null,
            member ? favoriteRef(id, member).get() : null,
            member && member !== data.owner ? receipts.doc(M.key('installation', id, member)).get() : null
        ]);
        if (!more.exists || more.get('version') !== data.latest) conflict('La fiche a changé. Rouvrez-la.');
        const { description, keywords, license, sources, attribution, dataLicense, warnings, features } = more.data();
        return { ...summary, sourceId: data.sourceId, description, keywords, license, sources, attribution, dataLicense,
            warnings: warnings || [], features,
            management: user?.uid === data.owner || user?.mbfStoreAdmin === true ? { state: data.state, note: data.moderationNote || '' } : null,
            review: mine?.exists && mine.get('active') ? reviewView(mine) : null,
            favorite: favorite?.exists === true, own: user?.uid === data.owner, canReview: receipt?.exists === true };
    }

    async function history({ id, cursor: after }, user) {
        id = M.id(id);
        await access(id, user);
        let query = ordered(releases(id), 'createdAt').select('createdAt', 'notes', 'warnings');
        const next = cursor(after, 'createdAt');
        if (next) query = query.startAfter(next[0], M.version(next[1]));
        const docs = await query.limit(PAGE + 1).get();
        const items = docs.docs.slice(0, PAGE).map(doc => ({ version: doc.id, ...doc.data() }));
        return { items, next: docs.size > PAGE ? [items.at(-1).createdAt, items.at(-1).version] : null };
    }

    async function reviewList({ id, cursor: after }, user) {
        id = M.id(id);
        await access(id, user);
        let query = ordered(reviews.where('pluginId', '==', id).where('visible', '==', true), 'editedAt');
        const next = cursor(after, 'editedAt');
        if (next) query = query.startAfter(next[0], recordId(next[1]));
        const docs = await query.limit(PAGE + 1).get();
        const items = docs.docs.slice(0, PAGE).map(reviewView);
        return { items, next: docs.size > PAGE ? [items.at(-1).editedAt, items.at(-1).id] : null };
    }

    async function logo(id, version) {
        const item = await catalog.doc(M.id(id)).get();
        if (!M.publicState(item.data()) || item.get('latest') !== M.version(version)) missing();
        const doc = await releases(id).doc(version).collection('mbfStoreMedia').doc('logo').get();
        if (!doc.exists) missing();
        return doc.get('bytes');
    }

    async function candidate({ id, action = 'install' }, user) {
        const uid = signed(user, ['install', 'attach'].includes(action));
        id = M.id(id);
        if (!['install', 'attach', 'update', 'restore'].includes(action)) M.reject('Action d’installation inconnue.');
        const doc = await catalog.doc(id).get();
        const data = doc.data();
        if (M.blocked(data)) suspended();
        let wanted = data?.latest;
        if (action === 'restore') {
            if (!M.readable(data)) missing();
            const slots = await db.collection('mbfPluginAccounts').doc(uid).collection('networks').limit(M.MBF.MAX_PLUGINS).get();
            const current = slots.docs.find(doc => doc.get('store.id') === id);
            wanted = current?.get('store.previous');
            if (!wanted) conflict('Aucune version précédente à restaurer.');
        } else if (!M.publicState(data)) missing();
        const release = validRelease(await releases(id).doc(wanted).get(), wanted);
        return { version: wanted, manifest: release.manifest, notes: release.notes };
    }

    async function install({ id, action, version, base }, user) {
        const uid = signed(user, ['install', 'attach'].includes(action));
        id = M.id(id);
        M.version(version);
        if (!['install', 'attach', 'update', 'restore'].includes(action)) M.reject('Action d’installation inconnue.');
        const ref = catalog.doc(id);
        const account = db.collection('mbfPluginAccounts').doc(uid).collection('networks');
        const slotRefs = Array.from({ length: M.MBF.MAX_PLUGINS }, (_, index) => account.doc(String(index)));
        const receipt = receipts.doc(M.key('installation', id, uid));
        return db.runTransaction(async tx => {
            const [item, revision, receiptDoc, ...slots] = await tx.getAll(ref, releases(id).doc(version), receipt, ...slotRefs);
            const data = item.data();
            if (M.blocked(data)) suspended();
            if (action === 'restore' ? !M.readable(data) : !M.publicState(data)) missing();
            const existing = slots.find(doc => doc.get('store.id') === id);
            if (existing?.get('store.version') === version) {
                if (action === 'install' || action === 'attach') conflict('Ce plugin est déjà installé.');
                return { version, enabled: existing.get('enabled') };
            }
            if (action !== 'restore' && data.latest !== version) conflict('Une autre version est disponible. Rouvrez la fiche.');
            const release = validRelease(revision, version);
            let target;
            if (action === 'update' || action === 'restore') {
                if (!existing || base?.instance !== existing.get('instance') || base?.revision !== existing.get('revision')) {
                    conflict('L’installation a changé sur un autre appareil. Rouvrez la fiche.');
                }
                if (action === 'restore' && existing.get('store.previous') !== version) conflict('La version de récupération a changé.');
                target = existing;
            } else {
                if (existing) conflict('Ce plugin est déjà installé.');
                const same = slots.find(doc => !doc.get('store') && doc.get('manifest.id') === release.manifest.id &&
                    M.sameConfiguration(doc.get('manifest'), release.manifest));
                if (action === 'attach') {
                    if (!same || base?.instance !== same.get('instance') || base?.revision !== same.get('revision')) {
                        conflict('Le réseau privé a changé ou sa configuration diffère de la version publique.');
                    }
                    target = same;
                } else {
                    if (same) M.reject('Un réseau privé utilise cette configuration. Associez-le pour conserver ses préférences.', 'attach', 409);
                    target = slots.find(doc => !doc.exists);
                    if (!target) conflict('Le compte a atteint la limite de ' + M.MBF.MAX_PLUGINS + ' réseaux.');
                    if (slots.some(doc => doc.get('manifest.id') === M.installationId(id))) {
                        conflict('Un import portant l’identifiant réservé de cette publication est déjà installé.');
                    }
                }
            }
            const charge = await applyQuota(tx, uid, 'install', 45);
            const provenance = { id, version, sourceId: data.sourceId };
            if (existing) provenance.previous = existing.get('store.version');
            const stored = M.installedDocument(target, release.manifest, provenance);
            tx.set(target.ref, { ...stored, updatedAt: new Date(now()) });
            if (!receiptDoc.exists) {
                tx.create(receipt, { pluginId: id, installedAt: now() });
                tx.update(ref, { installs: data.installs + 1 });
            }
            charge();
            return { version, enabled: stored.enabled };
        });
    }

    async function updates({ ids }, user) {
        signed(user);
        if (!Array.isArray(ids) || ids.length > M.MBF.MAX_PLUGINS) M.reject('Liste de plugins invalide.');
        const unique = [...new Set(ids.map(M.id))];
        if (!unique.length) return [];
        const docs = await db.getAll(...unique.map(id => catalog.doc(id)), { fieldMask: ['state', 'latest', 'securityHold', 'updatedAt'] });
        return docs.map(doc => {
            const data = doc.data();
            return { id: doc.id, state: data?.state || 'deleted', suspended: Boolean(M.blocked(data)),
                version: M.publicState(data) ? data.latest : null, updatedAt: data?.updatedAt || null };
        });
    }

    async function favorite({ id, value }, user) {
        const uid = signed(user);
        id = M.id(id);
        if (typeof value !== 'boolean') M.reject('Favori invalide.');
        return db.runTransaction(async tx => {
            const fav = favoriteRef(id, uid);
            const profile = owners.doc(uid);
            const [entry, current, owner] = await tx.getAll(catalog.doc(id), fav, profile);
            if (current.exists === value) return { favorite: value };
            if (value && !M.publicState(entry.data())) missing();
            const count = owner.get('favoriteCount') || 0;
            if (value && count >= 200) conflict('Limite de 200 favoris atteinte.');
            const charge = await applyQuota(tx, uid, 'favorite', 100);
            if (value) tx.create(fav, { uid, pluginId: id, createdAt: now() });
            else tx.delete(fav);
            tx.set(profile, { favoriteCount: Math.max(0, count + (value ? 1 : -1)) }, { merge: true });
            charge();
            return { favorite: value };
        });
    }

    async function listFavorites({ cursor: after }, user) {
        const uid = signed(user);
        let query = ordered(favorites.where('uid', '==', uid), 'createdAt');
        const next = cursor(after, 'createdAt');
        if (next) query = query.startAfter(next[0], recordId(next[1]));
        const docs = await query.limit(PAGE + 1).get();
        const page = docs.docs.slice(0, PAGE);
        if (!page.length) return { items: [], next: null };
        const items = await db.getAll(...page.map(doc => catalog.doc(doc.get('pluginId'))));
        return { items: items.map(doc => (M.publicState(doc.data()) && card(doc.id, doc.data())) || { id: doc.id, unavailable: true }),
            next: docs.size > PAGE ? [page.at(-1).get('createdAt'), page.at(-1).id] : null };
    }

    async function rate({ id, stars, comment }, user) {
        const uid = signed(user, true);
        id = M.id(id);
        if (stars !== null && (!Number.isInteger(stars) || stars < 1 || stars > 5)) M.reject('Choisissez une note entre 1 et 5.');
        comment = stars === null ? '' : M.text(comment, M.LIMITS.comment, 'Avis', { multiline: true });
        return db.runTransaction(async tx => {
            const ref = catalog.doc(id), review = canonicalReview(id, uid), receipt = receipts.doc(M.key('installation', id, uid));
            const [plugin, previous, proof] = await tx.getAll(ref, review, receipt);
            const data = plugin.data();
            if (!data || (!M.publicState(data) && stars !== null)) missing();
            if (!proof.exists || data.owner === uid) M.reject('Une installation de ce plugin est requise pour l’évaluer.', 'forbidden', 403);
            if (previous.get('moderated') && stars !== null) M.reject('Cet avis est en cours de modération.', 'forbidden', 403);
            if (stars === null && !previous.get('active')) return {};
            const charge = await applyQuota(tx, uid, 'review', 20, DAY);
            const before = previous.get('visible') ? previous.get('stars') : 0;
            const after = stars || 0;
            const sum = data.ratingSum - before + after;
            const count = data.reviewCount - Number(Boolean(before)) + Number(Boolean(after));
            tx.update(ref, { ratingSum: sum, reviewCount: count, rating: M.rankedRating(sum, count) });
            if (stars === null && !previous.get('moderated')) tx.delete(review);
            else tx.set(review, { uid, pluginId: id, stars: after, comment, active: stars !== null,
                moderated: previous.get('moderated') === true, visible: stars !== null, editedAt: now() });
            charge();
            return {};
        });
    }

    async function report({ id, review, reason, comment }, user) {
        const uid = signed(user, true);
        id = M.id(id);
        if (review != null) recordId(review);
        if (!M.REASONS.includes(reason)) M.reject('Motif de signalement invalide.');
        comment = M.text(comment, 500, 'Signalement', { multiline: true });
        const ref = reports.doc(M.key('report', id, review || '', uid));
        return db.runTransaction(async tx => {
            const [target, old] = await tx.getAll(catalog.doc(id), ref);
            if (!M.publicState(target.data())) missing();
            if (old.get('state') === 'open') conflict('Vous avez déjà signalé ce contenu.');
            if (old.exists && now() - old.get('createdAt') < DAY) conflict('Un signalement récent existe pour ce contenu.');
            if (review) {
                const doc = await tx.get(reviews.doc(review));
                if (!doc.get('visible') || doc.get('pluginId') !== id) missing();
            }
            const charge = await applyQuota(tx, uid, 'report', 8, DAY);
            tx.set(ref, { pluginId: id, reviewId: review || null, reporter: uid,
                reason, comment, state: 'open', createdAt: now(), expiresAt: new Date(now() + 180 * DAY) });
            charge();
            return {};
        });
    }

    function ownerRefs(uid, sourceId) {
        const owner = owners.doc(uid);
        const key = M.key('source', sourceId);
        return { owner, binding: owner.collection('bindings').doc(key), draft: owner.collection('mbfStoreDrafts').doc(key) };
    }

    async function draftSave({ manifest, fields, basedOn, id }, user) {
        const uid = signed(user);
        const plugin = M.manifest(manifest);
        const data = M.publication(fields, false);
        if (id) M.id(id);
        const refs = ownerRefs(uid, plugin.id);
        return db.runTransaction(async tx => {
            const [owner, old, binding] = await tx.getAll(refs.owner, refs.draft, refs.binding);
            if (id && binding.get('pluginId') !== id) missing();
            if (old.exists && basedOn !== old.get('updatedAt')) conflict('Un brouillon existe déjà pour ce réseau. Reprenez-le depuis Mes plugins.');
            const count = owner.get('draftCount') || 0;
            if (!old.exists && count >= 20) conflict('Limite de 20 brouillons atteinte.');
            const charge = await applyQuota(tx, uid, 'draft', 40);
            const updatedAt = Math.max(now(), (old.get('updatedAt') || 0) + 1);
            tx.set(refs.draft, { data, manifest: plugin, pluginId: binding.get('pluginId') || null, updatedAt });
            if (!old.exists) tx.set(refs.owner, { draftCount: count + 1 }, { merge: true });
            charge();
            return { id: refs.draft.id, updatedAt };
        });
    }

    async function draftGet({ id }, user) {
        const uid = signed(user);
        const doc = await owners.doc(uid).collection('mbfStoreDrafts').doc(draftId(id)).get();
        if (!doc.exists) missing();
        return { ...doc.data(), id: doc.id };
    }

    async function draftDelete({ id, basedOn }, user) {
        const uid = signed(user);
        const owner = owners.doc(uid);
        const ref = owner.collection('mbfStoreDrafts').doc(draftId(id));
        await db.runTransaction(async tx => {
            const [doc, counts] = await tx.getAll(ref, owner);
            if (!doc.exists) return;
            if (doc.get('updatedAt') !== basedOn) conflict('Ce brouillon a changé sur un autre appareil.');
            tx.delete(ref);
            tx.set(owner, { draftCount: Math.max(0, (counts.get('draftCount') || 0) - 1) }, { merge: true });
        });
        return {};
    }

    async function creator({ cursor: after }, user) {
        const uid = signed(user);
        let query = ordered(catalog.where('owner', '==', uid), 'updatedAt');
        const next = cursor(after, 'updatedAt');
        if (next) query = query.startAfter(next[0], M.id(next[1]));
        const [publications, drafts] = await Promise.all([
            query.select(...CARD_FIELDS).limit(PAGE + 1).get(),
            next ? null : ordered(owners.doc(uid).collection('mbfStoreDrafts'), 'updatedAt').limit(20).select('data.name', 'updatedAt').get()
        ]);
        const page = publications.docs.slice(0, PAGE);
        const items = page.map(doc => card(doc.id, doc.data())).filter(Boolean);
        return { items, drafts: drafts?.docs.map(doc => ({ id: doc.id, name: doc.get('data.name'), updatedAt: doc.get('updatedAt') })),
            next: publications.size > PAGE ? [page.at(-1).get('updatedAt'), page.at(-1).id] : null };
    }

    async function editor({ id, sourceId }, user) {
        const uid = signed(user);
        if (!id) {
            if (typeof sourceId !== 'string' || sourceId.length > 80) M.reject('Identifiant MBF invalide.');
            const binding = await ownerRefs(uid, sourceId).binding.get();
            id = binding.get('pluginId');
            if (!id) return null;
        }
        id = M.id(id);
        const [item, more] = await db.getAll(catalog.doc(id), details.doc(id));
        if (item.get('owner') !== uid || !more.exists) missing();
        const release = validRelease(await releases(id).doc(item.get('latest')).get(), item.get('latest'));
        const { warnings, features, ...fields } = more.data();
        return { id, fields, manifest: release.manifest, state: item.get('state'), updatedAt: item.get('updatedAt') };
    }

    function projections(plugin, fields, logo, warnings, realtimeVerified) {
        const { networkName, creator, shortDescription, city, region, country, modes, name } = fields;
        const realtime = Object.keys(plugin.feeds.gtfsRealtime).length > 0;
        const summary = { name, networkName, creator, shortDescription, city, region, country, modes, realtime, realtimeVerified,
            color: plugin.network.defaultColor, textColor: plugin.network.defaultTextColor, hasLogo: logo };
        return {
            summary, searchKeys: M.searchKeys(fields), facetKeys: M.facets(fields, realtime), nameKey: M.sortKey(name),
            details: { ...fields, warnings, features: {
                realtime, vehiclePositions: Boolean(M.MBF.feedFor(plugin, 'vehpos')),
                tripUpdates: Boolean(M.MBF.feedFor(plugin, 'tripupdate')), alerts: Boolean(M.MBF.feedFor(plugin, 'servicealerts')),
                shapes: plugin.options.routeShapes !== false, prediction: plugin.options.positionPrediction !== false
            } }
        };
    }

    async function publish({ manifest, fields, confirm, basedOn, draftUpdatedAt }, user) {
        const uid = signed(user, true);
        if (confirm !== true) M.reject('Confirmez la publication de la copie publique.');
        const data = M.publication(fields, true);
        const plugin = M.publicManifest(manifest, data);
        const refs = ownerRefs(uid, plugin.id);
        const fingerprint = M.hash(JSON.stringify(M.canonical({ data, plugin })));
        const proposed = randomUUID();
        async function plan(tx) {
            const [profile, binding] = await tx.getAll(refs.owner, refs.binding);
            if (profile.get('blocked') === true) M.reject('La publication est suspendue pour ce compte.', 'forbidden', 403);
            const id = binding.get('pluginId') || proposed;
            const ref = catalog.doc(id);
            const releaseRef = releases(id).doc(data.version);
            const [current, versionDoc] = await tx.getAll(ref, releaseRef);
            const entry = current.data();
            if (entry && (entry.owner !== uid || ['hidden', 'suspended', 'deleted'].includes(entry.state))) conflict('Cette publication ne peut pas être modifiée.');
            if (versionDoc.exists && entry?.latest === data.version && versionDoc.get('fingerprint') === fingerprint &&
                entry.state === 'published') return { id, duplicate: true };
            if (versionDoc.exists || (entry && M.compareVersions(data.version, entry.latest) <= 0)) {
                conflict('Choisissez une version supérieure à ' + entry.latest + '. Les versions publiées sont immuables.');
            }
            if (entry && entry.updatedAt !== basedOn) conflict('La publication a changé. Rouvrez l’éditeur.');
            if (!entry && (profile.get('publicationCount') || 0) >= 20) conflict('Limite de 20 publications sur ce compte.');
            return { id, ref, releaseRef, entry, profile };
        }
        const reservation = await db.runTransaction(async tx => {
            const result = await plan(tx);
            if (result.duplicate) return result;
            const charge = await applyQuota(tx, uid, 'publish', 5);
            charge();
            return { id: result.id, duplicate: false };
        });
        if (reservation.duplicate) return { id: reservation.id, version: data.version };
        const { warnings, logo, realtimeVerified = false } = await validateFeeds(plugin);
        return db.runTransaction(async tx => {
            const current = await plan(tx);
            if (current.duplicate) return { id: current.id, version: data.version };
            const { id, ref, releaseRef, entry, profile } = current;
            const draft = await tx.get(refs.draft);
            const { details: more, ...projection } = projections(plugin, data, Boolean(logo), warnings, realtimeVerified);
            const time = Math.max(now(), (entry?.updatedAt || 0) + 1);
            tx.set(ref, {
                ...projection, owner: uid, sourceId: plugin.id, latest: data.version, state: 'published',
                publishedAt: entry?.publishedAt || time, updatedAt: time,
                installs: entry?.installs || 0, reviewCount: entry?.reviewCount || 0, rating: entry?.rating || 0,
                ratingSum: entry?.ratingSum || 0, verified: entry?.verified === true, recommended: entry?.recommended === true
            });
            tx.set(details.doc(id), more);
            tx.create(releaseRef, { manifest: plugin, createdAt: time, notes: data.notes, warnings, fingerprint });
            if (logo) tx.create(releaseRef.collection('mbfStoreMedia').doc('logo'), { bytes: logo });
            tx.set(availability.doc(id), { blocked: false });
            if (!entry) {
                tx.create(refs.binding, { pluginId: id });
                tx.set(refs.owner, { publicationCount: (profile.get('publicationCount') || 0) + 1 }, { merge: true });
            }
            if (draft.exists && draftUpdatedAt === draft.get('updatedAt')) {
                tx.delete(refs.draft);
                tx.set(refs.owner, { draftCount: Math.max(0, (profile.get('draftCount') || 0) - 1) }, { merge: true });
            }
            return { id, version: data.version };
        });
    }

    async function editMetadata({ id, fields, basedOn }, user) {
        const uid = signed(user, true);
        id = M.id(id);
        const data = M.publication(fields, true);
        const ref = catalog.doc(id);
        return db.runTransaction(async tx => {
            const [item, more, profile, release] = await tx.getAll(ref, details.doc(id), owners.doc(uid), releases(id).doc(data.version));
            const entry = item.data();
            if (!entry || entry.owner !== uid) missing();
            if (!M.readable(entry) || profile.get('blocked') === true) conflict('Cette publication ne peut pas être modifiée.');
            if (entry.updatedAt !== basedOn || !more.exists || data.version !== entry.latest) conflict('La fiche a changé. Rouvrez l’éditeur.');
            const version = validRelease(release, entry.latest);
            if (data.logo !== more.get('logo') || data.notes !== more.get('notes')) conflict('Publiez une nouvelle version pour changer le logo ou ses notes.');
            const charge = await applyQuota(tx, uid, 'edit', 30);
            const { details: full, ...projection } = projections(version.manifest, data, entry.summary.hasLogo, version.warnings, entry.summary.realtimeVerified === true);
            const updatedAt = Math.max(now(), entry.updatedAt + 1);
            tx.update(ref, { ...projection, updatedAt });
            tx.set(details.doc(id), full);
            charge();
            return { id, updatedAt };
        });
    }

    async function authorState({ id, state, basedOn }, user) {
        const uid = signed(user);
        id = M.id(id);
        if (!['unlisted', 'deleted', 'published'].includes(state)) M.reject('Statut invalide.');
        const ref = catalog.doc(id);
        await db.runTransaction(async tx => {
            const [doc, profile] = await tx.getAll(ref, owners.doc(uid));
            const current = doc.data();
            if (!current || current.owner !== uid) missing();
            if (current.state === state) return;
            if (current.updatedAt !== basedOn) conflict('La fiche a changé. Rouvrez-la.');
            if (!M.readable(current) || (state === 'published' && profile.get('blocked') === true)) {
                conflict('Cette publication est gérée par la modération.');
            }
            tx.update(ref, { state, updatedAt: Math.max(now(), current.updatedAt + 1) });
        });
        return {};
    }

    async function listModeration({ state = 'open', cursor: after, log }, user) {
        admin(user);
        if (!REPORT_STATES.includes(state)) M.reject('Statut de signalement invalide.');
        let query = ordered(log === true ? audit : reports.where('state', '==', state), 'createdAt');
        const next = cursor(after, 'createdAt');
        if (next) query = query.startAfter(next[0], log === true ? M.id(next[1]) : recordId(next[1]));
        const docs = await query.limit(PAGE + 1).get();
        const page = docs.docs.slice(0, PAGE);
        return { items: page.map(doc => ({ id: doc.id, ...doc.data(), expiresAt: undefined })),
            next: docs.size > PAGE ? [page.at(-1).get('createdAt'), page.at(-1).id] : null };
    }

    async function moderationTarget({ id, reviewId }, user) {
        admin(user);
        id = M.id(id);
        const plugin = await catalog.doc(id).get();
        if (!plugin.exists) missing();
        const [owner, review] = await Promise.all([
            owners.doc(plugin.get('owner')).get(),
            reviewId ? reviews.doc(recordId(reviewId)).get() : null
        ]);
        if (review?.exists && review.get('pluginId') !== id) missing();
        return {
            plugin: card(id, plugin.data()), banned: owner.get('blocked') === true,
            securityHold: Boolean(M.blocked(plugin.data())),
            review: review?.exists ? { ...reviewView(review), visible: review.get('visible') } : null
        };
    }

    async function moderate({ id, reportId, reviewId, action, note }, user) {
        admin(user);
        id = M.id(id);
        const pluginActions = ['hide', 'suspend', 'delete', 'republish', 'verify', 'unverify', 'recommend', 'unrecommend', 'ban', 'unban'];
        const reviewActions = ['hide-review', 'restore-review'];
        if (![...pluginActions, ...reviewActions, 'resolve', 'dismiss'].includes(action)) M.reject('Action de modération invalide.');
        note = M.text(note, 500, 'Motif de modération', { required: true, multiline: true });
        const ref = catalog.doc(id);
        const reportRef = reportId ? reports.doc(recordId(reportId)) : null;
        await db.runTransaction(async tx => {
            const doc = await tx.get(ref);
            const entry = doc.data();
            if (!entry) missing();
            const incident = reportRef ? await tx.get(reportRef) : null;
            if (incident && (!incident.exists || incident.get('pluginId') !== id)) missing();
            const patch = {};
            let review;
            let visible;
            if (reviewActions.includes(action)) {
                review = await tx.get(reviews.doc(recordId(reviewId || incident?.get('reviewId'))));
                if (!review.exists || review.get('pluginId') !== id) missing();
                visible = action === 'restore-review' && review.get('active') === true;
                const count = Number(visible) - Number(review.get('visible'));
                patch.ratingSum = entry.ratingSum + count * review.get('stars');
                patch.reviewCount = entry.reviewCount + count;
                patch.rating = M.rankedRating(patch.ratingSum, patch.reviewCount);
            }
            const states = { hide: 'hidden', suspend: 'suspended', delete: 'deleted', republish: 'published' };
            if (Object.hasOwn(states, action)) {
                if (entry.state === 'deleted') conflict('Cette publication a déjà été supprimée.');
                if (action === 'republish') {
                    const profile = await tx.get(owners.doc(entry.owner));
                    if (profile.get('blocked') || profile.get('deleted')) conflict('La publication est bloquée pour ce créateur.');
                }
                patch.state = states[action];
                patch.securityHold = action === 'suspend' || (action === 'delete' && M.blocked(entry));
                if (action === 'hide' && M.blocked(entry)) patch.securityHold = true;
                patch.moderationNote = note;
                patch.updatedAt = Math.max(now(), entry.updatedAt + 1);
                tx.set(availability.doc(id), { blocked: patch.securityHold });
            }
            if (['ban', 'unban'].includes(action)) tx.set(owners.doc(entry.owner), { blocked: action === 'ban' }, { merge: true });
            if (['verify', 'unverify'].includes(action)) patch.verified = action === 'verify';
            if (['recommend', 'unrecommend'].includes(action)) patch.recommended = action === 'recommend';
            if (Object.keys(patch).length) tx.update(ref, patch);
            if (review) tx.update(review.ref, { visible, moderated: action === 'hide-review' });
            if (action === 'resolve' || action === 'dismiss') {
                if (!incident) M.reject('Sélectionnez un signalement.');
                if (incident.get('state') !== 'open') conflict('Ce signalement a déjà été traité.');
                tx.update(reportRef, { state: action === 'resolve' ? 'resolved' : 'dismissed', reviewedAt: now() });
            }
            tx.create(audit.doc(randomUUID()), { pluginId: id, reportId: reportId || null,
                reviewId: review?.id || null, action, note, moderator: user.uid, createdAt: now() });
        });
        return {};
    }

    async function removeAccount(uid) {
        const owner = owners.doc(uid);
        const owned = await catalog.where('owner', '==', uid).get();
        const batch = db.batch();
        for (const doc of owned.docs) {
            if (M.publicState(doc.data())) batch.update(doc.ref, { state: 'unlisted' });
        }
        batch.set(owner, { blocked: true, deleted: true, draftCount: 0, favoriteCount: 0 }, { merge: true });
        await batch.commit();
        await db.recursiveDelete(owner.collection('mbfStoreDrafts'));
        for (;;) {
            const page = await favorites.where('uid', '==', uid).limit(200).get();
            if (page.empty) break;
            const batch = db.batch();
            page.docs.forEach(doc => batch.delete(doc.ref));
            await batch.commit();
        }
        for (;;) {
            const page = await reviews.where('uid', '==', uid).limit(100).get();
            if (page.empty) break;
            for (const review of page.docs) await db.runTransaction(async tx => {
                const current = await tx.get(review.ref);
                if (!current.exists) return;
                const item = await tx.get(catalog.doc(current.get('pluginId')));
                if (current.get('visible') && item.exists) {
                    const count = item.get('reviewCount') - 1;
                    const sum = item.get('ratingSum') - current.get('stars');
                    tx.update(item.ref, { reviewCount: count, ratingSum: sum, rating: M.rankedRating(sum, count) });
                }
                tx.delete(review.ref);
            });
        }
        await db.recursiveDelete(db.collection('mbfPluginAccounts').doc(uid));
    }

    return { discover, search, detail, history, reviewList, logo, candidate, install, updates, favorite, listFavorites,
        rate, report, draftSave, draftGet, draftDelete, creator, editor, publish, editMetadata, authorState, listModeration,
        moderationTarget, moderate, removeAccount };
}

module.exports = { createStore, pageOptions };
