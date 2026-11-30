import { MODES, REASONS, STATES, date } from './plugin-store.js?v=1';

const EDIT_ACTIONS = {
    hide: 'Masquer la publication', suspend: 'Suspendre pour raison de sécurité', delete: 'Supprimer la publication',
    republish: 'Rétablir la publication', verify: 'Attribuer le badge de vérification', unverify: 'Retirer le badge',
    recommend: 'Mettre en avant', unrecommend: 'Retirer la mise en avant',
    ban: 'Bloquer les publications du compte', unban: 'Rétablir les droits de publication du compte',
    'hide-review': 'Masquer l’avis', 'restore-review': 'Rétablir l’avis',
    resolve: 'Marquer le signalement résolu', dismiss: 'Classer le signalement'
};

export async function creator(ctx, _next, signal) {
    const { content, node, row, button, grid, empty, request, load, page, mutate, go, card, account } = ctx;
    const available = account.state.entries.filter(record => !record.store);
    if (available.length) {
        const panel = node('section', null, 'mbf-panel');
        panel.append(node('h3', 'Publier un réseau personnalisé'));
        const select = ctx.field(panel, 'source', 'Réseau', { choices: Object.fromEntries(available
            .map(record => [record.plugin.id, record.plugin.metadata.name])) });
        row(panel, button('Préparer la publication', () => {
            const record = available.find(item => item.plugin.id === select.value);
            go({ view: 'editor', plugin: record.plugin });
        }, true));
        content.append(panel);
    } else {
        row(content, button('Créer ou importer un réseau dans le Studio', ctx.back));
    }
    const data = await load(content, request('creator', {}, { signal, ttl: 45000 }), signal);
    const drafts = node('section');
    drafts.append(node('h3', 'Brouillons'));
    if (!data.drafts.length) empty(drafts, 'Aucun brouillon de publication.');
    for (const draft of data.drafts) {
        const item = node('article', null, 'mbf-panel');
        item.append(node('h4', draft.name || 'Plugin sans nom'), node('p', date(draft.updatedAt), 'mbf-meta'));
        row(item, button('Reprendre', () => go({ view: 'draft', id: draft.id })), button('Supprimer', () => {
            if (!confirm('Supprimer ce brouillon ?')) return;
            return mutate('Suppression…', signal => request('draftDelete', { id: draft.id, basedOn: draft.updatedAt }, { signal }),
                () => go({ view: 'creator' }, 'Brouillon supprimé.'), item);
        }));
        drafts.append(item);
    }
    content.append(drafts, node('h3', 'Mes publications'));
    const list = grid(content);
    function publicationCard(item) {
        const el = card(item, 'creator');
        row(el, button('Gérer la publication', () => go({ view: 'editor', id: item.id })));
        return el;
    }
    list.append(...data.items.map(publicationCard));
    if (!data.items.length) empty(list, 'Vous n’avez publié aucun plugin.');
    if (data.next) {
        const more = button('Voir la suite', async () => {
            more.disabled = true;
            try {
                await page(list, 'creator', {}, publicationCard, '', signal, data.next);
                more.remove();
            } finally { more.disabled = false; }
        });
        list.append(more);
    }
}

function initial(plugin) {
    const { metadata, network, feeds } = plugin;
    return {
        name: metadata.name,
        networkName: network.shortName || metadata.name,
        creator: '',
        shortDescription: (metadata.description || '').slice(0, 240),
        description: metadata.description || '',
        country: network.country || '',
        city: network.city || '',
        region: network.region || '',
        modes: [],
        keywords: [],
        license: metadata.license || '',
        sources: [feeds.gtfs.url, ...Object.values(feeds.gtfsRealtime).filter(feed => feed.enabled).map(feed => feed.url), metadata.dataLicense]
            .filter(Boolean).join('\n').slice(0, 500),
        attribution: metadata.attribution || '',
        dataLicense: metadata.dataLicense || '',
        version: plugin.pluginVersion,
        notes: '',
        logo: network.logo || ''
    };
}

function increment(version) {
    const parts = version.split('.');
    parts[2] = String(Number(parts[2]) + 1);
    return parts.join('.');
}

