(function (scope) {
    'use strict';

    const MBF = scope.NetworkPlugins;
    const Packs = scope.NetworkPacks;
    const STUDIO_TITLE = 'My Bus Finder Network Studio';
    const MANAGER_TITLE = 'Mes packs et réseaux personnalisés';
    const PACK_TITLE = 'Éditeur de pack';
    const VEHICLES_TITLE = 'Propriétés des véhicules';
    const PREVIEW_TITLE = 'Installation d’un pack';
    const SOURCES = {
        vehiclePositions: 'Positions des véhicules', tripUpdates: 'Mises à jour des courses',
        serviceAlerts: 'Alertes de perturbation', combined: 'Flux combiné'
    };
    const FEATURE_LABELS = {
        electric: 'Électrique', hybrid: 'Hybride', naturalGas: 'Gaz naturel (GNV)', usbChargers: 'Prises USB',
        airConditioning: 'Climatisation', heating: 'Chauffage'
    };
    const PROPULSION_LABELS = { '': 'Inconnue', diesel: 'Diesel', electric: 'Électrique', hybrid: 'Hybride', cng: 'Gaz naturel',
        hydrogen: 'Hydrogène', biofuel: 'Biocarburant', trolley: 'Trolley', other: 'Autre' };
    const TYPE_LABELS = { '': 'Inconnu', bus: 'Bus', minibus: 'Minibus', midibus: 'Midibus', 'articulated-bus': 'Bus articulé',
        'double-decker': 'Bus à impériale', coach: 'Autocar', tram: 'Tramway', trolleybus: 'Trolleybus', train: 'Train', metro: 'Métro',
        ferry: 'Navette maritime', other: 'Autre' };
    const diagnostics = new Map();
    let dialog, body, title, form, summary, status, map, edit, job, preview, mapPin, preliminary;
    let busy = false;
    // Pack being edited (in memory, saved on demand as a draft on this device).
    let packDraft = null;
    let packContext = null;

    function node(tag, content, className) {
        const element = document.createElement(tag);
        if (content != null) element.textContent = content;
        if (className) element.className = className;
        return element;
    }

    function action(label, handler, primary = false) {
        const button = node('button', label, 'mbf-action ripple-container');
        button.type = 'button';
        button.classList.toggle('mbf-primary', primary);
        button.addEventListener('click', handler);
        return button;
    }

    function row(host, ...children) {
        const group = node('div', null, 'mbf-actions');
        group.append(...children);
        host.append(group);
        return group;
    }

    function setStatus(text, error = false) {
        if (!status?.isConnected) return;
        status.textContent = text;
        status.dataset.error = String(error);
    }

    function reset(view) {
        job?.abort();
        job = null;
        map?.remove();
        map = mapPin = null;
        form = summary = preview = preliminary = null;
        body.replaceChildren();
        if (title.textContent !== view) body.scrollTop = 0;
        dialog.classList.toggle('mbf-studio-editor', [STUDIO_TITLE, PACK_TITLE, VEHICLES_TITLE].includes(view));
        title.textContent = view;
        status = node('p', '', 'mbf-status');
        status.setAttribute('role', 'status');
    }

    function badge(plugin) {
        const name = plugin.network.shortName || plugin.metadata.name;
        const mark = node('span', Array.from(name).slice(0, 2).join('').toUpperCase(), 'mbf-badge');
        mark.style.backgroundColor = plugin.network.defaultColor;
        mark.style.color = plugin.network.defaultTextColor;
        mark.setAttribute('aria-hidden', 'true');
        const result = diagnostics.get(plugin.id);
        const image = result?.key === JSON.stringify(plugin) ? result.logo : null;
        if (image) {
            const img = node('img');
            img.src = image;
            img.alt = '';
            mark.replaceChildren(img);
        }
        return mark;
    }

    function owner() { return scope.PluginAccount.uid || 'guest'; }
    function draftKey() { return 'mbfNetworkDraft:' + owner(); }
    function packDraftKey() { return 'mbfPackDraft:' + owner(); }

    function readJSON(key) {
        try { return JSON.parse(localStorage.getItem(key) || 'null'); }
        catch { return null; }
    }
    const getDraft = () => readJSON(draftKey());

    function actionError(error) { setStatus(error.message, true); }

    async function perform(operation, after) {
        if (busy) return;
        busy = true;
        const current = status;
        const controls = Array.from(body.querySelectorAll('button')).filter(button => !button.disabled);
        controls.forEach(button => { button.disabled = true; });
        setStatus('Synchronisation avec BecabConnect…');
        try { await operation(); }
        catch (error) { if (current === status) actionError(error); }
        finally {
            busy = false;
            controls.forEach(button => { button.disabled = false; });
            if (dialog?.open && !form && !packContext && current !== status) (after || manager)(status.textContent || undefined);
        }
    }

    function syncMessage(state) {
        if (state.status === 'error') return state.error;
        if (state.status === 'synced') return 'Synchronisé avec votre compte BecabConnect.';
        if (state.status === 'loading') return 'Connexion à BecabConnect…';
        if (state.status === 'offline') return 'Hors ligne. Les modifications du compte reprendront après reconnexion.';
        return 'Connectez-vous à BecabConnect pour installer un réseau ou un pack. Vos brouillons et exports restent disponibles sans compte.';
    }

    function packSyncMessage(state) {
        if (state.packStatus === 'error') return state.packError;
        if (state.packStatus === 'synced') return null;
        if (state.packStatus === 'guest') return null;
        return 'Synchronisation des packs…';
    }

    function filePicker(host, label, handler, { multiple = false, accept = '.mbf,.mbfpack,.zip,' + MBF.MIME + ',' + MBF.PACK_MIME + ',application/json,application/zip', directory = false } = {}) {
        const input = node('input');
        input.type = 'file';
        input.accept = accept;
        input.multiple = multiple;
        if (directory) input.webkitdirectory = true;
        input.hidden = true;
        input.onchange = () => {
            const files = [...input.files];
            input.value = '';
            if (files.length) void handler(files);
        };
        host.append(input);
        return action(label, () => input.click());
    }

    function save(blob, name) {
        const url = URL.createObjectURL(blob);
        const link = node('a');
        link.href = url;
        link.download = name;
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
    }

    function download(document) {
        save(new Blob([Packs.serialize(document)], { type: MBF.MIME }), document.id + '-' + document.version + '.mbf');
    }

    // ---------------------------------------------------------------- Manager

    function manager(message) {
        reset(MANAGER_TITLE);
        edit = null;
        packContext = null;
        const account = scope.PluginAccount;
        const state = account.state;
        body.append(node('p', syncMessage(state), 'mbf-meta'));
        const packMessage = packSyncMessage(state);
        if (packMessage) body.append(node('p', packMessage, 'mbf-meta'));
        const primary = row(body, action('Créer un réseau', () => studio(), true), action('Créer un pack', () => packEditor(newPackDraft()), true),
            filePicker(body, 'Importer un fichier', importFiles, { multiple: true }),
            filePicker(body, 'Importer un dossier de pack', files => importFiles(files.filter(file => /\.mbf$/i.test(file.name))), { directory: true }));
        if (state.status === 'guest') primary.append(action('Se connecter', async () => {
            await close();
            scope.MyBusFinderWelcome?.open();
        }));
        const advanced = panel(body, 'Importer une configuration JSON (utilisateurs avancés)', true);
        const textarea = node('textarea');
        textarea.setAttribute('aria-label', 'Configuration JSON au format MBF');
        textarea.rows = 6;
        textarea.placeholder = '{ "formatVersion": 2, "type": "network", … }';
        advanced.append(textarea);
        row(advanced, action('Importer ce JSON', () => {
            try { importDocument(JSON.parse(textarea.value), 'JSON collé'); }
            catch (error) { actionError(error instanceof SyntaxError ? new Error('JSON illisible') : error); }
        }));

        const draft = getDraft();
        if (draft) {
            const card = node('article', null, 'mbf-panel');
            card.append(node('h3', 'Brouillon de réseau sur cet appareil'), node('p', draft.fields?.['metadata.name'] || 'Réseau sans nom'));
            row(card, action('Reprendre', () => studio(null, null, draft)), action('Supprimer le brouillon', () => {
                if (!confirm('Supprimer le brouillon de cet appareil ?')) return;
                localStorage.removeItem(draftKey());
                manager();
            }));
            body.append(card);
        }
        const savedPack = readJSON(packDraftKey());
        if (savedPack) {
            const card = node('article', null, 'mbf-panel');
            card.append(node('h3', 'Brouillon de pack sur cet appareil'), node('p', savedPack.fields?.name || 'Pack sans nom'));
            row(card, action('Reprendre', () => packEditor(reviveDraft(savedPack))), action('Supprimer le brouillon', () => {
                if (!confirm('Supprimer le brouillon de pack de cet appareil ?')) return;
                localStorage.removeItem(packDraftKey());
                manager();
            }));
            body.append(card);
        }

        body.append(node('h3', 'Packs communautaires', 'mbf-section-title'));
        if (!state.packs?.length) {
            const empty = node('div', null, 'mbf-panel mbf-empty');
            empty.append(node('p', 'Aucun pack communautaire installé.'));
            body.append(empty);
        }
        const packsOnline = state.packStatus === 'synced';
        for (const pack of state.packs || []) {
            const manifest = pack.manifest;
            const card = node('article', null, 'mbf-panel');
            const ident = node('div', null, 'mbf-identity');
            ident.append(node('h3', manifest.name), node('span', 'Communautaire', 'mbf-tag'));
            const enabled = pack.networks.filter(network => pack.records.get(network.id)?.enabled).length;
            card.append(ident, node('p', ['v' + manifest.version, manifest.author ? 'Auteur déclaré ' + manifest.author : 'Auteur inconnu',
                enabled + ' réseau(x) activé(s) sur ' + pack.networks.length, pack.updatedAt ? new Date(pack.updatedAt).toLocaleString('fr-FR') : null]
                .filter(Boolean).join(' · '), 'mbf-meta'));
            if (manifest.description) card.append(node('p', manifest.description));
            const remove = action('Désinstaller', () => {
                if (confirm('Désinstaller le pack « ' + manifest.name + ' », ses ' + pack.networks.length +
                    ' réseau(x), leurs préférences et leurs favoris du compte ?')) void perform(() => account.removePack(pack));
            });
            remove.disabled = !packsOnline || busy;
            const buttons = row(card, action('Ouvrir dans l’éditeur', () => packEditor(draftFromBundle(pack))),
                action('Exporter (.mbfpack)', () => exportBundle({ manifest: pack.manifest, documents: pack.documents })), remove);
            if (manifest.update?.url) buttons.prepend(action('Rechercher une mise à jour', () => checkUpdate(pack)));
            body.append(card);
        }
        for (const problem of state.packProblems || []) {
            const card = node('article', null, 'mbf-panel');
            card.append(node('p', 'Pack indisponible · ' + problem.message));
            row(card, action('Supprimer', () => {
                if (confirm('Supprimer ce pack illisible du compte ?')) void perform(() => account.removeInvalidPack(problem.slot));
            }));
            body.append(card);
        }

        body.append(node('h3', 'Réseaux individuels', 'mbf-section-title'));
        if (!state.entries.length) {
            const empty = node('div', null, 'mbf-panel mbf-empty');
            empty.append(node('p', 'Aucun réseau personnalisé installé.'));
            body.append(empty);
        }
        for (const record of state.entries) {
            const plugin = record.plugin;
            const card = node('article', null, 'mbf-panel');
            const ident = node('div', null, 'mbf-identity');
            ident.append(badge(plugin), node('h3', plugin.metadata.name));
            card.append(ident, node('p', [
                'v' + plugin.version, plugin.metadata.author ? 'Auteur déclaré ' + plugin.metadata.author : 'Auteur inconnu',
                record.enabled ? 'Activé' : 'Désactivé', state.status === 'synced' ? 'Synchronisé' : 'Compte BecabConnect',
                record.updatedAt ? new Date(record.updatedAt).toLocaleString('fr-FR') : null
            ].filter(Boolean).join(' · '), 'mbf-meta'));
            const info = diagnostics.get(plugin.id);
            card.append(node('p', info?.key === JSON.stringify(plugin) ? health(info) : 'Sources à vérifier.', 'mbf-meta'));
            const online = state.status === 'synced';
            const toggle = action(record.enabled ? 'Désactiver' : 'Activer', () => perform(() => account.change(record, !record.enabled)));
            const remove = action('Désinstaller', () => {
                if (confirm('Désinstaller « ' + plugin.metadata.name + ' » et supprimer ses préférences et favoris du compte ?')) {
                    void perform(() => account.change(record, false, true));
                }
            });
            toggle.disabled = remove.disabled = !online || busy;
            row(card, action('Ouvrir dans le Studio', () => studio(plugin, record)), toggle,
                action('Exporter', () => download(plugin)), remove);
            body.append(card);
        }
        for (const problem of state.problems) {
            const card = node('article', null, 'mbf-panel');
            card.append(node('p', 'Réseau indisponible · ' + problem.message));
            row(card, action('Supprimer', () => {
                if (confirm('Supprimer ce réseau illisible du compte ?')) void perform(() => account.removeInvalid(problem.slot));
            }));
            body.append(card);
        }
        body.append(status);
        if (message) setStatus(message);
    }

    async function close() {
        const current = dialog;
        if (!current?.open || current.classList.contains('is-closing')) return;
        current.classList.replace('is-visible', 'is-closing');
        body.inert = true;
        const transition = current.getAnimations?.().find(animation => animation.transitionProperty === 'transform');
        await transition?.finished.catch(() => {});
        if (current.open) current.close();
        dispose(current);
    }

    function dispose(current) {
        if (current !== dialog) return;
        reset('');
        current.remove();
        dialog = null;
        packDraft = packContext = null;
    }

    function open() {
        if (dialog?.open) return;
        if (dialog) dispose(dialog);
        const current = node('dialog', null, 'ns-modal mbf-studio');
        dialog = current;
        const dark = localStorage.getItem('theme') === 'dark';
        if (dark) current.dataset.theme = 'dark';
        const accent = dark ? '#252525' : scope.colorbkg;
        scope._applyAccentToModal(current, accent);
        const rgb = scope._hexToRgb(accent);
        if (rgb) {
            const [r, g, b] = [rgb.r, rgb.g, rgb.b].map(value => {
                const channel = value / 255;
                return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
            });
            if (0.2126 * r + 0.7152 * g + 0.0722 * b > 0.18) {
                current.style.setProperty('--ns-header-color', '#000');
                current.style.setProperty('--ns-accent-dark', scope._shadeHex(accent, 18));
            }
        }
        title = node('h2', MANAGER_TITLE);
        title.id = 'mbf-studio-title';
        current.setAttribute('aria-labelledby', title.id);
        const header = node('header', null, 'ns-header mbf-studio-header');
        header.append(title, action('Fermer', close));
        body = node('div', null, 'ns-body mbf-studio-body');
        current.append(header, body);
        document.body.append(current);
        current.addEventListener('close', () => dispose(current));
        current.addEventListener('cancel', event => {
            event.preventDefault();
            void close();
        });
        let pressedBackdrop = false;
        current.addEventListener('pointerdown', event => { pressedBackdrop = event.target === current; });
        current.addEventListener('click', event => {
            if (pressedBackdrop && event.target === current) void close();
        });
        current.addEventListener('dragover', event => {
            if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
        });
        current.addEventListener('drop', event => {
            if (!event.dataTransfer?.files.length) return;
            event.preventDefault();
            if (current.classList.contains('is-closing')) return;
            if ((form || packContext) && !confirm('Quitter l’édition en cours pour importer ces fichiers ?')) return;
            void importFiles([...event.dataTransfer.files]);
        });
        manager();
        current.showModal();
        // Resolve the closed styles after entering the top layer to start the shared transition.
        current.getBoundingClientRect();
        current.classList.add('is-visible');
    }

    // ---------------------------------------------------------------- Import

    async function readFile(file, limit) {
        if (file.size > limit) throw new Error(file.name + ' - fichier trop volumineux');
        return new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
    }

    async function importFiles(files) {
        const openDialog = dialog;
        const account = scope.PluginAccount.uid;
        try {
            const archive = files.length === 1 && /\.(?:mbfpack|zip)$/i.test(files[0].name);
            if (!archive && files.some(file => !/\.mbf$/i.test(file.name))) throw new Error('Sélectionnez des fichiers .mbf ou une archive .mbfpack.');
            if (archive || files.length > 1) {
                const bundle = await Packs.readBundle(files);
                if (!openDialog?.open || account !== scope.PluginAccount.uid) return;
                packPreview(bundle, bundle.ignored);
                return;
            }
            const text = await readFile(files[0], MBF.MAX_VEHICLES_FILE);
            let value;
            try { value = JSON.parse(text.replace(/^﻿/, '')); } catch { throw new Error('JSON illisible'); }
            if (!openDialog?.open || account !== scope.PluginAccount.uid) return;
            importDocument(value, files[0].name);
        } catch (error) { if (dialog === openDialog) actionError(error); }
    }

    function importDocument(value, name) {
        const type = MBF.documentType(value);
        if (type === 'network') {
            const plugin = MBF.validate(value);
            const individual = scope.PluginAccount.state.entries.find(record => record.plugin.id === plugin.id) || null;
            const fromPack = scope.PluginAccount.state.packs?.find(pack => pack.records.has(plugin.id));
            if (fromPack) throw new Error('Ce réseau est fourni par le pack « ' + fromPack.manifest.name + ' » : modifiez-le depuis ce pack.');
            studio(plugin, individual, null, true);
            return;
        }
        if (type === 'pack') throw new Error(name + ' est un manifeste de pack : importez l’archive .mbfpack, ou ce fichier avec tous les fichiers qu’il référence.');
        if (type === 'vehicles') {
            // A vehicles file enriches networks: it is placed in a new pack draft.
            const document = MBF.validateVehicles(value);
            const draft = newPackDraft();
            draft.vehicles.push({ path: 'vehicles/' + document.id + '.mbf', document });
            packEditor(draft, 'Fichier de véhicules ajouté. Ajoutez les réseaux qu’il décrit à ce pack.');
            return;
        }
        throw new Error('Type de document MBF inconnu');
    }

    // ---------------------------------------------------------------- Pack preview and installation

    function context() {
        const state = scope.PluginAccount.state;
        return { packs: state.packs || [], individual: state.entries, officialIds: (scope.officialNetworkIds?.() || []) };
    }

    function exportBundle(bundle) {
        try {
            const valid = Packs.validateBundle(bundle);
            save(Packs.exportArchive(valid), valid.manifest.id + '-' + valid.manifest.version + '.mbfpack');
            setStatus('Le pack a été exporté.');
        } catch (error) { actionError(error); }
    }

    function packPreview(bundle, ignored = [], from = null) {
        reset(PREVIEW_TITLE);
        let analysis;
        try { analysis = Packs.analyze(bundle, context()); }
        catch (error) {
            row(body, action('Retour', () => (from ? packEditor(from) : manager())));
            body.append(status);
            actionError(error);
            return;
        }
        const { manifest, networks, update, blocking, conflicts, missingDependencies, cycle } = analysis;
        row(body, action('Retour', () => (from ? packEditor(from) : manager())));
        const card = panel(body, manifest.name + ' · v' + manifest.version);
        card.append(node('p', ['Pack communautaire', manifest.author ? 'Auteur déclaré ' + manifest.author : 'Auteur inconnu',
            manifest.license && 'Licence ' + manifest.license].filter(Boolean).join(' · '), 'mbf-meta'));
        if (manifest.description) card.append(node('p', manifest.description));
        card.append(node('p', 'Le statut officiel est réservé aux packs fournis par My Bus Finder : ce pack reste communautaire quel que soit son contenu.', 'mbf-meta'));
        const included = panel(body, networks.length + ' réseau(x) inclus');
        const list = node('ul');
        for (const network of networks) {
            const location = [network.network.city, network.network.area, network.network.region, network.network.country].filter(Boolean).join(', ');
            list.append(node('li', network.metadata.name + ' · ' + network.id + (location ? ' · ' + location : '')));
        }
        included.append(list);
        const vehicles = manifest.vehicleDefinitions.map(entry => analysis.bundle.documents[entry.path || entry]);
        if (vehicles.length) {
            const panelVehicles = panel(body, vehicles.length + ' fichier(s) de propriétés de véhicules');
            const items = node('ul');
            for (const document of vehicles) {
                items.append(node('li', (document.name || document.id) + ' · ' + Object.keys(document.vehicles).length + ' véhicule(s) · ' + document.networks.join(', ')));
            }
            panelVehicles.append(items);
        }
        const checks = panel(body, 'Vérifications');
        const warnings = node('ul', null, 'mbf-warnings');
        for (const conflict of conflicts) warnings.append(node('li', conflict.name + ' (' + conflict.id + ') · ' + conflict.with + (conflict.harmless ? ' (sans incidence)' : ' : conflit')));
        for (const dependency of missingDependencies) warnings.append(node('li', 'Dépendance manquante · ' + dependency.id + (dependency.minimumVersion ? ' ' + dependency.minimumVersion + ' ou ultérieur' : '')));
        if (cycle) warnings.append(node('li', 'Dépendances circulaires · ' + cycle.join(' → ')));
        if (ignored.length) warnings.append(node('li', ignored.length + ' fichier(s) de l’archive ignoré(s) (seuls les fichiers .mbf sont lus).'));
        if (update) {
            checks.append(node('p', 'Mise à jour du pack installé · v' + update.from + ' → v' + update.to));
            if (!update.newer) warnings.append(node('li', 'Cette version n’est pas plus récente que la version installée.'));
            if (update.added.length) checks.append(node('p', 'Nouveaux réseaux · ' + update.added.join(', ')));
            if (update.removed.length) warnings.append(node('li', 'Réseaux retirés (préférences et favoris supprimés) · ' + update.removed.join(', ')));
            checks.append(node('p', 'Vos réseaux désactivés restent désactivés et vos préférences sont conservées.', 'mbf-meta'));
        }
        if (warnings.childElementCount) checks.append(warnings);
        else if (!update) checks.append(node('p', 'Aucun conflit détecté.'));
        const state = scope.PluginAccount.state;
        const blocked = blocking.length || missingDependencies.length || cycle;
        const install = action(update ? 'Mettre à jour' : 'Installer sur mon compte', () => {
            if (state.packStatus !== 'synced') return setStatus(packSyncMessage(state) || syncMessage(state), true);
            void perform(async () => {
                await scope.PluginAccount.installPack(analysis.bundle, analysis.previous);
                if (dialog?.open) manager(update ? 'Pack mis à jour.' : 'Pack installé.');
            });
        }, true);
        install.disabled = !!blocked;
        row(body, install, action('Ouvrir dans l’éditeur', () => packEditor(draftFromBundle(analysis.bundle))),
            action('Exporter (.mbfpack)', () => exportBundle(analysis.bundle)));
        body.append(status);
        if (blocked) setStatus('Installation impossible : résolvez les conflits ou les dépendances indiqués.', true);
        else if (state.packStatus !== 'synced') setStatus(packSyncMessage(state) || syncMessage(state));
    }

    async function checkUpdate(pack) {
        setStatus('Recherche d’une mise à jour…');
        try {
            const { bytes } = await MBF.publicFetch(pack.manifest.update.url, { limit: Packs.MAX_ARCHIVE, cache: 'no-cache', timeout: 20000, redirect: 'follow' });
            const { files, ignored } = await Packs.readArchive(bytes);
            const bundle = Packs.bundleFromTexts(files);
            if (bundle.manifest.id !== pack.manifest.id) throw new Error('L’archive de mise à jour concerne un autre pack.');
            if (MBF.compareVersions(bundle.manifest.version, pack.manifest.version) <= 0) {
                setStatus('Le pack est à jour (v' + pack.manifest.version + ').');
                return;
            }
            if (dialog?.open) packPreview(bundle, ignored);
        } catch (error) { actionError(error); }
    }

    // ---------------------------------------------------------------- Pack editor

    function newPackDraft() {
        return { fields: { id: '', name: '', description: '', author: '', version: '1.0.0', license: '', icon: '', homepage: '', updateUrl: '', minimumAppVersion: '' },
            networks: [], vehicles: [] };
    }

    function draftFromBundle(bundle) {
        const manifest = bundle.manifest;
        return {
            fields: { id: manifest.id, name: manifest.name, description: manifest.description || '', author: manifest.author || '',
                version: manifest.version, license: manifest.license || '', icon: manifest.icon || '', homepage: manifest.homepage || '',
                updateUrl: manifest.update?.url || '', minimumAppVersion: manifest.compatibility?.minimumAppVersion || '' },
            dependencies: manifest.dependencies || [],
            networks: manifest.networks.map(path => ({ path, document: bundle.documents[path] })),
            vehicles: manifest.vehicleDefinitions.map(entry => ({ path: entry.path || entry, document: bundle.documents[entry.path || entry] }))
        };
    }

    // A saved draft is revalidated document by document: an invalid part is dropped, never trusted.
    function reviveDraft(saved) {
        const draft = newPackDraft();
        Object.assign(draft.fields, Object.fromEntries(Object.entries(saved.fields || {}).filter(([key, value]) =>
            Object.hasOwn(draft.fields, key) && typeof value === 'string')));
        if (Array.isArray(saved.dependencies)) draft.dependencies = saved.dependencies;
        for (const [key, type] of [['networks', 'network'], ['vehicles', 'vehicles']]) {
            for (const item of Array.isArray(saved[key]) ? saved[key] : []) {
                try { draft[key].push({ path: MBF.DOCUMENT_PATH.test(item.path) ? item.path : '', document: MBF.validateDocument(item.document, {}, type) }); }
                catch { /* Dropped. */ }
            }
        }
        assignPaths(draft);
        return draft;
    }

    function assignPaths(draft) {
        const used = new Set();
        for (const [key, folder] of [['networks', 'networks'], ['vehicles', 'vehicles']]) {
            for (const item of draft[key]) {
                let path = item.path && !used.has(item.path) ? item.path : folder + '/' + item.document.id + '.mbf';
                for (let index = 2; used.has(path); index++) path = folder + '/' + item.document.id + '-' + index + '.mbf';
                item.path = path;
                used.add(path);
            }
        }
    }

    const packFields = [
        ['name', 'Nom du pack', 'text', 100], ['id', 'Identifiant unique', 'text', 80, 'org.exemple.monpack'],
        ['description', 'Description', 'textarea', 600], ['author', 'Auteur déclaré', 'text', 100],
        ['version', 'Version du pack', 'text', 24, '1.0.0'], ['license', 'Licence', 'text', 80],
        ['icon', 'URL de l’icône (PNG)', 'url', 400], ['homepage', 'Site du pack', 'url', 400],
        ['updateUrl', 'URL de mise à jour (.mbfpack)', 'url', 400], ['minimumAppVersion', 'Version minimale de My Bus Finder', 'text', 16, scope.BUILD_VERSION || '']
    ];

    function packFieldsFrom(host) {
        for (const input of host.querySelectorAll('[data-pack-field]')) packDraft.fields[input.dataset.packField] = input.value.trim();
    }

    function bundleFromDraft(draft) {
        assignPaths(draft);
        const fields = draft.fields;
        const manifest = { formatVersion: 2, type: 'pack', id: fields.id, name: fields.name, version: fields.version,
            networks: draft.networks.map(item => item.path),
            // The association lives in the manifest: the network documents are not modified.
            vehicleDefinitions: draft.vehicles.map(item => ({ path: item.path, networks: item.document.networks })) };
        for (const key of ['description', 'author', 'license', 'icon', 'homepage']) if (fields[key]) manifest[key] = fields[key];
        if (fields.updateUrl) manifest.update = { url: fields.updateUrl };
        manifest.compatibility = { minimumPluginFormatVersion: 2 };
        if (fields.minimumAppVersion) manifest.compatibility.minimumAppVersion = fields.minimumAppVersion;
        if (draft.dependencies?.length) manifest.dependencies = draft.dependencies;
        const documents = {};
        for (const item of [...draft.networks, ...draft.vehicles]) documents[item.path] = item.document;
        return { manifest, documents };
    }

    function savePackDraft() {
        try {
            localStorage.setItem(packDraftKey(), JSON.stringify(packDraft));
            setStatus('Brouillon de pack enregistré sur cet appareil.');
        } catch { setStatus('Brouillon trop volumineux pour cet appareil : exportez le pack.', true); }
    }

    function packEditor(draft, message) {
        packDraft = draft;
        reset(PACK_TITLE);
        packContext = { draft };
        row(body, action('Retour aux packs et réseaux', () => manager()));
        const identity = panel(body, 'Informations du pack');
        const grid = node('div', null, 'mbf-fields');
        identity.append(grid);
        for (const [name, label, type, length, placeholder] of packFields) {
            const container = node('label', label);
            const input = node(type === 'textarea' ? 'textarea' : 'input');
            if (type !== 'textarea') input.type = type;
            input.dataset.packField = name;
            input.maxLength = length;
            if (placeholder) input.placeholder = placeholder;
            input.value = draft.fields[name] || '';
            if (['id', 'name', 'version'].includes(name)) input.required = true;
            input.addEventListener('input', () => { draft.fields[name] = input.value.trim(); });
            container.append(input);
            grid.append(container);
        }

        const networks = panel(body, 'Réseaux du pack (' + draft.networks.length + ')');
        if (!draft.networks.length) networks.append(node('p', 'Aucun réseau. Créez un réseau ou importez des fichiers .mbf.', 'mbf-meta'));
        draft.networks.forEach((item, index) => {
            const line = node('div', null, 'mbf-pack-item');
            const ident = node('div', null, 'mbf-identity');
            ident.append(badge(item.document), node('strong', item.document.metadata.name), node('span', item.document.id, 'mbf-meta'));
            line.append(ident);
            row(line, action('Modifier', () => studio(item.document, null, null, false, { index })),
                action('Exporter (.mbf)', () => download(item.document)),
                action('Retirer', () => {
                    if (!confirm('Retirer « ' + item.document.metadata.name + ' » du pack ?')) return;
                    draft.networks.splice(index, 1);
                    for (const vehicles of draft.vehicles) {
                        const remaining = vehicles.document.networks.filter(id => id !== item.document.id);
                        if (remaining.length) vehicles.document = { ...vehicles.document, networks: remaining };
                    }
                    packEditor(draft);
                }));
            networks.append(line);
        });
        row(networks, action('Créer un réseau', () => studio(null, null, null, false, { index: null })),
            filePicker(networks, 'Importer des réseaux (.mbf)', files => addNetworkFiles(files), { multiple: true, accept: '.mbf,' + MBF.MIME + ',application/json' }));

        const vehicles = panel(body, 'Propriétés des véhicules (' + draft.vehicles.length + ')');
        vehicles.append(node('p', 'Les fichiers de véhicules enrichissent les réseaux du pack sans modifier leur configuration.', 'mbf-meta'));
        draft.vehicles.forEach((item, index) => {
            const line = node('div', null, 'mbf-pack-item');
            line.append(node('p', (item.document.name || item.document.id) + ' · ' + Object.keys(item.document.vehicles).length +
                ' véhicule(s) · ' + item.document.networks.join(', ')));
            row(line, action('Modifier', () => vehiclesEditor(index)), action('Exporter (.mbf)', () => download(item.document)),
                action('Retirer', () => {
                    if (!confirm('Retirer ce fichier de véhicules du pack ?')) return;
                    draft.vehicles.splice(index, 1);
                    packEditor(draft);
                }));
            vehicles.append(line);
        });
        row(vehicles, action('Ajouter des propriétés de véhicules', () => vehiclesEditor(null), !!draft.networks.length),
            filePicker(vehicles, 'Importer un fichier de véhicules (.mbf)', files => addVehicleFiles(files), { multiple: true, accept: '.mbf,' + MBF.MIME + ',application/json' }));

        const review = panel(body, 'Validation et publication');
        const result = node('div');
        review.append(result);
        const validate = () => {
            packFieldsFrom(body);
            result.replaceChildren();
            try {
                const analysis = Packs.analyze(bundleFromDraft(draft), context());
                result.append(node('p', 'Pack valide · ' + analysis.networks.length + ' réseau(x) · ' + draft.vehicles.length + ' fichier(s) de véhicules.'));
                const issues = node('ul', null, 'mbf-warnings');
                for (const conflict of analysis.conflicts) issues.append(node('li', conflict.id + ' · ' + conflict.with + (conflict.harmless ? ' (sans incidence)' : ' : conflit')));
                for (const dependency of analysis.missingDependencies) issues.append(node('li', 'Dépendance manquante · ' + dependency.id));
                if (analysis.update) result.append(node('p', 'Mettra à jour le pack installé (v' + analysis.update.from + ' → v' + analysis.update.to + ').'));
                if (issues.childElementCount) result.append(issues);
                return analysis;
            } catch (error) {
                result.append(node('p', error.message, 'mbf-invalid'));
                return null;
            }
        };
        row(review, action('Vérifier le pack', () => { if (validate()) setStatus('Vérification terminée.'); }, true),
            action('Exporter le pack (.mbfpack)', () => {
                packFieldsFrom(body);
                if (validate()) exportBundle(bundleFromDraft(draft));
            }),
            action('Enregistrer le brouillon', () => { packFieldsFrom(body); savePackDraft(); }),
            action('Installer sur mon compte', () => {
                packFieldsFrom(body);
                const analysis = validate();
                if (analysis) packPreview(analysis.bundle, [], draft);
            }));
        body.append(status);
        if (message) setStatus(message);
    }

    async function addNetworkFiles(files) {
        try {
            for (const file of files) {
                const document = MBF.validateDocument(JSON.parse((await readFile(file, MBF.MAX_FILE)).replace(/^﻿/, '')), {}, 'network');
                if (packDraft.networks.some(item => item.document.id === document.id)) throw new Error(file.name + ' - réseau « ' + document.id + ' » déjà présent dans le pack');
                packDraft.networks.push({ path: '', document });
            }
            packEditor(packDraft, files.length + ' réseau(x) ajouté(s).');
        } catch (error) { actionError(error instanceof SyntaxError ? new Error('JSON illisible') : error); }
    }

    async function addVehicleFiles(files) {
        try {
            for (const file of files) {
                const document = MBF.validateDocument(JSON.parse((await readFile(file, MBF.MAX_VEHICLES_FILE)).replace(/^﻿/, '')), {}, 'vehicles');
                packDraft.vehicles.push({ path: '', document });
            }
            packEditor(packDraft, files.length + ' fichier(s) de véhicules ajouté(s).');
        } catch (error) { actionError(error instanceof SyntaxError ? new Error('JSON illisible') : error); }
    }

    // ---------------------------------------------------------------- Vehicles editor

    function vehiclesEditor(index) {
        const draft = packDraft;
        const existing = index == null ? null : draft.vehicles[index].document;
        reset(VEHICLES_TITLE);
        row(body, action('Retour au pack', () => packEditor(draft)));
        const values = {
            id: existing?.id || (draft.fields.id ? draft.fields.id + '.vehicles' + (draft.vehicles.length ? '-' + (draft.vehicles.length + 1) : '') : ''),
            name: existing?.name || '', version: existing?.version || '1.0.0'
        };
        const identity = panel(body, 'Fichier');
        const grid = node('div', null, 'mbf-fields');
        identity.append(grid);
        const inputs = {};
        for (const [name, label] of [['name', 'Nom'], ['id', 'Identifiant unique'], ['version', 'Version']]) {
            const container = node('label', label);
            const input = node('input');
            input.type = 'text';
            input.value = values[name];
            inputs[name] = input;
            container.append(input);
            grid.append(container);
        }
        const association = panel(body, 'Réseaux concernés');
        const networkBoxes = draft.networks.map(item => {
            const container = node('label', item.document.metadata.name + ' (' + item.document.id + ')');
            const input = node('input');
            input.type = 'checkbox';
            input.value = item.document.id;
            input.checked = existing ? existing.networks.includes(item.document.id) : draft.networks.length === 1;
            container.prepend(input);
            association.append(container);
            return input;
        });

        // Profiles: properties shared by a series of vehicles, with the list of their numbers.
        const profiles = panel(body, 'Modèles de véhicules');
        profiles.append(node('p', 'Laissez vide une information inconnue : elle ne sera jamais devinée. Les numéros (numéro de parc ou identifiant temps réel) sont séparés par des espaces, virgules ou retours à la ligne.', 'mbf-meta'));
        const list = node('div');
        profiles.append(list);
        const editors = [];
        const fleetOf = key => Object.entries(existing?.vehicles || {}).filter(([, vehicle]) => vehicle.profile === key).map(([id]) => id);
        function addProfile(key, profile = {}) {
            const card = node('fieldset', null, 'mbf-fields');
            card.append(node('legend', profile.name || 'Nouveau modèle'));
            const field = (label, value, type = 'text') => {
                const container = node('label', label);
                const input = node(type === 'select' ? 'select' : type === 'textarea' ? 'textarea' : 'input');
                if (type !== 'select' && type !== 'textarea') input.type = type;
                container.append(input);
                card.append(container);
                if (type !== 'select') input.value = value ?? '';
                return input;
            };
            const select = (label, options, value) => {
                const input = field(label, null, 'select');
                for (const [optionValue, text] of Object.entries(options)) input.append(new Option(text, optionValue, false, optionValue === (value || '')));
                return input;
            };
            const editor = {
                key, original: profile,
                name: field('Nom affiché', profile.name), manufacturer: field('Constructeur', profile.manufacturer), model: field('Modèle', profile.model),
                propulsion: select('Motorisation', PROPULSION_LABELS, profile.propulsion), vehicleType: select('Type de véhicule', TYPE_LABELS, profile.vehicleType),
                commissioningYear: field('Année de mise en service', profile.commissioningYear, 'number'), length: field('Longueur (m)', profile.length, 'number'),
                operator: field('Exploitant', profile.operator), depot: field('Dépôt', profile.depot), thumbnail: field('Image (URL HTTPS)', profile.thumbnail, 'url'),
                features: {}, fleet: field('Numéros des véhicules', fleetOf(key).join(' '), 'textarea'), card
            };
            for (const [feature, label] of Object.entries(FEATURE_LABELS)) {
                const container = node('label', label);
                const input = node('input');
                input.type = 'checkbox';
                input.checked = profile.features?.[feature] === true;
                // Unknown and "no" differ: an untouched box of a feature never declared stays unknown.
                input.dataset.known = String(profile.features?.[feature] !== undefined);
                input.addEventListener('change', () => { input.dataset.known = 'true'; });
                container.prepend(input);
                card.append(container);
                editor.features[feature] = input;
            }
            row(card, action('Retirer ce modèle', () => {
                editors.splice(editors.indexOf(editor), 1);
                card.remove();
            }));
            list.append(card);
            editors.push(editor);
        }
        for (const [key, profile] of Object.entries(existing?.profiles || {})) addProfile(key, profile);
        if (!editors.length) addProfile(null);
        row(profiles, action('Ajouter un modèle', () => addProfile(null)));
        const individual = Object.values(existing?.vehicles || {}).filter(vehicle => !vehicle.profile).length;
        if (individual) profiles.append(node('p', individual + ' véhicule(s) décrit(s) individuellement sont conservés (modifiables en JSON).', 'mbf-meta'));

        const advanced = panel(body, 'Modifier le JSON (utilisateurs avancés)', true);
        const textarea = node('textarea');
        textarea.rows = 8;
        textarea.setAttribute('aria-label', 'Fichier de véhicules au format MBF');
        if (existing) textarea.value = Packs.serialize(existing);
        advanced.append(textarea);
        row(advanced, action('Utiliser ce JSON', () => {
            try {
                const document = MBF.validateVehicles(JSON.parse(textarea.value));
                commit(document);
            } catch (error) { actionError(error instanceof SyntaxError ? new Error('JSON illisible') : error); }
        }));

        function commit(document) {
            if (index == null) draft.vehicles.push({ path: '', document });
            else draft.vehicles[index] = { path: draft.vehicles[index].path, document };
            packEditor(draft, 'Propriétés des véhicules enregistrées dans le pack.');
        }

        function build() {
            const document = { formatVersion: 2, type: 'vehicles', id: inputs.id.value.trim(), version: inputs.version.value.trim(),
                networks: networkBoxes.filter(box => box.checked).map(box => box.value), profiles: {}, vehicles: {} };
            if (inputs.name.value.trim()) document.name = inputs.name.value.trim();
            // Vehicles described individually and the properties edited elsewhere are carried over untouched.
            for (const [id, vehicle] of Object.entries(existing?.vehicles || {})) if (!vehicle.profile) document.vehicles[id] = vehicle;
            const used = new Set();
            editors.forEach((editor, position) => {
                let key = editor.key || (editor.name.value || editor.model.value || 'modele').normalize('NFD').replace(/[̀-ͯ]/g, '')
                    .replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 48) || 'modele';
                for (let suffix = 2; used.has(key); suffix++) key = key.replace(/-\d+$/, '') + '-' + suffix;
                used.add(key);
                const profile = { ...editor.original };
                for (const name of ['name', 'manufacturer', 'model', 'operator', 'depot', 'thumbnail', 'propulsion', 'vehicleType']) {
                    const value = editor[name].value.trim();
                    if (value) profile[name] = value; else delete profile[name];
                }
                for (const name of ['commissioningYear', 'length']) {
                    const value = editor[name].value.trim();
                    if (value) profile[name] = Number(value); else delete profile[name];
                }
                const features = { ...(editor.original.features || {}) };
                for (const [feature, input] of Object.entries(editor.features)) {
                    if (input.dataset.known === 'true') features[feature] = input.checked;
                }
                if (Object.keys(features).length) profile.features = features; else delete profile.features;
                if (!Object.keys(profile).length) throw new Error('Modèle ' + (position + 1) + ' - renseignez au moins le nom.');
                document.profiles[key] = profile;
                for (const id of editor.fleet.value.split(/[\s,;]+/).map(value => value.trim()).filter(Boolean)) {
                    if (document.vehicles[id] && document.vehicles[id].profile !== key) throw new Error('Le véhicule ' + id + ' figure dans deux modèles.');
                    // A vehicle keeps its own properties (aliases, registration…) when it stays listed.
                    const previous = existing?.vehicles[id];
                    document.vehicles[id] = { ...(previous || {}), profile: key };
                }
            });
            return MBF.validateVehicles(document);
        }

        row(body, action('Enregistrer dans le pack', () => {
            try { commit(build()); } catch (error) { actionError(error); }
        }, true), action('Annuler', () => packEditor(draft)));
        body.append(status);
    }

    // ---------------------------------------------------------------- Network studio

    function panel(host, label, collapsible = false) {
        const section = node(collapsible ? 'details' : 'section', null, 'mbf-panel');
        section.append(node(collapsible ? 'summary' : 'h3', label));
        host.append(section);
        return section;
    }

    const inputDefinitions = [
        ['Identité', [
            ['metadata.name', 'Nom du réseau', 'text', 100], ['id', 'Identifiant unique', 'text', 80, 'org.exemple.citybus'],
            ['network.shortName', 'Nom court', 'text', 20], ['metadata.description', 'Description', 'textarea', 600],
            ['network.city', 'Ville', 'text', 100], ['network.region', 'Région', 'text', 100],
            ['network.country', 'Code pays (ISO)', 'text', 2, 'FR'], ['network.timezone', 'Fuseau horaire IANA', 'text', 64, 'Europe/Paris'],
            ['network.language', 'Langue principale', 'text', 20, 'fr'], ['metadata.website', 'Site officiel', 'url', 400],
            ['metadata.author', 'Auteur déclaré', 'text', 100], ['version', 'Version du réseau', 'text', 24],
            ['metadata.license', 'Licence du plugin', 'text', 80], ['metadata.attribution', 'Attribution des données', 'text', 300],
            ['metadata.dataLicense', 'Lien de la licence des données', 'url', 400]
        ]],
        ['Apparence', [
            ['network.defaultColor', 'Couleur principale', 'color'], ['network.defaultTextColor', 'Couleur du texte', 'color'],
            ['network.routeColor', 'Couleur de secours des lignes', 'text', 7, '#2563EB'], ['network.logo', 'URL du logo PNG', 'url', 400]
        ]]
    ];

    function field(host, [name, label, type, length, placeholder], initial) {
        const container = node('label', label);
        const input = node(type === 'textarea' ? type : 'input');
        if (type !== 'textarea') input.type = type;
        input.name = name;
        if (length) input.maxLength = length;
        if (placeholder) input.placeholder = placeholder;
        if (type === 'checkbox') input.checked = initial === true;
        // A colour input only accepts #RRGGBB.
        else input.value = type === 'color' && typeof initial === 'string' ? initial.slice(0, 7) : initial ?? '';
        if (type === 'number') input.step = 'any';
        if (['id', 'metadata.name', 'version', 'feeds.gtfs.url'].includes(name)) input.required = true;
        container.append(input);
        host.append(container);
        return input;
    }

    function mapPicker(container) {
        if (map) {
            map.remove();
            map = mapPin = null;
            container.hidden = true;
            return;
        }
        const fields = form.elements;
        const lat = fields['network.map.latitude'].value;
        const lon = fields['network.map.longitude'].value;
        const zoom = Number(fields['network.map.zoom'].value) || 12;
        const center = lat && lon && Math.abs(+lat) <= 85 && Math.abs(+lon) <= 180 ? [+lat, +lon] : [46.6, 2.5];
        container.hidden = false;
        map = L.map(container, { minZoom: 3, maxZoom: 19 }).setView(center, lat && lon ? zoom : 5);
        L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
            attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
            referrerPolicy: 'strict-origin-when-cross-origin'
        }).addTo(map);
        if (lat && lon && Math.abs(+lat) <= 85 && Math.abs(+lon) <= 180) mapPin = L.circleMarker(center).addTo(map);
        map.on('click', ({ latlng }) => {
            const point = latlng.wrap();
            if (Math.abs(point.lat) > 85) return;
            const coordinates = [point.lat, point.lng];
            fields['network.map.latitude'].value = point.lat.toFixed(5);
            fields['network.map.longitude'].value = point.lng.toFixed(5);
            fields['network.map.zoom'].value = Math.max(6, map.getZoom());
            if (mapPin) mapPin.setLatLng(coordinates);
            else mapPin = L.circleMarker(coordinates).addTo(map);
            refreshSummary();
        });
        map.on('zoomend', () => {
            if (!mapPin) return;
            fields['network.map.zoom'].value = Math.max(6, map.getZoom());
            refreshSummary();
        });
        map.invalidateSize();
    }

    // `inPack` edits a network of the pack draft instead of an account installation.
    function studio(plugin, current, draft, imported = false, inPack = null) {
        const pack = inPack ? packDraft : null;
        reset(STUDIO_TITLE);
        edit = current || null;
        packContext = pack ? { draft: pack, index: inPack.index, original: plugin } : null;
        form = node('form', null, 'mbf-form');
        form.noValidate = true;
        form.addEventListener('submit', event => event.preventDefault());
        row(body, pack ? action('Retour au pack', () => packEditor(pack)) : action('Retour aux réseaux', () => manager()));
        if (imported) body.append(node('p', 'Fichier importé. Vérifiez le réseau et ses sources avant de confirmer son installation.'));
        body.append(form);
        const defaults = {
            version: '1.0.0', 'network.defaultColor': '#2563EB', 'network.defaultTextColor': '#FFFFFF',
            'options.positionPrediction': true, 'options.routeShapes': true, 'options.preferGtfsColors': true
        };
        const add = (host, definition) => {
            const [name] = definition;
            const current = plugin && name.split('.').reduce((parent, key) => parent?.[key], plugin);
            // Drafts written by the previous version named the version field "pluginVersion".
            const saved = draft?.fields?.[name] ?? (name === 'version' ? draft?.fields?.pluginVersion : undefined);
            return field(host, definition, saved ?? current ?? defaults[name]);
        };
        for (const [label, definitions] of inputDefinitions) {
            const section = panel(form, label);
            const grid = node('div', null, 'mbf-fields');
            section.append(grid);
            for (const definition of definitions) add(grid, definition);
            if (label === 'Identité' && (edit || (pack && plugin))) form.elements.id.readOnly = true;
            if (label === 'Apparence') {
                preview = node('div', null, 'mbf-identity mbf-preview');
                section.append(preview);
            }
        }
        const sources = panel(form, 'Sources de données');
        sources.append(node('p', 'Source HTTPS publique avec CORS. Le chemin n’a pas besoin de finir par .zip : la réponse, redirections HTTPS publiques comprises, doit être une archive ZIP GTFS. Les flux Protocol Buffers sont facultatifs.'));
        add(sources, ['feeds.gtfs.url', 'URL du ZIP GTFS', 'url', 400]);
        for (const [key, label] of Object.entries(SOURCES)) {
            const prefix = 'feeds.gtfsRealtime.' + key;
            const group = node('fieldset', null, 'mbf-fields');
            group.append(node('legend', label));
            add(group, [prefix + '.enabled', 'Activer', 'checkbox']);
            add(group, [prefix + '.url', 'URL du flux GTFS-RT', 'url', 400]);
            add(group, [prefix + '.refreshInterval', 'Actualisation (secondes)', 'number', null, key === 'serviceAlerts' ? '60' : '30']);
            if (key === 'combined') {
                for (const [kind, name] of Object.entries(SOURCES).filter(([kind]) => kind !== 'combined')) {
                    field(group, [prefix + '.entity.' + kind, name, 'checkbox'],
                        draft?.fields?.[prefix + '.entity.' + kind] ?? plugin?.feeds.gtfsRealtime.combined?.entities.includes(kind));
                }
            }
            sources.append(group);
        }
        const position = panel(form, 'Carte');
        position.append(node('p', 'Laissez le centre vide pour cadrer la carte à partir des arrêts GTFS.'));
        const coords = node('div', null, 'mbf-fields');
        position.append(coords);
        add(coords, ['network.map.latitude', 'Latitude', 'number']);
        add(coords, ['network.map.longitude', 'Longitude', 'number']);
        add(coords, ['network.map.zoom', 'Zoom (6 à 19)', 'number', null, '12']);
        const picker = node('div', null, 'mbf-map-picker');
        picker.hidden = true;
        row(position, action('Choisir sur la carte', () => mapPicker(picker)));
        position.append(picker);

        const advanced = panel(form, 'Fonctionnalités et options avancées', true);
        const advancedGrid = node('div', null, 'mbf-fields');
        advanced.append(advancedGrid);
        for (const definition of [
            ['options.positionPrediction', 'Prédiction des positions', 'checkbox'],
            ['options.routeShapes', 'Afficher les tracés sur la carte', 'checkbox'],
            ['options.preferGtfsColors', 'Privilégier les couleurs GTFS', 'checkbox'],
            ['feeds.gtfs.refreshInterval', 'Vérification du ZIP (secondes)', 'number', null, '3600'],
            ['feeds.gtfs.encoding', 'Encodage GTFS', 'text', 12, 'utf-8'],
            ['options.tripIdPrefix', 'Préfixe à retirer des identifiants de course temps réel', 'text', 32],
            ['options.routeIdPrefix', 'Préfixe à retirer des identifiants de ligne temps réel', 'text', 32],
            ['options.stopIdPrefix', 'Préfixe à retirer des identifiants d’arrêt temps réel', 'text', 32],
            ['options.vehicleIdPrefix', 'Préfixe à retirer des identifiants de véhicule temps réel', 'text', 32]
        ]) add(advancedGrid, definition);

        const review = panel(body, 'Aperçu et validation');
        summary = node('div');
        review.append(summary);
        const buttons = row(review, action('Vérifier les sources', verify, true), action('Télécharger le fichier .mbf', () => {
            try { download(manifest()); setStatus('Le fichier .mbf a été généré.'); } catch (error) { actionError(error); }
        }));
        if (pack) {
            buttons.append(action('Enregistrer dans le pack', saveInPack));
        } else {
            buttons.append(action('Enregistrer un brouillon', () => {
                try {
                    localStorage.setItem(draftKey(), JSON.stringify({ fields: values() }));
                    setStatus('Brouillon enregistré sur cet appareil.');
                } catch (error) { actionError(error); }
            }), action(edit ? 'Installer la modification' : 'Installer sur mon compte', confirmInstall));
        }
        body.append(status);
        form.addEventListener('input', refreshSummary);
        refreshSummary();
    }

    function saveInPack() {
        let network;
        try { network = manifest(); } catch (error) { actionError(error); return; }
        const { draft, index } = packContext;
        // Fields the Studio does not edit (format 2 additions of an imported file) are kept.
        const original = index != null ? draft.networks[index].document : null;
        if (original) {
            for (const key of ['area', 'coverage', 'nightly']) if (original.network[key] !== undefined) network.network[key] = original.network[key];
            for (const key of ['links', 'vehicleDefinitions']) if (original[key]) network[key] = original[key];
            try { network = MBF.validate(network); } catch (error) { actionError(error); return; }
        }
        if (draft.networks.some((item, position) => position !== index && item.document.id === network.id)) {
            setStatus('Un réseau du pack utilise déjà l’identifiant « ' + network.id + ' ».', true);
            return;
        }
        if (index == null) draft.networks.push({ path: '', document: network });
        else draft.networks[index] = { path: draft.networks[index].path, document: network };
        packEditor(draft, 'Réseau enregistré dans le pack.');
    }

    function values() {
        return Object.fromEntries([...form.elements].filter(input => input.name).map(input =>
            [input.name, input.type === 'checkbox' ? input.checked : input.value.trim()]));
    }

    function manifest(overrides = {}) {
        const fields = { ...values(), ...overrides };
        const config = { formatVersion: 2, type: 'network', metadata: {}, network: {},
            feeds: { gtfs: {}, gtfsRealtime: {} }, options: {} };
        for (const [name, value] of Object.entries(fields)) {
            if (value === '' || name.startsWith('feeds.gtfsRealtime.')) continue;
            const path = name.split('.');
            const field = path.pop();
            let target = config;
            for (const parent of path) target = target[parent] ??= {};
            target[field] = form.elements[name].type === 'number' ? Number(value) : value;
        }
        for (const type of Object.keys(SOURCES)) {
            const prefix = 'feeds.gtfsRealtime.' + type;
            const enabled = fields[prefix + '.enabled'];
            const url = fields[prefix + '.url'];
            const interval = fields[prefix + '.refreshInterval'];
            if (!enabled && !url) continue;
            const feed = { enabled };
            if (url) feed.url = url;
            if (interval) feed.refreshInterval = Number(interval);
            if (type === 'combined') feed.entities = Object.keys(SOURCES).filter(key => fields[prefix + '.entity.' + key]);
            config.feeds.gtfsRealtime[type] = feed;
        }
        return MBF.validate(config);
    }

    function health(result) {
        if (result.error) return result.error;
        const { lines, stops, trips } = result.staticFeed;
        const count = (value, label) => value + ' ' + label + (value === 1 ? '' : 's');
        return [count(lines, 'ligne'), count(stops, 'arrêt'), count(trips, 'course'),
            result.warnings.length ? count(result.warnings.length, 'avertissement') : 'Sources vérifiées'].join(' · ');
    }

    function updateAvailability(plugin, result) {
        const checkbox = form.elements['options.positionPrediction'];
        checkbox.disabled = !MBF.feedFor(plugin, 'vehpos');
        form.elements['options.routeShapes'].disabled = result?.staticFeed?.shapes === 0;
    }

    function refreshSummary() {
        if (!form || !summary) return;
        const input = values();
        const draft = { metadata: { name: input['metadata.name'] || 'Nom du réseau' }, network: {
            shortName: input['network.shortName'], defaultColor: input['network.defaultColor'], defaultTextColor: input['network.defaultTextColor']
        } };
        const sample = badge(draft);
        preview.replaceChildren(sample, node('strong', draft.metadata.name), node('span', input['network.city']));
        summary.replaceChildren();
        let plugin;
        try { plugin = manifest(); }
        catch (error) {
            summary.append(node('p', error.message, 'mbf-invalid'));
            form.elements['options.positionPrediction'].disabled = !Object.keys(SOURCES).some(key =>
                (key === 'vehiclePositions' || (key === 'combined' && input['feeds.gtfsRealtime.combined.entity.vehiclePositions'])) &&
                input['feeds.gtfsRealtime.' + key + '.enabled'] && input['feeds.gtfsRealtime.' + key + '.url']);
            form.elements['options.routeShapes'].disabled = false;
            if (preliminary?.staticFeed && preliminary.url === input['feeds.gtfs.url']) {
                summary.append(node('p', health(preliminary)));
                row(summary, action('Reprendre les informations du GTFS', () => applySuggestions(preliminary.staticFeed)));
            }
            return;
        }
        let result = diagnostics.get(plugin.id);
        if (result?.key !== JSON.stringify(plugin)) result = null;
        if (result?.logo) preview.replaceChild(badge(plugin), sample);
        updateAvailability(plugin, result);
        summary.append(node('p', [
            plugin.metadata.name, 'v' + plugin.version, plugin.metadata.author, plugin.network.timezone, 'Format MBF v2 compatible'
        ].filter(Boolean).join(' · ')));
        if (plugin.metadata.description) summary.append(node('p', plugin.metadata.description));
        const feeds = [['GTFS statique', plugin.feeds.gtfs.url]];
        for (const [name, feed] of Object.entries(plugin.feeds.gtfsRealtime)) {
            feeds.push([SOURCES[name] + (feed.enabled ? '' : ' (désactivé)'), feed.url]);
        }
        const hosts = new Set();
        const endpoints = node('ul');
        for (const [name, url] of feeds) {
            if (url && !name.endsWith('(désactivé)')) hosts.add(new URL(url).hostname);
            endpoints.append(node('li', name + (url ? ' · ' + url : '')));
        }
        if (plugin.network.logo) hosts.add(new URL(plugin.network.logo).hostname);
        summary.append(endpoints, node('p', 'Domaines des sources et du logo · ' + [...hosts].join(', ')));
        summary.append(node('p', 'Les domaines ci-dessus reçoivent les requêtes du navigateur. Le nom de l’auteur est déclaratif.'));
        const capabilities = ['Horaires', 'Arrêts', 'Lignes', 'Favoris'];
        for (const [key, name] of Object.entries(MBF.FEEDS)) if (MBF.feedFor(plugin, key)) capabilities.push(SOURCES[name]);
        if (plugin.options.positionPrediction !== false && MBF.feedFor(plugin, 'vehpos')) capabilities.push('Prédiction de position');
        if (plugin.options.routeShapes !== false && result?.staticFeed?.shapes) capabilities.push('Tracés');
        summary.append(node('p', 'Fonctions configurées · ' + capabilities.join(', ')));
        if (!result) {
            summary.append(node('p', packContext ? 'Sources à vérifier (recommandé).' : 'Sources à vérifier avant l’installation.'));
            return;
        }
        summary.append(node('p', health(result), result.error ? 'mbf-invalid' : ''));
        if (result.staticFeed) {
            const feed = result.staticFeed;
            summary.append(node('p', 'GTFS HTTP ' + feed.httpStatus + ' · ' + feed.shapes + ' tracé(s) · ' + feed.firstDate + ' – ' + feed.lastDate),
                node('p', 'Agences · ' + feed.agencies.map(agency => agency.name).join(', ') + ' · ' + feed.timezones.join(', ')));
            if (feed.bounds) summary.append(node('p', 'Coordonnées (S, O, N, E) · ' + feed.bounds.map(value => value.toFixed(4)).join(', ')));
            if (feed.routeTypes.length) summary.append(node('p', 'Types GTFS · ' + feed.routeTypes.join(', ')));
            if (feed.colors.length) summary.append(node('p', 'Couleurs GTFS · ' + feed.colors.join(', ')));
            row(summary, action('Reprendre les informations du GTFS', () => applySuggestions(feed)));
        }
        for (const feed of result.realtime) {
            const line = feed.error ? feed.error : [
                'HTTP ' + feed.status, Object.values(feed.counts).join(' / ') + ' (véhicules / courses / alertes)',
                feed.timestamp ? new Date(feed.timestamp * 1000).toLocaleString('fr-FR') : 'sans horodatage',
                feed.fresh && !feed.unexpected ? 'opérationnel' : 'à vérifier',
                feed.matches ? Object.keys(feed.matches).map(key => feed.matches[key] + '/' + feed.sizes[key]).join(' · ') +
                    ' (courses / lignes / arrêts appariés)' : 'appariement statique indisponible'
            ].join(' · ');
            summary.append(node('p', SOURCES[feed.name] + ' · ' + line));
        }
        if (result.warnings.length) {
            const list = node('ul', null, 'mbf-warnings');
            result.warnings.forEach(warning => list.append(node('li', warning)));
            summary.append(list);
        }
    }

    function applySuggestions(feed) {
        const fields = form.elements;
        if (!fields['metadata.name'].value && feed.agencies[0]?.name) fields['metadata.name'].value = feed.agencies[0].name;
        if (!fields['network.timezone'].value && feed.timezones.length === 1) fields['network.timezone'].value = feed.timezones[0];
        if (!fields['network.routeColor'].value && feed.colors.length === 1) fields['network.routeColor'].value = feed.colors[0];
        if (!fields['metadata.website'].value && feed.agencies[0]?.url) {
            try { fields['metadata.website'].value = MBF.publicURL(feed.agencies[0].url, 'metadata.website'); } catch { /* Optional suggestion. */ }
        }
        if (feed.center) {
            fields['network.map.latitude'].value = Math.max(-85, Math.min(85, feed.center[0])).toFixed(5);
            fields['network.map.longitude'].value = feed.center[1].toFixed(5);
            fields['network.map.zoom'].value = 12;
            if (map) map.setView(feed.center, 12);
        }
        refreshSummary();
    }

    async function verify() {
        let plugin;
        let incomplete = false;
        try {
            const fields = values();
            incomplete = !fields.id || !fields['metadata.name'];
            plugin = manifest({
                id: fields.id || 'org.studio.diagnostic',
                'metadata.name': fields['metadata.name'] || 'Réseau à nommer'
            });
        } catch (error) { actionError(error); return; }
        job?.abort();
        const check = new AbortController();
        job = check;
        setStatus('Vérification des sources…');
        const source = PluginTransit.create(plugin, check.signal);
        const logo = plugin.network.logo ? PluginTransit.logo(plugin.network.logo, check.signal).then(data => ({ data }), error => ({ error })) : null;
        try {
            const result = await source.diagnose();
            const image = await logo;
            if (check.signal.aborted) return;
            result.key = JSON.stringify(plugin);
            result.logo = image?.data;
            if (image?.error) result.warnings.push(image.error.message);
            if (incomplete) {
                preliminary = { ...result, url: plugin.feeds.gtfs.url };
            } else {
                diagnostics.set(plugin.id, result);
                if (diagnostics.size > 24) diagnostics.delete(diagnostics.keys().next().value);
            }
            refreshSummary();
            setStatus(result.error ? result.error : 'Vérification terminée.', !!result.error);
        } catch (error) { if (!check.signal.aborted) actionError(error); }
        finally { if (job === check) job = null; check.abort(); }
    }

    function differences(previous, next, path = '') {
        const changes = [];
        for (const key of new Set([...Object.keys(previous || {}), ...Object.keys(next || {})])) {
            const before = previous?.[key], after = next?.[key];
            const label = path + key;
            if (JSON.stringify(before) === JSON.stringify(after)) continue;
            if ([before, after].some(value => value && typeof value === 'object' && !Array.isArray(value))) {
                changes.push(...differences(before, after, label + '.'));
            } else {
                changes.push(label + ' · ' + (before ?? '-') + ' → ' + (after ?? '-'));
            }
        }
        return changes;
    }

    function confirmInstall() {
        let plugin;
        try { plugin = manifest(); MBF.toV1(plugin); } catch (error) { actionError(error); return; }
        const account = scope.PluginAccount;
        if (account.state.status !== 'synced') return setStatus(syncMessage(account.state), true);
        const base = edit || account.state.entries.find(record => record.plugin.id === plugin.id) || null;
        const changes = base ? differences(base.plugin, plugin) : [];
        if (base && !changes.length) return setStatus('Ce fichier correspond au réseau installé.');
        const diagnosis = diagnostics.get(plugin.id);
        if (!diagnosis?.staticFeed || diagnosis.key !== JSON.stringify(plugin)) {
            return setStatus('Vérifiez le GTFS statique de cette configuration avant l’installation.', true);
        }
        const confirmation = node('section', null, 'mbf-panel mbf-confirm');
        confirmation.append(node('h3', (base ? 'Remplacer ' : 'Installer ') + plugin.metadata.name + ' ?'));
        if (base) {
            if (base.plugin.metadata.author !== plugin.metadata.author) confirmation.append(node('p', 'L’auteur déclaré change.'));
            const list = node('ul');
            changes.forEach(change => list.append(node('li', change)));
            confirmation.append(list);
        } else {
            confirmation.append(node('p', 'Ce réseau sera privé et synchronisé sur votre compte BecabConnect.'));
        }
        body.querySelector('.mbf-confirm')?.remove();
        const key = JSON.stringify(plugin);
        row(confirmation, action('Confirmer', () => perform(async () => {
            if (JSON.stringify(manifest()) !== key) throw new Error('Le formulaire a changé. Vérifiez la configuration avant de continuer.');
            await account.install(plugin, base);
            if (dialog?.open) manager(base ? 'Réseau mis à jour.' : 'Réseau installé.');
        }), true), action('Annuler', () => confirmation.remove()));
        body.insertBefore(confirmation, status);
        confirmation.scrollIntoView({ block: 'nearest' });
        confirmation.querySelector('button').focus();
    }

    scope.addEventListener('mbf-auth-state-changed', () => {
        diagnostics.clear();
        if (dialog?.open) manager();
    });
    scope.addEventListener('mbf-plugins-changed', () => {
        if (dialog?.open && !form && !packContext && title.textContent === MANAGER_TITLE) manager();
    });
    scope.NetworkStudio = { open, badge };
})(globalThis);
