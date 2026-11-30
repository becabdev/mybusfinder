(function (scope) {
    'use strict';

    const MBF = scope.NetworkPlugins;
    const STUDIO_TITLE = 'My Bus Finder Network Studio';
    const MANAGER_TITLE = 'Mes réseaux personnalisés';
    const SOURCES = {
        vehiclePositions: 'Positions des véhicules', tripUpdates: 'Mises à jour des courses',
        serviceAlerts: 'Alertes de perturbation', combined: 'Flux combiné'
    };
    const diagnostics = new Map();
    let dialog, body, title, form, summary, status, map, edit, job, preview, mapPin, preliminary;
    let storeView, storeCleanup;
    let busy = false;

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
        storeCleanup?.();
        storeCleanup = storeView = null;
        dialog.classList.remove('mbf-store');
        job?.abort();
        job = null;
        map?.remove();
        map = mapPin = null;
        form = summary = preview = preliminary = null;
        body.replaceChildren();
        if (title.textContent !== view) body.scrollTop = 0;
        dialog.classList.toggle('mbf-studio-editor', view === STUDIO_TITLE);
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

    function draftKey() {
        return 'mbfNetworkDraft:' + (scope.PluginAccount.uid || 'guest');
    }

    function getDraft() {
        try { return JSON.parse(localStorage.getItem(draftKey()) || 'null'); }
        catch { return null; }
    }

    function actionError(error) { setStatus(error.message, true); }

    async function perform(operation) {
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
            if (dialog?.open && !form && current !== status) manager(status.textContent || undefined);
        }
    }

    function syncMessage(state) {
        if (state.status === 'error') return state.error;
        if (state.status === 'synced') return 'Synchronisé avec votre compte BecabConnect.';
        if (state.status === 'loading') return 'Connexion à BecabConnect…';
        if (state.status === 'offline') return 'Hors ligne. Les modifications du compte reprendront après reconnexion.';
        return 'Connectez-vous à BecabConnect pour installer un réseau. Vos brouillons peuvent rester sur cet appareil.';
    }

    function filePicker(host) {
        const input = node('input');
        input.type = 'file';
        input.accept = '.mbf,' + MBF.MIME + ',application/json';
        input.hidden = true;
        input.onchange = () => {
            const file = input.files[0];
            input.value = '';
            if (file) void importFile(file);
        };
        host.append(input);
        return action('Importer un fichier .mbf', () => input.click());
    }

    function manager(message) {
        reset(MANAGER_TITLE);
        edit = null;
        const account = scope.PluginAccount;
        const state = account.state;
        body.append(node('p', syncMessage(state), 'mbf-meta'));
        const primary = row(body, action('Créer un réseau', () => studio(), true), filePicker(body),
            action('Ouvrir le Store', () => showStore()));
        if (state.status === 'guest') primary.append(action('Se connecter', async () => {
            await close();
            scope.MyBusFinderWelcome?.open();
        }));
        const draft = getDraft();
        if (draft) {
            const card = node('article', null, 'mbf-panel');
            card.append(node('h3', 'Brouillon sur cet appareil'), node('p', draft.fields?.['metadata.name'] || 'Réseau sans nom'));
            row(card, action('Reprendre', () => studio(null, null, draft)), action('Supprimer le brouillon', () => {
                if (!confirm('Supprimer le brouillon de cet appareil ?')) return;
                localStorage.removeItem(draftKey());
                manager();
            }));
            body.append(card);
        }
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
                'v' + plugin.pluginVersion, plugin.metadata.author ? 'Auteur déclaré ' + plugin.metadata.author : 'Auteur inconnu',
                record.store ? 'Store communautaire' : null,
                record.storeStatus === 'blocked' ? 'Suspendu pour des raisons de sécurité' :
                    record.store && record.storeStatus !== 'available' ? 'Vérification de sécurité indisponible' :
                        record.enabled ? 'Activé' : 'Désactivé',
                state.status === 'synced' ? 'Synchronisé' : 'Compte BecabConnect',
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
            if (record.store && record.storeStatus !== 'available' && !record.enabled) toggle.disabled = true;
            const buttons = row(card, record.store
                ? action('Fiche Store', () => showStore({ id: record.store.id }))
                : action('Ouvrir dans le Studio', () => studio(plugin, record)), toggle,
                action('Exporter', () => download(plugin)), remove);
            if (!record.store && account.uid) buttons.append(action('Publier sur le Store', () => showStore({ plugin })));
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

    async function showStore(start = {}) {
        reset('My Bus Finder Store');
        edit = null;
        dialog.classList.add('mbf-store');
        const view = {};
        storeView = view;
        body.append(node('p', 'Chargement du Store…', 'mbf-status'));
        try {
            const module = await import('./plugin-store.js?v=1');
            if (storeView !== view || !dialog?.open || dialog.classList.contains('is-closing')) return;
            storeCleanup = module.mount(body, {
                start, back: manager, account: scope.PluginAccount, node, action, row,
                signIn: async () => { await close(); scope.MyBusFinderWelcome?.open(); }
            });
        } catch {
            if (storeView !== view) return;
            body.replaceChildren(node('p', 'Le Store est momentanément indisponible.', 'mbf-status'));
            row(body, action('Réessayer', () => showStore(start)), action('Retour aux réseaux', () => manager()));
        }
    }

    async function close() {
        const current = dialog;
        if (!current?.open || current.classList.contains('is-closing')) return;
        current.classList.replace('is-visible', 'is-closing');
        body.inert = true;
        storeCleanup?.();
        storeCleanup = null;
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
    }

    function open(start) {
        if (dialog?.open) {
            if (start?.id) void showStore(start);
            return;
        }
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
            if (current.classList.contains('is-closing') || storeView) return;
            if (form && !confirm('Remplacer le contenu du formulaire par ce fichier ?')) return;
            if (event.dataTransfer.files.length === 1) void importFile(event.dataTransfer.files[0]);
            else setStatus('Importez un seul fichier .mbf à la fois.', true);
        });
        manager();
        current.showModal();
        // Resolve the closed styles after entering the top layer to start the shared transition.
        current.getBoundingClientRect();
        current.classList.add('is-visible');
        if (start?.id) void showStore(start);
    }

    async function importFile(file) {
        if (!/\.mbf$/i.test(file.name)) return setStatus('Sélectionnez un fichier .mbf.', true);
        if (file.size > MBF.MAX_FILE) return setStatus('Le fichier MBF dépasse 16 Kio.', true);
        const openDialog = dialog;
        const owner = scope.PluginAccount.uid;
        try {
            const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
            const plugin = MBF.parse(text);
            if (!openDialog?.open || openDialog.classList.contains('is-closing') || owner !== scope.PluginAccount.uid) return;
            const current = scope.PluginAccount.find(MBF.runtimeId(plugin.id));
            studio(plugin, current, null, true);
        } catch (error) { if (dialog === openDialog) actionError(error); }
    }

    function download(plugin) {
        const blob = new Blob([JSON.stringify(plugin, null, 2) + '\n'], { type: MBF.MIME });
        const url = URL.createObjectURL(blob);
        const link = node('a');
        link.href = url;
        link.download = plugin.id + '-' + plugin.pluginVersion + '.mbf';
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
    }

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
            ['metadata.author', 'Auteur déclaré', 'text', 100], ['pluginVersion', 'Version du plugin', 'text', 24],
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
        else input.value = initial ?? '';
        if (type === 'number') input.step = 'any';
        if (['id', 'metadata.name', 'pluginVersion', 'feeds.gtfs.url'].includes(name)) input.required = true;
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

    function studio(plugin, current, draft, imported = false) {
        reset(STUDIO_TITLE);
        edit = current || null;
        form = node('form', null, 'mbf-form');
        form.noValidate = true;
        form.addEventListener('submit', event => event.preventDefault());
        row(body, action('Retour aux réseaux', () => manager()));
        if (imported) body.append(node('p', 'Fichier importé. Vérifiez le réseau et ses sources avant de confirmer son installation.'));
        body.append(form);
        const defaults = {
            pluginVersion: '1.0.0', 'network.defaultColor': '#2563EB', 'network.defaultTextColor': '#FFFFFF',
            'options.positionPrediction': true, 'options.routeShapes': true, 'options.preferGtfsColors': true
        };
        const add = (host, definition) => {
            const [name] = definition;
            const current = plugin && name.split('.').reduce((parent, key) => parent?.[key], plugin);
            const value = draft?.fields?.[name] ?? current ?? defaults[name];
            return field(host, definition, value);
        };
        for (const [label, definitions] of inputDefinitions) {
            const section = panel(form, label);
            const grid = node('div', null, 'mbf-fields');
            section.append(grid);
            for (const definition of definitions) add(grid, definition);
            if (label === 'Identité' && edit) form.elements.id.readOnly = true;
            if (label === 'Apparence') {
                preview = node('div', null, 'mbf-identity mbf-preview');
                section.append(preview);
            }
        }
        const sources = panel(form, 'Sources de données');
        sources.append(node('p', 'Flux publics HTTPS directs avec CORS. Le ZIP GTFS est requis. Les flux Protocol Buffers sont facultatifs.'));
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
        const controls = row(review, action('Vérifier les sources', verify, true), action('Télécharger le fichier .mbf', () => {
            try { download(manifest()); setStatus('Le fichier .mbf a été généré.'); } catch (error) { actionError(error); }
        }), action('Enregistrer un brouillon', () => {
            try {
                localStorage.setItem(draftKey(), JSON.stringify({ fields: values() }));
                setStatus('Brouillon enregistré sur cet appareil.');
            } catch (error) { actionError(error); }
        }), action(edit ? 'Installer la modification' : 'Installer sur mon compte', confirmInstall));
        if (scope.PluginAccount.uid && !edit?.store) controls.append(action('Publier sur le Store', () => {
            try { void showStore({ plugin: manifest() }); } catch (error) { actionError(error); }
        }));
        body.append(status);
        form.addEventListener('input', refreshSummary);
        refreshSummary();
    }

    function values() {
        return Object.fromEntries([...form.elements].filter(input => input.name).map(input =>
            [input.name, input.type === 'checkbox' ? input.checked : input.value.trim()]));
    }

    function manifest(overrides = {}) {
        const fields = { ...values(), ...overrides };
        const config = { format: MBF.FORMAT, formatVersion: 1, metadata: {}, network: {},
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
            plugin.metadata.name, 'v' + plugin.pluginVersion, plugin.metadata.author, plugin.network.timezone, 'Format MBF v1 compatible'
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
            summary.append(node('p', 'Sources à vérifier avant l’installation.'));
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
        try { plugin = manifest(); } catch (error) { actionError(error); return; }
        const account = scope.PluginAccount;
        if (account.state.status !== 'synced') return setStatus(syncMessage(account.state), true);
        const base = edit || account.find(MBF.runtimeId(plugin.id));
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
        if (dialog?.open && !storeView) manager();
    });
    scope.addEventListener('mbf-plugins-changed', () => {
        if (dialog?.open && !form && !storeView) manager();
    });
    document.addEventListener('DOMContentLoaded', () => {
        const id = new URLSearchParams(location.search).get('store');
        if (id && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) open({ id });
    });
    scope.NetworkStudio = { open, badge };
})(globalThis);