export async function editor(ctx, next, signal) {
    const { content, node, button, row, load, request, go, account } = ctx;
    const plugin = next.plugin && NetworkPlugins.validate(next.plugin);
    const entry = await load(content, request('editor', next.id ? { id: next.id } : { sourceId: plugin.id }, { signal }), signal);
    if (!entry && !plugin) throw new Error('Choisissez un réseau dans le gestionnaire.');
    if (entry && ['hidden', 'suspended', 'deleted'].includes(entry.state)) {
        const detail = await load(content, request('detail', { id: entry.id, personal: true }, { signal }), signal);
        content.append(node('h3', detail.name), node('p', STATES[entry.state]), node('p', detail.management?.note || '', 'mbf-store-text'));
        row(content, button('Consulter la fiche et ses versions', () => go({ view: 'detail', id: entry.id, origin: 'creator' })),
            button('Retour à mes publications', () => go({ view: 'creator' })));
        return;
    }
    if (!entry) {
        return publicationForm(ctx, { plugin, values: initial(plugin), mode: 'publish' });
    }
    if (!next.release && !plugin) {
        row(content, button('Nouvelle version', () => go({ ...next, release: true }), true),
            button('Fiche, versions et avis', () => go({ view: 'detail', id: entry.id, origin: 'creator' })));
        return publicationForm(ctx, { plugin: entry.manifest, values: entry.fields, entry, mode: 'metadata' });
    }
    const local = account.state.entries.find(record => !record.store && record.plugin.id === entry.manifest.id)?.plugin;
    const source = plugin || local || entry.manifest;
    const clientVersion = source.pluginVersion;
    const previous = entry.fields.version.split('.').map(Number);
    const current = clientVersion.split('.').map(Number);
    const delta = current[0] - previous[0] || current[1] - previous[1] || current[2] - previous[2];
    return publicationForm(ctx, {
        plugin: source, entry, mode: 'publish',
        values: { ...entry.fields, version: delta > 0 ? clientVersion : increment(entry.fields.version), notes: '',
            logo: source.network.logo || entry.fields.logo }
    });
}

export async function draft(ctx, next, signal) {
    const data = await ctx.load(ctx.content, ctx.request('draftGet', { id: next.id }, { signal }), signal);
    const entry = data.pluginId ? await ctx.load(ctx.content, ctx.request('editor', { id: data.pluginId }, { signal }), signal) : null;
    return publicationForm(ctx, { plugin: NetworkPlugins.validate(data.manifest), values: data.data,
        entry, mode: 'publish', saved: data });
}

