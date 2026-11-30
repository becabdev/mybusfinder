const SECTIONS = {
    popular: 'Populaires', newest: 'Nouveautés', updated: 'Mis à jour récemment',
    rated: 'Les mieux évalués', recommended: 'Recommandés par My Bus Finder'
};
export const MODES = { bus: 'Bus', tram: 'Tramway', metro: 'Métro', train: 'Train',
    ferry: 'Bateau', cable: 'Transport par câble', other: 'Autre' };
export const REASONS = { broken: 'Plugin non fonctionnel', incorrect: 'Données incorrectes', inappropriate: 'Contenu inapproprié',
    impersonation: 'Usurpation d’identité', license: 'Violation de licence', malicious: 'Plugin malveillant', spam: 'Spam', other: 'Autre motif' };
export const STATES = { published: 'Publié', unlisted: 'Dépublié', hidden: 'Masqué', suspended: 'Suspendu', deleted: 'Supprimé' };
const PUBLIC = new Set(['discover', 'search', 'detail', 'history', 'reviewList']);
const dateFormat = new Intl.DateTimeFormat('fr', { dateStyle: 'medium' });
const formatter = new Intl.NumberFormat('fr', { maximumFractionDigits: 2 });
const countries = typeof Intl.DisplayNames === 'function' ? new Intl.DisplayNames('fr', { type: 'region' }) : null;
export const date = value => value ? dateFormat.format(value) : '';
const identity = record => ({ instance: record.instance, revision: record.revision });

function endpoint(action = '') {
    const project = window.firebase?.apps?.[0]?.options?.projectId;
    if (!project || !/^[a-z0-9-]+$/.test(project)) throw new Error('BecabConnect est temporairement indisponible.');
    const local = project.startsWith('demo-') && ['127.0.0.1', 'localhost'].includes(location.hostname);
    const origin = local ? 'http://127.0.0.1:19016/' + project + '/europe-west1' :
        'https://europe-west1-' + project + '.cloudfunctions.net';
    return origin + '/mbfPluginStore' + (action === 'publish' ? 'Publish' : '');
}

function loadStyles() {
    if (document.getElementById('mbf-store-styles')) return;
    const link = document.createElement('link');
    link.id = 'mbf-store-styles';
    link.rel = 'stylesheet';
    link.href = new URL('./plugin-store.css?v=1', import.meta.url);
    document.head.append(link);
}