function publicationForm(ctx, { plugin, values, entry, mode, saved }) {
    const { content, node, field, row, button, go, request, mutate, reportStatus } = ctx;
    const edit = mode === 'metadata';
    const form = node('form', null, 'mbf-panel mbf-store-editor');
    let draftUpdatedAt = saved?.updatedAt;
    form.append(node('h3', edit ? 'Informations publiques' : entry ? 'Publier une nouvelle version' : 'Publier sur le Store'));
    if (!edit) {
        const realtime = Object.values(plugin.feeds.gtfsRealtime).some(feed => feed.enabled);
        form.append(node('p', plugin.metadata.name + ' · ' + (realtime ? 'GTFS et GTFS-RT' : 'GTFS statique') +
            ' · ' + plugin.id, 'mbf-meta'));
    }
    const groups = [
        ['Identité et localisation', [
            ['name', 'Nom public du plugin', 100, true], ['networkName', 'Nom du réseau', 100, true],
            ['creator', 'Pseudonyme public', 60, true], ['city', 'Ville', 100], ['region', 'Région', 100],
            ['country', 'Pays (code ISO)', 2, true], ['logo', 'URL du logo PNG', 400, false, 'url']
        ]],
        ['Présentation', [
            ['shortDescription', 'Description courte', 240, true, 'textarea'], ['description', 'Description détaillée', 4000, true, 'textarea'],
            ['keywords', 'Mots-clés séparés par des virgules', 309]
        ]],
        ['Données et version', [
            ['license', 'Licence', 80, true], ['sources', 'Fournisseur et sources des données', 500, true, 'textarea'],
            ['attribution', 'Attribution publique', 300], ['dataLicense', 'URL de la licence des données', 400, false, 'url'],
            ['version', 'Version (X.Y.Z)', 24, true], ['notes', 'Notes de version', 2000, false, 'textarea']
        ]]
    ];
    for (const [label, fields] of groups) {
        const group = node('fieldset', null, 'mbf-fields');
        group.append(node('legend', label));
        for (const [name, title, max, required, kind] of fields) {
            const value = name === 'keywords' ? (values.keywords || []).join(', ') : values[name];
            field(group, name, title, { max, required, kind, value, readOnly: edit && ['version', 'logo', 'notes'].includes(name) });
        }
        form.append(group);
    }
    const transport = node('fieldset', null, 'mbf-fields mbf-store-modes');
    transport.append(node('legend', 'Types de transport'));
    for (const [mode, title] of Object.entries(MODES)) {
        const input = field(transport, 'modes', title, { kind: 'checkbox', value: mode });
        input.checked = (values.modes || []).includes(mode);
    }
    form.append(transport);
    let publicCheck;
    if (!edit) {
        const config = node('details');
        config.append(node('summary', 'Sources et paramètres du manifeste à publier'));
        const sources = node('ul');
        sources.append(node('li', plugin.feeds.gtfs.url));
        for (const feed of Object.values(plugin.feeds.gtfsRealtime)) {
            if (feed.enabled) sources.append(node('li', feed.url));
        }
        config.append(sources);
        const position = plugin.network.map;
        if (position) config.append(node('p', 'Centre de carte · ' + position.latitude + ', ' + position.longitude));
        form.append(config);
        publicCheck = field(form, 'confirm', 'Je confirme la publication d’une copie publique et le droit de partager ses sources et son logo.', {
            kind: 'checkbox', required: true
        });
        const errors = node('p',
            'Vérifiez les sources, le centre de carte et les champs publics avant de publier.', 'mbf-meta');
        form.append(errors);
    }

    function data() {
        const raw = new FormData(form);
        return Object.fromEntries(groups.flatMap(([, fields]) => fields.map(([name]) => [
            name, name === 'keywords' ? raw.get(name).split(',').map(term => term.trim()).filter(Boolean) : raw.get(name).trim()
        ] )).concat([['modes', raw.getAll('modes')]]));
    }

    function submit(event) {
        event?.preventDefault();
        const fields = data();
        if (!form.reportValidity()) return;
        if (!fields.modes.length) return reportStatus('Sélectionnez un type de transport.', true);
        if (!/^\d+\.\d+\.\d+$/.test(fields.version)) return reportStatus('Indiquez une version au format X.Y.Z.', true);
        const input = edit ? { id: entry.id, fields, basedOn: entry.updatedAt } :
            { manifest: plugin, fields, confirm: publicCheck.checked, basedOn: entry?.updatedAt, draftUpdatedAt };
        return mutate(edit ? 'Enregistrement de la fiche…' : 'Vérification des flux et publication…',
            signal => request(edit ? 'editMetadata' : 'publish', input, { signal }),
            result => go({ view: 'detail', id: result.id, origin: 'creator' },
                edit ? 'Fiche mise à jour.' : 'Version v' + result.version + ' publiée.'), form);
    }
    form.addEventListener('submit', submit);
    const controls = row(form, button(edit ? 'Enregistrer la fiche' : 'Confirmer la publication', submit, true));
    if (!edit) controls.append(button('Enregistrer un brouillon', () => {
        const fields = data();
        return mutate('Enregistrement du brouillon…',
            signal => request('draftSave', { manifest: plugin, fields, id: entry?.id, basedOn: draftUpdatedAt }, { signal }),
            result => { draftUpdatedAt = result.updatedAt; reportStatus('Brouillon synchronisé avec BecabConnect.'); }, form);
    }));
    controls.append(button('Retour à mes publications', () => go({ view: 'creator' })));
    content.append(form);
    if (entry && edit) {
        const section = node('section', null, 'mbf-panel');
        section.append(node('h3', 'Visibilité'), node('p', STATES[entry.state], 'mbf-meta'));
        function change(state, question, message) {
            if (!confirm(question)) return;
            return mutate('Mise à jour de la publication…', signal => request('authorState', {
                id: entry.id, state, basedOn: entry.updatedAt
            }, { signal }), () => go({ view: 'creator' }, message), section);
        }
        row(section, entry.state === 'published' ?
            button('Dépublier', () => change('unlisted', 'Retirer ce plugin du catalogue ? Les installations existantes restent utilisables.', 'Plugin dépublié.')) :
            button('Republier', () => change('published', 'Rendre la version actuelle de nouveau publique ?', 'Plugin republié.')),
        button('Supprimer la publication', () => change('deleted', 'Supprimer définitivement la publication du catalogue ?', 'Publication supprimée.')));
        content.append(section);
    }
}

export async function moderation(ctx, next, signal) {
    const { content, node, field, row, button, go, page } = ctx;
    const state = next.state || 'open';
    const tabs = row(content, ...Object.entries({ open: 'À traiter', resolved: 'Résolus', dismissed: 'Classés', log: 'Journal' })
        .map(([value, name]) => button(name, () => go({ view: 'admin', state: value }), value === state)));
    tabs.setAttribute('aria-label', 'Signalements et journal de modération');
    const search = node('section', null, 'mbf-panel');
    const id = field(search, 'pluginId', 'Identifiant d’une publication', { max: 36 });
    row(search, button('Ouvrir pour modérer', () => go({ view: 'adminTarget', id: id.value.trim() })));
    content.append(search);
    await page(content, 'listModeration', state === 'log' ? { log: true } : { state }, item => {
        const entry = node('article', null, 'mbf-panel');
        entry.append(node('h3', state === 'log' ? EDIT_ACTIONS[item.action] : REASONS[item.reason]),
            node('p', date(item.createdAt) + ' · ' + item.pluginId, 'mbf-meta'),
            node('p', item.comment || item.note || '', 'mbf-store-text'));
        row(entry, button('Consulter la publication', () => go({
            view: 'adminTarget', id: item.pluginId, reviewId: item.reviewId,
            reportId: state !== 'log' ? item.id : undefined, reportState: item.state
        })));
        return entry;
    }, state === 'log' ? 'Aucun événement de modération.' : 'Aucun signalement.', signal);
}

export async function moderationTarget(ctx, next, signal) {
    const { content, node, field, row, button, go, load, request, mutate } = ctx;
    const data = await load(content, request('moderationTarget', { id: next.id, reviewId: next.reviewId }, { signal }), signal);
    const { plugin } = data;
    const form = node('form', null, 'mbf-panel');
    form.append(node('h3', plugin.name), node('p', [plugin.creator, STATES[plugin.state], data.banned ? 'Compte bloqué' : '',
        data.securityHold ? 'Suspension de sécurité active' : ''].filter(Boolean).join(' · ')));
    if (data.review) form.append(node('p', 'Avis · ' + data.review.stars + ' / 5 · ' + (data.review.visible ? 'Visible' : 'Masqué')),
        node('p', data.review.comment, 'mbf-store-text'));
    const actions = [
        ...(plugin.state === 'deleted' ? [] : ['hide', 'suspend', 'delete', 'republish']),
        plugin.verified ? 'unverify' : 'verify', plugin.recommended ? 'unrecommend' : 'recommend', data.banned ? 'unban' : 'ban',
        ...(data.review ? [data.review.visible ? 'hide-review' : 'restore-review'] : []),
        ...(next.reportState === 'open' ? ['resolve', 'dismiss'] : [])
    ];
    const command = field(form, 'action', 'Décision', { choices: Object.fromEntries(actions.map(key => [key, EDIT_ACTIONS[key]])) });
    const note = field(form, 'note', 'Motif de la décision', { required: true, max: 500, kind: 'textarea' });
    row(form, button('Appliquer la décision', () => {
        if (!form.reportValidity() || !confirm(EDIT_ACTIONS[command.value] + ' ?')) return;
        const input = { id: next.id, reviewId: next.reviewId, reportId: next.reportId, action: command.value, note: note.value.trim() };
        return mutate('Enregistrement de la décision…', signal => request('moderate', input, { signal }),
            () => go({ view: 'admin' }, 'Décision de modération enregistrée.'), form);
    }, true), button('Retour aux signalements', () => go({ view: 'admin' })));
    content.append(form);
}