export function mount(root, { start, back, account, node, action, row, signIn }) {
    loadStyles();
    const cache = new Map(), pending = new Map(), sections = [];
    let controller, route, refreshLocal, isAdmin = false, disposed = false, busy = false;
    let previousUid = account.uid || undefined;
    let debounce, lastSearch;
    const status = node('p', '', 'mbf-status');
    status.setAttribute('role', 'status');
    const nav = node('nav', null, 'mbf-store-nav');
    nav.setAttribute('aria-label', 'Navigation du Store');
    const content = node('div', null, 'mbf-store-content');
    root.replaceChildren(nav, status, content);

    function reportStatus(message, failed = false) {
        if (disposed) return;
        status.textContent = message;
        status.dataset.error = String(failed);
    }

    async function request(name, input = {}, { signal = controller.signal, ttl = 0 } = {}) {
        const cacheKey = JSON.stringify([account.uid || '', name, input]);
        const old = cache.get(cacheKey);
        if (ttl && old?.until > Date.now()) return old.value;
        if (signal.aborted) throw new DOMException('Requête interrompue', 'AbortError');
        const inFlight = pending.get(cacheKey);
        if (inFlight?.signal === signal) return inFlight.promise;
        const requestController = new AbortController();
        const abort = () => requestController.abort();
        signal.addEventListener('abort', abort, { once: true });
        const timer = setTimeout(abort, name === 'publish' ? 77000 : 15000);
        let interrupt;
        const stopped = new Promise((_, reject) => {
            interrupt = () => reject(new DOMException('Requête interrompue', 'AbortError'));
            requestController.signal.addEventListener('abort', interrupt, { once: true });
        });
        async function send() {
            await window.firebaseReady;
            if (requestController.signal.aborted) return;
            const current = window.firebase?.apps?.[0] && window.firebase.auth().currentUser;
            const useToken = !PUBLIC.has(name) || (current && !['discover', 'search'].includes(name));
            const token = useToken && current ? await current.getIdToken() : null;
            if (useToken && !token) throw new Error('Connectez-vous à BecabConnect.');
            const response = await fetch(endpoint(name), {
                method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
                headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
                signal: requestController.signal, body: JSON.stringify({ action: name, input })
            });
            const data = await response.json().catch(() => null);
            if (!response.ok || !data || !Object.hasOwn(data, 'result')) {
                const error = new Error(data?.message || 'Le Store est momentanément indisponible.');
                error.code = data?.code;
                throw error;
            }
            return data.result;
        }
        const operation = { signal, promise: (async () => {
            try {
                const value = await Promise.race([send(), stopped]);
                if (ttl && !signal.aborted && !disposed) {
                    if (cache.size >= 24) cache.delete(cache.keys().next().value);
                    cache.set(cacheKey, { value, until: Date.now() + ttl });
                }
                return value;
            } catch (error) {
                if (signal.aborted) throw error;
                if (requestController.signal.aborted) throw new Error('Le Store met trop de temps à répondre.');
                if (error instanceof TypeError) throw new Error(navigator.onLine ?
                    'Le Store est momentanément indisponible.' : 'Vous êtes hors ligne.');
                throw error;
            } finally {
                clearTimeout(timer);
                signal.removeEventListener('abort', abort);
                requestController.signal.removeEventListener('abort', interrupt);
                if (pending.get(cacheKey)?.signal === signal) pending.delete(cacheKey);
            }
        })() };
        pending.set(cacheKey, operation);
        return operation.promise;
    }

    function button(label, fn, primary) {
        return action(label, () => {
            const signal = controller.signal;
            Promise.resolve().then(fn).catch(error => {
                if (!signal.aborted) reportStatus(error.message, true);
            });
        }, primary);
    }

    function navigation() {
        const area = ({ detail: route.origin, report: route.origin, editor: 'creator', draft: 'creator',
            adminTarget: 'admin' })[route.view] || route.view;
        const links = [['discover', 'Découvrir'], ['search', 'Rechercher'], ['mine', 'Mes plugins'], ['creator', 'Espace créateur']];
        if (isAdmin) links.push(['admin', 'Modération']);
        nav.replaceChildren(button('Mes réseaux', () => back()));
        for (const [view, name] of links) {
            const item = button(name, () => go({ view }));
            if (area === view) item.setAttribute('aria-current', 'page');
            nav.append(item);
        }
    }

    function go(next, message = '', focus = true) {
        if (disposed) return;
        controller?.abort();
        clearTimeout(debounce);
        controller = new AbortController();
        route = next;
        refreshLocal = null;
        sections.length = 0;
        content.replaceChildren();
        reportStatus(message);
        navigation();
        const current = controller.signal;
        if (focus) {
            content.tabIndex = -1;
            content.focus({ preventScroll: true });
            root.scrollTop = 0;
        }
        Promise.resolve().then(() => { if (!current.aborted) return views[next.view](next, current); })
            .catch(error => {
                if (current.aborted) return;
                content.querySelector('.mbf-store-loading')?.remove();
                reportStatus(error.message, true);
                if (next.view === 'detail') {
                    const record = installed(next.id);
                    if (record) row(content, button('Gérer ce réseau', () => go({ view: 'mine' })));
                }
                row(content, button('Réessayer', () => go(next)));
            });
    }

    async function load(host, task, signal) {
        const progress = node('p', 'Chargement…', 'mbf-meta mbf-store-loading');
        progress.setAttribute('role', 'status');
        host.append(progress);
        try {
            const value = await task;
            if (signal.aborted) throw new DOMException('Vue fermée', 'AbortError');
            return value;
        } finally { progress.remove(); }
    }

    async function mutate(working, operation, done, host = content) {
        if (busy) return;
        const signal = controller.signal;
        const controls = [...host.querySelectorAll('button, input, select, textarea')].filter(el => !el.disabled);
        controls.forEach(el => { el.disabled = true; });
        if (host !== content) host.setAttribute('aria-busy', 'true');
        busy = true;
        reportStatus(working);
        try {
            const result = await operation(signal);
            cache.clear();
            if (!signal.aborted) await done(result);
        } catch (error) {
            if (!signal.aborted) reportStatus(error.message, true);
        } finally {
            busy = false;
            controls.forEach(el => { el.disabled = false; });
            host.removeAttribute('aria-busy');
            if (!signal.aborted) syncLocal();
        }
    }

    const installed = id => account.state.entries.find(record => record.store?.id === id);
    const localStatus = record => record.storeStatus === 'blocked' ? 'Suspendu pour des raisons de sécurité' :
        record.storeStatus !== 'available' ? 'Vérification de sécurité indisponible' : record.enabled ? 'Activé' : 'Désactivé';

    function labelLocal(data, element) {
        const record = installed(data.id);
        element.textContent = record ? 'Installé · ' + localStatus(record) +
            (data.version && record.store.version !== data.version ? ' · mise à jour disponible' : '') : '';
        element.hidden = !element.textContent;
    }

    function guests(host = content) {
        host.append(node('p', 'Connectez-vous à BecabConnect pour gérer vos plugins.'));
        row(host, button('Se connecter', signIn, true));
    }

    function mark(data) {
        const badge = node('span', Array.from(data.networkName || data.name || '').slice(0, 2).join('').toUpperCase(), 'mbf-badge');
        badge.setAttribute('aria-hidden', 'true');
        badge.style.backgroundColor = /^#[0-9a-f]{6}$/i.test(data.color) ? data.color : '';
        badge.style.color = /^#[0-9a-f]{6}$/i.test(data.textColor) ? data.textColor : '';
        if (data.hasLogo && data.state === 'published') {
            const img = node('img');
            img.alt = '';
            img.loading = 'lazy';
            img.decoding = 'async';
            img.referrerPolicy = 'no-referrer';
            img.src = endpoint() + '/logo/' + encodeURIComponent(data.id) + '/' + encodeURIComponent(data.version);
            img.onerror = () => img.remove();
            badge.append(img);
        }
        return badge;
    }

    function rating(data) {
        return data.reviewCount ? formatter.format(data.rating) + ' / 5 · ' +
            data.reviewCount + ' avis' : 'Aucun avis';
    }

    function card(data, origin) {
        const article = node('article', null, 'mbf-panel mbf-store-card');
        if (data.unavailable) {
            article.append(node('h3', 'Publication indisponible'));
            row(article, button('Retirer des favoris', () => mutate('Retrait du favori…',
                signal => request('favorite', { id: data.id, value: false }, { signal }),
                () => go(route, 'Favori retiré.'), article)));
            return article;
        }
        const title = node('div', null, 'mbf-identity');
        const heading = node('h3');
        heading.append(button(data.name, () => go({ view: 'detail', id: data.id, origin })));
        title.append(mark(data), heading);
        article.append(title);
        if (data.verified || data.recommended) article.append(node('p', [
            data.verified ? 'Publication vérifiée' : '', data.recommended ? 'Recommandé' : ''
        ].filter(Boolean).join(' · '), 'mbf-store-verified'));
        const country = /^[A-Z]{2}$/.test(data.country) ? countries?.of(data.country) || data.country : '';
        const geo = [data.city, data.region, country].filter(Boolean);
        article.append(node('p', [data.networkName, ...geo].filter(Boolean).join(' · '), 'mbf-meta'),
            node('p', data.shortDescription), node('p', [
                data.creator, ...(data.modes || []).map(mode => MODES[mode]), data.realtime ? (data.realtimeVerified ? 'Temps réel' : 'Temps réel à vérifier') : 'Horaires théoriques'
            ].filter(Boolean).join(' · '), 'mbf-meta'),
            node('p', rating(data) + ' · ' + data.installs + (data.installs === 1 ? ' installation' : ' installations'), 'mbf-meta'),
            node('p', 'v' + data.version + ' · ' + date(data.updatedAt), 'mbf-meta'));
        if (data.state !== 'published') article.append(node('p', STATES[data.state] || 'Indisponible', 'mbf-meta'));
        const local = node('p', '', 'mbf-store-local');
        article.append(local);
        labelLocal(data, local);
        sections.push(() => labelLocal(data, local));
        return article;
    }

    function grid(host) {
        const list = node('div', null, 'mbf-store-grid');
        host.append(list);
        return list;
    }

    function empty(host, message) {
        host.append(node('p', message, 'mbf-meta mbf-store-empty'));
    }

    async function discover(_next, signal) {
        const data = await load(content, request('discover', {}, { signal, ttl: 45000 }), signal);
        if (!Object.values(data).some(items => items.length)) empty(content, 'Le Store ne contient encore aucune publication.');
        for (const [key, name] of Object.entries(SECTIONS)) {
            if (!data[key]?.length) continue;
            const section = node('section');
            section.append(node('h3', name));
            const list = grid(section);
            list.append(...data[key].map(item => card(item, 'discover')));
            content.append(section);
        }
        row(content, button('Tous les plugins', () => go({ view: 'search' }), true));
    }

    function field(host, name, label, options = {}) {
        const wrap = node('label', label);
        const input = node(options.kind === 'textarea' ? 'textarea' : options.choices ? 'select' : 'input');
        input.name = name;
        if (options.choices) {
            for (const [value, display] of Object.entries(options.choices)) {
                const option = node('option', display);
                option.value = value;
                input.append(option);
            }
        } else if (input.tagName === 'INPUT') input.type = options.kind || 'text';
        if (options.value != null) input.value = options.value;
        else if (options.choices && Object.hasOwn(options.choices, '')) input.value = '';
        if (options.max) input.maxLength = options.max;
        if (options.placeholder) input.placeholder = options.placeholder;
        if (options.required) input.required = true;
        if (options.readOnly) input.readOnly = true;
        wrap.append(input);
        host.append(wrap);
        return input;
    }

    function search(next, signal) {
        const form = node('form', null, 'mbf-store-search');
        field(form, 'q', 'Nom, lieu, créateur ou mot-clé', { value: next.filters?.q, max: 100, kind: 'search' });
        const filters = node('details', null, 'mbf-panel mbf-store-filters');
        filters.append(node('summary', 'Filtres et tri'));
        const fields = node('div', null, 'mbf-fields');
        field(fields, 'country', 'Pays (code ISO)', { max: 2, placeholder: 'FR', value: next.filters?.country });
        field(fields, 'region', 'Région', { max: 100, value: next.filters?.region });
        field(fields, 'mode', 'Transport', { value: next.filters?.mode, choices: { '': 'Tous', ...MODES } });
        field(fields, 'live', 'Temps réel', { value: next.filters?.live, choices: { '': 'Tous', yes: 'Disponible', no: 'Indisponible' } });
        field(fields, 'rating', 'Note minimale', { value: next.filters?.rating, choices: { '': 'Toutes', 3: '3 étoiles', 4: '4 étoiles', 5: '5 étoiles' } });
        field(fields, 'published', 'Publié depuis le', { kind: 'date', value: next.filters?.published });
        field(fields, 'updated', 'Mis à jour depuis le', { kind: 'date', value: next.filters?.updated });
        field(fields, 'sort', 'Trier par', { value: next.filters?.sort, choices: {
            recent: 'Publication récente', updated: 'Dernière mise à jour', popular: 'Installations', rated: 'Note', name: 'Nom'
        } });
        filters.append(fields);
        if (next.filters && Object.keys(next.filters).some(name => !['q', 'sort'].includes(name) && next.filters[name])) filters.open = true;
        form.append(filters);
        content.append(form);
        const list = grid(content);
        const pager = node('div', null, 'mbf-actions');
        const info = node('p', '', 'mbf-meta');
        info.setAttribute('aria-live', 'polite');
        content.append(info, pager);
        let queryController;
        const abort = () => queryController?.abort();
        signal.addEventListener('abort', abort, { once: true });
        async function run(after, subSignal) {
            const opts = Object.fromEntries(new FormData(form));
            lastSearch = opts;
            pager.replaceChildren();
            if (!after) {
                list.replaceChildren();
                sections.length = 0;
                info.textContent = '';
            }
            try {
                let page = await load(pager, request('search', { ...opts, cursor: after }, { signal: subSignal, ttl: 45000 }), subSignal);
                // A selective combination can leave an empty page in the bounded server scan.
                for (let scan = 0; !page.items.length && page.next && scan < 2; scan++) {
                    page = await load(pager, request('search', { ...opts, cursor: page.next }, { signal: subSignal, ttl: 45000 }), subSignal);
                }
                list.append(...page.items.map(item => card(item, 'search')));
                info.textContent = list.childElementCount ? '' :
                    page.next ? 'Aucun résultat dans cette partie du catalogue.' : 'Aucun plugin ne correspond à la recherche.';
                if (page.next) pager.append(button('Voir la suite', () => run(page.next, subSignal)));
            } catch (error) {
                if (subSignal.aborted) return;
                info.textContent = error.message;
                pager.append(button('Réessayer', () => run(after, subSignal)));
            }
        }
        function schedule(delay) {
            clearTimeout(debounce);
            queryController?.abort();
            queryController = new AbortController();
            debounce = setTimeout(() => void run(null, queryController.signal), delay);
        }
        form.addEventListener('submit', event => { event.preventDefault(); schedule(0); });
        form.addEventListener('input', () => schedule(320));
        schedule(0);
    }

    async function page(host, name, args, render, emptyText, signal, after = null) {
        const result = await load(host, request(name, { ...args, cursor: after }, { signal, ttl: 45000 }), signal);
        if (!result.items.length && !after) empty(host, emptyText);
        for (const item of result.items) host.append(render(item));
        if (result.next) {
            const more = button('Voir la suite', async () => {
                more.disabled = true;
                try {
                    await page(host, name, args, render, emptyText, signal, result.next);
                    more.remove();
                } finally { more.disabled = false; }
            });
            host.append(more);
        }
        return result;
    }

    function manageRecord(host, data, record) {
        const actions = row(host);
        if (data?.version && data.version !== record.store.version && record.storeStatus === 'available') {
            actions.append(button('Consulter la mise à jour', () => go({ view: 'detail', id: record.store.id, origin: 'mine' }), true));
        }
        if (record.store.previous && record.storeStatus === 'available' && (data?.state === 'published' || data?.state === 'unlisted')) {
            actions.append(button('Restaurer la v' + record.store.previous, () => {
                if (confirm('Restaurer la configuration précédente en conservant vos préférences ?')) {
                    return install(record.store.id, 'restore', record, host);
                }
            }));
        }
        const toggle = button(record.enabled ? 'Désactiver' : 'Activer sur la carte', () => mutate('Synchronisation…',
            () => account.change(record, !record.enabled), () => go(route, record.enabled ? 'Réseau désactivé.' : 'Réseau activé.'), host));
        toggle.disabled = account.state.status !== 'synced' || (!record.enabled && record.storeStatus !== 'available');
        actions.append(toggle, button('Désinstaller', () => {
            if (!confirm('Supprimer ce réseau et ses préférences synchronisées ?')) return;
            return mutate('Désinstallation…', () => account.change(record, false, true), () => go(route, 'Réseau désinstallé.'), host);
        }));
    }

    async function mine(next, signal) {
        if (!account.uid) return guests();
        const tabs = row(content, button('Installés', () => go({ view: 'mine' }), !next.favorites),
            button('Favoris', () => go({ view: 'mine', favorites: true }), next.favorites),
            button('Mes publications et brouillons', () => go({ view: 'creator' })));
        tabs.setAttribute('aria-label', 'Mes plugins communautaires');
        if (next.favorites) {
            await page(grid(content), 'listFavorites', {}, data => card(data, 'mine'), 'Vous n’avez aucun favori.', signal);
            return;
        }
        await load(content, account.ready, signal);
        const box = node('div');
        content.append(box);
        let currentSignature;
        async function show() {
            const entries = account.state.entries.filter(record => record.store);
            const signature = JSON.stringify([account.state.status, entries.map(record =>
                [record.instance, record.revision, record.storeStatus])]);
            if (currentSignature === signature) return;
            currentSignature = signature;
            const ids = entries.map(record => record.store.id).sort();
            box.replaceChildren();
            if (!entries.length) return empty(box, 'Aucun plugin Store installé.');
            let remote = [];
            try { remote = await request('updates', { ids }, { signal, ttl: 240000 }); }
            catch {
                if (!signal.aborted) reportStatus('La vérification des mises à jour est indisponible.', true);
            }
            if (signal.aborted || currentSignature !== signature) return;
            for (const record of entries) {
                const current = remote.find(item => item.id === record.store.id);
                const card = node('article', null, 'mbf-panel');
                const state = current && STATES[current.state];
                card.append(node('h3', record.plugin.metadata.name), node('p', 'v' + record.store.version + ' · ' + localStatus(record) +
                    (state && current.state !== 'published' ? ' · ' + state : ''), 'mbf-meta'));
                if (current?.version && current.version !== record.store.version) card.append(node('p', 'Version disponible · v' + current.version));
                if (current?.state === 'published') row(card, button('Voir la fiche', () => go({ view: 'detail', id: record.store.id, origin: 'mine' })));
                manageRecord(card, current, record);
                box.append(card);
            }
        }
        refreshLocal = show;
        await show();
    }

    function install(id, mode, record, host) {
        const message = {
            install: 'Plugin installé. Activez-le depuis Mes plugins ou Mes réseaux.',
            attach: 'Réseau associé au Store. Vos préférences ont été conservées.',
            update: 'Plugin mis à jour. Vos préférences ont été conservées.',
            restore: 'Configuration précédente restaurée.'
        };
        return mutate('Vérification du GTFS et synchronisation…', async signal => {
            if (account.state.status !== 'synced') throw new Error('La connexion à BecabConnect est nécessaire pour installer ce plugin.');
            const release = await request('candidate', { id, action: mode }, { signal });
            const plugin = NetworkPlugins.validate(release.manifest);
            if (mode !== 'restore') {
                const controller = new AbortController();
                const abort = () => controller.abort();
                signal.addEventListener('abort', abort, { once: true });
                try {
                    await PluginTransit.create(plugin, controller.signal).query('summary', {}, signal);
                } catch (error) {
                    throw new Error('Le GTFS ne peut pas être chargé. ' + error.message);
                } finally {
                    controller.abort();
                    signal.removeEventListener('abort', abort);
                }
            }
            return request('install', { id, action: mode, version: release.version, base: record ? identity(record) : null }, { signal });
        }, () => go(route, message[mode]), host);
    }

    function optionalList(host, title, fetch, signal) {
        const details = node('details', null, 'mbf-panel');
        details.append(node('summary', title));
        const body = node('div', null, 'mbf-store-more');
        details.append(body);
        let opened = false;
        async function show() {
            if (!details.open || opened) return;
            opened = true;
            body.replaceChildren();
            try { await fetch(body); }
            catch (error) {
                if (signal.aborted) return;
                body.append(node('p', error.message), button('Réessayer', () => { opened = false; return show(); }));
            }
        }
        details.addEventListener('toggle', () => void show());
        host.append(details);
    }

    async function detail(next, signal) {
        const data = await load(content, request('detail', { id: next.id, personal: !!account.uid }, { signal, ttl: 45000 }), signal);
        row(content, button('Retour', () => go({ view: next.origin || 'discover', filters: next.origin === 'search' ? lastSearch : undefined })));
        const article = node('article', null, 'mbf-panel mbf-store-details');
        article.append(card(data, next.origin || 'discover'));
        if (data.management) article.append(node('p', ['Statut de la publication', STATES[data.management.state], data.management.note].filter(Boolean).join(' · ')));
        article.append(node('p', data.description, 'mbf-store-text'));
        if (data.keywords?.length) article.append(node('p', data.keywords.join(' · '), 'mbf-meta'));
        article.append(node('h3', 'Sources et licences'), node('p', data.sources, 'mbf-store-text'), node('p', data.license, 'mbf-meta'));
        if (data.attribution) article.append(node('p', data.attribution, 'mbf-meta'));
        if (data.dataLicense) {
            try {
                const url = NetworkPlugins.publicURL(data.dataLicense, 'metadata.dataLicense');
                const link = node('a', 'Consulter la licence des données');
                link.href = url;
                link.target = '_blank';
                link.rel = 'noopener noreferrer';
                article.append(link);
            } catch { /* A former release may have an unusable license URL. */ }
        }
        const features = ['Horaires et arrêts GTFS'];
        for (const [key, label] of Object.entries({ shapes: 'Tracés', vehiclePositions: 'Positions des véhicules', prediction: 'Prédiction des positions',
            tripUpdates: 'Mises à jour des courses', alerts: 'Alertes de perturbation' })) {
            if (data.features?.[key]) features.push(label);
        }
        const list = node('ul');
        list.append(...features.map(name => node('li', name)));
        article.append(node('h3', 'Fonctionnalités'), list);
        if (data.warnings.length) {
            article.append(node('h3', 'Compatibilité'));
            const warnings = node('ul');
            warnings.append(...data.warnings.map(value => node('li', value)));
            article.append(warnings);
        }
        const installBox = node('div');
        const actions = row(article, button('Copier le lien', async () => {
            const url = new URL('./', location.href);
            url.searchParams.set('store', data.id);
            try {
                await navigator.clipboard.writeText(url.href);
                reportStatus('Lien copié.');
            } catch {
                article.querySelector('.mbf-store-share')?.remove();
                const link = node('input');
                link.className = 'mbf-store-share';
                link.readOnly = true;
                link.value = url.href;
                link.setAttribute('aria-label', 'Lien vers le plugin');
                article.append(link);
                link.focus();
                link.select();
            }
        }));
        if (data.state === 'published') {
            actions.append(button('Signaler', () => account.uid ? go({ view: 'report', id: data.id, origin: next.origin }) : signIn()));
            if (account.uid) actions.append(button(data.favorite ? 'Retirer des favoris' : 'Ajouter aux favoris', () =>
                mutate('Synchronisation du favori…', signal => request('favorite', { id: data.id, value: !data.favorite }, { signal }),
                    () => go(next, data.favorite ? 'Favori retiré.' : 'Favori ajouté.'), article)));
        }
        if (data.own) actions.append(button('Gérer la publication', () => go({ view: 'editor', id: data.id })));
        const renderInstall = () => {
            const record = installed(data.id);
            installBox.replaceChildren();
            if (record) {
                if (data.state === 'published' && record.store.version !== data.version && record.storeStatus === 'available') {
                    row(installBox, button('Mettre à jour vers v' + data.version, () => install(data.id, 'update', record, installBox), true));
                }
                manageRecord(installBox, { state: data.state }, record);
                return;
            }
            if (data.state !== 'published') return;
            const privateRecord = account.state.entries.find(entry => !entry.store && entry.plugin.id === data.sourceId);
            const buttons = row(installBox, button('Installer', () => account.uid ? install(data.id, 'install', null, installBox) : signIn(), true));
            if (privateRecord) buttons.append(button('Associer le réseau privé correspondant', () => {
                if (confirm('Associer ce réseau à la version du Store en conservant ses préférences ?')) {
                    return install(data.id, 'attach', privateRecord, installBox);
                }
            }));
        };
        article.append(installBox);
        content.append(article);
        refreshLocal = renderInstall;
        renderInstall();
        optionalList(content, 'Historique des versions', host => page(host, 'history', { id: data.id }, release => {
            const entry = node('article', null, 'mbf-store-entry');
            entry.append(node('h4', 'v' + release.version + ' · ' + date(release.createdAt)),
                node('p', release.notes || 'Aucune note de version.', 'mbf-store-text'));
            return entry;
        }, 'Aucune version.', signal), signal);
        optionalList(content, 'Avis des utilisateurs', async host => {
            if (data.canReview && data.state === 'published') {
                const form = node('form', null, 'mbf-panel');
                const stars = field(form, 'stars', 'Votre note', { choices: { 1: '1 étoile', 2: '2 étoiles', 3: '3 étoiles', 4: '4 étoiles', 5: '5 étoiles' },
                    value: data.review?.stars || 5 });
                const comment = field(form, 'comment', 'Commentaire facultatif', { kind: 'textarea', max: 1000, value: data.review?.comment });
                const submit = button('Enregistrer mon avis', () => mutate('Enregistrement de l’avis…', signal =>
                    request('rate', { id: data.id, stars: Number(stars.value), comment: comment.value.trim() }, { signal }),
                () => go(next, 'Avis enregistré.'), form), true);
                row(form, submit);
                if (data.review) row(form, button('Supprimer mon avis', () => {
                    if (!confirm('Supprimer votre note et votre commentaire ?')) return;
                    return mutate('Suppression de l’avis…', signal => request('rate', { id: data.id, stars: null }, { signal }),
                        () => go(next, 'Avis supprimé.'), form);
                }));
                host.append(form);
            } else if (account.uid && !data.own && data.state === 'published') {
                empty(host, 'Installez ce plugin pour pouvoir laisser un avis.');
            }
            await page(host, 'reviewList', { id: data.id }, review => {
                const entry = node('article', null, 'mbf-store-entry');
                entry.append(node('h4', review.stars + ' / 5 · ' + date(review.editedAt)),
                    node('p', review.comment, 'mbf-store-text'));
                if (account.uid && data.state === 'published') row(entry, button('Signaler cet avis', () =>
                    go({ view: 'report', id: data.id, review: review.id, origin: next.origin })));
                return entry;
            }, 'Aucun avis publié.', signal);
        }, signal);
    }

    function report(next) {
        if (!account.uid) return guests();
        const form = node('section', null, 'mbf-panel');
        form.append(node('h3', next.review ? 'Signaler un avis' : 'Signaler un plugin'));
        const reason = field(form, 'reason', 'Motif', { choices: REASONS });
        const comment = field(form, 'comment', 'Précisions facultatives', { kind: 'textarea', max: 500 });
        row(form, button('Envoyer le signalement', () => mutate('Envoi du signalement…',
            signal => request('report', { id: next.id, review: next.review, reason: reason.value, comment: comment.value.trim() }, { signal }),
            () => go({ ...next, view: 'detail' }, 'Signalement envoyé.'), form), true),
        button('Annuler', () => go({ ...next, view: 'detail' })));
        content.append(form);
    }

    const context = { content, account, node, row, button, field, grid, empty, request, load, page, mutate, go, card, guests, reportStatus, back: () => back() };
    async function contributor(name, next, signal) {
        if (!account.uid) return guests();
        const module = await import('./plugin-store-creator.js?v=1');
        if (!signal.aborted) await module[name](context, next, signal);
    }
    const views = { discover, search, mine, detail, report,
        creator: (next, signal) => contributor('creator', next, signal),
        draft: (next, signal) => contributor('draft', next, signal),
        editor: (next, signal) => contributor('editor', next, signal),
        admin: (next, signal) => contributor('moderation', next, signal),
        adminTarget: (next, signal) => contributor('moderationTarget', next, signal)
    };

    function syncLocal() {
        if (disposed) return;
        sections.forEach(update => update());
        if (!busy) Promise.resolve(refreshLocal?.()).catch(error => reportStatus(error.message, true));
    }

    async function loadAdmin() {
        const current = window.firebase?.apps?.[0] && window.firebase.auth().currentUser;
        const uid = current?.uid;
        const changed = uid !== previousUid;
        previousUid = uid;
        if (changed) {
            isAdmin = false;
            cache.clear();
            go(route, '', false);
        }
        const token = await current?.getIdTokenResult().catch(() => null);
        if (disposed || previousUid !== uid) return;
        isAdmin = token?.claims?.mbfStoreAdmin === true;
        navigation();
    }

    window.addEventListener('mbf-plugins-changed', syncLocal);
    window.addEventListener('mbf-auth-state-changed', loadAdmin);
    go(start.plugin ? { view: 'editor', plugin: start.plugin } : start.id ?
        { view: 'detail', id: start.id, origin: 'discover' } : { view: 'discover' });
    void window.firebaseReady?.then(loadAdmin);
    return () => {
        disposed = true;
        controller?.abort();
        clearTimeout(debounce);
        pending.clear();
        cache.clear();
        sections.length = 0;
        window.removeEventListener('mbf-plugins-changed', syncLocal);
        window.removeEventListener('mbf-auth-state-changed', loadAdmin);
    };
}
