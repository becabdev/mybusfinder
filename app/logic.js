


        // ============================================================
        //  Multi-network bootstrap MBF3X+
        // ------------------------------------------------------------
        //  All per-network assets (settings, proxy-cors, thumbnails,
        //  logos) live in `networks/{id}/`. The active network id is
        //  persisted in localStorage under "activeNetwork" and may be
        //  overridden via the ?network= URL query parameter.
        // ============================================================


        (function () {
        "use strict";

        const FIREBASE_CONFIG = {
            apiKey: "AIzaSyCXA5YC8HPnZ-Ws3kvKtngM1kCj-5C6yDY",
            authDomain: "mybusfinder-becabdev.firebaseapp.com",
            projectId: "mybusfinder-becabdev",
            storageBucket: "mybusfinder-becabdev.firebasestorage.app",
            messagingSenderId: "838241151551",
            appId: "1:838241151551:web:35836e3f314a7967df268a",
        };

        const SYNCED_KEYS = new Set([
            'theme', 'colorbkg', 'isStandardView', 'locateonstart',
            'transparency', 'vibrations', 'soundsux', 'filterlinesonselect',
            'nepasafficheraccueil', 'preferredLanguage', 'darkmap',
            'favoriteLines', 'improvedVehiclePositions', MultiNetwork.preferencesKey
        ]);

        const SYNCED_PREFIXES = [
            'favoriteSchedules',
            'favoriteStops',
            'favoriteLines_'
        ];

        function isSyncedKey(key) {
            if (key.includes('_mbf:')) return false;
            if (SYNCED_KEYS.has(key)) return true;
            return SYNCED_PREFIXES.some(prefix => key.startsWith(prefix));
        }

        function sanitizeKey(key) {
            return key.replace(/\./g, '__DOT__');
        }
        function unsanitizeKey(key) {
            return key.replace(/__DOT__/g, '.');
        }

        const DEBOUNCE_MS = 800;
        let pendingWrites = {};
        let debounceTimer = null;
        let currentUid = null;
        let applyingRemote = false;
        let unsubscribeSnapshot = null;

        window.MBF_Auth = {
            get currentUid() { return currentUid; },
            get isLoggedIn() { return !!currentUid; },
            get initialSettingsPending() { return !!currentUid && !authReady; },
            saveSetting(key, value) {
                originalSetItem.call(localStorage, key, value);
                if (isSyncedKey(key)) scheduleUpload(key, value);
            },
            get currentUser() {
                return (window.firebase && firebase.apps.length && firebase.auth().currentUser) || null;
            }
        };

        function ensureFirebaseApp() {
            if (!window.firebase || !firebase.auth || !firebase.firestore) {
            return false;
            }
            if (!firebase.apps.length) {
            firebase.initializeApp(FIREBASE_CONFIG);
            }
            return true;
        }

        function getDb() {
            if (!ensureFirebaseApp()) return null;
            return firebase.firestore();
        }

        let authReady = false;
        let preAuthQueue = {};

        function scheduleUpload(key, value) {
            if (applyingRemote) return;

            if (!currentUid) {
                preAuthQueue[sanitizeKey(key)] = value;
                return;
            }

            pendingWrites[sanitizeKey(key)] = value;
            clearTimeout(debounceTimer);
            debounceTimer = setTimeout(flushWrites, DEBOUNCE_MS);
        }

        function flushWrites() {
            const db = getDb();
            if (!db || !currentUid || Object.keys(pendingWrites).length === 0) return;

            const toSend = pendingWrites;
            pendingWrites = {};

            const patch = { settings: {} };
            Object.entries(toSend).forEach(([k, v]) => {
                patch.settings[k] = v;
            });

            db.collection('users').doc(currentUid).set(patch, { merge: true })
                .catch(err => console.warn('[SettingsSync] upload échoué', err));
        }

        function _flushWritesIfPending() {
            if (Object.keys(pendingWrites).length > 0) {
                clearTimeout(debounceTimer);
                debounceTimer = null;
                flushWrites();
            }
        }

        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'hidden') {
                _flushWritesIfPending();
            }
        });

        window.addEventListener('pagehide', _flushWritesIfPending);

        const originalSetItem = Storage.prototype.setItem;
        const originalRemoveItem = Storage.prototype.removeItem;

        Storage.prototype.setItem = function (key, value) {

            originalSetItem.call(this, key, value);

            if (
                this === localStorage &&
                isSyncedKey(key)
            ) {
                scheduleUpload(key, value);
            }
        };

        Storage.prototype.removeItem = function (key) {

            originalRemoveItem.call(this, key);

            if (
                this === localStorage &&
                isSyncedKey(key) &&
                currentUid &&
                !applyingRemote
            ) {
                const db = getDb();

                if (db) {
                    db.collection('users')
                        .doc(currentUid)
                        .update({
                            [`settings.${sanitizeKey(key)}`]:
                                firebase.firestore.FieldValue.delete()
                        })
                        .catch(() => {});
                }
            }
        };

        function applyRemoteSettings(settings) {
            if (!settings) return;
            applyingRemote = true;
            const changedKeys = new Set();
            try {
                Object.entries(settings).forEach(([sanitized, value]) => {
                    const key = unsanitizeKey(sanitized);
                    if (key.includes('_mbf:')) return;
                    if (value === undefined || value === null) return;
                    const current = localStorage.getItem(key);
                    const stringValue = String(value);
                    if (current !== stringValue) {
                        originalSetItem.call(localStorage, key, stringValue);
                        changedKeys.add(key);
                        window.dispatchEvent(new CustomEvent('mbf-remote-setting-changed', { detail: { key, value } }));
                    }
                });
            } finally {
                applyingRemote = false;
            }
            if (changedKeys.size > 0) {
                setTimeout(() => reapplyVisibleSettings(changedKeys), 0);
            }
        }

        function reapplyVisibleSettings(changedKeys) {
            if (changedKeys.has('theme') && typeof changeColorBkg === 'function') {
                changeColorBkg();
            }
            if (changedKeys.has('isStandardView') && typeof applyMapView === 'function') {
                isStandardView = localStorage.getItem('isStandardView') === 'true';
                if (map) applyMapView();
            }
            if ([...changedKeys].some(k => k.startsWith('favoriteSchedules') || k.startsWith('favoriteStops'))) {
                if (typeof _refreshBottomSheetFavorites === 'function') {
                    _refreshBottomSheetFavorites(true);
                }
            }
        }

        function startRealtimeSync(uid) {
            const db = getDb();
            if (!db) return;

            if (unsubscribeSnapshot) unsubscribeSnapshot();

            unsubscribeSnapshot = db.collection('users').doc(uid)
            .onSnapshot(
                (doc) => {
                if (uid === currentUid && doc.exists) applyRemoteSettings(doc.data().settings);
                },
                (err) => console.warn('[SettingsSync] onSnapshot échoué', err)
            );
        }

        function stopRealtimeSync() {
            if (unsubscribeSnapshot) {
            unsubscribeSnapshot();
            unsubscribeSnapshot = null;
            }
        }

        window.SettingsSyncReady = new Promise((resolve) => {
            window.firebaseReady.then(ready => {
            if (!ready || !ensureFirebaseApp()) {
                authReady = true;
                resolve();
                return;
            }

            firebase.auth().onAuthStateChanged(async (user) => {
                stopRealtimeSync();
                const uid = user ? user.uid : null;
                if (currentUid && currentUid !== uid) {
                    clearTimeout(debounceTimer);
                    debounceTimer = null;
                    pendingWrites = {};
                }
                currentUid = uid;

                window.dispatchEvent(new CustomEvent('mbf-auth-state-changed', {
                    detail: { uid: currentUid, user }
                }));

                if (user) {
                    try {
                        const db = getDb();
                        const doc = await db.collection('users').doc(user.uid).get();
                        if (currentUid === user.uid && doc.exists) applyRemoteSettings(doc.data().settings);
                    } catch (err) {
                        console.warn('[SettingsSync] pull initial échoué', err);
                    }
                    if (currentUid !== user.uid) return;
                    startRealtimeSync(user.uid);

                    if (Object.keys(preAuthQueue).length > 0) {
                        Object.assign(pendingWrites, preAuthQueue);
                        preAuthQueue = {};
                        clearTimeout(debounceTimer);
                        debounceTimer = setTimeout(flushWrites, DEBOUNCE_MS);
                    }
                } else {
                    preAuthQueue = {};
                }

                authReady = true;
                resolve();
            }, error => {
                console.warn('Synchronisation Firebase indisponible', error);
                authReady = true;
                resolve();
            });
            }).catch(error => {
                console.warn('Initialisation Firebase indisponible', error);
                authReady = true;
                resolve();
            });
        });
        })();


        window.addEventListener('mbf-remote-setting-changed', (e) => {
            if (e.detail.key.startsWith('favoriteSchedules') || e.detail.key.startsWith('favoriteStops')) {
                _refreshBottomSheetFavorites(true);
            }
            if (e.detail.key === 'favoriteLines' || e.detail.key.startsWith('favoriteLines_')) {
                loadFavoriteLines();
                updateMenu();
            }
        });

        (function bootstrapActiveNetwork() {
            try {
                const params = new URLSearchParams(window.location.search);
                const requested = params.get('network');
                if (NetworkPlugins.networkId(requested)) {
                    localStorage.setItem('activeNetwork', requested);
                }
            } catch (_) {  }
        })();

        const storedNetwork = localStorage.getItem('activeNetwork') || NetworkPlugins.DEFAULT_NETWORK;
        window.ACTIVE_NETWORK = NetworkPlugins.networkId(storedNetwork) ? storedNetwork : NetworkPlugins.DEFAULT_NETWORK;
        let runningPlugin;
        let requestedPlugin = NetworkPlugins.customId(window.ACTIVE_NETWORK) ? window.ACTIVE_NETWORK : null;
        let pluginMapWrite;
        function readNetworkPreference(key, id = window.ACTIVE_NETWORK) {
            return NetworkPlugins.customId(id) ? window.PluginAccount.preference(id, key) : localStorage.getItem(key + '_' + id);
        }
        function writeNetworkPreference(key, value, id = window.ACTIVE_NETWORK) {
            if (!NetworkPlugins.customId(id)) {
                window.MBF_Auth.saveSetting(key + '_' + id, value);
                return;
            }
            return window.PluginAccount.savePreference(id, key, value).catch(error => {
                if (!map) return;
                if (key !== 'mapPosition') {
                    loadFavoriteLines();
                    updateMenu();
                    _refreshBottomSheetFavorites(true);
                    toastBottomRight?.error?.(error.message);
                }
            });
        }
        window.PluginAccount = PluginAccounts.create((state, previous) => {
            window.dispatchEvent(new CustomEvent('mbf-plugins-changed', { detail: { state, previous } }));
            // Before main() the network manager does not exist yet; main() registers the current library itself.
            if (!map || !networkManager) return;
            registerMapNetworks();
            loadFavoriteLines();
            _refreshBottomSheetFavorites();
            if (requestedPlugin && window.PluginAccount.find(requestedPlugin)?.enabled) {
                const id = requestedPlugin;
                requestedPlugin = null;
                void softSwitchNetwork(id);
            }
        });
        window.PluginAccount.activeSource = id => networkManager?.entries.get(id)?.source ?? null;
        // A timetable or alerts window opened on its own builds the official source with the network's settings.
        window.PluginAccount.officialFeeds = id => officialEntry(id)?.feeds ?? null;
        // Custom networks and community packs live in a local library on this device; no account is needed.
        void window.PluginAccount.open();
        // Networks that earlier versions kept on BecabConnect are copied once to this device (read only).
        window.addEventListener('mbf-auth-state-changed', ({ detail: { uid } }) => {
            if (uid) void window.PluginAccount.importFromAccount(uid, firebase.firestore()).catch(error => {
                console.warn('Import des réseaux du compte impossible', error);
            });
        });
        window.NETWORK_BASE = NetworkPlugins.customId(window.ACTIVE_NETWORK) ? '' : 'networks/' + window.ACTIVE_NETWORK;

        window.netPath = function netPath(rel) {
            if (!rel) return rel;
            if (/^(https?:)?\/\//i.test(rel)) return rel;
            if (rel.startsWith('networks/')) return rel;
            return `${window.NETWORK_BASE}/${rel.replace(/^\.?\//, '')}`;
        };

        if (!window.requestIdleCallback) {
            window.requestIdleCallback = function(callback, options) {
                const start = Date.now();
                return setTimeout(function() {
                    callback({
                        didTimeout: false,
                        timeRemaining: function() {
                            return Math.max(0, 50 - (Date.now() - start));
                        }
                    });
                }, 1);
            };
            
            window.cancelIdleCallback = function(id) {
                clearTimeout(id);
            };
        }


        document.addEventListener('DOMContentLoaded', () => {
            window.isMenuShowed = localStorage.getItem('nepasafficheraccueil') !== 'true';
        });

    // Ripple Effect Implementation for iOS26-like behavior - Improved by BecabDev
    // Simply add class "ripple-container" to element you want the effect on it
    class RippleEffect {
        constructor() {
            this.activeRipples = new Map();
            this.rippleCounter = 0;
            this.isTouch = false;
            this.init();
        }

        init() {
            // Mouse events
            document.addEventListener('mousedown', this.handlePointerDown.bind(this));
            document.addEventListener('mouseup', this.handlePointerUp.bind(this));
            document.addEventListener('mousemove', this.handlePointerMove.bind(this));
            document.addEventListener('mouseleave', this.handlePointerLeave.bind(this));
            
            // Touch events
            document.addEventListener('touchstart', this.handlePointerDown.bind(this), { passive: true });
            document.addEventListener('touchend', this.handlePointerUp.bind(this), { passive: true });
            document.addEventListener('touchmove', this.handlePointerMove.bind(this), { passive: true });
            document.addEventListener('touchcancel', this.handlePointerLeave.bind(this), { passive: true });
        }

        handlePointerDown(e) {
            if (e.type === 'touchstart') {
                this.isTouch = true;
            } else if (e.type === 'mousedown' && this.isTouch) {
                return; 
            }

            const container = e.target.closest('.ripple-container');
            if (!container) return;

            const pointer = this.getPointerPosition(e);
            const rect = container.getBoundingClientRect();
            
            const rippleId = `ripple_${this.rippleCounter++}`;
            const ripple = this.createRipple(container, pointer.x - rect.left, pointer.y - rect.top);
            
            const rippleData = {
                id: rippleId,
                element: ripple,
                container: container,
                startTime: Date.now(),
                isHeld: false,
                isReleased: false,
                timeouts: []
            };
            
            this.activeRipples.set(rippleId, rippleData);

            const heldTimeout = setTimeout(() => {
                const activeRipple = this.activeRipples.get(rippleId);
                if (activeRipple && !activeRipple.isReleased && activeRipple.element.parentNode) {
                    activeRipple.element.classList.remove('animate');
                    activeRipple.element.classList.add('held');
                    activeRipple.isHeld = true;
                }
            }, 150);

            rippleData.timeouts.push(heldTimeout);

            const safetyTimeout = setTimeout(() => {
                const activeRipple = this.activeRipples.get(rippleId);
                if (activeRipple && !activeRipple.isReleased) {
                    this.releaseRipple(rippleId);
                }
            }, 10000);

            rippleData.timeouts.push(safetyTimeout);
        }

        handlePointerMove(e) {
            if (e.type === 'mousemove' && this.isTouch) return;

            const container = e.target.closest('.ripple-container');
            if (!container) return;

            const pointer = this.getPointerPosition(e);
            const rect = container.getBoundingClientRect();
            
            const x = pointer.x - rect.left;
            const y = pointer.y - rect.top;

            for (const [rippleId, rippleData] of this.activeRipples) {
                if (rippleData.container === container && 
                    rippleData.isHeld && 
                    !rippleData.isReleased &&
                    rippleData.element.parentNode) {
                    
                    const ripple = rippleData.element;
                    const size = parseFloat(ripple.style.width);
                    ripple.style.left = (x - size / 2) + 'px';
                    ripple.style.top = (y - size / 2) + 'px';
                }
            }
        }

        handlePointerUp(e) {
            if (e.type === 'mouseup' && this.isTouch) {
                setTimeout(() => { this.isTouch = false; }, 100);
                return;
            }

            const container = e.target.closest('.ripple-container');
            if (!container) return;

            for (const [rippleId, rippleData] of this.activeRipples) {
                if (rippleData.container === container && !rippleData.isReleased) {
                    this.releaseRipple(rippleId);
                }
            }
        }

        handlePointerLeave(e) {
            const ripplesToRelease = Array.from(this.activeRipples.keys());
            ripplesToRelease.forEach(rippleId => {
                this.releaseRipple(rippleId);
            });

            if (e.type === 'mouseleave') {
                this.isTouch = false;
            }
        }

        releaseRipple(rippleId) {
            const rippleData = this.activeRipples.get(rippleId);
            if (!rippleData || rippleData.isReleased) return;

            rippleData.isReleased = true;

            rippleData.timeouts.forEach(timeout => clearTimeout(timeout));
            rippleData.timeouts = [];
            
            if (!rippleData.element.parentNode) {
                this.cleanupRipple(rippleId);
                return;
            }

            if (rippleData.isHeld) {
                rippleData.element.classList.remove('held');
                rippleData.element.classList.add('release');
                
                const cleanupTimeout = setTimeout(() => {
                    this.cleanupRipple(rippleId);
                }, 400);
                rippleData.timeouts.push(cleanupTimeout);
            } else {
                const timeHeld = Date.now() - rippleData.startTime;
                if (timeHeld < 150) {
                    const cleanupTimeout = setTimeout(() => {
                        this.cleanupRipple(rippleId);
                    }, 150 - timeHeld + 300); 
                    rippleData.timeouts.push(cleanupTimeout);
                } else {
                    const cleanupTimeout = setTimeout(() => {
                        this.cleanupRipple(rippleId);
                    }, 100);
                    rippleData.timeouts.push(cleanupTimeout);
                }
            }
        }

        cleanupRipple(rippleId) {
            const rippleData = this.activeRipples.get(rippleId);
            if (!rippleData) return;

            rippleData.timeouts.forEach(timeout => clearTimeout(timeout));
            rippleData.timeouts = [];

            if (rippleData.element && rippleData.element.parentNode) {
                try {
                    rippleData.element.parentNode.removeChild(rippleData.element);
                } catch (e) {
                }
            }

            this.activeRipples.delete(rippleId);
        }

        createRipple(container, x, y) {
            const rect = container.getBoundingClientRect();
            const size = Math.max(rect.width, rect.height) * 2.5;
            
            const ripple = document.createElement('div');
            ripple.classList.add('ripple', 'animate');
            
            ripple.style.width = size + 'px';
            ripple.style.height = size + 'px';
            ripple.style.left = (x - size / 2) + 'px';
            ripple.style.top = (y - size / 2) + 'px';
            
            container.appendChild(ripple);
            
            return ripple;
        }

        getPointerPosition(e) {
            if (e.touches && e.touches.length > 0) {
                return { x: e.touches[0].clientX, y: e.touches[0].clientY };
            }
            return { x: e.clientX, y: e.clientY };
        }
    }

    document.addEventListener('DOMContentLoaded', () => {
        setTimeout(() => {
            new RippleEffect();
        }, 1000);
    });

    VERSION_NAME = '4.1.1';

    document.addEventListener('gesturestart', function (e) {
    e.preventDefault();
    });
    document.addEventListener('gesturechange', function (e) {
    e.preventDefault();
    });
    document.addEventListener('gestureend', function (e) {
    e.preventDefault();
    });

    const gearbox = document.getElementById('gearbox');
    const overlay = document.getElementById('overlay');
    const logoscr = document.getElementById('logoscr');
    const bottomlogo = document.getElementById('bottom-logo');
    const loadingText = document.getElementById('loading-text');

    function apparaitrelelogo() {
        gearbox.style.display = 'none';
        overlay.style.display = 'none';
        logoscr.style.display = 'block';
        bottomlogo.style.display = 'block';
        loadingText.style.display = 'none';
    }

    function disparaitrelelogo() {
        gearbox.style.display = 'block';
        overlay.style.display = 'block';
        logoscr.style.display = 'none';
        bottomlogo.style.display = 'none';
        loadingText.style.display = 'block';
    }


    const i18n = {
    translations: {},
    currentLang: 'fr',
    supportedLanguages: ['fr', 'it', 'ar', 'en'],
    defaultLang: 'fr',
    
    getBrowserLanguage() {
        const fullLang = navigator.language || navigator.userLanguage || this.defaultLang;
        const primaryLang = fullLang.split('-')[0];
        
        if (this.supportedLanguages.includes(primaryLang)) {
        return primaryLang;
        }
        
        return this.defaultLang;
    },
    
    getLanguageFromUrl() {
        const urlParams = new URLSearchParams(window.location.search);
        const lang = urlParams.get('lang');
        const requested = lang || localStorage.getItem('preferredLanguage');
        return this.supportedLanguages.includes(requested) ? requested : this.getBrowserLanguage();
    },
    
    async loadTranslations() {
        this.currentLang = this.getLanguageFromUrl();
        localStorage.setItem('preferredLanguage', this.currentLang);
        for (const language of new Set([this.currentLang, this.defaultLang])) {
            try {
                const { data } = await Transit.request(`../locales/${language}.json`, {}, 5000);
                this.translations = data;
                document.dispatchEvent(new CustomEvent('translationsLoaded'));
                return data;
            } catch (error) {
                console.warn('Traductions indisponibles', language, error);
            }
        }
        return {};
    },

    t(key, params = {}) {
        let text = this.translations[key] || key;
        
        Object.keys(params).forEach(param => {
        text = text.replace(`{${param}}`, params[param]);
        });
        
        return text;
    },
    
    applyTranslations() {
        document.querySelectorAll('[data-i18n]').forEach(element => {
        const key = element.getAttribute('data-i18n');
        if (this.translations[key]) {
            element.innerHTML = this.translations[key];
        }
        });
    },
    
    addLangToUrl() {
        const browserLang = this.getBrowserLanguage();
        
        if (browserLang !== this.defaultLang) {
        const currentUrl = new URL(window.location.href);
        if (!currentUrl.searchParams.has('lang') && !localStorage.getItem('preferredLanguage')) {
            currentUrl.searchParams.set('lang', browserLang);
            window.history.replaceState(history.state, '', currentUrl.toString());
        }
        }
        
        return browserLang;
    },
    
    init() {
        const detectedLang = this.addLangToUrl();
        const urlLang = new URLSearchParams(window.location.search).get('lang');
        
        if (!localStorage.getItem('preferredLanguage')) {
        localStorage.setItem('preferredLanguage', urlLang || detectedLang);
        }
        
        return this.loadTranslations();
    }
    };

    window.t = (key, params) => i18n.t(key, params);

    const fluentPopupStyles = `
    .fluent-popup-overlay {
        position: fixed;
        top: 0;
        left: 0;
        width: 100%;
        height: 100%;
        background-color: rgba(0, 0, 0, 0.5);
        backdrop-filter: blur(10px);
        -webkit-backdrop-filter: blur(10px);
        display: flex;
        justify-content: center;
        align-items: center;
        z-index: 99999999999;
        opacity: 0;
        transition: opacity 0.1s ease;
    }

    .fluent-popup {
        background-color: rgba(0, 0, 0, 0.57);
        border-radius: 8px;
        box-shadow: 0 8px 32px rgba(0, 0, 0, 0.15);
        backdrop-filter: blur(10px);
        -webkit-backdrop-filter: blur(10px);
        padding: 20px;
        max-width: 400px;
        width: 90%;
        font-family: 'League Spartan', sans-serif;
        position: relative;
        transform: scale(0);
        transition: transform 0.5s cubic-bezier(.99,0,.53,1.28);
        color: #ffffff;
        margin-right: 20px;
        margin-left: 20px;
    }

    .fluent-popup.show {
        transform: scale(1);
    }

    .fluent-popup-overlay.show {
        opacity: 1;
    }

    .fluent-popup-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: 12px;
    }

    .fluent-popup-title {
        font-size: 18px;
        font-weight: 600;
        margin: 0;
    }

    .fluent-popup-close {
        background: none;
        border: none;
        cursor: pointer;
        color: #555;
        width: 28px;
        height: 28px;
        border-radius: 4px;
        display: flex;
        align-items: center;
        justify-content: center;
        transition: background-color 0.2s;
    }

    .fluent-popup-close:hover {
        background-color: rgba(0, 0, 0, 0.05);
        color: #000;
    }

    .fluent-popup-content {
        margin-bottom: 15px;
        line-height: 1.5;
    }

    .fluent-popup-actions {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
    }

    .fluent-button {
        padding: 3px 14px;
        border-radius: 16px;
        font-size: 14px;
        font-weight: 500;
        cursor: pointer;
        transition: all 0.2s;
        border: none;
    }

    .fluent-button-primary {
        background: #0a84ff;
        color: #ffffff;
        box-shadow: 0 1px 4px rgba(10, 132, 255, 0.3);
    }

    .fluent-button-primary:hover {
        background-color: #106ebe;
    }

    .fluent-button-secondary {
        background-color: rgba(0, 0, 0, 0.05);
        color: #ffffff;
    }

    .fluent-button-secondary:hover {
        background-color: rgba(0, 0, 0, 0.1);
    }
    `;

    class FluentPopup {
    constructor() {
        this.initialized = false;
        this.isOpen = false;
        this.overlay = null;
        this.popup = null;
        this.styleElement = null;
    }

    init() {
        if (this.initialized) return;

        this.styleElement = document.createElement('style');
        this.styleElement.textContent = fluentPopupStyles;
        document.head.appendChild(this.styleElement);

        this.overlay = document.createElement('div');
        this.overlay.className = 'fluent-popup-overlay';
        
        
        this.popup = document.createElement('div');
        this.popup.className = 'fluent-popup';
        
        this.overlay.appendChild(this.popup);
        document.body.appendChild(this.overlay);

        this.initialized = true;
    }


    open(options = {}) {
        if (!this.initialized) this.init();
        if (this.isOpen) return;
        document.querySelector(".fluent-popup-overlay").style.display = "flex";

        const {
        title = 'Notification',
        message = '',
        buttons = {
            primary: 'OK',
            primaryAction: () => this.close()
        },
        closeButton = true
        } = options;

        this.popup.innerHTML = `
        <div class="fluent-popup-header">
            <h3 class="fluent-popup-title">${title}</h3>
        </div>
        <div class="fluent-popup-content">
            ${message}
        </div>
        <div class="fluent-popup-actions">
            ${buttons.secondary ? `<button class="fluent-button fluent-button-secondary">${buttons.secondary}</button>` : ''}
            <button class="fluent-button fluent-button-primary">${buttons.primary}</button>
        </div>
        `;


        const primaryBtn = this.popup.querySelector('.fluent-button-primary');
        primaryBtn.addEventListener('click', (e) => {
        if (buttons.primaryAction) buttons.primaryAction(e);
        });

        const secondaryBtn = this.popup.querySelector('.fluent-button-secondary');
        if (secondaryBtn && buttons.secondaryAction) {
        secondaryBtn.addEventListener('click', (e) => buttons.secondaryAction(e));
        }

        requestAnimationFrame(() => {
        this.overlay.classList.add('show');
        this.popup.classList.add('show');
        });

        this.isOpen = true;
    }

    close() {
        if (!this.isOpen) return;
        
        this.overlay.classList.remove('show');
        this.popup.classList.remove('show');
        
        setTimeout(() => {
        this.isOpen = false;
        document.querySelector(".fluent-popup-overlay").style.display = "none";
        }, 300);
    }


    destroy() {
        if (this.overlay && this.overlay.parentNode) {
        this.overlay.parentNode.removeChild(this.overlay);
        }
        
        if (this.styleElement && this.styleElement.parentNode) {
        this.styleElement.parentNode.removeChild(this.styleElement);
        }
        
        this.initialized = false;
        this.isOpen = false;
    }
    }

    const fluentPopupManager = new FluentPopup();

    function showFluentPopup(options = {}) {
    soundsUX('MBF_Popup');
    fluentPopupManager.open(options);
    }



    document.addEventListener('DOMContentLoaded', () => {
    setTimeout(() => {
        const ParametresUrl = new URLSearchParams(window.location.search);

        if (ParametresUrl.get('redirectedfromlegacy') === 'true') {
            showFluentPopup({
                title: t("hello"),
                message: t("redirectedtext"),
                buttons: {
                    primary: t("understood"),
                    primaryAction: () => {
                        fluentPopupManager.close();

                        const url = new URL(window.location);
                        url.searchParams.delete('redirectedfromlegacy');
                        window.history.replaceState(history.state, '', url);
                    }
                }
            });
        }
    }, 1500);

    if (localStorage.getItem('premiereUtilisation') !== 'true') {
        if (localStorage.getItem('transparency') === null) localStorage.setItem('transparency', 'true');
        localStorage.setItem('premiereUtilisation', 'true');
    }

    i18n.init().then(() => {
        i18n.applyTranslations();
        if (langSwitcher && langSwitcher.updateCurrentLanguage) {
        langSwitcher.updateCurrentLanguage(i18n.currentLang);
        }
            const settingsmbf = t("settingsmbf");
            const general = t("general");
            const advanced = t("advanced");
            const about = t("aboutmbf");
            const settings = t("settings");
            const satelmode = t("satelmode");
            const satelmodetext = t("satelmodetext");
            const locateonstart = t("locateonstart");
            const locateonstarttext = t("locateonstarttext");
            const selectlanguage = t("selectlanguage");
            const selectlanguagetext = t("selectlanguagetext");
            const spottingmode = t("spottingmode");
            const spottingmodetext = t("spottingmodetext");
            const theme = t("theme");
            const themeselect = t("themeselect");
            const defaulttheme = t("defaulttheme");
            const darktheme = t("darktheme");
            const hero = t("hero");
            const corail = t("corail");
            const barbie = t("barbie");
            const palmbus = t("palmbus");     
            const transparency = t("transparency");
            const transparencytext = t("transparencytext");
            const darkmap = t("darkmap");
            const darkmaptext = t("darkmaptext");   
            const betasetting = t("betasetting");
            const betasettingdarkmap = t("betasettingdarkmap");
            const understood = t("understood");
            const cancel = t("cancel");
            const languagepackversion = t("languagepackversion");
            const langversion = t("langversion");
            const erazecache = t("erazecache");
            const erazecachetext = t("erazecachetext");
            const vibrations = t("vibrations");
            const vibrationstext = t("vibrationstext");
            const soundsux = t("soundsux");
            const soundsuxtext = t("soundsuxtext");
            const customization = t("customization");
            const customizationtext = t("customizationtext");
            const findline = t("findline");
            const findlinetext = t("findlinetext");
            const nepasafficheraccueil = t("nepasafficheraccueil");
            const nepasafficheraccueiltext = t("nepasafficheraccueiltext");
            const hardwareaccelerationtitle = t("hardwareaccelerationtitle");
            const hardwareaccelerationtext = t("hardwareaccelerationtext");
            const myacc = t("myacc");

                   

            FluentSettingsMenu.init({
                title: settingsmbf,
                accentColor: "#0078d7"
            });

            FluentSettingsMenu.createSection("myacc", myacc);
            FluentSettingsMenu.createSection("general", general);
            FluentSettingsMenu.createSection("about", about);
            FluentSettingsMenu.addSubmenu("general", "networkVisibility", {
                icon: "🗺️", label: networkText('myNetworks'), onclick: openNetworkSwitcher
            });
            FluentSettingsMenu.addSubmenu("general", "customNetworks", {
                icon: "🚌", label: "Mes packs et réseaux personnalisés", description: "Packs, Network Studio et fichiers .mbf",
                onclick: () => NetworkStudio.open()
            });

            window.addEventListener('mbf-auth-state-changed', (e) => {
                if (typeof FluentSettingsMenu === 'undefined') return;

                const aboutSubmenu = FluentSettingsMenu.sections?.['myacc'];
                if (aboutSubmenu) {
                    aboutSubmenu.items = aboutSubmenu.items.filter(item => item.id !== 'logout');
                }

                if (e.detail.uid) {
                    FluentSettingsMenu.addSubmenu("myacc", "logout", {
                        icon: "🚪",
                        label: t("logout_title") || "Déconnexion",
                        description: e.detail.user?.email || "",
                        onclick: function () { logoutUser(); }
                    });
                }

                if (!e.detail.uid) {
                    FluentSettingsMenu.addSubmenu("myacc", "connacct", {
                        icon: "✨",
                        label: t("login_title") || "Login",
                        description: t("allservices") || "All BecabDev in one account !",
                        onclick: function () { MyBusFinderWelcome.open(); }
                    });
                }

            });




            FluentSettingsMenu.addSubmenu("general", "customization", {
                icon: "",
                label: customization,
                description: customizationtext,
            });

            FluentSettingsMenu.addToggle("submenu-customization", "mapview", {
                icon: "🗺️",
                label: satelmode,
                description: satelmodetext,
                value: localStorage.getItem('isStandardView') === 'true',
                onChange: function (value) {
                toggleMapView(value);
                if (value) {
                    soundsUX('MBF_SettingOn');
                } else {
                    soundsUX('MBF_SettingOff');
                }
                }
            });

            FluentSettingsMenu.addSelect("submenu-customization", "themeselect", {
                icon: "🖌️",
                label: theme,
                description: themeselect,
                value: localStorage.getItem('theme') === 'default' ? 'default' : localStorage.getItem('theme'),
                options: [
                { value: 'default', label: defaulttheme },
                { value: 'dark', label: darktheme },
                { value: 'hero', label: hero },
                { value: 'corail', label: corail },
                { value: 'barbie', label: barbie },
                { value: 'palmbus', label: palmbus }
                ],
                onChange: function (value) {
                changeColorBkg(value);
                if (value) {
                    soundsUX('MBF_SettingOn');
                } else {
                    soundsUX('MBF_SettingOff');
                }
                }
            });

            FluentSettingsMenu.addToggle("general", "locate", {
                icon: "📍",
                label: locateonstart,
                description: locateonstarttext,
                value: localStorage.getItem('locateonstart') === 'true',
                onChange: function (value) {
                localStorage.setItem('locateonstart', value);
                if (value) {
                    soundsUX('MBF_SettingOn');
                } else {
                    soundsUX('MBF_SettingOff');
                }
                }
            });

            FluentSettingsMenu.addToggle("general", "locate", {
                icon: "🏠",
                label: nepasafficheraccueil,
                description: nepasafficheraccueiltext,
                value: localStorage.getItem('nepasafficheraccueil') === 'true',
                onChange: function (value) {
                localStorage.setItem('nepasafficheraccueil', value);
                if (value) {
                    soundsUX('MBF_SettingOn');
                } else {
                    soundsUX('MBF_SettingOff');
                }
                }
            });

            FluentSettingsMenu.addToggle("submenu-customization", "transparency", {
                icon: "🪟",
                label: transparency,
                description: transparencytext,
                value: localStorage.getItem('transparency') === 'true',
                onChange: function (value) {
                localStorage.setItem('transparency', value);
                if (value) {
                    soundsUX('MBF_SettingOn');
                } else {
                    soundsUX('MBF_SettingOff');
                }
                }
            });

            FluentSettingsMenu.addToggle("submenu-customization", "transparency", {
                icon: "📳",
                label: vibrations,
                description: vibrationstext,
                value: localStorage.getItem('vibrations') === 'true',
                onChange: function (value) {
                localStorage.setItem('vibrations', value);
                if (value) {
                    soundsUX('MBF_SettingOn');
                } else {
                    soundsUX('MBF_SettingOff');
                }
                }
            });

            FluentSettingsMenu.addToggle("submenu-customization", "transparency", {
                icon: "🔊",
                label: soundsux,
                description: soundsuxtext,
                value: localStorage.getItem('soundsux') === 'true',
                onChange: function (value) {
                localStorage.setItem('soundsux', value);
                if (value) {
                    soundsUX('MBF_SettingOn');
                } else {
                    soundsUX('MBF_SettingOff');
                }
                }
            });

            FluentSettingsMenu.addToggle("submenu-customization", "transparency", {
                icon: "〰️",
                label: findline,
                description: findlinetext,
                value: localStorage.getItem('filterlinesonselect') === 'true',
                onChange: function (value) {
                localStorage.setItem('filterlinesonselect', value);
                if (value) {
                    soundsUX('MBF_SettingOn');
                } else {
                    soundsUX('MBF_SettingOff');
                }
                }
            });

            FluentSettingsMenu.addToggle("general", predictionPreference, {
                icon: "📍",
                label: t('vehicle_position_setting'),
                description: t('vehicle_position_description'),
                value: isVehiclePredictionEnabled(),
                onChange(value) {
                    localStorage.setItem(predictionPreference, value);
                    applyVehiclePredictionPreference();
                    soundsUX(value ? 'MBF_SettingOn' : 'MBF_SettingOff');
                }
            });

            FluentSettingsMenu.addLanguageSwitcher("general", {
                icon: "🌐",
                label: selectlanguage,
                description: selectlanguagetext,
                languages: [
                { code: 'fr', name: 'Français 🇫🇷' },
                { code: 'en', name: 'English 🇬🇧' },
                { code: 'it', name: 'Italiano 🇮🇹' },
                { code: 'ar', name: 'Arabe 🇸🇦' },
                ],
                currentLang: i18n.currentLang,
                onChange: (lang) => {
                localStorage.setItem('preferredLanguage', lang);
                location.reload(); // recharge pour refléter les traductions
                }
            });

            FluentSettingsMenu.addSubmenu("about", "aboutsub", {
                icon: "",
                label: "My Bus Finder - v" + window.VERSION_NAME,
                description: "made in Cannes with ❤️",
            });

            FluentSettingsMenu.addSubmenu("about", "instagram", {
                icon: "☕",
                label: "Buy Me a Coffee",
                description: "Faites un don pour soutenir le développement de My Bus Finder",
                onclick: function () {
                    window.open('https://www.buymeacoffee.com/becabdev', '_blank');
                }
            });

            FluentSettingsMenu.addSubmenu("submenu-aboutsub", "ver", {
                icon: "ℹ️",
                label: "Version",
                description: window.VERSION_NAME,
                onclick: function () {
                    return;
                }
            });

            FluentSettingsMenu.addSubmenu("submenu-aboutsub", "buildver", {
                icon: "🏗️",
                label: "Build",
                description: `${window.BUILD_VERSION}`,
                onclick: function () {
                    return;
                }
            });

            FluentSettingsMenu.addSubmenu("submenu-aboutsub", "lang", {
                icon: "📖",
                label: languagepackversion,
                description: i18n.currentLang + " - " + langversion,
                onclick: function () {
                    return;
                }
            });

            FluentSettingsMenu.addSubmenu("submenu-aboutsub", "opendata", {
                icon: "🚌",
                label: "Données temps-réel",
                description: "Ministère de l'Aménagement du Territoire, des Infrastructures et des Transports",
                onclick: function () {
                    window.open('https://transport.data.gouv.fr/', '_blank');
                }
            });

            FluentSettingsMenu.addSubmenu("submenu-aboutsub", "fluentdesign", {
                icon: "🖌️",
                label: "BecabDev Liquid UI Design System",
                description: "v1.0.0",
            });

            FluentSettingsMenu.addSubmenu("submenu-aboutsub", "protobuf", {
                icon: "📦",
                label: "Protobuf.js",
                description: "v3.21.12",
                onclick: function () {
                    window.open('https://protobuf.dev/', '_blank');
                }
            });

            FluentSettingsMenu.addSubmenu("submenu-aboutsub", "leaflet", {
                icon: "📦",
                label: "Leaflet.js",
                description: "v1.9.4",
                onclick: function () {
                    window.open('https://leafletjs.com/', '_blank');
                }
            });

            FluentSettingsMenu.addSubmenu("submenu-aboutsub", "osm", {
                icon: "📦",
                label: "OpenStreetMap Contributors, OpenFreeMap contributors",
                description: "© OpenStreetMap contributors (data: ODbL, map: CC-BY-SA 2.0)",
                onclick: function () {
                    window.open('https://www.openstreetmap.org/copyright', '_blank');
                }
            });

            FluentSettingsMenu.addSubmenu("submenu-aboutsub", "github", {
                icon: "🐈‍⬛",
                label: "GitHub",
                description: "becabdev/mybusfinder",
                onclick: function () {
                    window.open('https://github.com/becabdev/mybusfinder', '_blank');
                }
            });


            FluentSettingsMenu.addSubmenu("submenu-aboutsub", "erazecache", {
                icon: "🗑️",
                label: erazecache,
                description: erazecachetext,
                onclick: function () {
                    showFluentPopup({
                        title: erazecache,
                        message: erazecachetext,
                        buttons: {
                            primary: understood,
                            primaryAction: () => {
                                clearGTFSCache();
                                clearVehicleCache()
                                fluentPopupManager.close();
                            },
                            secondary: cancel,
                            secondaryAction: () => {
                                fluentPopupManager.close();
                            }
                        }
                    });
                }
            });

    });
    });

    window.i18n = i18n;

document.addEventListener('DOMContentLoaded', function() {
    if (localStorage.getItem('transparency') === 'true') {
        const map = document.getElementById('map');
        map.classList.remove('hiddennotransition');
        map.classList.add('appearnotransition');
        map.classList.remove('hidden');
        map.classList.remove('appear');
    } else {
        const map = document.getElementById('map');
        map.classList.remove('hidden');
        map.classList.add('appear');
        map.classList.remove('hiddennotransition');
        map.classList.remove('appearnotransition');
    }
});


let networkEpoch = 0;
let globalSettings = {};
function getSetvar() {
    if (runningPlugin) {
        const { network, metadata } = runningPlugin;
        const position = network.map;
        window.boutiqueAvailable = false;
        globalSettings = {
            colorbkg: network.defaultColor, nomdureseau: metadata.name, boutique: '',
            view: position ? '[' + position.latitude + ', ' + position.longitude + '], ' + position.zoom : ''
        };
        return Promise.resolve(globalSettings);
    }
    // Official networks: every setting comes from the network document of the official pack.
    const official = officialEntry(window.ACTIVE_NETWORK)?.document;
    if (official) {
        const { network, links } = official;
        const position = network.map;
        globalSettings = {
            // Networks generated from the open data catalogues have no short code: their name is shown.
            colorbkg: network.defaultColor, nomdureseau: network.code || (official.catalog ? official.metadata.name : official.id), boutique: links?.ticketShop || '',
            view: position ? '[' + position.latitude + ', ' + position.longitude + '], ' + position.zoom : ''
        };
    } else {
        // No readable official pack (first start without connection): the map keeps its neutral defaults.
        globalSettings = { colorbkg: globalSettings.colorbkg || '', nomdureseau: globalSettings.nomdureseau || '', boutique: '', view: '' };
    }
    window.boutiqueAvailable = /^https?:\/\//i.test(globalSettings.boutique);
    return Promise.resolve(globalSettings);
}

let map;

async function changeColorBkg(selectedTheme = null) {
    const epoch = networkEpoch;
    const data = await getSetvar();
    if (epoch !== networkEpoch) return;
    const defaultColor = data && data.colorbkg ? data.colorbkg : "#005A9E";

    const themes = {
        default: defaultColor,
        dark: "#252525",
        hero: "#2A2A6E",
        corail: "#444444",
        barbie: "#860b4f",
        palmbus: "#836900"
    };

    const savedTheme = localStorage.getItem("theme") || "default";
    const theme = selectedTheme || savedTheme;

    const baseColor = themes[theme] || themes["default"];
    const colorWithAlpha = `${baseColor}9c`;

    localStorage.setItem("theme", theme);
    localStorage.setItem("colorbkg", baseColor);

    document.documentElement.style.backgroundColor = colorWithAlpha;
    window.colorbkg = baseColor;
    _applyAccentToModal(document.getElementById('network-switcher-overlay'), baseColor);
}


setTimeout(() => {
    const logoscr = document.getElementById('logoscr');
    logoscr.classList.add('logoscrapp');
    document.getElementById("bottom-logo").classList.add("logoscrapp");
}, 10); 

function soundsUX(soundFileName) {
    if (localStorage.getItem('soundsux') === 'true') {
        const audio = new Audio('../soundsUX/' + soundFileName + '.wav');
        audio.volume = 1.0;
        audio.play().catch(error => {
            console.error('Erreur lors de la lecture du son UserXperience', error);
        });
    }
}

function smoothFlyTo(latlng, zoom = null, opts = {}) {
    const m = window.mapInstance;
    if (!m) return;

    const targetZoom = zoom ?? m.getZoom();
    const currentZoom = m.getZoom();
    const dist = m.getCenter().distanceTo(L.latLng(latlng));

    const duration = Math.min(2.5, Math.max(0.4, dist / 8000));

    m.flyTo(latlng, targetZoom, {
        animate: true,
        duration: duration,
        easeLinearity: opts.easeLinearity ?? 0.15,
        noMoveStart: opts.noMoveStart ?? false,
        ...opts
    });
}

async function initMap() {
    const data = await getSetvar();
    let defaultCoords = [43.125463, 5.930077];
    let defaultZoom = 13;
    
    if (data && data.view) {
        try {
            const viewConfig = data.view.match(/\[(.*?)\],\s*(\d+)/);
            if (viewConfig && viewConfig.length >= 3) {
                const coords = viewConfig[1].split(',').map(coord => parseFloat(coord.trim()));
                if (coords.length === 2 && coords.every(Number.isFinite) &&
                    Math.abs(coords[0]) <= 90 && Math.abs(coords[1]) <= 180) {
                    defaultCoords = coords;
                    defaultZoom = Number(viewConfig[2]);
                }
            }
        } catch (error) {
            console.error('Erreur parsing des coord gps', error);
        }
    }
    
    // Position scoped per network so each network keeps its own zoom/center.
    const networkId = window.ACTIVE_NETWORK;
    let savedPosition;
    try {
        const globalPosition = !new URLSearchParams(location.search).has('network') && localStorage.getItem('unifiedMapPosition');
        const saved = JSON.parse(globalPosition || readNetworkPreference('mapPosition', networkId) || 'null');
        if (saved?.center?.length === 2 && saved.center.every(Number.isFinite) &&
            Math.abs(saved.center[0]) <= 90 && Math.abs(saved.center[1]) <= 180 && Number.isFinite(saved.zoom)) savedPosition = saved;
    } catch (error) {
        console.warn('Position de carte enregistrée illisible', error);
    }

    if (L) { 
        window.mapInstance = L.map('map', {
            zoomControl: false,
            attributionControl: false,
            zoomSnap: 0,
            zoomDelta: 0.25,
            zoomAnimation: true,
            minZoom: 2,
            maxZoom: 19
        }).setView(
            savedPosition?.center ?? (runningPlugin && !data.view ? [0, 0] : defaultCoords),
            savedPosition?.zoom ?? (runningPlugin && !data.view ? 2 : defaultZoom)
        );
    } 

    L.popup({
        closeButton: false
    });
    if (vehicleTranslateMode) mapInstance.getContainer().classList.add('mbf-translate');

    mapInstance.on('moveend', function() {
        if (isSunOrientationVisible) {
            updateSunOrientation();
        }
    });
    
    mapInstance.on('popupopen', function (e) {
        const popupWrapper = e.popup._wrapper; 
        popupWrapper.classList.remove('popup-zoom-out', 'popup-zoom-in');
        setTimeout(() => {
            popupWrapper.classList.add('popup-zoom-in');
        }, 10); 
    });
    
    mapInstance.on('popupclose', function (e) {
        const popupWrapper = e.popup._wrapper; 
        popupWrapper.classList.remove('popup-zoom-in');
        popupWrapper.classList.add('popup-zoom-out');
        popupWrapper.addEventListener(
            'transitionend',
            () => {
                popupWrapper.classList.remove('popup-zoom-out');
            },
            { once: true }
        );
    });

    applyMapView(window.mapInstance);

    mapInstance.on('locationfound', onLocationFound);
    mapInstance.on('locationerror', onLocationError);

    return mapInstance;
}

let locationMarker = null;
let locationCircle = null;
let isLocating = false;
let watchId = null;

function _maybeShowNearestStopGpsSkeleton() {
    if (document.getElementById('bottom-sheet')?.dataset.stopView === 'true') return;
    if (window._nearestStopState?.nearbyStops?.length) return; 
    if (window._nearestStopState?.dismissed) return;

    _showNearestStopSkeleton();
}

function locateMe() {
    if (!navigator.geolocation) {
        console.warn('La géolocalisation n\'est pas supportée par ce navigateur.');
        return;
    }

    if (isLocating) {
        stopLocating();
        return;
    }

    isLocating = true;
    _maybeShowNearestStopGpsSkeleton();

    watchId = navigator.geolocation.watchPosition(
        (position) => onLocationFound({
            latlng: L.latLng(position.coords.latitude, position.coords.longitude),
            accuracy: position.coords.accuracy
        }),
        (error) => onLocationError({ message: error.message }),
        {
            enableHighAccuracy: true,
            maximumAge: 5000,
            timeout: 10000
        }
    );
}

function stopLocating() {
    if (watchId !== null) {
        navigator.geolocation.clearWatch(watchId);
        watchId = null;
    }
    isLocating = false;

    if (locationMarker) {
        mapInstance.removeLayer(locationMarker);
        locationMarker = null;
    }
    if (locationCircle) {
        mapInstance.removeLayer(locationCircle);
        locationCircle = null;
    }
    _hideNearestStopWidget();
}

window._nearestStopState = {
    lastComputedLatLng: null,
    nearbyStops: [],
    dismissed: false,
    updateThresholdMeters: 120
};
let _nearestStopExpanded = false;

function _findNearestStopCluster(latlng) {
    if (!window._stopClusters || !window._stopClusters.length) return null;
    let best = null, bestDist = Infinity;
    for (const cluster of window._stopClusters) {
        const d = latlng.distanceTo(L.latLng(cluster.lat, cluster.lon));
        if (d < bestDist) { bestDist = d; best = cluster; }
    }
    return best ? { cluster: best, distance: bestDist } : null;
}

async function _findNearestServedStops(latlng, maxResults = 10, maxCandidates = 40) {
    if (!window._stopClusters?.length || maxCandidates <= 0) return [];

    const sorted = [];
    for (const cluster of window._stopClusters) {
        const distance = latlng.distanceTo([cluster.lat, cluster.lon]);
        if (sorted.length >= maxCandidates && distance >= sorted[sorted.length - 1].distance) continue;
        let left = 0, right = sorted.length;
        while (left < right) {
            const middle = (left + right) >>> 1;
            if (sorted[middle].distance <= distance) left = middle + 1;
            else right = middle;
        }
        sorted.splice(left, 0, { cluster, distance });
        if (sorted.length > maxCandidates) sorted.pop();
    }

    const results = [];
    const epoch = networkEpoch;
    const stops = sorted.flatMap(item => item.cluster.stopIds);
    try {
        const departures = await _collectStopDepartures(stops);
        if (epoch !== networkEpoch) return [];
        const passagesByCluster = new Map();
        for (const departure of departures) {
            const cluster = stopClustersById.get(departure.stopId);
            if (!cluster) continue;
            if (!passagesByCluster.has(cluster)) passagesByCluster.set(cluster, Object.create(null));
            addStopPassage(passagesByCluster.get(cluster), departure);
        }
        for (const { cluster, distance } of sorted) {
            const passages = passagesByCluster.get(cluster);
            if (passages) results.push({ cluster, distance, passages });
            if (results.length >= maxResults) break;
        }
    } catch (error) {
        console.warn('Horaires des arrêts proches indisponibles', error);
    }
    return results;
}

function onLocationFound(e) {
    const radius = e.accuracy;
    const latlng = e.latlng;

    if (locationCircle) {
        locationCircle.setLatLng(latlng).setRadius(radius);
    } else {
        locationCircle = L.circle(latlng, {
            radius: radius,
            color: '#4A90E2',
            fillColor: '#4A90E2',
            fillOpacity: 0.15,
            weight: 1
        }).addTo(mapInstance);
    }

    if (locationMarker) {
        locationMarker.setLatLng(latlng);
    } else {
        const locationIcon = L.divIcon({
            className: '',
            html: `
                <div style="
                    width: 18px;
                    height: 18px;
                    background: #4A90E2;
                    border: 3px solid white;
                    border-radius: 50%;
                    box-shadow: 0 0 6px rgba(0,0,0,0.4);
                    position: relative;
                ">
                    <div style="
                        position: absolute;
                        inset: -6px;
                        border-radius: 50%;
                        background: rgba(74, 144, 226, 0.25);
                        animation: pulse 2s infinite;
                    "></div>
                </div>
            `,
            iconSize: [18, 18],
            iconAnchor: [9, 9]
        });

        locationMarker = L.marker(latlng, { icon: locationIcon, zIndexOffset: 1000 })
            .addTo(mapInstance);

        smoothFlyTo(latlng, Math.max(mapInstance.getZoom(), 16), { easeLinearity: 0.1 });
    }

    _updateNearestStopWidget(e.latlng);
}

async function _updateNearestStopWidget(latlng, force = false) {
    const state = window._nearestStopState;
    const showingStop = () => document.getElementById('bottom-sheet')?.dataset.stopView === 'true';
    if (showingStop() || !window._stopClusters?.length) return;
    if (!force && state.lastComputedLatLng &&
        latlng.distanceTo(state.lastComputedLatLng) < state.updateThresholdMeters && state.nearbyStops.length) return;
    if (state.pending) {
        state.queuedLocation = latlng;
        return;
    }

    state.lastComputedLatLng = latlng;
    if (!state.nearbyStops.length && !state.dismissed) _showNearestStopSkeleton();

    const pending = state.pending = _findNearestServedStops(latlng, 10, 40);
    const served = await pending;
    if (state.pending !== pending) return;
    state.pending = null;
    const queued = state.queuedLocation;
    state.queuedLocation = null;
    if (showingStop()) return;

    if (served.length) {
        const previousClosest = state.nearbyStops[0]?.cluster?.name;
        if (previousClosest !== served[0].cluster.name) state.dismissed = false;
        state.nearbyStops = served;
        _renderNearestStopWidget();
    } else {
        _hideNearestStopWidget();
    }
    if (queued) void _updateNearestStopWidget(queued, true);
}

function onLocationError(e) {
    console.error('Erreur de géolocalisation :', e.message);
    isLocating = false;
    _hideNearestStopWidget();
}

function locateUser() {
    if (!map) return;
    
    locateMe();
}



const sunOverlay = document.getElementById('sun-overlay');
    let isSunOrientationVisible = false; 

    function updateSunOrientation(date = new Date()) {
        sunOverlay.innerHTML = '';

        const center = map.getCenter();
        const centerLat = center.lat;
        const centerLon = center.lng;

        const sunTimes = SunCalc.getTimes(date, centerLat, centerLon);
        const sunrise = sunTimes.sunrise;
        const sunset = sunTimes.sunset;

        const mapSize = map.getSize();
        const centerPoint = {
            x: mapSize.x / 2,
            y: mapSize.y / 2
        };

        const currentTime = new Date(sunrise);
        const radius = Math.min(mapSize.x, mapSize.y) * 0.4; 

        while (currentTime <= sunset) {
            const sunPosition = SunCalc.getPosition(currentTime, centerLat, centerLon);
            
            const azimuthDegrees = sunPosition.azimuth * (180 / Math.PI);
            const angleRad = (azimuthDegrees + 90) * (Math.PI / 180); 

            const endX = centerPoint.x + radius * Math.cos(angleRad);
            const endY = centerPoint.y + radius * Math.sin(angleRad);

            const hourColor = getColorForTime();

            const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
            line.setAttribute('x1', centerPoint.x);
            line.setAttribute('y1', centerPoint.y);
            line.setAttribute('x2', endX);
            line.setAttribute('y2', endY);
            line.setAttribute('stroke', hourColor);
            line.setAttribute('stroke-width', '2');
            line.classList.add('sun-line');
            sunOverlay.appendChild(line);

            const hourCircle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
            hourCircle.setAttribute('cx', endX);
            hourCircle.setAttribute('cy', endY);
            hourCircle.setAttribute('r', '25');
            hourCircle.setAttribute('fill', hourColor);

            const hourText = document.createElementNS("http://www.w3.org/2000/svg", "text");
            hourText.setAttribute('x', endX);
            hourText.setAttribute('y', endY);
            hourText.setAttribute('text-anchor', 'middle');
            hourText.setAttribute('dy', '.3em');
            hourText.setAttribute('fill', 'white');
            hourText.setAttribute('font-size', '18');
            hourText.textContent = currentTime.getHours();

            sunOverlay.appendChild(hourCircle);
            sunOverlay.appendChild(hourText);

            currentTime.setHours(currentTime.getHours() + 1);
        }

        const now = new Date();
        if (now >= sunrise && now <= sunset) {
            const nowSunPosition = SunCalc.getPosition(now, centerLat, centerLon);
            const nowAzimuthDegrees = nowSunPosition.azimuth * (180 / Math.PI);
            const nowAngleRad = (nowAzimuthDegrees + 90) * (Math.PI / 180); 

            const nowEndX = centerPoint.x + radius * Math.cos(nowAngleRad);
            const nowEndY = centerPoint.y + radius * Math.sin(nowAngleRad);

            const nowLine = document.createElementNS("http://www.w3.org/2000/svg", "line");
            nowLine.setAttribute('x1', centerPoint.x);
            nowLine.setAttribute('y1', centerPoint.y);
            nowLine.setAttribute('x2', nowEndX);
            nowLine.setAttribute('y2', nowEndY);
            nowLine.setAttribute('stroke', 'black');
            nowLine.setAttribute('stroke-width', '4');
            sunOverlay.appendChild(nowLine);
        }
    }

    function getColorForTime() {
        return 'black'; 
    }

function toggleSunOrientation(forceState) {
    if (forceState !== undefined) {
        isSunOrientationVisible = forceState;
    } else {
        isSunOrientationVisible = !isSunOrientationVisible;
    }
    
    if (isSunOrientationVisible) {
        sunOverlay.style.opacity = 1; 
        updateSunOrientation();
        window.nearbyVehiclesControl?.show();
        window.nearbyVehiclesControl?.collapse();
    } else {
        sunOverlay.style.opacity = 0; 
        setTimeout(() => sunOverlay.innerHTML = '', 500); 
        window.nearbyVehiclesControl?.hide();
    }
}


let lineColors = Object.create(null);
let lineName = Object.create(null);
let stopIds = [];
let stopNameMap = Object.create(null);
let selectedLine = null;
let geoJsonLines = [];
const routeBoundsById = new Map();
const transitCore = { routes: Object.create(null), stops: Object.create(null) };
const networkKey = MultiNetwork.key;
const splitNetworkKey = MultiNetwork.split;
let networkManager;
let visibleNetworkIds = new Set();
const networkName = id => networkManager?.entries.get(id)?.name || id || '';
const networkOf = value => splitNetworkKey(value)[0];
const rawId = value => splitNetworkKey(value)[1];
let explicitNetwork;

function networkAsset(id, path) {
    return /^(https?:)?\/\//i.test(path) || path.startsWith('networks/')
        ? path : 'networks/' + encodeURIComponent(id) + '/' + path.replace(/^\.?\//, '');
}

function escapeTransitHtml(value) {
    const chars = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return String(value ?? '').replace(/[&<>"']/g, char => chars[char]);
}

let VehicleMapMarker;

// Vehicle icons are positioned with the CSS `translate` property when available: the pulse animation can then run
// on the same composited element (one compositor layer per vehicle instead of three) and Leaflet never rewrites
// `transform`. Older engines keep Leaflet's translate3d positioning and the inner animated element.
const vehicleTranslateMode = typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('translate', '1px 1px');

// Every DOM write in a frame costs a style, paint and compositing pass whatever the number of icons touched.
// The prediction frame therefore writes vehicle icons in batches: at once when a vehicle moved a visible step
// (VEHICLE_ICON_URGENT_PX), otherwise at most every VEHICLE_WRITE_INTERVAL ms, and a
// batch flushes every drift above the sub-pixel noise floor (see renderPredictionFrame).
const VEHICLE_ICON_URGENT_PX = 0.75;
const VEHICLE_ICON_PIXEL_STEP = 0.1;
const VEHICLE_ARROW_DEGREE_STEP = 0.5;
const VEHICLE_WRITE_INTERVAL = 100;
// Write frame mode: true flushes every pending drift, 'urgent' writes only vehicles past the visible step.
let vehicleWriteFrame = true;

// Whether a vehicle icon displayed at `last` must be written at `point` in the current write frame.
function vehicleIconWriteDue(last, point, force) {
    if (force || !last) return true;
    const step = vehicleWriteFrame === true ? VEHICLE_ICON_PIXEL_STEP : vehicleWriteFrame ? VEHICLE_ICON_URGENT_PX : Infinity;
    return Math.abs(last.x - point.x) >= step || Math.abs(last.y - point.y) >= step;
}

function placeVehicleCanvasPoint(marker, point, force) {
    if (!vehicleIconWriteDue(marker._canvasPoint, point, force)) return false;
    marker._canvasPoint = point;
    return true;
}

function placeVehicleIcon(icon, point, force) {
    if (!vehicleIconWriteDue(icon._leaflet_pos, point, force)) return false;
    if (!vehicleTranslateMode) {
        L.DomUtil.setPosition(icon, point);
        return true;
    }
    icon._leaflet_pos = point;
    icon.style.translate = point.x + 'px ' + point.y + 'px';
    return true;
}

// Detached icon elements kept for vehicles that left the viewport, so a pan does not rebuild their DOM.
const detachedVehicleIcons = new Set();
const MAX_DETACHED_VEHICLE_ICONS = 320;

function dropDetachedVehicleIcon(marker) {
    marker._detachedIcon = null;
    detachedVehicleIcons.delete(marker);
}

function keepDetachedVehicleIcon(marker, icon) {
    marker._detachedIcon = icon;
    detachedVehicleIcons.add(marker);
    if (detachedVehicleIcons.size > MAX_DETACHED_VEHICLE_ICONS) {
        dropDetachedVehicleIcon(detachedVehicleIcons.values().next().value);
    }
}

// Each pulsing icon is a compositing layer of its own (and forces the icons it overlaps into layers too). With
// hundreds of vehicles on screen that layer explosion exhausts the memory iOS grants to WebKit and the page is
// killed, so dense views keep the icons static. The gap between the two limits avoids toggling back and forth.
const DENSE_VEHICLE_ICONS_ON = 250;
const DENSE_VEHICLE_ICONS_OFF = 200;
let denseVehicleIcons = false;

function updateDenseVehicleIcons() {
    const count = markerPool.mounted.size;
    const dense = count > (denseVehicleIcons ? DENSE_VEHICLE_ICONS_OFF : DENSE_VEHICLE_ICONS_ON);
    if (dense === denseVehicleIcons || !map) return;
    denseVehicleIcons = dense;
    map.getContainer().classList.toggle('mbf-dense-vehicles', dense);
    vehicleCanvas.setActive(dense);
}

// Dense views draw their static vehicle icons on one canvas instead of one DOM element each. As elements, every
// batch of moved icons made Chromium layerize and raster the whole marker pane again (WebKit: composite it), a cost
// that grows with the number of icons displayed whatever the number that moved: 0.9 s of CPU per second for 1 000
// vehicles and 14 frames per second while panning 500 in tests/map-perf-bench.cjs. The canvas is redrawn in one
// pass per batch of writes from sprites of the same shapes. The vehicle under the pointer and the one whose popup is
// open keep their DOM element, so hover effects and the code reading the open vehicle's icon see the same markup.
// Positions, write thresholds and drawing order are those of the DOM icons (see VehicleMapMarker).
const VEHICLE_CANVAS_PADDING = 48;
// Sprite boxes in CSS pixels around the circle centre, which is also the arrow's pivot (2 px right of and below the
// marker's anchor in vehicleIcon). The arrow sprite points right, as the SVG arrow before its rotation.
const VEHICLE_SPRITE_CIRCLE = { x: -9, y: -9, width: 18, height: 18 };
const VEHICLE_SPRITE_ARROW = { x: 0, y: -9, width: 12.5, height: 18 };
const VEHICLE_SPRITE_OVERSAMPLE = 2;

const vehicleCanvas = {
    active: false,
    map: null,
    markers: new Set(),
    drawn: [],
    element: null,
    context: null,
    origin: null,
    width: 0,
    height: 0,
    ratio: 0,
    dirty: false,
    queued: false,
    animation: null,
    sprites: new Map(),
    hovered: null,
    listeners: null,
    claimed: new WeakSet(),
    paneOrder: new WeakMap(),

    setActive(active) {
        if (active === this.active) return;
        this.active = active;
        if (active) this.attach();
        for (const marker of active ? [...markerPool.mounted] : [...this.markers]) syncVehicleRenderer(marker);
        if (!active) {
            this.setHovered(null);
            this.detach();
            this.release();
        }
    },

    attach() {
        if (this.map === map) return;
        this.detach();
        const activeMap = this.map = map;
        const container = activeMap.getContainer();
        // Native events given to a canvas icon stop there for Leaflet (its container and canvas renderers dispatch
        // through _fireDOMEvent), as events of a DOM icon stop at its marker; the page's own listeners still get them.
        const fire = activeMap._fireDOMEvent;
        const listeners = this.listeners = {
            container,
            fire,
            dispatch(event, type, targets) {
                if (!vehicleCanvas.claimed.has(event)) fire.call(this, event, type, targets);
            },
            pointer: event => this.onPointer(event),
            move: event => this.onMouseMove(event),
            leave: () => this.setHovered(null),
            view: () => this.invalidate(),
            // Markers redraw the canvas themselves when they move (zoom included); the map only matters when the
            // view leaves the area drawn.
            pan: () => { if (!this.covers()) this.invalidate(); }
        };
        activeMap._fireDOMEvent = listeners.dispatch;
        container.addEventListener('click', listeners.pointer, true);
        container.addEventListener('mousemove', listeners.move, { capture: true, passive: true });
        container.addEventListener('mouseleave', listeners.leave);
        activeMap.on('viewreset resize', listeners.view);
        activeMap.on('move moveend zoomend', listeners.pan);
    },

    detach() {
        const listeners = this.listeners;
        if (!listeners) return;
        if (this.map._fireDOMEvent === listeners.dispatch) delete this.map._fireDOMEvent;
        listeners.container.removeEventListener('click', listeners.pointer, true);
        listeners.container.removeEventListener('mousemove', listeners.move, true);
        listeners.container.removeEventListener('mouseleave', listeners.leave);
        this.map.off('viewreset resize', listeners.view);
        this.map.off('move moveend zoomend', listeners.pan);
        this.listeners = this.map = null;
    },

    add(marker) {
        this.markers.add(marker);
        this.invalidate();
    },

    remove(marker) {
        if (this.markers.delete(marker)) this.invalidate();
    },

    // Writes of one task (a prediction frame, a zoom, a feed) end in a single redraw before the next paint.
    invalidate() {
        this.dirty = true;
        if (this.queued) return;
        this.queued = true;
        queueMicrotask(() => this.flush());
    },

    flush() {
        this.queued = false;
        if (this.dirty) this.draw();
    },

    // Whether the canvas still covers the view and the icons reaching into it (up to 15 px from their anchor).
    covers() {
        if (!this.origin || !map) return false;
        const topLeft = map.containerPointToLayerPoint([0, 0]);
        const size = map.getSize();
        return topLeft.x - 16 >= this.origin.x && topLeft.y - 16 >= this.origin.y &&
            topLeft.x + size.x + 16 <= this.origin.x + this.width && topLeft.y + size.y + 16 <= this.origin.y + this.height;
    },

    release() {
        if (!this.element) return;
        // A zero-sized canvas gives its backing store back at once instead of at the next collection.
        this.element.width = this.element.height = 0;
        this.element.remove();
        this.element = this.context = this.origin = null;
        this.width = this.height = this.ratio = 0;
        this.drawn.length = 0;
    },

    draw() {
        this.dirty = false;
        const activeMap = map;
        if (!activeMap || !this.markers.size) {
            this.release();
            return;
        }
        const pane = activeMap.getPane('markerPane');
        if (!this.element || this.element.parentNode !== pane) {
            this.release();
            const element = this.element = L.DomUtil.create('canvas', 'mbf-vehicle-canvas', pane);
            // Under every DOM marker of the pane (Leaflet gives its canvases z-index 100) and transparent to the
            // pointer: hit testing follows the icons' shapes (onPointer, onMouseMove).
            element.style.zIndex = '-2147483647';
            element.style.pointerEvents = 'none';
            this.context = element.getContext('2d');
        }
        const size = activeMap.getSize();
        const ratio = window.devicePixelRatio || 1;
        const width = size.x + 2 * VEHICLE_CANVAS_PADDING, height = size.y + 2 * VEHICLE_CANVAS_PADDING;
        if (width !== this.width || height !== this.height || ratio !== this.ratio) {
            if (ratio !== this.ratio) this.sprites.clear();
            this.width = width;
            this.height = height;
            this.ratio = ratio;
            this.element.width = Math.round(width * ratio);
            this.element.height = Math.round(height * ratio);
            this.element.style.width = width + 'px';
            this.element.style.height = height + 'px';
        }
        const origin = activeMap.containerPointToLayerPoint([-VEHICLE_CANVAS_PADDING, -VEHICLE_CANVAS_PADDING]).round();
        if (!this.origin || !origin.equals(this.origin)) {
            this.origin = origin;
            L.DomUtil.setPosition(this.element, origin);
        }
        const context = this.context;
        context.setTransform(1, 0, 0, 1, 0, 0);
        context.clearRect(0, 0, this.element.width, this.element.height);
        const drawn = this.drawn;
        drawn.length = 0;
        const left = origin.x - 16, top = origin.y - 16, right = origin.x + width + 16, bottom = origin.y + height + 16;
        for (const marker of this.markers) {
            const point = marker._canvasPoint;
            if (!point || marker._predictionOffscreen || point.x < left || point.x > right || point.y < top || point.y > bottom) continue;
            // The DOM icons' order: z-index from the rounded layer y (lower on screen in front), then insertion order.
            marker._canvasZ = Math.round(point.y) + marker.options.zIndexOffset;
            drawn.push(marker);
        }
        drawn.sort((a, b) => a._canvasZ - b._canvasZ);
        const now = performance.now();
        let animating = false;
        for (const marker of drawn) {
            const sprite = vehicleSprite(marker._lineColor, ratio);
            const unit = 1 / sprite.scale;
            const x = (marker._canvasPoint.x + 2 - origin.x) * ratio, y = (marker._canvasPoint.y + 2 - origin.y) * ratio;
            context.setTransform(ratio, 0, 0, ratio, x, y);
            context.drawImage(sprite.circle, VEHICLE_SPRITE_CIRCLE.x, VEHICLE_SPRITE_CIRCLE.y, sprite.circle.width * unit, sprite.circle.height * unit);
            const arrow = marker._canvasArrow;
            if (!arrow) continue;
            let angle = arrow.to, visible = arrow.visible;
            const progress = (now - arrow.start) / VEHICLE_ARROW_TRANSITION_MS;
            if (progress < 1) {
                angle = arrow.from + (arrow.to - arrow.from) * standardEase(progress);
                visible ||= arrow.fromVisible;
                animating = true;
            }
            if (!visible) continue;
            const radians = (angle - 90) * Math.PI / 180;
            const cos = Math.cos(radians) * ratio, sin = Math.sin(radians) * ratio;
            context.setTransform(cos, sin, -sin, cos, x, y);
            context.drawImage(sprite.arrow, VEHICLE_SPRITE_ARROW.x, VEHICLE_SPRITE_ARROW.y, sprite.arrow.width * unit, sprite.arrow.height * unit);
        }
        if (animating && this.animation == null) {
            this.animation = requestAnimationFrame(() => {
                this.animation = null;
                this.invalidate();
            });
        }
    },

    // Topmost canvas icon at a layer point.
    pick(point) {
        for (let index = this.drawn.length - 1; index >= 0; index--) {
            const marker = this.drawn[index];
            if (marker._canvasDrawn && marker._map && vehicleIconHit(marker, point, 1, 0)) return marker;
        }
        return null;
    },

    // Whether the canvas lies over an event target: the map itself or a pane under the marker pane.
    isBelow(target) {
        const activeMap = map;
        if (!activeMap || !(target instanceof Element)) return false;
        const container = activeMap.getContainer(), mapPane = activeMap.getPane('mapPane'), markerPane = activeMap.getPane('markerPane');
        if (target === container || target === mapPane) return true;
        let element = target;
        while (element && element.parentElement !== mapPane) {
            if (element === container) return false;
            element = element.parentElement;
        }
        return Boolean(element) && element !== markerPane && this.paneZ(element) < this.paneZ(markerPane);
    },

    paneZ(pane) {
        let z = this.paneOrder.get(pane);
        if (z === undefined) this.paneOrder.set(pane, z = parseInt(getComputedStyle(pane).zIndex, 10) || 0);
        return z;
    },

    // Clicks on a canvas icon go to its marker as they would from its DOM element: layers under it never see them, and
    // a click ending a drag of the map does nothing (Map._findEventTargets). The marker listens to no other mouse
    // event, which reaches the map from the element as from the canvas.
    onPointer(event) {
        if (!this.active || !map || !this.drawn.length || !this.isBelow(event.target)) return;
        const marker = this.pick(map.mouseEventToLayerPoint(event));
        if (!marker?.listens(event.type, true)) return;
        this.claimed.add(event);
        if (!map._draggableMoved(marker)) this.listeners.fire.call(map, event, event.type, [marker]);
    },

    // The icon under the pointer gets its DOM element back for the CSS :hover effects (also left by a tap, as on
    // the DOM icons). It keeps it while the pointer stays within 1 px of its shapes, scaled by :hover.
    onMouseMove(event) {
        if (!this.active || !map) return;
        const point = map.mouseEventToLayerPoint(event);
        const hovered = this.hovered;
        if (hovered?._map && vehicleIconHit(hovered, point, hovered._canvasDrawn ? 1 : 1.2, 1)) return;
        this.setHovered(this.drawn.length && this.isBelow(event.target) ? this.pick(point) : null);
    },

    setHovered(marker) {
        const previous = this.hovered;
        if (previous === marker) return;
        this.hovered = marker;
        if (marker) {
            clearTimeout(marker._hoverRelease);
            marker._hoverRelease = null;
            pinVehicleDom(marker, 'hover', true);
        }
        if (previous) {
            // The element first eases back from its :hover state (0.3 s transition), as it would have.
            clearTimeout(previous._hoverRelease);
            previous._hoverRelease = setTimeout(() => {
                previous._hoverRelease = null;
                if (this.hovered !== previous) pinVehicleDom(previous, 'hover', false);
            }, 350);
        }
    }
};

// Sprites of vehicleIcon's static markup for one colour, drawn at twice the device resolution.
function vehicleSprite(color, ratio) {
    let sprite = vehicleCanvas.sprites.get(color);
    if (sprite) return sprite;
    if (vehicleCanvas.sprites.size >= 256) vehicleCanvas.sprites.clear();
    const scale = ratio * VEHICLE_SPRITE_OVERSAMPLE;
    const lighter = adjustBrightness(color, 30), darker = adjustBrightness(color, -20);
    const layer = box => {
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(box.width * scale);
        canvas.height = Math.ceil(box.height * scale);
        const context = canvas.getContext('2d');
        context.setTransform(scale, 0, 0, scale, -box.x * scale, -box.y * scale);
        return [canvas, context];
    };
    // The span: 12 px circle with a 2 px white border, its 135° gradient across the padding box.
    const [circle, disc] = layer(VEHICLE_SPRITE_CIRCLE);
    const fill = disc.createLinearGradient(-6, -6, 6, 6);
    fill.addColorStop(0, lighter);
    fill.addColorStop(0.5, color);
    fill.addColorStop(1, darker);
    disc.beginPath();
    disc.arc(0, 0, 8, 0, 2 * Math.PI);
    disc.fillStyle = fill;
    disc.fill();
    disc.beginPath();
    disc.arc(0, 0, 7, 0, 2 * Math.PI);
    disc.lineWidth = 2;
    disc.strokeStyle = '#fff';
    disc.stroke();
    // The SVG arrow: a 16 px box at (-2, -8) from the pivot with a 24-unit viewBox.
    const [arrow, chevron] = layer(VEHICLE_SPRITE_ARROW);
    chevron.transform(2 / 3, 0, 0, 2 / 3, -2, -8);
    chevron.lineCap = chevron.lineJoin = 'round';
    const path = offset => {
        chevron.beginPath();
        chevron.moveTo(8 + offset, 4 + offset);
        chevron.lineTo(16 + offset, 12 + offset);
        chevron.lineTo(8 + offset, 20 + offset);
    };
    path(1);
    chevron.lineWidth = 5;
    chevron.strokeStyle = 'rgba(0, 0, 0, 0.3)';
    chevron.stroke();
    path(0);
    chevron.lineWidth = 6;
    chevron.strokeStyle = '#fff';
    chevron.stroke();
    // objectBoundingBox gradient from the path's box corner (8, 4) to (16, 20): its isolines follow that diagonal,
    // which a user-space gradient along (12.8, 6.4) reproduces.
    const stroke = chevron.createLinearGradient(8, 4, 20.8, 10.4);
    stroke.addColorStop(0, lighter);
    stroke.addColorStop(1, darker);
    chevron.lineWidth = 3;
    chevron.strokeStyle = stroke;
    chevron.stroke();
    sprite = { circle, arrow, scale };
    vehicleCanvas.sprites.set(color, sprite);
    return sprite;
}

// The DOM arrow rotates with a CSS transition when positions are not predicted (--mbf-arrow-transition).
const VEHICLE_ARROW_TRANSITION_MS = 400;

// CSS cubic-bezier(0.4, 0, 0.2, 1) at a time fraction.
function standardEase(fraction) {
    let t = fraction;
    for (let step = 0; step < 8; step++) {
        const error = ((1.6 * t - 1.8) * t + 1.2) * t - fraction;
        if (Math.abs(error) < 1e-6) break;
        t -= error / ((4.8 * t - 3.6) * t + 1.2);
    }
    t = Math.min(1, Math.max(0, t));
    return (3 - 2 * t) * t * t;
}

// The canvas counterpart of the arrow writes in updateVehicleBearing: same thresholds, the transform's angle
// ((bearing ?? 0) - 90°) and its visibility, both animated as by the CSS transition when it applies.
function setVehicleCanvasBearing(marker, bearing) {
    const visible = Number.isFinite(bearing);
    if (marker._paintedBearingPointer === vehicleCanvas && Number.isFinite(marker._displayBearing) && visible &&
        !(vehicleWriteFrame === true && Math.abs(bearing - marker._displayBearing) >= VEHICLE_ARROW_DEGREE_STEP)) return;
    const angle = visible ? bearing : 0;
    const now = performance.now();
    const previous = marker._paintedBearingPointer === vehicleCanvas ? marker._canvasArrow : null;
    let from = angle, fromVisible = visible, start = -Infinity;
    if (previous && !vehiclePrediction) {
        const progress = (now - previous.start) / VEHICLE_ARROW_TRANSITION_MS;
        from = progress < 1 ? previous.from + (previous.to - previous.from) * standardEase(progress) : previous.to;
        fromVisible = previous.visible || (progress < 1 && previous.fromVisible);
        if (from !== angle || fromVisible !== visible) start = now;
    }
    marker._canvasArrow = { from, to: angle, fromVisible, visible, start };
    marker._paintedBearingPointer = vehicleCanvas;
    marker._displayBearing = bearing;
    vehicleCanvas.invalidate();
}

// Whether a layer point falls on a vehicle icon: its circle (8 px radius around the pivot) or the white stroke of
// its arrow (2 px around the chevron (3.33, ±5.33) → (8.67, 0) before rotation). The hovered DOM icon is scaled.
function vehicleIconHit(marker, point, scale, margin) {
    const anchor = marker._icon?._leaflet_pos ?? marker._canvasPoint;
    if (!anchor) return false;
    const dx = (point.x - anchor.x - 2) / scale, dy = (point.y - anchor.y - 2) / scale;
    const reach = margin / scale;
    if (dx * dx + dy * dy <= (8 + reach) * (8 + reach)) return true;
    const bearing = marker._canvasDrawn ? (marker._canvasArrow?.visible ? marker._canvasArrow.to : null) : marker._displayBearing;
    if (!Number.isFinite(bearing)) return false;
    const radians = (bearing - 90) * Math.PI / 180, cos = Math.cos(radians), sin = Math.sin(radians);
    const x = dx * cos + dy * sin, y = Math.abs(dy * cos - dx * sin);
    const ax = 10 / 3, ay = 16 / 3, vx = 26 / 3 - ax, vy = -ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / (vx * vx + vy * vy)));
    return Math.hypot(x - ax - t * vx, y - ay - t * vy) <= 2 + reach;
}

// A mounted vehicle drawn on the canvas or by its own element (dense view or not, pointer, open popup).
function pinVehicleDom(marker, reason, pinned) {
    const pins = marker._domPins ??= new Set();
    if (pinned) pins.add(reason);
    else pins.delete(reason);
    syncVehicleRenderer(marker);
}

// Moves a mounted vehicle between the canvas and its DOM element in place: a remount would close its popup and
// replay the add/remove bookkeeping.
function syncVehicleRenderer(marker) {
    if (!marker._map) return;
    const canvas = vehicleCanvas.active && !marker._domPins?.size;
    if (canvas === Boolean(marker._canvasDrawn)) return;
    const bearing = marker._displayBearing;
    if (canvas) {
        const icon = marker._icon;
        const point = icon?._leaflet_pos ?? null;
        L.Marker.prototype._removeIcon.call(marker);
        if (icon) keepDetachedVehicleIcon(marker, icon);
        marker._bearingIcon = marker._bearingPointer = marker._paintedBearingPointer = marker._canvasArrow = null;
        marker._canvasDrawn = true;
        marker._canvasPoint = point;
        vehicleCanvas.add(marker);
        if (!point) marker.update();
        setVehicleCanvasBearing(marker, bearing);
        return;
    }
    vehicleCanvas.remove(marker);
    marker._canvasDrawn = false;
    marker._canvasPoint = marker._canvasArrow = marker._paintedBearingPointer = null;
    const pooled = marker._detachedIcon;
    if (pooled) {
        dropDetachedVehicleIcon(marker);
        marker._icon = pooled;
    }
    marker._initIcon();
    // Positioned before a pooled element is attached again, so the write is not skipped as a sub-pixel drift.
    marker.update();
    const icon = marker._icon;
    if (!icon) return;
    if (!icon.isConnected) marker.getPane().appendChild(icon);
    icon.classList.toggle('vehicle-prediction-offscreen', Boolean(marker._predictionOffscreen));
    updateVehicleBearing(marker, bearing);
}

function createVehicleMapMarker(latitude, longitude) {
    if (!VehicleMapMarker) {
        VehicleMapMarker = L.Marker.extend({
            onAdd(activeMap) {
                this.options.icon = vehicleIcon(this._lineColor);
                // A canvas icon is visible at once, as a new DOM element without the offscreen class.
                const canvas = vehicleCanvas.active && !this._domPins?.size;
                if (canvas) this._predictionOffscreen = false;
                const pooled = !canvas && this._detachedIcon;
                if (pooled) {
                    dropDetachedVehicleIcon(this);
                    pooled.classList.remove('vehicle-prediction-offscreen');
                    this._predictionOffscreen = false;
                    this._icon = pooled;
                }
                L.Marker.prototype.onAdd.call(this, activeMap);
                // Leaflet only appends icons it created; a pooled element must be attached again.
                if (this._icon && !this._icon.isConnected) this.getPane().appendChild(this._icon);
                return this;
            },
            onRemove(activeMap) {
                const icon = this._icon;
                L.Marker.prototype.onRemove.call(this, activeMap);
                if (icon) keepDetachedVehicleIcon(this, icon);
            },
            // Dense views: no element, the marker is drawn on vehicleCanvas (see syncVehicleRenderer).
            _initIcon() {
                if (!vehicleCanvas.active || this._domPins?.size) return L.Marker.prototype._initIcon.call(this);
                this._canvasDrawn = true;
                vehicleCanvas.add(this);
            },
            _removeIcon() {
                if (!this._canvasDrawn) return L.Marker.prototype._removeIcon.call(this);
                this._canvasDrawn = false;
                this._canvasPoint = null;
                vehicleCanvas.remove(this);
            },
            openPopup(latlng) {
                if (this._map && !this.getPopup()) this.bindPopup(L.popup());
                return L.Marker.prototype.openPopup.call(this, latlng);
            },
            setLatLng(position) {
                const stats = vehiclePrediction?.metrics ? this._predictionStats : null;
                const before = stats ? this.getLatLng() : null;
                const source = stats ? stats.writing ?? 'écriture externe' : null;
                if (stats) stats.source = source;
                const previous = this._latlng;
                this._latlng = L.latLng(position);
                this.update();
                if (this.minimalPopup) this.minimalPopup.setLatLng(this._latlng);
                // Bound popups follow through Leaflet's own 'move' listener; skip the event allocation otherwise.
                if (this.listens('move')) this.fire('move', { oldLatLng: previous, latlng: this._latlng });
                if (stats) recordVehiclePositionTrace(this, 'setLatLng', before, source);
                return this;
            },
            update() {
                if (this._canvasDrawn && this._map) {
                    // The points Leaflet and the branch below give the DOM icon.
                    this._setPos(vehiclePrediction && !this._map._animatingZoom
                        ? this._map.project(this._latlng).subtract(this._map.getPixelOrigin())
                        : this._map.latLngToLayerPoint(this._latlng).round());
                    return this;
                }
                if (!vehiclePrediction || !this._icon || !this._map || this._map._animatingZoom) {
                    return L.Marker.prototype.update.call(this);
                }
                // Leaflet rounds layer coordinates. Keep fractional pixels for moving icons only.
                this._setPos(this._map.project(this._latlng).subtract(this._map.getPixelOrigin()));
                return this;
            },
            // setLatLng with the layer point already projected by the prediction frame.
            _paintPose(latlng, point) {
                const previous = this._latlng;
                this._latlng = latlng;
                if ((this._icon || this._canvasDrawn) && this._map && !this._map._animatingZoom) this._setPos(point);
                else this.update();
                if (this.minimalPopup) this.minimalPopup.setLatLng(latlng);
                if (this.listens('move')) this.fire('move', { oldLatLng: previous, latlng });
            },
            _setPos(point) {
                if (this._canvasDrawn) {
                    if (placeVehicleCanvasPoint(this, point, !this._map || this._map._animatingZoom)) vehicleCanvas.invalidate();
                    return;
                }
                const icon = this._icon;
                // Zoom animations and view resets move every icon; sub-pixel drifts of a moving vehicle can wait.
                if (icon && !placeVehicleIcon(icon, point, !this._map || this._map._animatingZoom || !icon.isConnected)) return;
                if (this._shadow) L.DomUtil.setPosition(this._shadow, point);
                const zIndex = Math.round(point.y) + this.options.zIndexOffset;
                // Rewriting an identical z-index still costs a style invalidation on some engines.
                if (zIndex !== this._zIndex || (icon && icon.style.zIndex === '')) {
                    this._zIndex = zIndex;
                    this._resetZIndex();
                }
            }
        });
        Object.defineProperties(VehicleMapMarker.prototype, {
            _journeyStops: { get() {
                return this._resolvedJourney.journey.stops.map(stop => ({ ...stop, stopId: networkKey(this._network, stop.stopId) }));
            } },
            _nextStops: { get() { return upcomingVehicleStops(this); } }
        });
    }
    return new VehicleMapMarker([latitude, longitude]).on(vehicleMarkerEvents);
}

// Keep one Leaflet marker for each active vehicle.
const markerPool = {
    active: new Map(),
    mounted: new Set(),

    acquire(id, lat, lon) {
        const marker = createVehicleMapMarker(lat, lon);
        marker.id = id;
        this.active.set(id, marker);
        return marker;
    },

    release(id) {
        const marker = this.active.get(id);
        if (!marker) return;
        this.active.delete(id);
        recordVehiclePositionTrace(marker, 'destruction');
        vehiclePrediction?.engine.remove(id);
        vehiclePrediction?.rendering.delete(marker);
        vehiclePrediction?.parked.delete(marker);
        AnimationManager.cancelAnimation(id);
        removeMinimalTooltip(marker);
        marker.closePopup();
        marker.unbindPopup();
        map.removeLayer(marker);
        marker.off();
        dropDetachedVehicleIcon(marker);
    },

    get(id) { return this.active.get(id); },
    has(id) { return this.active.has(id); },
    clear() {
        for (const id of this.active.keys()) this.release(id);
    }
};

function showLoadingScreen() {
    const loadingScreen = document.getElementById('loading-screen');
    loadingScreen.style.display = 'flex';
}

const LOADING_SCREEN_MAP_TIMEOUT_MS = 3000;
let endInitialBasemapWait;
const initialBasemapWait = new Promise(resolve => { endInitialBasemapWait = resolve; });

let globalStopSpinner = null;
let HorairesCharges = false;

function showUpdatePopupPourHoraires() {
    const network = contextualDetailNetwork()?.id || window.ACTIVE_NETWORK;
    const query = new URLSearchParams({ lang: window.i18n?.currentLang || 'fr', network });
    window.open('schedule.html?' + query, '_blank');
}

function showUpdatePopupLocalBus(link) {
    const popup = document.getElementById('update-popup');
    networkManager?.pin('webview', null);
    const boutonFermer = document.getElementById('close-popup');
    boutonFermer.style.display = 'none';
    const iframe = document.getElementById('webview-frame');
    iframe.hidden = false;
    const currentLang = i18n.currentLang;
    const hasParams = link.includes('?');
    const langParam = `lang=${currentLang}`;
    popup.classList.remove('closepop');


    const popupContent = document.querySelector('.popup-content');
    popupContent.style.position = 'relative';
    
    if (hasParams) {
        iframe.src = `${link}&${langParam}`;
    } else {
        iframe.src = `${link}?${langParam}`;
    }
    
    
    
    popup.classList.add('is-open');
    
    if (selectedLine) {
        resetMapView();            
    }
}


function showUpdatePopup(link) {
    const popup = document.getElementById('update-popup');
    const boutonFermer = document.getElementById('close-popup');
    boutonFermer.style.display = 'flex';
    const iframe = document.getElementById('webview-frame');
    const url = new URL(link, location.href);
    url.searchParams.set('lang', i18n.currentLang);
    const sameOrigin = url.origin === location.origin;
    const contextual = sameOrigin && /\/(schedule|alerts)\.html$/.test(url.pathname);
    let id = url.searchParams.get('network');
    if (contextual && networkManager) {
        const entry = id ? requireEnabledNetwork(id) : contextualDetailNetwork(url.pathname.endsWith('/alerts.html'));
        if (!entry) {
            if (!id) toastBottomRight.info(contextMessage());
            return;
        }
        id = entry.id;
        networkManager.pin('webview', id);
    } else {
        networkManager?.pin('webview', null);
    }
    if (sameOrigin) url.searchParams.set('network', id || window.ACTIVE_NETWORK);
    iframe.hidden = false;
    popup.classList.remove('closepop');
    document.querySelector('.popup-content').style.position = 'relative';
    iframe.src = url.href;
    popup.classList.add('is-open');
    if (selectedLine) {
        resetMapView();            
    }
}



function startWindowsSpinnerAnimation(elementId, interval = 30) {
    const frames = [
    '','','','','','','','','','','','','','','','',
    '','','','','','','','','','','','','','','','',
    '','','','','','','','','','','','','','','','',
    '','','','','','','','','','','','','','','','',
    '','','','','','','','','','','','','','','','',
    '','','','','','','','','','','','','','','','',
    '','','','','','','','','','','','','','','','',
    '','','','','','','','','',''
  ];


  const el = document.getElementById(elementId);
  if (!el) {
    return () => {};
  }

  let i = 0;
  const timer = setInterval(() => {
    el.textContent = frames[i];
    i = (i + 1) % frames.length;
  }, interval);
  return () => clearInterval(timer);
}

function showUpdatePopupmusic(link) {
    const popup = document.getElementById('update-popup');
    popup.classList.remove('closepop');
    const iframe = document.getElementById('webview-frame');
    const currentLang = i18n.currentLang;
    const hasParams = link.includes('?');
    const langParam = `lang=${currentLang}`;
    showLanguageSwitcher();

    
    if (hasParams) {
        iframe.src = `${link}&${langParam}`;
    } else {
        iframe.src = `${link}?${langParam}`;
    }
    
    popup.classList.add('is-open');
    if (selectedLine) {
        resetMapView();            
    }
}

window.addEventListener('message', function(event) {
    if (event.data && event.data.action === 'showUpdatePopup') {
        if (window.parent && typeof window.parent.showUpdatePopup === 'function') {
            window.parent.showUpdatePopup(event.data.url);
        }
    }
}, false);



function smoothCenterMarker(marker) {
    if (!map || !marker) return;
    map.flyTo(marker.getLatLng(), map.getZoom(), {
        animate: true,
        duration: 0.8
    });
}

function focusOnVehicle(vehicleId) {
    try {        
        closeUpdatePopup();
        
        const marker = findMarkerByVehicleId(vehicleId);
        
        if (!marker) {
            toastBottomRight.error('La position du véhicule est indisponible');
            soundsUX('MBF_NotificationError');
            return;
        }
        
        
        try {
            if (!map.hasLayer(marker)) {
                resetMapView();
                mountVehicleMarker(marker);
            }
            smoothFlyTo(marker.getLatLng(), Math.max(mapInstance.getZoom(), 15));
            marker.openPopup();

            const markerIcon = marker.getElement()?.querySelector('.marker-icon');
            if (!markerIcon) {
                toastBottomRight.error('La position du véhicule est indisponible');
                soundsUX('MBF_NotificationError');
                return;
            }
            
            markerIcon.style.transform = 'scale(1.3)';
            setTimeout(() => {
                markerIcon.style.transform = 'scale(1)';
            }, 500);
            
        } catch (mapError) {
            toastBottomRight.error('Une erreur interne est survenue ! Prière contacter le support MyBusFinder en leur indiquant ce code d\'erreur : manipulating marker error');
            showFluentPopup({
                title: t("crashed"),
                message: `${t("crashedtext")} MANIPULATE_MARKER_ERROR`,
                buttons: {
                    primary: t("clearcache"),
                    primaryAction: () => {
                        clearGTFSCache();
                        clearVehicleCache()
                        setTimeout(() => {
                            window.location.reload();
                        }, 1000);
                    },
                    secondary: t("understood"),
                    secondaryAction: () => {
                        fluentPopupManager.close();
                    }
                }
            });
            soundsUX('MBF_NotificationError');
        }
    } catch (error) {
        toastBottomRight.error('Une erreur interne est survenue ! Prière contacter le support MyBusFinder en leur indiquant ce code d\'erreur : focusOnVehicle function error');
            showFluentPopup({
                title: t("crashed"),
                message: `${t("crashedtext")} FOCUS_ON_VEHICLE_ERROR`,
                buttons: {
                    primary: t("clearcache"),
                    primaryAction: () => {
                        clearGTFSCache();
                        clearVehicleCache()
                        setTimeout(() => {
                            window.location.reload();
                        }, 1000);
                    },
                    secondary: t("understood"),
                    secondaryAction: () => {
                        fluentPopupManager.close();
                    }
                }
            });
        soundsUX('MBF_NotificationError');
    }
}

function closeUpdatePopup() {
    const popup = document.getElementById('update-popup');
    const popup1 = document.getElementById('time-popup');
    const iframe = document.getElementById('webview-frame');
    hideLanguageSwitcher();

    iframe.removeAttribute('src');
    iframe.hidden = false;
    networkManager?.pin('webview', null);
    if (!navWindow || navWindow.closed) {
        networkManager?.pin('navigation', null);
        clearInterval(navIntervalId);
        navIntervalId = null;
        navVehicleId = null;
    }

    popup.classList.add('closepop');
    setTimeout(() => {
        if (!popup.classList.contains('closepop')) return;
        popup.classList.remove('is-open');
        if (popup1) popup1.style.display = 'none';
    }, 300);
}


document.getElementById('close-popup').addEventListener('click', closeUpdatePopup);
document.getElementById('close-popup1').addEventListener('click', closeUpdatePopup);


function setStatusBarColor(color) {
  let meta = document.querySelector('meta[name="theme-color"]');

  if (!meta) {
    meta = document.createElement('meta');
    meta.name = 'theme-color';
    document.head.appendChild(meta);
  }

  meta.content = color;
}



function hideLoadingScreen() {
    const loadingScreen = document.getElementById('loading-screen');
    document.getElementById('logoscr').classList.add('logoscrappp');
    loadingScreen.classList.add('logoscrapppp');
    loadingScreen.style.pointerEvents = 'none';
    setTimeout(() => {
        loadingScreen.style.display = 'none';
    }, 300);
}

function scheduleLoadingScreenDismissal() {
    const mapTimeout = setTimeout(endInitialBasemapWait, LOADING_SCREEN_MAP_TIMEOUT_MS);
    initialBasemapWait.then(() => {
        clearTimeout(mapTimeout);
        endInitialBasemapWait = null;
        hideLoadingScreen();
        window.isMenuShowed = false;
        localStorage.setItem('buildversion', window.BUILD_VERSION);
        setStatusBarColor(window.matchMedia('(prefers-color-scheme: light)').matches ? '#ffffff' : '#000000');

        if (localStorage.getItem(`termsconds${window.BUILD_VERSION}`) !== 'true') {
            window.MyBusFinderWelcome?.open();
        }
    });
}



const doc = document;
showLoadingScreen();


let data;

let DB_NAME;
let STORE_NAME;
const DB_VERSION = 4;

async function initConstants() {
    try {
        const { nomdureseau } = await getSetvar();
        DB_NAME = `MyBusFinder${nomdureseau}`;
        STORE_NAME = `gtfsStore${nomdureseau}`;
        return { DB_NAME, STORE_NAME };
    } catch (error) {
        console.error('Erreur lors de l\'initialisation des constantes', error);
        DB_NAME = 'MyBusFinderDefault';
        STORE_NAME = 'gtfsStoreDefault';
        return { DB_NAME, STORE_NAME };
    }
}

async function initDB() {
    if (!DB_NAME || !STORE_NAME) {
        await initConstants();
    }
    
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);

        request.onerror = () => reject(request.error);
        request.onsuccess = () => resolve(request.result);

        request.onupgradeneeded = (event) => {
            const db = event.target.result;
            if (!db.objectStoreNames.contains(STORE_NAME)) {
                db.createObjectStore(STORE_NAME);
            }
        };
    });
}

async function calculateSHA256(data) {
    let buffer;
    if (data instanceof ArrayBuffer) {
        buffer = data;
    } else if (typeof data === 'string') {
        const encoder = new TextEncoder();
        buffer = encoder.encode(data).buffer;
    } else if (data instanceof Blob) {
        buffer = await data.arrayBuffer();
    } else {
        const jsonString = JSON.stringify(data);
        const encoder = new TextEncoder();
        buffer = encoder.encode(jsonString).buffer;
    }

    const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
    
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    const hashHex = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
    
    return hashHex;
}

async function getFileHash() {
    try {
        const response = await fetch(netPath('proxy-cors/proxy_gtfs.php'), {
            method: 'GET',
            headers: {
                'X-Content-Only-Header': 'true'
            }
        });
        
        if (!response.ok) {
            throw new Error(`Échec de la vérif ${response.status}`);
        }
        
        const buffer = await response.arrayBuffer();
        const partialData = buffer.slice(0, Math.min(buffer.byteLength, 1024 * 50));
        
        const fileHash = await calculateSHA256(partialData);
        
        return { fileHash, needsFullDownload: true };
    } catch (error) {
        console.error('Erreur lors de la vérif du hash', error);
        return { needsFullDownload: true };
    }
}

async function checkGTFSUpdate() {
    try {
        const db = await initDB();
        const transaction = db.transaction(STORE_NAME, 'readonly');
        const store = transaction.objectStore(STORE_NAME);
        
        const storedMetadata = await new Promise((resolve, reject) => {
            const request = store.get('gtfsMetadata');
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
        
        if (!storedMetadata || !storedMetadata.fileHash) {
            return { needsUpdate: true };
        }
        
        const { fileHash, needsFullDownload } = await getFileHash();
        
        if (fileHash !== storedMetadata.fileHash) {
            return { needsUpdate: true, fileHash };
        }
        
        return { needsUpdate: false, metadata: storedMetadata };
    } catch (error) {
        console.error('Erreur vérif maj GTFS', error);
        return { needsUpdate: true };
    }
}

async function saveToCache(data, metadata) {
    try {
        const db = await initDB();
        return new Promise((resolve, reject) => {
            const transaction = db.transaction(STORE_NAME, 'readwrite');
            const store = transaction.objectStore(STORE_NAME);

            store.put(data, 'gtfsData');
            
            if (!metadata) {
                metadata = {};
            }
            metadata.lastUpdate = new Date().toISOString();
            store.put(metadata, 'gtfsMetadata');

            transaction.oncomplete = () => resolve();
            transaction.onerror = () => reject(transaction.error);
        });
    } catch (error) {
        console.error('Erreur sauvegarde dans le cache', error);
        throw error;
    }
}

async function getFromCache() {
    try {
        const db = await initDB();
        return new Promise((resolve, reject) => {
            const transaction = db.transaction(STORE_NAME, 'readonly');
            const store = transaction.objectStore(STORE_NAME);
            const request = store.get('gtfsData');

            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    } catch (error) {
        console.error('Erreur lors de la récup cache', error);
        return null;
    }
}

async function extractGTFSFiles() {
    try {
        disparaitrelelogo();
        const loadingtext = document.getElementById('loading-text');
        loadingtext.textContent = 'Chargement des données dyna en cours - async... 😊';
        soundsUX('MBF_Popup');

        const response = await fetch(netPath('proxy-cors/proxy_gtfs.php?action=extracted'));
        if (!response.ok) {
            throw new Error(`Échec téléchargement ${response.status} ${response.statusText}`);
        }
        
        const extractedFiles = await response.json();
        
        const filesString = JSON.stringify(extractedFiles);
        const encoder = new TextEncoder();
        const data = encoder.encode(filesString.substring(0, Math.min(filesString.length, 1024 * 50)));
        const hashBuffer = await crypto.subtle.digest('SHA-256', data);
        const hashArray = Array.from(new Uint8Array(hashBuffer));
        const fileHash = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
        
        const metadata = {
            fileHash,
            lastUpdate: new Date().toISOString()
        };
        
        return { extractedFiles, metadata };
    } catch (error) {
        console.error('Erreur lors du chargement des fichiers GTFS', error);
        throw error;
    }
}

function parseCSVLine(csvLine) {
    const result = [];
    let currentValue = '';
    let insideQuotes = false;

    for (let i = 0; i < csvLine.length; i++) {
        const char = csvLine[i];
        
        if (char === '"') {
            insideQuotes = !insideQuotes;
        } else if (char === ',' && !insideQuotes) {
            result.push(currentValue);
            currentValue = '';
        } else {
            currentValue += char;
        }
    }
    
    result.push(currentValue);
    
    return result.map(value => {
        if (value.startsWith('"') && value.endsWith('"')) {
            return value.slice(1, -1);
        }
        return value;
    });
}

async function loadLineColors(routesFileContent) {
    try {
        if (!routesFileContent) {
            console.warn('Aucun contenu de fichier routes fourni');
            return;
        }
        
        window.routes ??= Object.create(null);
        if (typeof lineColors === 'undefined') window.lineColors = {};
        if (typeof lineName === 'undefined') window.lineName = {};
        
        const data = await getSetvar();
        if (!data) {
            console.error('Échec récupération variables de config');
            return;
        }
       
        const lines = routesFileContent.split(/\r\n|\n/);
       
        const headers = parseCSVLine(lines[0]);
        const routeIdIndex = headers.indexOf('route_id');
        const shortNameIndex = headers.indexOf('route_short_name');
        const longNameIndex = headers.indexOf('route_long_name');
        const routeTypeIndex = headers.indexOf('route_type');
        const routeColorIndex = headers.indexOf('route_color');
        const routeTextColorIndex = headers.indexOf('route_text_color');
        const agencyIdIndex = headers.indexOf('agency_id');
       
        if (routeIdIndex === -1) {
            return;
        }
        
        if (routeColorIndex === -1) {
            console.warn('route_color non trouvée, les couleurs par défaut seront utilisées');
        }
        
        const startIndex = data.slicelinecolor ? parseInt(data.slicelinecolor) : 1;
       
        lines.slice(startIndex).forEach(line => {
            if (!line.trim()) return;
           
            const values = parseCSVLine(line);
            if (values.length <= routeIdIndex) {
                console.warn('Ligne ignorer dans routes txt, données incomplètes', line);
                return;
            }
           
            const routeId = values[routeIdIndex];
            if (routeId) {
                window.routes[routeId] = {
                    short_name: shortNameIndex !== -1 && values[shortNameIndex] ? values[shortNameIndex] : '',
                    long_name: longNameIndex !== -1 && values[longNameIndex] ? values[longNameIndex] : '',
                    route_type: routeTypeIndex !== -1 ? parseInt(values[routeTypeIndex] || '0', 10) : 0,
                    route_color: routeColorIndex !== -1 && values[routeColorIndex] ? `#${values[routeColorIndex]}` : '#FFFFFF',
                    route_text_color: routeTextColorIndex !== -1 && values[routeTextColorIndex] ? `#${values[routeTextColorIndex]}` : '#000000',
                    agency_id: agencyIdIndex !== -1 ? values[agencyIdIndex] : null
                };
                
                let routeColor = routeColorIndex !== -1 ? values[routeColorIndex] : '';
                if (routeColor && !routeColor.startsWith('#') && routeColor.trim() !== '') {
                    routeColor = `#${routeColor}`;
                } else if (!routeColor) {
                    routeColor = '#FFFFFF'; 
                }
                
                const routeDisplayName = shortNameIndex !== -1 && values[shortNameIndex] ? 
                    values[shortNameIndex] : 
                    (longNameIndex !== -1 && values[longNameIndex] ? values[longNameIndex] : '');
                
                let cleanedLineName = routeDisplayName ? routeDisplayName.replace(/\"/g, '').trim() : '';
                
                lineColors[routeId] = routeColor;
                lineName[routeId] = cleanedLineName;
            }
        });
       
        
    } catch (error) {
        console.error('Errreur lors du chargement des itineraires et couleurs', error);
    }
}

async function loadStopIds(stopsFileContent) {
    try {
        if (!stopsFileContent) {
            return;
        }
        
        const lines = stopsFileContent.split('\n');
        
        const headers = lines[0].split(',');
        const stopIdIndex = headers.indexOf('stop_id');
        
        if (stopIdIndex !== -1) {
            lines.slice(1).forEach(line => {
                if (line.trim()) {
                    const columns = line.split(',');
                    let stopId = columns[stopIdIndex];
                    
                    stopId = stopId.replace(/\"/g, '');
                    
                    if (stopId) {
                        stopIds.push(stopId);
                    }
                }
            });
        }
    } catch (error) {
        console.error('Erreur', error);
    }
}

async function loadLineTerminusData(stopsFileContent) {
    try {
        if (!stopsFileContent) {
            return;
        }
        
        const lines = stopsFileContent.split('\n');
        const headers = lines[0].split(',');
        const stopIdIndex = headers.indexOf('stop_id');
        const stopNameIndex = headers.indexOf('stop_name');
        
        if (stopIdIndex !== -1 && stopNameIndex !== -1) {
            lines.slice(1).forEach(line => {
                if (line.trim()) {
                    const columns = line.split(',');
                    let stopId = columns[stopIdIndex];
                    let stopName = columns[stopNameIndex];
                    
                    stopId = stopId.replace(/\"/g, '');
                    stopName = stopName.replace(/\"/g, '');
                    
                    if (stopId && stopName) {
                        stopNameMap[stopId] = stopName;
                    }
                }
            });
        }
    } catch (error) {
        console.error('Erreur', error);
    }
}

const ProgressOverlay = {
  overlay: null,
  progressBar: null,
  animationInterval: null,
  isCollecting: false,
  collectionTimeout: null,
  pendingProgress: null,
  currentProgress: 0,

  injectStyles() {
    if (document.getElementById('progress-overlay-styles')) return;
    const style = document.createElement('style');
    style.id = 'progress-overlay-styles';
    style.textContent = `
      #progress-overlay {
        position: fixed;
        top: 0px;
        left: 50%;
        transform: translateX(-50%) translateY(-40px);
        z-index: 9999999;
        width: 90%;
        background: rgba(30, 30, 30, 0);
        backdrop-filter: blur(20px);
        -webkit-backdrop-filter: blur(20px);
        border: 1px solid rgba(255, 255, 255, 0);
        box-shadow: 0 12px 40px rgba(0, 0, 0, 0.03);
        padding: 16px 200px;
        font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Inter', 'Segoe UI', sans-serif;
        opacity: 0;
        transition: opacity 0.35s ease, transform 0.35s cubic-bezier(0.16, 1, 0.3, 1);
        pointer-events: none;
      }

      #progress-overlay.visible {
        opacity: 1;
        transform: translateX(-50%) translateY(0px);
      }

      #progress-overlay.hiding {
        opacity: 0;
        transform: translateX(-50%) translateY(-40px);
      }

      .po-label-row {
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: 10px;
      }

      .po-label {
        font-size: 12px;
        color: #98989d;
        font-weight: 500;
      }

      .po-percent {
        font-size: 12px;
        color: #98989d;
        font-weight: 500;
        font-variant-numeric: tabular-nums;
      }

      .po-container {
        width: 100%;
        height: 6px;
        background: rgba(255, 255, 255, 0.1);
        border-radius: 4px;
        overflow: hidden;
        position: relative;
      }

      .po-bar {
        height: 100%;
        border-radius: 4px;
        position: absolute;
        left: 0;
        width: 0%;
        background: linear-gradient(90deg, #007aff 0%, #0051d5 100%);
        transition: width 0.3s cubic-bezier(0.4, 0, 0.2, 1);
      }

      .po-bar.indeterminate {
        animation: po-move 2s cubic-bezier(0.4, 0, 0.6, 1) infinite,
                   po-width 2s cubic-bezier(0.4, 0, 0.6, 1) infinite;
        background: linear-gradient(90deg, #007aff 0%, #0051d5 100%);
        transition: none;
      }

      .po-bar.completed {
        background: linear-gradient(90deg, #34c759 0%, #30b350 100%);
        width: 100% !important;
        left: 0 !important;
        transition: width 0.3s cubic-bezier(0.4, 0, 0.2, 1);
      }

      @keyframes po-move {
        0%   { left: 0%; }
        50%  { left: 95%; }
        100% { left: 0%; }
      }

      @keyframes po-width {
        0%   { width: 5%; }
        25%  { width: 35%; }
        50%  { width: 5%; }
        75%  { width: 35%; }
        100% { width: 5%; }
      }
    `;
    document.head.appendChild(style);
  },

  create(label = '') {
    this.injectStyles();
    if (document.getElementById('progress-overlay')) return;

    const overlay = document.createElement('div');
    overlay.id = 'progress-overlay';
    overlay.innerHTML = `
      <div class="po-label-row">
        <span class="po-label" id="po-label-text">${label} Installing requirements... If you are stuck at this step, please restart the app.</span>
        <span class="po-percent" id="po-percent-text"></span>
      </div>
      <div class="po-container">
        <div class="po-bar" id="po-bar"></div>
      </div>
    `;

    document.body.appendChild(overlay);
    this.overlay = overlay;
    this.progressBar = document.getElementById('po-bar');
    this.currentProgress = 0;
    this.isCollecting = false;
    this.pendingProgress = null;

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        overlay.classList.add('visible');
      });
    });
  },

  // --- API publique ---

  setIndeterminate(label) {
    if (!this.overlay) this.create(label);
    if (label) this.setLabel(label);

    this.stopAnimation();
    this.pendingProgress = null;
    this.isCollecting = false;
    if (this.collectionTimeout) {
      clearTimeout(this.collectionTimeout);
      this.collectionTimeout = null;
    }

    this.progressBar.style.transition = 'none';
    this.progressBar.style.width = '';
    this.progressBar.style.left = '';
    this.progressBar.classList.remove('completed');
    this.progressBar.classList.add('indeterminate');
    this.currentProgress = -1;
    this.updatePercent('');
  },

  setProgress(percent, label) {
    if (!this.overlay) this.create(label);
    if (label) this.setLabel(label);

    // On garde toujours la valeur la plus récente (écrase les intermédiaires)
    this.pendingProgress = percent;

    if (!this.isCollecting) {
      this.isCollecting = true;

      this.collectionTimeout = setTimeout(() => {
        this.isCollecting = false;
        const target = this.pendingProgress;
        this.pendingProgress = null;
        this._applyProgress(target);
      }, 20); // délai court pour absorber les appels simultanés
    }
  },

  animate(durationMs = 4000, label) {
    if (!this.overlay) this.create(label);
    if (label) this.setLabel(label);
    this._startAnimation(durationMs);
  },

  hide(delay = 0) {
    if (!this.overlay) return;
    this.stopAnimation();
    if (this.collectionTimeout) {
      clearTimeout(this.collectionTimeout);
      this.collectionTimeout = null;
    }

    setTimeout(() => {
      if (!this.overlay) return;
      this.overlay.classList.remove('visible');
      this.overlay.classList.add('hiding');

      setTimeout(() => {
        if (this.overlay) {
          this.overlay.remove();
          this.overlay = null;
          this.progressBar = null;
        }
      }, 400);
    }, delay);
  },

  setLabel(text) {
    const el = document.getElementById('po-label-text');
    if (el) el.textContent = text;
  },

  updatePercent(text) {
    const el = document.getElementById('po-percent-text');
    if (el) el.textContent = text;
  },

  // --- Méthodes internes ---

  stopAnimation() {
    if (this.animationInterval) {
      clearInterval(this.animationInterval);
      this.animationInterval = null;
    }
  },

  _applyProgress(percent) {
    if (!this.progressBar) return;

    const wasIndeterminate = this.progressBar.classList.contains('indeterminate');

    if (wasIndeterminate) {
      // Attendre le bon moment dans le cycle CSS (barre revenue à gauche)
      this._waitForIndeterminateEnd(() => this._setBarProgress(percent));
    } else {
      this._setBarProgress(percent);
    }
  },

  _setBarProgress(percent) {
    if (!this.progressBar) return;

    this.stopAnimation();
    this.progressBar.classList.remove('indeterminate');

    if (percent >= 100) {
      this.progressBar.classList.add('completed');
      this.updatePercent('');
    } else {
      this.progressBar.classList.remove('completed');
      this.progressBar.style.transition = 'width 0.3s cubic-bezier(0.4, 0, 0.2, 1)';
      this.progressBar.style.left = '0';
      this.progressBar.style.width = percent + '%';
      this.updatePercent(Math.round(percent) + '%');
    }

    this.currentProgress = percent;
  },

  _waitForIndeterminateEnd(callback) {
    const startTime = Date.now();
    const maxWait = 3000;

    const check = () => {
      if (!this.progressBar || !this.overlay) return;

      const containerWidth = this.progressBar.parentElement
        ? this.progressBar.parentElement.offsetWidth
        : 0;

      if (containerWidth === 0) {
        this.progressBar.classList.remove('indeterminate');
        callback();
        return;
      }

      const style = window.getComputedStyle(this.progressBar);
      const left = parseFloat(style.left) || 0;
      const width = parseFloat(style.width) || 0;
      const leftPct = (left / containerWidth) * 100;
      const widthPct = (width / containerWidth) * 100;

      // On attend que la barre soit revenue proche du bord gauche
      if (leftPct < 2 && widthPct < 15) {
        this.progressBar.classList.remove('indeterminate');
        setTimeout(callback, 80);
      } else if (Date.now() - startTime < maxWait) {
        requestAnimationFrame(check);
      } else {
        this.progressBar.classList.remove('indeterminate');
        callback();
      }
    };

    setTimeout(() => requestAnimationFrame(check), 100);
  },

  _startAnimation(durationMs) {
    this.stopAnimation();
    if (!this.progressBar) return;

    this.progressBar.classList.remove('completed', 'indeterminate');
    this.progressBar.style.transition = 'none';
    this.progressBar.style.width = '0%';
    this.progressBar.style.left = '0';
    this.currentProgress = 0;

    const steps = 100;
    const intervalMs = durationMs / steps;

    setTimeout(() => {
      this.progressBar.style.transition = 'width 0.3s cubic-bezier(0.4, 0, 0.2, 1)';
      this.animationInterval = setInterval(() => {
        if (!this.progressBar) { this.stopAnimation(); return; }
        if (this.currentProgress < 100) {
          this.currentProgress += 1;
          this.progressBar.style.width = this.currentProgress + '%';
          this.updatePercent(this.currentProgress + '%');
        } else {
          this.stopAnimation();
          this.progressBar.classList.add('completed');
          this.updatePercent('');
        }
      }, intervalMs);
    }, 50);
  }
};

function createLoadingOverlay() {
    let overlay = document.getElementById('gtfs-loading-overlay');
    
    if (!overlay) {
        overlay = document.createElement('div');
        overlay.id = 'gtfs-loading-overlay';
        overlay.innerHTML = `
            <div class="loading-container">
                <div class="progress-bar-container">
                    <div class="progress-bar-fill" id="progress-bar-fill"></div>
                </div>
            </div>
        `;
        document.body.appendChild(overlay);
        
        const style = document.createElement('style');
        style.textContent = `
            #gtfs-loading-overlay {
                position: fixed;
                bottom: 100px;
                left: 50%;
                transform: translateX(-50%) translateY(20%);
                z-index: 999999999999999999999;
                opacity: 0;
                visibility: hidden;
                transition: all 0.5s cubic-bezier(0.25, 1.5, 0.5, 1);
            }
            
            #gtfs-loading-overlay.visible {
                opacity: 1;
                visibility: visible;
                transform: translateX(-50%) translateY(0%);
            }
            
            .loading-container {
                padding: 20px 30px;
                border-radius: 16px;
                min-width: 320px;
            }
            
            .progress-bar-container {
                width: 100%;
                height: 8px;
                background: rgba(255, 255, 255, 0.2);
                border-radius: 10px;
                overflow: hidden;
                margin-bottom: 10px;
                box-shadow: inset 0 2px 4px rgba(0, 0, 0, 0.1);
            }
            
            .progress-bar-fill {
                height: 100%;
                background: linear-gradient(90deg, #00f2fe 0%, #4facfe 100%);
                border-radius: 10px;
                width: 0%;
                transition: width 0.4s ease;
                box-shadow: 0 0 10px rgba(79, 172, 254, 0.5);
            }

        `;
        document.head.appendChild(style);
    }
    
    return overlay;
}

function showLoadingOverlay() {
    ProgressOverlay.setIndeterminate();
    window.overlayVisible = true;
}

function hideLoadingOverlay() {
    window.overlayVisible = false;
    setTimeout(() => {
        ProgressOverlay.hide();
    }, 2000);

}

function updateLoadingProgress(percentage) {
    if (percentage <= 0) {
        ProgressOverlay.setIndeterminate();
    } else {
        ProgressOverlay.setProgress(percentage);
    }

    if (percentage >= 100) {
        setTimeout(() => {
            hideLoadingOverlay();
        }, 300);
    }
}

async function getServerCacheInfo() {
    try {
        const response = await fetch(netPath('proxy-cors/proxy_gtfs.php?action=info'));
        const info = await response.json();
        
        console.log('📊 Info cache serveur:', {
            totalSize: `${(info.total_size / 1024).toFixed(2)} KB`,
            coreSize: `${(info.core_size / 1024).toFixed(2)} KB`,
            routesSize: `${(info.routes_size / 1024).toFixed(2)} KB`,
            stopsSize: `${(info.stops_size / 1024).toFixed(2)} KB`,
            cacheAge: `${info.cache_age_hours}h`
        });
        
        return info;
    } catch (error) {
        console.warn('Impossible de récupérer les infos cache:', error);
        return null;
    }
}

async function checkGTFSUpdate() {
    try {
        const db = await initDB();
        const transaction = db.transaction(STORE_NAME, 'readonly');
        const store = transaction.objectStore(STORE_NAME);
        
        const storedMetadata = await new Promise((resolve, reject) => {
            const request = store.get('gtfsMetadata');
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
        
        if (!storedMetadata || !storedMetadata.fileHash) {
            return { needsUpdate: true };
        }
        
        const lastUpdate = new Date(storedMetadata.lastUpdate);
        const now = new Date();
        const ageInDays = (now - lastUpdate) / (1000 * 60 * 60 * 24);
        
        if (ageInDays > 4) {
            console.log('Cache expiré (> 4 jours), mise à jour nécessaire');
            return { needsUpdate: true };
        }
        
        try {
            const response = await fetch(netPath('proxy-cors/proxy_gtfs.php?action=extracted'), {
                method: 'HEAD'
            });
            
            const lastModified = response.headers.get('Last-Modified');
            if (lastModified) {
                const serverDate = new Date(lastModified);
                if (serverDate > lastUpdate) {
                    console.log('Nouvelle version disponible sur le serveur');
                    return { needsUpdate: true };
                }
            }
        } catch (error) {
            console.warn('Impossible de vérifier la version serveur', error);
        }
        
        return { needsUpdate: false, metadata: storedMetadata };
    } catch (error) {
        console.error('Erreur vérif maj GTFS', error);
        return { needsUpdate: true };
    }
}


async function clearGTFSCache() {
    if (runningPlugin) { void softSwitchNetwork(window.ACTIVE_NETWORK, true, true); return; }
    try {
        const db = await initDB();
        return new Promise((resolve, reject) => {
            const transaction = db.transaction(STORE_NAME, 'readwrite');
            const store = transaction.objectStore(STORE_NAME);
            const request = store.clear();

            request.onsuccess = () => {
                toastBottomRight.success('MBF3X+ : Cache erased successfully !!');
                soundsUX('MBF_Success');
                resolve();
            };
            request.onerror = () => reject(request.error);
        });
    } catch (error) {
        console.error('Erreur lors de l\'effacement du cache', error);
        toastBottomRight.error('Erreur lors de l\'effacement du cache');
        soundsUX('MBF_NotificationError');
        throw error;
    }
}



        window.addEventListener('message', function(event) {
    if (event.origin === location.origin && event.source === document.getElementById('webview-frame')?.contentWindow &&
        event.data?.type === 'vehicleSelected' && networkManager?.entries.get(event.data.network)?.live) {
        const vehicleId = networkKey(event.data.network, event.data.vehicleId);
        const tripId = event.data.tripId;
        const stopId = event.data.stopId;
        const routeId = event.data.routeId;

        safeVibrate([30], true);
        window.isMenuShowed = false;
        if (typeof BottomSheet !== 'undefined') BottomSheet.collapse();

        const marker = findMarkerByVehicleId(vehicleId);
        if (marker && (!tripId || rawId(marker.vehicleData?.trip?.tripId) === tripId)) {
            mountVehicleMarker(marker);
            smoothCenterMarker(marker);
            marker.openPopup();
            networkManager.pin('vehicle', marker._network);
            closeUpdatePopup();
            
            const menu = document.getElementById('menu');
            const map = document.getElementById('map');
                menu.classList.add('hidden');
            if (localStorage.getItem('transparency') === 'true') {
                const map = document.getElementById('map');
                map.classList.remove('hiddennotransition');
                map.classList.add('appearnotransition');
                map.classList.remove('hidden');
                map.classList.remove('appear');
            } else {
                const map = document.getElementById('map');
                map.classList.remove('hidden');
                map.classList.add('appear');
                map.classList.remove('hiddennotransition');
                map.classList.remove('appearnotransition');
            }
            window.isMenuShowed = false;
            isMenuVisible = false;
            
            if (selectedLine) {
                resetMapView();
            }
        }
    }
});

function findMarkerByVehicleId(vehicleId) {
    if (!vehicleId) return null;
    const direct = markerPool.get(vehicleId);
    if (direct) return direct;
    const [id, value] = splitNetworkKey(vehicleId);
    let matching = null;
    for (const marker of markerPool.active.values()) {
        if (id && marker._network !== id) continue;
        const identity = marker.vehicleData?.vehicle;
        if (identity?.id !== value && identity?.label !== value) continue;
        if (matching) return null;
        matching = marker;
    }
    return matching;
}

window.isMenuShowed = false;

// ==================== TEXT COLOR UTILS ====================
const TextColorUtils = {
    cache: new Map(),
    maxCacheSize: 100,
    
    getOptimal(bgColor, options = {}) {
        const cacheKey = `${bgColor}-${JSON.stringify(options)}`;
        
        if (this.cache.has(cacheKey)) {
            return this.cache.get(cacheKey);
        }
        
        const result = this._calculate(bgColor, options);
        
        if (this.cache.size >= this.maxCacheSize) {
            const firstKey = this.cache.keys().next().value;
            this.cache.delete(firstKey);
        }
        
        this.cache.set(cacheKey, result);
        return result;
    },
    
    _calculate(bgColor, options = {}) {
        const {
            contrastRatio = 4.5,
            darkColor = '#1a1a1a',
            lightColor = '#f8f9fa'
        } = options;

        let r, g, b, a = 1;

        if (!bgColor) return darkColor;
        bgColor = bgColor.trim();

        if (bgColor.startsWith('rgb')) {
            const values = bgColor.match(/\d+(\.\d+)?/g);
            if (values) {
                r = parseInt(values[0]);
                g = parseInt(values[1]);
                b = parseInt(values[2]);
                a = values[3] ? parseFloat(values[3]) : 1;
            } else {
                return darkColor;
            }
        } else {
            if (/^#([a-f\d])([a-f\d])([a-f\d])$/i.test(bgColor)) {
                bgColor = bgColor.replace(/^#([a-f\d])([a-f\d])([a-f\d])$/i,
                    (_, r, g, b) => '#' + r + r + g + g + b + b);
            }

            if (bgColor.length === 7) {
                r = parseInt(bgColor.slice(1, 3), 16);
                g = parseInt(bgColor.slice(3, 5), 16);
                b = parseInt(bgColor.slice(5, 7), 16);
            } else if (bgColor.length === 9) {
                r = parseInt(bgColor.slice(1, 3), 16);
                g = parseInt(bgColor.slice(3, 5), 16);
                b = parseInt(bgColor.slice(5, 7), 16);
                a = parseInt(bgColor.slice(7, 9), 16) / 255;
            } else {
                return darkColor;
            }
        }

        r = Math.max(0, Math.min(255, r));
        g = Math.max(0, Math.min(255, g));
        b = Math.max(0, Math.min(255, b));

        const srgb = [r, g, b].map(c => {
            const val = c / 255;
            return val <= 0.03928 ? val / 12.92 : Math.pow((val + 0.055) / 1.055, 2.4);
        });
        const luminance = 0.2126 * srgb[0] + 0.7152 * srgb[1] + 0.0722 * srgb[2];

        const getLuminance = (color) => {
            const hex = color.replace('#', '');
            const r = parseInt(hex.substr(0, 2), 16) / 255;
            const g = parseInt(hex.substr(2, 2), 16) / 255;
            const b = parseInt(hex.substr(4, 2), 16) / 255;
            const srgb = [r, g, b].map(c => 
                c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
            );
            return 0.2126 * srgb[0] + 0.7152 * srgb[1] + 0.0722 * srgb[2];
        };

        const darkLuminance = getLuminance(darkColor);
        const lightLuminance = getLuminance(lightColor);

        const contrastWithDark = luminance > darkLuminance 
            ? (luminance + 0.05) / (darkLuminance + 0.05)
            : (darkLuminance + 0.05) / (luminance + 0.05);
        
        const contrastWithLight = luminance > lightLuminance 
            ? (luminance + 0.05) / (lightLuminance + 0.05)
            : (lightLuminance + 0.05) / (luminance + 0.05);

        const isMediumDark = luminance >= 0.12 && luminance <= 0.35;

        if (contrastWithDark >= contrastRatio && contrastWithLight >= contrastRatio) {
            return isMediumDark ? lightColor : (luminance > 0.18 ? darkColor : lightColor);
        } else if (contrastWithDark >= contrastRatio) {
            return isMediumDark ? lightColor : darkColor;
        } else if (contrastWithLight >= contrastRatio) {
            return lightColor;
        } else {
            if (isMediumDark || luminance < 0.15) return lightColor;
            return contrastWithDark > contrastWithLight ? darkColor : lightColor;
        }
    },
    
    clearCache() {
        this.cache.clear();
    }
};
// ==================== FIN TEXT COLOR UTILS ====================


let VehicleDivIcon;

function vehicleIcon(color) {
    const existing = vehicleIconCache.get(color);
    if (existing) return existing;
    VehicleDivIcon ||= L.DivIcon.extend({
        createIcon(oldIcon) {
            // A pooled element of the same colour is complete already (markup, gradient id, interactivity classes).
            if (oldIcon && oldIcon.tagName === 'DIV' && oldIcon._mbfColor === this.options.color) return oldIcon;
            const icon = L.DivIcon.prototype.createIcon.call(this, oldIcon);
            icon.replaceChildren(this.options.template.content.cloneNode(true));
            const id = 'vehicle-arrow-' + L.stamp(icon);
            icon.querySelector('linearGradient').id = id;
            icon.querySelector('.marker-arrow-path').setAttribute('stroke', 'url(#' + id + ')');
            icon._mbfColor = this.options.color;
            return icon;
        }
    });
    const lighterColor = adjustBrightness(color, 30);
    const darkerColor = adjustBrightness(color, -20);

    const markerHtmlStyles = `
        background: linear-gradient(135deg, ${lighterColor} 0%, ${color} 50%, ${darkerColor} 100%);
        --vehicle-pulse-mid: ${color}20;
        --vehicle-pulse-end: ${color}00;
        width: 12px;
        height: 12px;
        display: block;
        left: -6px;
        top: -6px;
        position: relative;
        border-radius: 50%;
        border: 2px solid white;
        transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
        cursor: pointer;
    `;

    const arrowSvg = `
        <svg class="marker-arrow" style="
            position: absolute;
            width: 16px;
            height: 16px;
            left: calc(50% - 2px);
            top: calc(50% - 8px);
            transform-origin: 2px 50%;
            transform: rotate(-90deg);
            transition: var(--mbf-arrow-transition, all 0.4s cubic-bezier(0.4, 0, 0.2, 1));"
            viewBox="0 0 24 24">
            
            <path 
                d="M8 4 L16 12 L8 20"
                fill="none"
                stroke="rgba(0, 0, 0, 0.3)"
                stroke-width="5"
                stroke-linecap="round"
                stroke-linejoin="round"
                transform="translate(1, 1)"
            />
            
            <path 
                d="M8 4 L16 12 L8 20"
                fill="none"
                stroke="white"
                stroke-width="6"
                stroke-linecap="round"
                stroke-linejoin="round"
            />
            
            <defs>
                <linearGradient x1="0%" y1="0%" x2="100%" y2="100%">
                    <stop offset="0%" style="stop-color:${lighterColor};stop-opacity:1" />
                    <stop offset="100%" style="stop-color:${darkerColor};stop-opacity:1" />
                </linearGradient>
            </defs>
            <path 
                d="M8 4 L16 12 L8 20"
                fill="none"
                stroke-width="3"
                stroke-linecap="round"
                stroke-linejoin="round"
                class="marker-arrow-path"
            />
        </svg>
    `;

    const template = document.createElement('template');
    template.innerHTML = `
            <div style="position: relative;" class="marker-container">
                <span style="${markerHtmlStyles}" class="marker-icon enhanced-marker">
                    ${arrowSvg}
                </span>
            </div>
        `.replace(/>\s+</g, '><').trim();
    const icon = new VehicleDivIcon({
        className: "my-custom-pin-enhanced",
        iconAnchor: [0, 0],
        popupAnchor: [0, -5],
        template, color
    });
    vehicleIconCache.set(color, icon);
    return icon;
}

function updateVehicleBearing(marker, bearing = vehiclePrediction ? marker._displayBearing ?? marker._bearing : marker._bearing) {
    if (marker._canvasDrawn) {
        setVehicleCanvasBearing(marker, bearing);
        return;
    }
    const icon = marker.getElement();
    if (!icon) return;
    if (marker._bearingIcon !== icon || (marker._bearingPointer && !marker._bearingPointer.isConnected)) {
        marker._bearingIcon = icon;
        marker._bearingPointer = icon.querySelector('.marker-arrow');
    }
    const pointer = marker._bearingPointer;
    if (!pointer) return;
    const animated = pointer.style.getPropertyValue('--mbf-arrow-transition') === 'none';
    if (vehiclePrediction && !animated) pointer.style.setProperty('--mbf-arrow-transition', 'none');
    if (!vehiclePrediction && animated) pointer.style.removeProperty('--mbf-arrow-transition');
    const visible = Number.isFinite(bearing);
    const visibility = visible ? '' : 'hidden';
    if (pointer.style.visibility !== visibility) pointer.style.visibility = visibility;
    // On a 16 px arrow a fraction of a degree moves the tip by hundredths of a pixel: not worth a style write.
    if (marker._paintedBearingPointer !== pointer || !Number.isFinite(marker._displayBearing) || !visible ||
        (vehicleWriteFrame === true && Math.abs(bearing - marker._displayBearing) >= VEHICLE_ARROW_DEGREE_STEP)) {
        pointer.style.transform = `rotate(${(bearing ?? 0) - 90}deg)`;
        marker._displayBearing = bearing;
        marker._paintedBearingPointer = pointer;
    }
}

function openVehiclePopupFromEvent(event) {
    // Leaflet adds its native click and keyboard handlers when the popup is bound.
    if (!this._map || this.getPopup() || (event.type === 'keypress' && event.originalEvent?.keyCode !== 13)) return;
    this.bindPopup(L.popup());
    this._openPopup(event);
}

const vehicleMarkerEvents = {
    add() {
        markerPool.mounted.add(this);
        updateDenseVehicleIcons();
        updateVehicleBearing(this);
        recordVehiclePositionTrace(this, 'ajout à la carte');
        trackPredictionMarker(this);
    },
    remove() {
        markerPool.mounted.delete(this);
        if (vehicleCanvas.hovered === this) vehicleCanvas.hovered = null;
        clearTimeout(this._hoverRelease);
        this._hoverRelease = null;
        this._domPins?.delete('hover');
        updateDenseVehicleIcons();
        recordVehiclePositionTrace(this, 'retrait de la carte');
        this.options.icon = L.Marker.prototype.options.icon;
        this._bearingIcon = this._bearingPointer = this._paintedBearingPointer = this._canvasArrow = null;
        vehiclePrediction?.rendering.delete(this);
        vehiclePrediction?.parked.delete(this);
        removeMinimalTooltip(this);
    },
    click: openVehiclePopupFromEvent,
    keypress: openVehiclePopupFromEvent,
    popupopen(event) {
        // The open vehicle keeps its DOM element in dense views (code below and elsewhere reads its icon).
        pinVehicleDom(this, 'popup', true);
        openVehicleMarker = this;
        queueMicrotask(() => {
            if (openVehicleMarker === this) networkManager?.pin('vehicle', this._network);
            refreshAlertDemand();
        });
        removeMinimalTooltip(this);
        safeVibrate([50]);
        soundsUX('MBF_VehicleOpen');
        const consulted = parseInt(localStorage.getItem('mbf_vehicles_consulted') || '0', 10);
        localStorage.setItem('mbf_vehicles_consulted', String(consulted + 1));
        renderVehiclePopup(this, Date.now() / 1000, true);
        queuePredictionRender();
        event.popup._contentNode?.parentElement?.classList.remove('hide');
        event.popup._contentNode?.parentElement?.classList.add('show');
        saveAndFilterSingleLine(this.line);
    },
    popupclose(event) {
        pinVehicleDom(this, 'popup', false);
        if (openVehicleMarker === this) {
            if (vehiclePrediction && !vehiclePrediction.metrics?.traceId) clearPredictionDiagnosticMarkers(vehiclePrediction);
            openVehicleMarker = null;
            queueMicrotask(() => {
                if (!openVehicleMarker) networkManager?.pin('vehicle', null);
                refreshAlertDemand();
            });
            restoreFilterState();
        }
        safeVibrate([50]);
        soundsUX('MBF_VehicleClose');
        event.popup._contentNode?.parentElement?.classList.remove('show');
        event.popup._contentNode?.parentElement?.classList.add('hide');
        updateMinimalPopupsGlobal();
        queueMicrotask(() => {
            if (this.getPopup() === event.popup && !this.isPopupOpen()) {
                this.unbindPopup();
                this._popupAppearance = this._lastStopsHeader = this._lastNextStopsHTML = this._popupTimes = null;
            }
        });
    }
};

function shouldRenderMarker(marker) {
    const zoom = map.getZoom();
    const bounds = map.getBounds();
    
    if (zoom < 13) {
        return false; 
    }
    
    const paddedBounds = bounds.pad(0.2);
    return paddedBounds.contains(marker.getLatLng());
}

function adjustBrightness(hex, percent) {
    const num = parseInt(hex.replace("#", ""), 16);
    const amt = Math.round(2.55 * percent);
    const R = (num >> 16) + amt;
    const G = (num >> 8 & 0x00FF) + amt;
    const B = (num & 0x0000FF) + amt;
    
    return "#" + (0x1000000 + (R < 255 ? R < 1 ? 0 : R : 255) * 0x10000 +
        (G < 255 ? G < 1 ? 0 : G : 255) * 0x100 +
        (B < 255 ? B < 1 ? 0 : B : 255))
        .toString(16).slice(1);
}


const AnimationManager = {
    activeAnimations: new Map(),
    frame: null,

    animateMarker(marker, newPosition, duration = 1000) {
        if (vehiclePrediction) return;
        this.cancelAnimation(marker.id);
        const start = marker.getLatLng();
        const end = L.latLng(newPosition);
        if (start.distanceTo(end) < 5) {
            marker.setLatLng(end);
            return;
        }
        this.activeAnimations.set(marker.id, { marker, start, end, startTime: performance.now(), duration });
        this.requestFrame();
    },

    requestFrame() {
        if (this.frame == null && this.activeAnimations.size && !document.hidden) {
            this.frame = requestAnimationFrame(time => this.render(time));
        }
    },

    render(time) {
        this.frame = null;
        for (const [id, { marker, start, end, startTime, duration }] of this.activeAnimations) {
            const progress = Math.min((time - startTime) / duration, 1);
            const eased = progress < 0.5 ? 2 * progress * progress : 1 - Math.pow(-2 * progress + 2, 2) / 2;
            marker.setLatLng([start.lat + (end.lat - start.lat) * eased, start.lng + (end.lng - start.lng) * eased]);
            if (progress === 1) this.activeAnimations.delete(id);
        }
        this.requestFrame();
    },

    pause() {
        if (this.frame != null) cancelAnimationFrame(this.frame);
        this.frame = null;
    },

    cancelAnimation(id) {
        this.activeAnimations.delete(id);
        if (!this.activeAnimations.size) this.pause();
    },

    cancelAll() {
        this.pause();
        this.activeAnimations.clear();
    }
};

function animateMarker(marker, newPosition) {
    AnimationManager.animateMarker(marker, newPosition);
}

let busStopLayers = [];
let selectedLines = [];



// Route geometry lives as packed Float64Array coordinates (MapGeometry); Leaflet polylines are only built for the
// lines currently displayed, at the level of detail of the current zoom, and are dropped again after a while hidden.
let routeRenderer = null;
let geometryWorker = null;
let geometryJobSequence = 0;
const geometryJobs = new Map();
const ROUTE_LAYER_RETENTION = 45000;

function getRouteRenderer() {
    return routeRenderer ??= L.canvas();
}

function releaseIdleRenderer(renderer) {
    // A renderer without paths still owns a canvas the size of the padded viewport.
    if (renderer && map?.hasLayer(renderer) && !Object.keys(renderer._layers || {}).length) map.removeLayer(renderer);
}

function disposeRouteLayer(layer) {
    if (map.hasLayer(layer)) map.removeLayer(layer);
    const route = layer._mbfRoute;
    if (route?.layers) {
        const index = route.layers.indexOf(layer);
        if (index !== -1) route.layers.splice(index, 1);
        if (!route.layers.length) route.layers = null;
    }
    layer._mbfRoute = layer._mbfFeature = null;
}

function removeRouteGeometry(entry) {
    if (entry.geometryFrame != null) cancelAnimationFrame(entry.geometryFrame);
    entry.geometryFrame = entry.geometryPayload = null;
    if (entry.geometryJob != null) {
        const job = geometryJobs.get(entry.geometryJob);
        if (job) job.cancel();
        entry.geometryJob = null;
    }
    if (!entry.geometry) return;
    const remaining = [];
    for (const layer of geoJsonLines) {
        if (layer._mbfNetwork === entry.id) disposeRouteLayer(layer);
        else remaining.push(layer);
    }
    geoJsonLines = remaining;
    for (const id of entry.geometry.routes.keys()) routeBoundsById.delete(id);
    entry.geometry = null;
    releaseIdleRenderer(routeRenderer);
}

function routeGeometryColor(feature) {
    return lineColors[feature.properties.route_id] || '#3388ff';
}

function loadGeoJsonLines(entry) {
    if (entry.geometry || entry.geometryRequest || entry.plugin?.options.routeShapes === false ||
        !entry.source || !entry.live || Date.now() < (entry.geometryRetryAt || 0)) return;
    if (entry.geometryPayload != null) {
        queueRouteGeometry(entry);
        return;
    }
    const source = entry.source;
    entry.geometryRequest = source.geometry().then(({ data }) => {
        if (entry.source !== source || !entry.live) return;
        const awaitingVehicles = !entry.positions && !entry.errors.has('positions');
        if (!awaitingVehicles && !entry.positions?.vehicles.size &&
            !selectedLines.some(line => networkOf(line) === entry.id)) return;
        entry.geometryPayload = data;
        queueRouteGeometry(entry);
    }).catch(error => {
        if (error.name !== 'AbortError' && entry.source === source) entry.geometryRetryAt = Date.now() + 60000;
    }).finally(() => {
        if (entry.source === source) entry.geometryRequest = null;
    });
}

// Parses and packs a GeoJSON payload in the shared worker; falls back to the main thread when workers are unavailable.
function packRouteGeometry(payload) {
    const local = () => MapGeometry.packFeatures(typeof payload === 'string' ? JSON.parse(payload) : payload);
    if (typeof payload !== 'string' || typeof Worker !== 'function') return { promise: Promise.resolve().then(local), cancel() {} };
    if (!geometryWorker) {
        try { geometryWorker = new Worker('worker.js'); }
        catch { return { promise: Promise.resolve().then(local), cancel() {} }; }
        geometryWorker.onmessage = ({ data }) => {
            const job = geometryJobs.get(data.id);
            if (!job) return;
            if (data.error) job.finish(null, new Error(data.error));
            else job.finish(data.geometry);
        };
        geometryWorker.onerror = () => {
            geometryWorker?.terminate();
            geometryWorker = null;
            for (const job of [...geometryJobs.values()]) job.fallback();
        };
    }
    const id = ++geometryJobSequence;
    let settle;
    const promise = new Promise((resolve, reject) => { settle = { resolve, reject }; });
    const job = {
        id,
        finish(features, error) {
            if (!geometryJobs.delete(id)) return;
            clearTimeout(timer);
            if (error) settle.reject(error); else settle.resolve(features);
        },
        fallback() {
            if (!geometryJobs.has(id)) return;
            try { job.finish(local()); } catch (error) { job.finish(null, error); }
        },
        cancel() { job.finish(null, new DOMException('Opération annulée', 'AbortError')); }
    };
    const timer = setTimeout(job.fallback, 20000);
    geometryJobs.set(id, job);
    try { geometryWorker.postMessage({ id, geometry: payload }); }
    catch { job.fallback(); }
    return { promise, id, cancel: job.cancel };
}

function queueRouteGeometry(entry) {
    if (entry.geometryFrame != null || entry.geometryJob != null || entry.geometryPayload == null ||
        (!entry.markerIds?.size && !entry.renderPass?.activeVehicleIds.size && !selectedLines.some(line => networkOf(line) === entry.id))) return;
    // Give the vehicle markers a paint before touching a potentially large route catalogue.
    entry.geometryFrame = requestAnimationFrame(() => {
        entry.geometryFrame = null;
        if (!entry.live || !entry.source || entry.geometryPayload == null) return;
        const payload = entry.geometryPayload;
        const source = entry.source;
        entry.geometryPayload = null;
        const job = packRouteGeometry(payload);
        entry.geometryJob = job.id ?? null;
        job.promise.then(features => {
            if (entry.source !== source || !entry.live || !map) return;
            ingestRouteGeometry(entry, features);
        }).catch(error => {
            if (error.name === 'AbortError' || entry.source !== source) return;
            entry.geometryRetryAt = Date.now() + 60000;
            console.warn('Tracés du réseau indisponibles', entry.id, error);
        }).finally(() => {
            if (entry.geometryJob === (job.id ?? null)) entry.geometryJob = null;
        });
    });
}

function ingestRouteGeometry(entry, features) {
    const pool = MapGeometry.createPool();
    const routes = new Map();
    for (const feature of features) {
        const id = networkKey(entry.id, feature.routeId);
        let route = routes.get(id);
        if (!route) routes.set(id, route = { id, network: entry.id, features: [], layers: null, hiddenSince: 0,
            box: [Infinity, Infinity, -Infinity, -Infinity] });
        const lines = feature.parts.map(part => pool.intern(part));
        const box = [Infinity, Infinity, -Infinity, -Infinity];
        for (const line of lines) {
            const [west, south, east, north] = line.bounds;
            if (west < box[0]) box[0] = west;
            if (south < box[1]) box[1] = south;
            if (east > box[2]) box[2] = east;
            if (north > box[3]) box[3] = north;
        }
        route.features.push({ lines, routeType: feature.routeType, multi: feature.multi,
            bounds: L.latLngBounds([box[1], box[0]], [box[3], box[2]]) });
        for (let i = 0; i < 4; i++) route.box[i] = i < 2 ? Math.min(route.box[i], box[i]) : Math.max(route.box[i], box[i]);
    }
    for (const route of routes.values()) {
        const [west, south, east, north] = route.box;
        if (Number.isFinite(west)) routeBoundsById.set(route.id, L.latLngBounds([south, west], [north, east]));
    }
    entry.geometry = { routes, pool };
    updateLinesDisplay();
}

function routeLatLngs(coordinates) {
    if (!(coordinates instanceof Float64Array)) return L.GeoJSON.coordsToLatLngs(coordinates, 0);
    const points = new Array(coordinates.length / 2);
    for (let i = 0; i < points.length; i++) points[i] = new L.LatLng(coordinates[2 * i + 1], coordinates[2 * i]);
    return points;
}

function routeFeatureLatLngs(feature, zoom) {
    const rings = feature.lines.map(line => routeLatLngs(MapGeometry.pointsAt(line, zoom)));
    return feature.multi ? rings : rings[0];
}

function applyRouteLevel(layer, zoom) {
    const level = MapGeometry.levelFor(zoom);
    if (layer._mbfLevel === level || !layer._mbfFeature) return;
    layer._mbfLevel = level;
    const latlngs = routeFeatureLatLngs(layer._mbfFeature, zoom);
    // Leaflet re-projects on zoomend and before the next draw: only the stored coordinates change here.
    if (typeof layer._setLatLngs === 'function') layer._setLatLngs(latlngs);
    else layer.setLatLngs(latlngs);
}

// Swap displayed polylines to the detail level of the new zoom (registered before the renderer re-projects).
function refreshRouteDetail() {
    if (!map) return;
    const zoom = map.getZoom();
    for (const layer of geoJsonLines) if (map.hasLayer(layer)) applyRouteLevel(layer, zoom);
}

function prepareRouteGeometry(entry, id) {
    const route = entry?.geometry?.routes.get(id);
    if (!route) return null;
    if (route.layers) return route.layers;
    const renderer = getRouteRenderer();
    const zoom = map.getZoom();
    const level = MapGeometry.levelFor(zoom);
    route.layers = [];
    for (const feature of route.features) {
        const properties = { route_id: id, route_type: feature.routeType };
        const geometryFeature = { type: 'Feature', properties, geometry: { type: feature.multi ? 'MultiLineString' : 'LineString' } };
        try {
            const layer = L.polyline(routeFeatureLatLngs(feature, zoom), {
                renderer, color: routeGeometryColor(geometryFeature),
                weight: 6, opacity: 0.7, lineJoin: 'round', lineCap: 'round',
                className: 'bus-line', dashArray: feature.routeType === '3' ? '5, 5' : null
            });
            layer.feature = geometryFeature;
            layer._mbfNetwork = entry.id;
            layer._mbfRoute = route;
            layer._mbfFeature = feature;
            layer._mbfLevel = level;
            route.layers.push(layer);
            geoJsonLines.push(layer);
        } catch (error) {
            console.warn('Tracé de ligne invalide', id, error);
        }
    }
    if (!route.layers.length) route.layers = null;
    return route.layers;
}

// Drop the Leaflet objects of lines hidden for a while; their packed coordinates stay available.
function sweepHiddenRouteLayers(now = Date.now()) {
    if (!geoJsonLines.length) return;
    let disposed = false;
    const remaining = [];
    for (const layer of geoJsonLines) {
        const route = layer._mbfRoute;
        if (route && route.hiddenSince && now - route.hiddenSince > ROUTE_LAYER_RETENTION && !map.hasLayer(layer)) {
            disposeRouteLayer(layer);
            disposed = true;
        } else remaining.push(layer);
    }
    if (disposed) geoJsonLines = remaining;
    releaseIdleRenderer(routeRenderer);
}

const stopClustersById = new Map();

function resetStopMarkers() {
    for (const entry of networkManager?.entries.values() || []) unmountNetworkStops(entry);
}

function findStopCluster(ids) {
    let first;
    for (const id of ids) {
        const cluster = stopClustersById.get(id);
        if (cluster && (!first || cluster.order < first.order)) first = cluster;
    }
    return first;
}

function createStopViewport(activeMap, clusters) {
    const cellSize = 0.025;
    const cell = coordinate => Math.floor(coordinate / cellSize);
    const key = (lat, lon) => lat + ':' + lon;
    const layers = new Map();
    let index, layer, buffered, frame;
    const renderer = getStopRenderer(activeMap);

    function prepareStops() {
        if (!index) {
            index = new Map();
            for (const cluster of clusters) {
                const id = key(cell(cluster.lat), cell(cluster.lon));
                if (!index.has(id)) index.set(id, []);
                index.get(id).push(cluster);
            }
        }
        layer ??= L.layerGroup();
    }

    function addStop(cluster) {
        const center = [cluster.lat, cluster.lon];
        const circle = L.circleMarker(center, {
            renderer, pane: 'stopsPane', radius: 4, fillColor: '#ffffff', fillOpacity: 1,
            color: 'rgba(0,0,0,0.55)', weight: 1.5, interactive: false, bubblingMouseEvents: false
        });
        const target = L.circleMarker(center, {
            renderer, pane: 'stopsPane', radius: 16, fillOpacity: 0,
            color: 'transparent', weight: 0, interactive: true, bubblingMouseEvents: false
        });
        target.on('click', event => {
            L.DomEvent.stopPropagation(event);
            void openStopInBottomSheet(cluster.stopIds, cluster.name);
        });
        target.on('mouseover', () => circle.setStyle({ radius: 7, weight: 2 }));
        target.on('mouseout', () => circle.setStyle({ radius: 4, weight: 1.5 }));
        layers.set(cluster, [circle, target]);
        layer.addLayer(circle).addLayer(target);
    }

    function update() {
        frame = null;
        if (activeMap.getZoom() < 15) {
            if (buffered) {
                layer.clearLayers();
                layers.clear();
                activeMap.removeLayer(layer);
                releaseIdleRenderer(renderer);
                buffered = null;
            }
            return;
        }
        if (!layer) prepareStops();
        const bounds = activeMap.getBounds();
        if (buffered?.contains(bounds.pad(0.1))) return;
        buffered = bounds.pad(0.5);
        const south = cell(buffered.getSouth()), north = cell(buffered.getNorth());
        const west = cell(buffered.getWest()), east = cell(buffered.getEast());
        let candidates;
        if ((north - south + 1) * (east - west + 1) > index.size) {
            candidates = clusters;
        } else {
            candidates = [];
            for (let lat = south; lat <= north; lat++) {
                for (let lon = west; lon <= east; lon++) {
                    const bucket = index.get(key(lat, lon));
                    if (bucket) candidates.push(...bucket);
                }
            }
            candidates.sort((a, b) => a.order - b.order);
        }
        const visible = new Set(candidates.filter(cluster => buffered.contains([cluster.lat, cluster.lon])));
        for (const [cluster, [circle, target]] of layers) {
            if (visible.has(cluster)) continue;
            layer.removeLayer(circle).removeLayer(target);
            layers.delete(cluster);
        }
        for (const cluster of visible) if (!layers.has(cluster)) addStop(cluster);
        if (!activeMap.hasLayer(layer)) activeMap.addLayer(layer);
    }

    function schedule() {
        if (frame == null) frame = requestAnimationFrame(update);
    }

    activeMap.on('move zoomend resize', schedule);
    update();
    return () => {
        activeMap.off('move zoomend resize', schedule);
        if (frame != null) cancelAnimationFrame(frame);
        if (layer) {
            layer.clearLayers();
            layers.clear();
            activeMap.removeLayer(layer);
            releaseIdleRenderer(renderer);
        }
    };
}

let stopRenderer = null;

function getStopRenderer(activeMap) {
    if (!activeMap.getPane('stopsPane')) activeMap.createPane('stopsPane').style.zIndex = 450;
    // One canvas for the stops of every visible network instead of one per network.
    return stopRenderer ??= L.canvas({ pane: 'stopsPane', padding: 0.5 });
}

function unmountNetworkStops(entry) {
    entry.clearStops?.();
    entry.clearStops = null;
    for (const cluster of entry.clusters || []) for (const id of cluster.stopIds) stopClustersById.delete(id);
    entry.clusters = null;
}

function mountNetworkStatic(entry) {
    if (!entry.core || entry.mountedCore === entry.core) return;
    unmountNetworkStatic(entry);
    entry.mountedCore = entry.core;
    const { routes, stops } = entry.core;
    for (const [id, route] of Object.entries(routes)) {
        const routeId = networkKey(entry.id, id);
        transitCore.routes[routeId] = route;
        lineColors[routeId] = /^[a-f0-9]{6}$/i.test(route.c || '') ? '#' + route.c : '#FFFFFF';
        lineName[routeId] = route.s || route.l || id;
    }
    for (const layer of geoJsonLines) {
        if (layer._mbfNetwork !== entry.id) continue;
        const color = routeGeometryColor(layer.feature);
        if (layer.options.color !== color) layer.setStyle({ color });
    }
    const grouped = new Map();
    for (const [id, stop] of Object.entries(stops)) {
        const stopId = networkKey(entry.id, id);
        transitCore.stops[stopId] = stop;
        stopNameMap[stopId] = stop.n || id;
        if (stop.type && String(stop.type) !== '0') continue;
        const station = stop.parent && Object.hasOwn(stops, stop.parent) ? stops[stop.parent] : null;
        const lat = Transit.finiteNumber(stop.lat), lon = Transit.finiteNumber(stop.lon);
        if (lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
        const key = station ? 'station:' + stop.parent : 'stop:' + id;
        if (!grouped.has(key)) grouped.set(key, {
            name: station?.n || stop.n || id, stopIds: [], station,
            lat: 0, lon: 0, platform: stop.platform
        });
        const group = grouped.get(key);
        group.stopIds.push(stopId);
        group.lat += lat;
        group.lon += lon;
    }
    entry.clusters = [...grouped.values()].map((group, order) => {
        const name = !group.station && group.platform ? group.name + ' · Quai ' + group.platform : group.name;
        const cluster = { name, searchName: name.toLowerCase(), order, stopIds: group.stopIds, network: entry.id,
            lat: group.lat / group.stopIds.length, lon: group.lon / group.stopIds.length };
        for (const id of cluster.stopIds) stopClustersById.set(id, cluster);
        return cluster;
    });
    entry.clearStops = createStopViewport(map, entry.clusters);
}

function unmountNetworkStatic(entry) {
    if (!entry.mountedCore) return;
    for (const id of Object.keys(entry.mountedCore.routes)) {
        const value = networkKey(entry.id, id);
        delete lineColors[value];
        delete lineName[value];
        delete transitCore.routes[value];
    }
    for (const id of Object.keys(entry.mountedCore.stops)) {
        const value = networkKey(entry.id, id);
        delete stopNameMap[value];
        delete transitCore.stops[value];
    }
    entry.mountedCore = null;
    unmountNetworkStops(entry);
}

function filterByLine(lineId) {
    const entry = networkManager?.entries.get(networkOf(lineId));
    const lineIndex = selectedLines.indexOf(lineId);

    if (lineIndex !== -1) {
        selectedLines.splice(lineIndex, 1);
    } else {
        selectedLines.push(lineId);
        if (entry) loadGeoJsonLines(entry);
    }

    updateLinesDisplay();

    if (selectedLines.length === 0) {
        resetMapView();
    } else if (selectedLines.length === 1) {
        zoomToSelectedLine(selectedLines[0]);
    } else if (selectedLines.length > 1) {
        zoomToMultipleLines(selectedLines);
    }
}

function zoomToSelectedLine(lineId) {
    const bounds = routeBoundsById.get(lineId);
    if (bounds?.isValid()) {
        mapInstance.flyToBounds(bounds, {
            padding: [40, 40],
            maxZoom: 16,
            duration: 1.2,
            easeLinearity: 0.2
        });
    }
}

function zoomToMultipleLines(lineIds) {
    const bounds = L.latLngBounds();

    for (const id of lineIds) {
        const routeBounds = routeBoundsById.get(id);
        if (routeBounds) bounds.extend(routeBounds);
    }

    if (bounds.isValid()) {
        map.fitBounds(bounds, {
            padding: [50, 50], 
            maxZoom: 15       
        });
    }
}

function updateLinesDisplay() {
    if (!map) return;
    const selected = new Set(selectedLines);
    const filteredNetworks = new Set(selectedLines.map(networkOf));
    const buffered = map.getBounds().pad(0.25);
    const dense = map.getZoom() < 12 || markerPool.active.size > 280;
    const activeLinesSet = new Set(selected);
    if (openVehicleMarker?.line) activeLinesSet.add(openVehicleMarker.line);
    for (const entry of networkManager?.context.networks || []) {
        for (const id of entry.activeLineIds || []) activeLinesSet.add(id);
    }
    const zoom = map.getZoom();
    const shown = new Set();
    for (const id of activeLinesSet) {
        const entry = networkManager.entries.get(networkOf(id));
        if (!entry?.geometry) continue;
        const eligible = selected.has(id) || !filteredNetworks.size || !filteredNetworks.has(entry.id);
        const routeBounds = routeBoundsById.get(id);
        if (!eligible || (dense && (!routeBounds || !buffered.intersects(routeBounds)))) continue;
        const layers = prepareRouteGeometry(entry, id);
        if (!layers) continue;
        for (const layer of layers) {
            // Dense views only draw the variants of the line that actually cross the buffered viewport.
            if (dense && !buffered.intersects(layer._mbfFeature.bounds)) continue;
            shown.add(layer);
            if (!map.hasLayer(layer)) {
                applyRouteLevel(layer, zoom);
                map.addLayer(layer);
            }
        }
        layers[0]._mbfRoute.hiddenSince = 0;
    }
    const now = Date.now();
    for (const layer of geoJsonLines) {
        if (shown.has(layer)) continue;
        if (map.hasLayer(layer)) map.removeLayer(layer);
        if (layer._mbfRoute && !layer._mbfRoute.hiddenSince) layer._mbfRoute.hiddenSince = now;
    }

    //updateBusStopsFiltering();

    updateVehicleViewport(buffered, selected, filteredNetworks);
}

let vehicleViewportCache = null;

// Mounting a marker inserts its DOM subtree; hundreds in one frame make a long task, so mounts are budgeted
// per frame and the pass resumes on the next animation frame.
const VIEWPORT_MOUNT_BUDGET = 6;
const VIEWPORT_MOUNT_LIMIT = 48;
let viewportContinuation = null;

function scheduleViewportContinuation() {
    if (viewportContinuation != null) return;
    viewportContinuation = requestAnimationFrame(() => {
        viewportContinuation = null;
        if (map && !document.hidden) updateVehicleViewport();
    });
}

function updateVehicleViewport(buffered, selected, filteredNetworks, lazy = false, budget = VIEWPORT_MOUNT_BUDGET) {
    const bounds = map.getBounds();
    const cache = vehicleViewportCache;
    // Map movements inside the buffered area change nothing; the per-frame renderer hides vehicles leaving the view.
    if (lazy && cache && cache.selected === selectedLines && cache.visible === visibleNetworkIds &&
        cache.open === openVehicleMarker && cache.size === markerPool.active.size && cache.buffered.contains(bounds.pad(0.06))) return;
    buffered ??= bounds.pad(0.25);
    selected ??= new Set(selectedLines);
    filteredNetworks ??= new Set(selectedLines.map(networkOf));
    vehicleViewportCache = { buffered, selected: selectedLines, visible: visibleNetworkIds, open: openVehicleMarker, size: markerPool.active.size };
    const prediction = vehiclePrediction;
    const now = prediction ? predictionTime(prediction) : null;
    const deadline = performance.now() + budget;
    let mounts = 0, deferred = false;
    for (const marker of markerPool.active.values()) {
        const mounted = map.hasLayer(marker);
        const explicit = marker === openVehicleMarker || selected.has(marker.line);
        const eligible = explicit || (visibleNetworkIds.has(marker._network) && !filteredNetworks.has(marker._network));
        const pose = eligible && !mounted && !marker._initialPaint ? prediction?.engine.at(marker.id, now) : null;
        const position = pose ? [pose.latitude, pose.longitude] : marker.getLatLng();
        const shouldShow = eligible && (marker === openVehicleMarker || buffered.contains(position));
        if (shouldShow && !mounted) {
            if (deferred || mounts >= VIEWPORT_MOUNT_LIMIT || (mounts && (mounts & 7) === 0 && performance.now() > deadline)) {
                deferred = true;
                continue;
            }
            mounts++;
            mountVehicleMarker(marker, pose, now);
        } else if (!shouldShow && mounted) {
            if (marker.isPopupOpen()) marker.closePopup();
            map.removeLayer(marker);
        }
        marker._initialPaint = false;
    }
    if (deferred) {
        vehicleViewportCache = null;
        scheduleViewportContinuation();
    }
}

function mountVehicleMarker(marker, pose, now) {
    if (map.hasLayer(marker)) return;
    const prediction = vehiclePrediction;
    if (prediction && !marker._initialPaint) {
        const time = performance.now();
        now ??= predictionTime(prediction, time);
        if (pose === undefined) pose = prediction.engine.at(marker.id, now);
        if (pose) paintPredictionPose(marker, pose, time, now);
    }
    map.addLayer(marker);
}

function resetMapView() {
    selectedLines = [];
    selectedLine = null;
    updateLinesDisplay();
}

let savedFilterState = null;
let ligneselectionnee = false;

/**
 * Sauvegarde l'état actuel du filtrage et applique un filtrage sur une ligne unique
 * @param {string} lineId - l'id de la ligne à filtrer exclusivement
 */
function saveAndFilterSingleLine(lineId) {
    if (localStorage.getItem('filterlinesonselect') === 'true') {
        if (ligneselectionnee === false) {
            savedFilterState = {
                selectedLines: [...selectedLines], 
                selectedLine: selectedLine
            };
            ligneselectionnee = true;
        }
        selectedLines = [lineId];
        selectedLine = lineId;
        updateLinesDisplay();
    }
}

/**
 * Restaure l'état de filtrage précédemment sauvegardé
 */
function restoreFilterState() {
    if (savedFilterState === null) {
        return;
    }
    ligneselectionnee = false;
    selectedLines = [...savedFilterState.selectedLines]; 
    selectedLine = savedFilterState.selectedLine;
    
    updateLinesDisplay();
    
    if (selectedLines.length === 0) {
        resetMapView();
    } else if (selectedLines.length === 1) {
        zoomToSelectedLine(selectedLines[0]);
    } else if (selectedLines.length > 1) {
        zoomToMultipleLines(selectedLines);
    }
    
    savedFilterState = null;
}



function showPopup() {
    document.getElementById('popup2').style.display = 'block';
}

function closePopup() {
    const popup2 = document.getElementById('popup2');
    popup2.style.display = 'none';
            const menu = document.getElementById('menu');
            const map = document.getElementById('map');
            menu.classList.add('hidden');
            if (localStorage.getItem('transparency') === 'true') {
                const map = document.getElementById('map');
                map.classList.remove('hiddennotransition');
                map.classList.add('appearnotransition');
                map.classList.remove('hidden');
                map.classList.remove('appear');
            } else {
                const map = document.getElementById('map');
                map.classList.remove('hidden');
                map.classList.add('appear');
                map.classList.remove('hiddennotransition');
                map.classList.remove('appearnotransition');
            }
            window.isMenuShowed = false;
            isMenuVisible = false; 
}



// Vehicle properties come from the MBF `vehicles` documents of the network's pack. They are loaded when the
// network first displays vehicles and indexed once, so every GTFS-RT update looks a vehicle up in constant time.
async function loadVehicleModels(entry) {
    const signal = entry.source.signal;
    const pending = entry.models = { pending: true };
    try {
        const index = await NetworkPacks.loadVehicleIndex(entry.packSource, entry.document, { signal });
        if (signal.aborted || entry.models !== pending) return;
        entry.models = index || { size: 0 };
        entry.vehicleIndex = index;
        entry.vehicleTypes = index?.types || null;
        if (index?.size) scheduleTransportRender(entry.id);
    } catch (error) {
        if (!signal.aborted) console.warn('Modèles de véhicules indisponibles', error);
    }
}

// ==================== CACHE DES ANCIENS MODÈLES ====================
// The text vehicle models of earlier versions were cached in IndexedDB. The MBF vehicles documents use the HTTP
// cache instead; this database is only deleted.
const CacheManager = {
    dbName: 'MyBusFinderCache',
    clear() {
        return new Promise(resolve => {
            try {
                const request = indexedDB.deleteDatabase(this.dbName);
                request.onsuccess = request.onerror = request.onblocked = () => resolve();
            } catch {
                resolve();
            }
        });
    }
};

function getVehicleModel(parkNumber, network, vehicleId) {
    return networkManager?.entries.get(network)?.vehicleIndex?.model(parkNumber, vehicleId) ?? null;
}

async function clearVehicleCache() {
    try {
        await CacheManager.clear();
    } catch (error) {
        console.warn('Effacement du cache des véhicules impossible', error);
    }
}

// qu'es-ce que ça aide l'IA maintenant... 🙂

// finalement c'est de la vraie daube son code
// vive le code fait par des humains !
// mais bon, ça marche, c'est l'essentiel

function getVehicleOptionsBadges(model) {
    let badges = '';
    
    if (model) {
        const params = model.params;
        
        const badgeStyle = `
            padding: 6px 10px; 
            background: #0000002e; 
            font-weight: normal; 
            white-space: nowrap; 
            backdrop-filter: blur(8px);
            -webkit-backdrop-filter: blur(8px);
            border-radius: 10px; 
            display: inline-flex; 
            align-items: center; 
            gap: 6px;
            height: 20px;
        `;
        
        const svgStyle = `
            display: inline-block;
            vertical-align: top;
            position: relative;
            top: -1px;
        `;
        
        const textStyle = `
            display: inline-block;
            line-height: 20px;
            vertical-align: middle;
            position: relative;
            top: 1px;
        `;

        if (model != null) {
            badges += `<span style="${badgeStyle}">
                <svg class="${svgStyle}" width="17" version="1.1" id="Layer_1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><g id="SVGRepo_bgCarrier" stroke-width="0"></g><g id="SVGRepo_tracerCarrier" stroke-linecap="round" stroke-linejoin="round"></g><g id="SVGRepo_iconCarrier"> <path d="M10.5026 5.01692L9.96661 3.65785C9.62068 2.78072 8.37933 2.78072 8.03339 3.65784L6.96137 6.37599C6.85576 6.64378 6.64378 6.85575 6.37599 6.96137L3.65785 8.03339C2.78072 8.37932 2.78072 9.62067 3.65784 9.96661L6.37599 11.0386C6.64378 11.1442 6.85575 11.3562 6.96137 11.624L8.03339 14.3422C8.37932 15.2193 9.62067 15.2193 9.96661 14.3422L11.0386 11.624C11.1442 11.3562 11.3562 11.1442 11.624 11.0386L14.3422 9.96661C15.2193 9.62068 15.2193 8.37933 14.3422 8.03339L12.9831 7.49738" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"></path> <path d="M16.4885 13.3481C16.6715 12.884 17.3285 12.884 17.5115 13.3481L18.3121 15.3781C18.368 15.5198 18.4802 15.632 18.6219 15.6879L20.6519 16.4885C21.116 16.6715 21.116 17.3285 20.6519 17.5115L18.6219 18.3121C18.4802 18.368 18.368 18.4802 18.3121 18.6219L17.5115 20.6519C17.3285 21.116 16.6715 21.116 16.4885 20.6519L15.6879 18.6219C15.632 18.4802 15.5198 18.368 15.3781 18.3121L13.3481 17.5115C12.884 17.3285 12.884 16.6715 13.3481 16.4885L15.3781 15.6879C15.5198 15.632 15.632 15.5198 15.6879 15.3781L16.4885 13.3481Z" stroke="currentColor" stroke-width="1.5"></path> </g></svg>
                <span style="${textStyle}">${escapeTransitHtml(model.name)}</span>
            </span> `;
        }

        if (params.isElectric) {
            badges += `<span style="${badgeStyle}">
                <svg style="${svgStyle}" width="17" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><g id="SVGRepo_bgCarrier" stroke-width="0"></g><g id="SVGRepo_tracerCarrier" stroke-linecap="round" stroke-linejoin="round"></g><g id="SVGRepo_iconCarrier"> <path fill-rule="evenodd" clip-rule="evenodd" d="M11.9 5L7.5 13.615H13V19L18.5 9.308H13L11.9 5Z" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"></path> </g></svg>             
                <span style="${textStyle}">${t("electric")}</span>
            </span> `;
        }
        if (params.isHybrid) {
            badges += `<span style="${badgeStyle}">
                <svg style="${svgStyle}" width="17" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><g id="SVGRepo_bgCarrier" stroke-width="0"></g><g id="SVGRepo_tracerCarrier" stroke-linecap="round" stroke-linejoin="round"></g><g id="SVGRepo_iconCarrier"> <path d="M11.9357 0.250176C11.5215 0.252442 11.1876 0.59006 11.1898 1.00427C11.1921 1.41847 11.5297 1.75242 11.9439 1.75015L11.9357 0.250176ZM2.28847 6.83416L1.65477 6.433C1.64467 6.44895 1.63518 6.46528 1.62632 6.48194L2.28847 6.83416ZM3.1337 6.90115C3.35525 6.55117 3.25114 6.08785 2.90115 5.8663C2.55117 5.64475 2.08785 5.74886 1.8663 6.09885L3.1337 6.90115ZM11.9439 1.75015C14.1874 1.73788 16.373 2.46203 18.1653 3.81151L19.0676 2.61319C17.013 1.06623 14.5076 0.236108 11.9357 0.250176L11.9439 1.75015ZM18.1653 3.81151C19.9576 5.16098 21.2577 7.06123 21.866 9.22072L23.3098 8.814C22.6125 6.33849 21.1222 4.16015 19.0676 2.61319L18.1653 3.81151ZM21.866 9.22072C22.4743 11.3802 22.3574 13.6796 21.533 15.7662L22.9281 16.3174C23.8731 13.9255 24.0072 11.2895 23.3098 8.814L21.866 9.22072ZM21.533 15.7662C20.7086 17.8528 19.2224 19.6113 17.3024 20.7719L18.0784 22.0556C20.2794 20.7252 21.9831 18.7094 22.9281 16.3174L21.533 15.7662ZM17.3024 20.7719C15.3824 21.9325 13.1346 22.4311 10.9039 22.1912L10.7435 23.6826C13.3007 23.9576 15.8774 23.3861 18.0784 22.0556L17.3024 20.7719ZM10.9039 22.1912C8.67327 21.9513 6.58292 20.9861 4.9536 19.4438L3.92242 20.5332C5.79017 22.3012 8.18643 23.4076 10.7435 23.6826L10.9039 22.1912ZM4.9536 19.4438C3.32429 17.9015 2.246 15.8672 1.88418 13.653L0.403819 13.8949C0.818584 16.4331 2.05467 18.7651 3.92242 20.5332L4.9536 19.4438ZM1.88418 13.653C1.52237 11.4388 1.89701 9.16712 2.95062 7.18637L1.62632 6.48194C0.418517 8.75255 -0.0109459 11.3567 0.403819 13.8949L1.88418 13.653ZM2.92217 7.23531L3.1337 6.90115L1.8663 6.09885L1.65477 6.433L2.92217 7.23531Z" fill="#FFFFFF"></path> <path d="M5.84101 6.303L5.31068 5.77267H5.31068L5.84101 6.303ZM2 4.712H1.25H2ZM2.65901 3.121L2.12868 2.59067L2.12868 2.59067L2.65901 3.121ZM4.25001 1.53L4.78034 0.999669C4.48745 0.706775 4.01258 0.706775 3.71968 0.999669L4.25001 1.53ZM7.43201 4.712L7.96234 5.24233C8.103 5.10168 8.18201 4.91091 8.18201 4.712C8.18201 4.51309 8.103 4.32232 7.96234 4.18167L7.43201 4.712ZM5.31068 5.77267C5.02938 6.05398 4.64784 6.21201 4.25001 6.21201V7.71201C5.04567 7.71201 5.80873 7.39594 6.37134 6.83333L5.31068 5.77267ZM4.25001 6.21201C3.85219 6.21201 3.47065 6.05398 3.18934 5.77267L2.12868 6.83333C2.6913 7.39594 3.45436 7.71201 4.25001 7.71201V6.21201ZM3.18934 5.77267C2.90804 5.49136 2.75 5.10983 2.75 4.712H1.25C1.25 5.50765 1.56607 6.27072 2.12868 6.83333L3.18934 5.77267ZM2.75 4.712C2.75 4.31417 2.90804 3.93264 3.18934 3.65133L2.12868 2.59067C1.56607 3.15328 1.25 3.91635 1.25 4.712H2.75ZM3.18934 3.65133L4.78034 2.06033L3.71968 0.999669L2.12868 2.59067L3.18934 3.65133ZM3.71968 2.06033L6.90168 5.24233L7.96234 4.18167L4.78034 0.999669L3.71968 2.06033ZM6.90168 4.18167L5.31068 5.77267L6.37134 6.83333L7.96234 5.24233L6.90168 4.18167Z" fill="#FFFFFF"></path> <path d="M4.25019 1.52942C3.95716 1.82218 3.95694 2.29705 4.24969 2.59008C4.54245 2.88311 5.01732 2.88334 5.31035 2.59058L4.25019 1.52942ZM6.37135 1.53058C6.66438 1.23782 6.66461 0.762951 6.37185 0.46992C6.0791 0.176889 5.60422 0.176665 5.31119 0.46942L6.37135 1.53058ZM5.31035 2.59058L6.37135 1.53058L5.31119 0.46942L4.25019 1.52942L5.31035 2.59058Z" fill="#FFFFFF"></path> <path d="M6.37176 3.65192C6.07901 3.94495 6.07923 4.41983 6.37226 4.71258C6.6653 5.00534 7.14017 5.00511 7.43292 4.71208L6.37176 3.65192ZM8.49292 3.65108C8.78568 3.35805 8.78545 2.88318 8.49242 2.59042C8.19939 2.29767 7.72452 2.29789 7.43176 2.59092L8.49292 3.65108ZM7.43292 4.71208L8.49292 3.65108L7.43176 2.59092L6.37176 3.65192L7.43292 4.71208Z" fill="#FFFFFF"></path> <path d="M9 13H8.25H9ZM12 7L12.6171 6.57374C12.4771 6.37101 12.2464 6.25 12 6.25C11.7536 6.25 11.5229 6.37101 11.3829 6.57374L12 7ZM14.25 13C14.25 13.5967 14.0129 14.169 13.591 14.591L14.6517 15.6517C15.3549 14.9484 15.75 13.9946 15.75 13H14.25ZM13.591 14.591C13.169 15.0129 12.5967 15.25 12 15.25V16.75C12.9946 16.75 13.9484 16.3549 14.6517 15.6517L13.591 14.591ZM12 15.25C11.4033 15.25 10.831 15.0129 10.409 14.591L9.34835 15.6517C10.0516 16.3549 11.0054 16.75 12 16.75V15.25ZM10.409 14.591C9.98705 14.169 9.75 13.5967 9.75 13H8.25C8.25 13.9946 8.64509 14.9484 9.34835 15.6517L10.409 14.591ZM9.75 13C9.75 12.7561 9.87648 12.3 10.1554 11.6651C10.4208 11.061 10.7805 10.3898 11.1487 9.75496C11.5156 9.12262 11.8835 8.53914 12.1602 8.11299C12.2984 7.90024 12.4134 7.72748 12.4935 7.60836C12.5335 7.54882 12.5648 7.50273 12.5859 7.4718C12.5964 7.45633 12.6044 7.44466 12.6097 7.437C12.6123 7.43317 12.6143 7.43034 12.6155 7.42855C12.6161 7.42765 12.6166 7.427 12.6168 7.42662C12.617 7.42643 12.6171 7.42631 12.6171 7.42625C12.6171 7.42622 12.6171 7.42622 12.6171 7.42621C12.6171 7.42623 12.6171 7.42626 12 7C11.3829 6.57374 11.3829 6.57381 11.3828 6.57389C11.3828 6.57394 11.3827 6.57405 11.3826 6.57415C11.3825 6.57435 11.3823 6.57462 11.3821 6.57496C11.3816 6.57563 11.381 6.57657 11.3801 6.57776C11.3785 6.58015 11.3761 6.58358 11.3731 6.58801C11.367 6.59689 11.3581 6.60981 11.3467 6.62656C11.3239 6.66006 11.2907 6.70889 11.2487 6.77134C11.1648 6.8962 11.0453 7.07568 10.9023 7.29598C10.6165 7.73592 10.2344 8.34175 9.85126 9.00229C9.4695 9.66036 9.0792 10.3855 8.7821 11.0618C8.49852 11.7072 8.25 12.4154 8.25 13H9.75ZM12 7C11.3829 7.42626 11.3829 7.42623 11.3829 7.42621C11.3829 7.42622 11.3829 7.42622 11.3829 7.42625C11.3829 7.42631 11.383 7.42643 11.3832 7.42662C11.3834 7.427 11.3839 7.42765 11.3845 7.42855C11.3857 7.43034 11.3877 7.43317 11.3903 7.437C11.3956 7.44466 11.4036 7.45633 11.4141 7.4718C11.4352 7.50273 11.4665 7.54882 11.5065 7.60836C11.5866 7.72748 11.7016 7.90024 11.8398 8.11299C12.1165 8.53914 12.4844 9.12262 12.8513 9.75496C13.2195 10.3898 13.5792 11.061 13.8446 11.6651C14.1235 12.3 14.25 12.7561 14.25 13H15.75C15.75 12.4154 15.5015 11.7072 15.2179 11.0618C14.9208 10.3855 14.5305 9.66036 14.1487 9.00229C13.7656 8.34175 13.3835 7.73592 13.0977 7.29598C12.9547 7.07568 12.8352 6.8962 12.7513 6.77134C12.7093 6.70889 12.6761 6.66006 12.6533 6.62656C12.6419 6.60981 12.633 6.59689 12.6269 6.58801C12.6239 6.58358 12.6215 6.58015 12.6199 6.57776C12.619 6.57657 12.6184 6.57563 12.6179 6.57496C12.6177 6.57462 12.6175 6.57435 12.6174 6.57415C12.6173 6.57405 12.6172 6.57394 12.6172 6.57389C12.6171 6.57381 12.6171 6.57374 12 7Z" fill="#FFFFFF"></path> </g></svg>             
                <span style="${textStyle}">${t("hybrid")}</span>
            </span> `;
        }
        if (params.isGnv) {
            badges += `<span style="${badgeStyle}">
                <svg style="${svgStyle}" width="17" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" fill="#ffffff"><g id="SVGRepo_bgCarrier" stroke-width="0"></g><g id="SVGRepo_tracerCarrier" stroke-linecap="round" stroke-linejoin="round"></g><g id="SVGRepo_iconCarrier"> <path d="M17,8C8,10,5.9,16.17,3.82,21.34L5.71,22l1-2.3A4.49,4.49,0,0,0,8,20C19,20,22,3,22,3,21,5,14,5.25,9,6.25S2,11.5,2,13.5a6.22,6.22,0,0,0,1.75,3.75C7,8,17,8,17,8Z"></path> <rect width="24" height="24" fill="none"></rect> </g></svg>             
                <span style="${textStyle}">${t("gnv")}</span>
            </span> `;
        }
        if (params.isUsbPlugs) {
            badges += `<span style="${badgeStyle}">
                <svg style="${svgStyle}" width="17" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><g id="SVGRepo_bgCarrier" stroke-width="0"></g><g id="SVGRepo_tracerCarrier" stroke-linecap="round" stroke-linejoin="round"></g><g id="SVGRepo_iconCarrier"> <circle cx="12" cy="17" r="1" stroke="currentColor" stroke-width="1.5"></circle> <circle cx="8" cy="9" r="1" stroke="currentColor" stroke-width="1.5"></circle> <path d="M11.25 16C11.25 16.4142 11.5858 16.75 12 16.75C12.4142 16.75 12.75 16.4142 12.75 16H11.25ZM12 6L12.5303 5.46967C12.2374 5.17678 11.7626 5.17678 11.4697 5.46967L12 6ZM12.4697 7.53033C12.7626 7.82322 13.2374 7.82322 13.5303 7.53033C13.8232 7.23744 13.8232 6.76256 13.5303 6.46967L12.4697 7.53033ZM10.4697 6.46967C10.1768 6.76256 10.1768 7.23744 10.4697 7.53033C10.7626 7.82322 11.2374 7.82322 11.5303 7.53033L10.4697 6.46967ZM11.4697 6.53033L12.4697 7.53033L13.5303 6.46967L12.5303 5.46967L11.4697 6.53033ZM11.4697 5.46967L10.4697 6.46967L11.5303 7.53033L12.5303 6.53033L11.4697 5.46967ZM12.75 16V14.125H11.25V16H12.75ZM12.75 14.125V6H11.25V14.125H12.75Z" fill="currentColor"></path> <path d="M8 10V11.0296C8 11.9044 8.5685 12.6777 9.40345 12.9386L10.8069 13.3772C11.5167 13.599 12 14.2563 12 15" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"></path> <path d="M16 11V12.0296C16 12.9044 15.4315 13.6777 14.5966 13.9386L13.1931 14.3772C12.4833 14.599 12 15.2563 12 16" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"></path> <path d="M15 10C15 9.5286 15 9.29289 15.1464 9.14645C15.2929 9 15.5286 9 16 9C16.4714 9 16.7071 9 16.8536 9.14645C17 9.29289 17 9.5286 17 10C17 10.4714 17 10.7071 16.8536 10.8536C16.7071 11 16.4714 11 16 11C15.5286 11 15.2929 11 15.1464 10.8536C15 10.7071 15 10.4714 15 10Z" stroke="currentColor" stroke-width="1.5"></path> <path d="M7 3.33782C8.47087 2.48697 10.1786 2 12 2C17.5228 2 22 6.47715 22 12C22 17.5228 17.5228 22 12 22C6.47715 22 2 17.5228 2 12C2 10.1786 2.48697 8.47087 3.33782 7" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"></path> </g></svg>             
                <span style="${textStyle}">${t("usb")}</span>
            </span> `;
        }
        if (params.isAirConditioned) {
            badges += `<span style="${badgeStyle}">
                <svg style="${svgStyle}" width="17" viewBox="0 0 32 32" xmlns="http://www.w3.org/2000/svg" fill="#000000"><g id="SVGRepo_bgCarrier" stroke-width="0"></g><g id="SVGRepo_tracerCarrier" stroke-linecap="round" stroke-linejoin="round"></g><g id="SVGRepo_iconCarrier"> <g id="a"></g> <g id="b"> <path d="M29,8v5c0,1.1-.9,2-2,2h-1.21l-.1-1H6.31l-.1,1h-1.21c-1.1,0-2-.9-2-2v-5c0-1.1,.9-2,2-2H27c1.1,0,2,.9,2,2Z" style="fill:currentColor;"></path> <path d="M27,5H5c-1.6543,0-3,1.3457-3,3v5c0,1.6543,1.3457,3,3,3h.098l-.0926,.8975c-.0293,.2812,.0625,.562,.252,.7725,.1899,.21,.4595,.3301,.7427,.3301H26c.2832,0,.5527-.1201,.7427-.3301,.1895-.2104,.2812-.4912,.252-.7725l-.0926-.8975h.098c1.6543,0,3-1.3457,3-3v-5c0-1.6543-1.3457-3-3-3ZM7.1084,16l.1035-1H24.7881l.1035,1H7.1084Zm20.8916-3c0,.5513-.4487,1-1,1h-.3044l-.0106-.1025c-.0527-.5098-.4819-.8975-.9946-.8975H6.3096c-.5127,0-.9419,.3877-.9946,.8975l-.0106,.1025h-.3044c-.5513,0-1-.4487-1-1v-5c0-.5513,.4487-1,1-1H27c.5513,0,1,.4487,1,1v5Zm-1-3c0,.5522-.4478,1-1,1h-1c-.5522,0-1-.4478-1-1s.4478-1,1-1h1c.5522,0,1,.4478,1,1Zm-4,0c0,.5522-.4478,1-1,1h-1c-.5522,0-1-.4478-1-1s.4478-1,1-1h1c.5522,0,1,.4478,1,1Zm-1.3291,15.2422c.4097,.3706,.4414,1.0029,.0708,1.4126-.1973,.2183-.4692,.3291-.7422,.3291-.2393,0-.479-.0854-.6704-.2583-2.5371-2.2954-2.3774-6.5806-2.3696-6.7622,.0244-.5513,.4976-.9932,1.0415-.9536,.5508,.0234,.979,.4893,.9565,1.0405-.0015,.0352-.1216,3.5322,1.7134,5.1919Zm6.2363-.8213c-.1694,.3647-.5308,.5791-.9077,.5791-.1411,0-.2842-.0298-.4204-.0928-.1099-.0513-2.6978-1.2852-3.667-4.624-.1538-.5303,.1514-1.0854,.6816-1.2393,.5322-.1538,1.0854,.1514,1.2393,.6816,.707,2.4355,2.5693,3.3589,2.5879,3.3672,.501,.2324,.7188,.8271,.4863,1.3281Zm-13.8667-4.4575c.0078,.1816,.1675,4.4668-2.3696,6.7622-.1914,.1729-.4312,.2583-.6704,.2583-.2729,0-.5444-.1108-.7422-.3291-.3706-.4097-.3389-1.042,.0708-1.4126,1.5327-1.3862,1.7563-4.2168,1.7134-5.1899-.0244-.5518,.4028-1.019,.9546-1.0435,.5381-.0249,1.0186,.4023,1.0435,.9546Zm-4.9526,.3198c-.9692,3.3389-3.5571,4.5728-3.667,4.624-.1362,.063-.2793,.0928-.4204,.0928-.377,0-.7383-.2144-.9077-.5791-.2314-.499-.0161-1.0913,.481-1.3257,.0938-.0454,1.8901-.9468,2.5933-3.3696,.1538-.5303,.7065-.8359,1.2393-.6816,.5303,.1538,.8354,.709,.6816,1.2393Z" style="fill:currentColor;"></path> </g> </g></svg>
                <span style="${textStyle}">${t("ac")}</span>
            </span> `;
        }
        if (params.isHeatingUnit) {
            badges += `<span style="${badgeStyle}">
                <svg style="${svgStyle}" width="17" version="1.1" id="Layer_1" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 512 512" xml:space="preserve" fill="#000000"><g id="SVGRepo_bgCarrier" stroke-width="0"></g><g id="SVGRepo_tracerCarrier" stroke-linecap="round" stroke-linejoin="round"></g><g id="SVGRepo_iconCarrier"> <path style="fill:currentColor;" d="M465.94,475.301h-70.358c-7.484,0-13.553-6.068-13.553-13.553s6.069-13.553,13.553-13.553h70.358 c10.452,0,18.955-8.503,18.955-18.955V182.167c0-10.452-8.503-18.955-18.955-18.955H137.925c-10.452,0-18.955,8.503-18.955,18.955 v247.073c0,10.452,8.503,18.955,18.955,18.955h182.984c7.484,0,13.553,6.068,13.553,13.553s-6.069,13.553-13.553,13.553H137.925 c-25.398,0-46.06-20.663-46.06-46.06V182.167c0-25.398,20.663-46.06,46.06-46.06H465.94c25.398,0,46.06,20.663,46.06,46.06v247.073 C512,454.637,491.337,475.301,465.94,475.301z"></path> <path style="fill:currentColor;" d="M190.663,411.956L190.663,411.956c-13.019,0-23.67-10.651-23.67-23.67V223.118 c0-13.019,10.651-23.67,23.67-23.67l0,0c13.019,0,23.67,10.651,23.67,23.67v165.167C214.333,401.304,203.68,411.956,190.663,411.956 z"></path> <path style="fill:currentColor;" d="M190.663,425.508c-20.526,0-37.223-16.698-37.223-37.223V223.118 c0-20.524,16.697-37.221,37.223-37.221s37.223,16.697,37.223,37.221v165.167C227.884,408.811,211.187,425.508,190.663,425.508z M190.663,213.004c-5.578,0-10.117,4.539-10.117,10.116v165.166c0,5.578,4.539,10.117,10.117,10.117s10.117-4.539,10.117-10.117 V223.118C200.779,217.541,196.241,213.004,190.663,213.004z"></path> <path style="fill:currentColor;" d="M301.932,411.956L301.932,411.956c-13.019,0-23.67-10.651-23.67-23.67V223.118 c0-13.019,10.651-23.67,23.67-23.67l0,0c13.019,0,23.67,10.651,23.67,23.67v165.167C325.601,401.304,314.95,411.956,301.932,411.956 z"></path> <path style="fill:currentColor;" d="M301.931,425.508c-20.526,0-37.223-16.698-37.223-37.223V223.118 c0-20.524,16.697-37.221,37.223-37.221c20.526,0,37.223,16.697,37.223,37.221v165.167 C339.154,408.811,322.457,425.508,301.931,425.508z M301.931,213.004c-5.578,0-10.117,4.539-10.117,10.116v165.166 c0,5.578,4.539,10.117,10.117,10.117s10.117-4.539,10.117-10.117V223.118C312.048,217.541,307.509,213.004,301.931,213.004z"></path> <path style="fill:currentColor;" d="M413.202,411.956L413.202,411.956c-13.019,0-23.67-10.651-23.67-23.67V223.118 c0-13.019,10.651-23.67,23.67-23.67l0,0c13.019,0,23.67,10.651,23.67,23.67v165.167C436.87,401.304,426.219,411.956,413.202,411.956 z"></path> <g> <path style="fill:currentColor;" d="M413.202,425.508c-20.526,0-37.223-16.698-37.223-37.223V223.118 c0-20.524,16.697-37.221,37.223-37.221s37.223,16.697,37.223,37.221v165.167C450.424,408.811,433.726,425.508,413.202,425.508z M413.202,213.004c-5.578,0-10.117,4.539-10.117,10.116v165.166c0,5.578,4.539,10.117,10.117,10.117s10.117-4.539,10.117-10.117 V223.118C423.319,217.541,418.78,213.004,413.202,213.004z"></path> <path style="fill:currentColor;" d="M105.416,230.486H58.277c-7.484,0-13.553-6.068-13.553-13.553c0-7.485,6.069-13.553,13.553-13.553 h47.139c7.484,0,13.553,6.068,13.553,13.553C118.969,224.418,112.901,230.486,105.416,230.486z"></path> <path style="fill:currentColor;" d="M105.416,408.027H58.277c-7.484,0-13.553-6.068-13.553-13.553c0-7.485,6.069-13.553,13.553-13.553 h47.139c7.484,0,13.553,6.068,13.553,13.553C118.969,401.959,112.901,408.027,105.416,408.027z"></path> <path style="fill:currentColor;" d="M47.435,251.51c-7.484,0-13.553-6.068-13.553-13.553V92.943c0-7.485,6.069-13.553,13.553-13.553 s13.553,6.068,13.553,13.553v145.014C60.987,245.442,54.918,251.51,47.435,251.51z"></path> <path style="fill:currentColor;" d="M47.435,475.301c-7.484,0-13.553-6.068-13.553-13.553V305.703c0-7.485,6.069-13.553,13.553-13.553 s13.553,6.068,13.553,13.553v156.045C60.987,469.234,54.918,475.301,47.435,475.301z"></path> </g> <rect x="13.553" y="50.253" style="fill:currentColor;" width="67.764" height="73.185"></rect> <path style="fill:currentColor;" d="M81.317,136.989H13.553C6.069,136.989,0,130.922,0,123.436V50.252 c0-7.485,6.069-13.553,13.553-13.553h67.764c7.484,0,13.553,6.068,13.553,13.553v73.185C94.869,130.922,88.8,136.989,81.317,136.989 z M27.106,109.884h40.658V63.804H27.106V109.884z"></path> </g></svg>
                <span style="${textStyle}">${t("hot")}</span>
            </span> `;
        }
    } 
    
    return badges;
}

function getVehicleBrandHtml(model) {
    if (model?.thumbnail) {
        return `
            <div class="vehicle-model">

                <img src="${escapeTransitHtml(model.thumbnail)}" referrerpolicy="no-referrer" 
                     onerror="this.style.display='none';" 
                     alt="${escapeTransitHtml(model.name)}" 
                     class="vehicle-thumbnail"  />
            </div>
        `;
    }

    return ``;
}

function getVehicleBrandHtmlLight(parkNumber, network) {
    const model = getVehicleModel(parkNumber, network);
    
    if (model?.thumbnail) {
        return `
            <img src="${escapeTransitHtml(model.thumbnail)}" referrerpolicy="no-referrer" 
                onerror="this.style.display='none';" 
                alt="Thumbnail ${escapeTransitHtml(model.name)}" 
                class="vehicle-thumbnaill"  />
        `;
    }

    return ``;
}

let isVibrating = false;
let vibrationTimeout = null;

/**
 * Fonction pour gérer les vibrations de manière sécurisée sans chevauchement
 * @param {Array|Number} pattern - Motif de vibration (un nombre pour une vibration simple, un tableau pour un motif)
 * @param {Boolean} force - Forcer la vibration même si une autre est en cours
 * @returns {Boolean} - Indique si la vibration à été déclenchée
 * Par Becab Systems
 */
function safeVibrate(pattern, force = false) {
    if (localStorage.getItem('vibration') === 'true') {
        if (!navigator.vibrate) {
            return false;
        }
        
        if (isVibrating && !force) {
            return false;
        }
        
        if (isVibrating && force) {
            navigator.vibrate(0);
            
            if (vibrationTimeout) {
                clearTimeout(vibrationTimeout);
                vibrationTimeout = null;
            }
        }
        
        isVibrating = true;
        
        const vibrationPattern = Array.isArray(pattern) ? pattern : [pattern];
        
        const totalDuration = vibrationPattern.reduce((a, b) => a + b, 0) + 50;
        
        try {
            const success = navigator.vibrate(vibrationPattern);
            
            if (success === false) {
                isVibrating = false;
                return false;
            }
        } catch (error) {
            isVibrating = false;
            return false;
        }
        
        vibrationTimeout = setTimeout(() => {
            isVibrating = false;
            vibrationTimeout = null;
        }, totalDuration);
        
        return true;
    } 
}




const langSwitcher = createLanguageSwitcher();

function createLanguageSwitcher(container) {
  // Config des langues disponibles (pour rajoutes langues, juste rajouter un objet dans le tableau
  // et rajouter la langue dans le fichier de traduction i18n.js)
  const languages = [
    { code: 'fr', name: 'Français 🥖🥐' },
    { code: 'en', name: 'English 🐟🍟' },
    { code: 'it', name: 'Italiano 🍕🍍' },
    { code: 'ar', name: 'عربي 🫖🍖' }
  ];
  
  const switcherContainer = document.createElement('div');
  switcherContainer.style.display = 'none';
  switcherContainer.className = 'language-switcher glass-effect';
  switcherContainer.style.position = 'absolute';
  switcherContainer.style.bottom = '0px';
  switcherContainer.style.left = '0px';
  switcherContainer.style.backgroundColor = 'rgba(0, 0, 0, 0.6)';
  switcherContainer.style.backdropFilter = 'blur(8px)';
  switcherContainer.style.WebkitBackdropFilter = 'blur(8px)';
  switcherContainer.style.borderRadius = '0 12px 0 0';
  switcherContainer.style.boxShadow = '0 0 15px rgba(0, 0, 0, 0.4)';
  switcherContainer.style.padding = '4px';
  switcherContainer.style.zIndex = '10000000000';
  switcherContainer.style.fontFamily = 'League Spartan, sans-serif';
  switcherContainer.style.transition = 'all 0.4s cubic-bezier(0.32, 0.64, 0.45, 1)';
  switcherContainer.style.transform = 'translateY(100px)';
  switcherContainer.style.opacity = '0';
  
  
  const mainButton = document.createElement('div');
  mainButton.className = 'lang-main-button';
  mainButton.style.display = 'flex';
  mainButton.style.alignItems = 'center';
  mainButton.style.justifyContent = 'space-between';
  mainButton.style.cursor = 'pointer';
  mainButton.style.color = '#ffffff';
  mainButton.style.padding = '8px 12px';
  mainButton.style.borderRadius = '8px';
  mainButton.style.transition = 'background-color 0.4s';
  
  const globeIcon = document.createElement('span');
  globeIcon.innerHTML = '🌐';
  globeIcon.style.marginRight = '10px';
  globeIcon.style.fontSize = '18px';
  
  const currentLangText = document.createElement('span');
  currentLangText.id = 'current-lang-text';
  currentLangText.textContent = languages.find(lang => lang.code === i18n.currentLang)?.name || 'Langue';
  
  const arrowIcon = document.createElement('span');
  arrowIcon.innerHTML = '▼';
  arrowIcon.style.fontSize = '12px';
  arrowIcon.style.marginLeft = '10px';
  arrowIcon.style.transition = 'transform 0.4s';
  
  mainButton.appendChild(globeIcon);
  mainButton.appendChild(currentLangText);
  mainButton.appendChild(arrowIcon);
  
  const dropdown = document.createElement('div');
  dropdown.className = 'lang-dropdown';
  dropdown.style.display = 'none';
  dropdown.style.flexDirection = 'column';
  dropdown.style.marginTop = '10px';
  dropdown.style.borderRadius = '8px';
  dropdown.style.overflow = 'hidden';
  dropdown.style.boxShadow = '0 5px 15px rgba(0, 0, 0, 0.3)';
  dropdown.style.backgroundColor = 'rgba(36, 36, 36, 0.95)';
  dropdown.style.animation = 'none';
  
  languages.forEach(lang => {
    const langOption = document.createElement('div');
    langOption.className = 'lang-option';
    langOption.textContent = lang.name;
    langOption.dataset.lang = lang.code;
    langOption.style.padding = '10px 15px';
    langOption.style.cursor = 'pointer';
    langOption.style.transition = 'background-color 0.3s';
    langOption.style.color = '#ffffff';
    


    if (lang.code === i18n.currentLang) {
      langOption.style.backgroundColor = 'rgba(80, 80, 80, 0.5)';
      langOption.style.fontWeight = 'bold';
    }
    
    langOption.onmouseover = () => {
      langOption.style.backgroundColor = 'rgba(80, 80, 80, 0.3)';
    };
    
    langOption.onmouseout = () => {
      if (lang.code !== i18n.currentLang) {
        langOption.style.backgroundColor = 'transparent';
      } else {
        langOption.style.backgroundColor = 'rgba(80, 80, 80, 0.5)';
      }
    };
    
    langOption.onclick = async (e) => {
      e.stopPropagation();
      const newLang = lang.code;
      
      if (newLang !== i18n.currentLang) {
        langSwitcher.updateCurrentLanguage(newLang);
        const transitionOverlay = document.createElement('div');
        transitionOverlay.style.position = 'fixed';
        transitionOverlay.style.top = '0';
        transitionOverlay.style.left = '0';
        transitionOverlay.style.width = '100%';
        transitionOverlay.style.height = '100%';
        transitionOverlay.style.backgroundColor = 'rgba(0, 0, 0, 0.3)';
        transitionOverlay.style.zIndex = '9999';
        transitionOverlay.style.opacity = '0';
        transitionOverlay.style.transition = 'opacity 0.4s ease';
        document.body.appendChild(transitionOverlay);
        
        setTimeout(() => {
          transitionOverlay.style.opacity = '1';
          
          const urlParams = new URLSearchParams(window.location.search);
          urlParams.set('lang', newLang);
          
          localStorage.setItem('preferredLanguage', newLang);
          
          setTimeout(() => {
            window.location.search = urlParams.toString();
          }, 300);
        }, 50);
      }
      
      toggleDropdown(false);
    };
    
    dropdown.appendChild(langOption);
  });
  
  switcherContainer.appendChild(mainButton);
  switcherContainer.appendChild(dropdown);
  
  let isOpen = false;
  
  function toggleDropdown(forceState) {
    isOpen = forceState !== undefined ? forceState : !isOpen;
    
    if (isOpen) {
      dropdown.style.display = 'flex';
      dropdown.style.animation = 'zoomFadeIn 0.5s cubic-bezier(0.25, 1.5, 0.5, 1) forwards';
      arrowIcon.style.transform = 'rotate(180deg)';
      mainButton.style.backgroundColor = 'rgba(80, 80, 80, 0.3)';
    } else {
      dropdown.style.animation = 'none';
      dropdown.style.display = 'none';
      arrowIcon.style.transform = 'rotate(0deg)';
      mainButton.style.backgroundColor = 'transparent';
    }
  }
  
  mainButton.onclick = () => toggleDropdown();
  
  document.addEventListener('click', (e) => {
    if (!switcherContainer.contains(e.target) && isOpen) {
      toggleDropdown(false);
    }
  });
  
  
  if (container) {
    if (typeof container === 'string') {
      document.querySelector(container).appendChild(switcherContainer);
    } else {
      container.appendChild(switcherContainer);
    }
  } else {
    document.body.appendChild(switcherContainer);
  }
  
  return {
    element: switcherContainer,
    updateCurrentLanguage: (langCode) => {
      currentLangText.textContent = languages.find(lang => lang.code === langCode)?.name || 'Langue';
      
      document.querySelectorAll('.lang-option').forEach(option => {
        if (option.dataset.lang === langCode) {
          option.style.backgroundColor = 'rgba(80, 80, 80, 0.5)';
          option.style.fontWeight = 'bold';
        } else {
          option.style.backgroundColor = 'transparent';
          option.style.fontWeight = 'normal';
        }
      });
    }
  };
}



function hideLanguageSwitcher() {
  langSwitcher.element.style.transform = 'translateY(100px)';
  langSwitcher.element.style.opacity = '0';
  
  setTimeout(() => {
    langSwitcher.element.style.display = 'none';
  }, 300); 
}

function showLanguageSwitcher() {
  langSwitcher.element.style.display = 'block';
  
  setTimeout(() => {
    langSwitcher.element.style.transform = 'translateY(0)';
    langSwitcher.element.style.opacity = '1';
  }, 10);
}


function startWindowsSpinnerAnimation(elementId, interval = 30) {
  const frames = [
    '','','','','','','','','','','','','','','','',
    '','','','','','','','','','','','','','','','',
    '','','','','','','','','','','','','','','','',
    '','','','','','','','','','','','','','','','',
    '','','','','','','','','','','','','','','','',
    '','','','','','','','','','','','','','','','',
    '','','','','','','','','','','','','','','','',
    '','','','','','','','','',''
  ];

  const el = document.getElementById(elementId);
  if (!el) {
    return () => {};
  }

  let i = 0;
  const timer = setInterval(() => {
    el.textContent = frames[i];
    i = (i + 1) % frames.length;
  }, interval);
  return () => clearInterval(timer);
}

let isStandardView = localStorage.getItem('isStandardView') === 'true';

function toggleMapView(forceState) {
    if (forceState !== undefined) {
        isStandardView = forceState;
    } else {
        isStandardView = !isStandardView;
    }
    
    localStorage.setItem('isStandardView', isStandardView);
    applyMapView();
}

function applyMapView(activeMap = map) {
    if (!activeMap) return;
    activeMap._basemapRequest?.abort();
    const controller = activeMap._basemapRequest = new AbortController();
    const current = () => activeMap === window.mapInstance && !controller.signal.aborted;
    function useLayer(layer) {
        if (!current()) return;
        layer.addTo(activeMap);
        if (activeMap._basemap) activeMap.removeLayer(activeMap._basemap);
        activeMap._basemap = layer;

        if (endInitialBasemapWait) {
            const eventSource = layer.getMaplibreMap?.() ?? layer;
            eventSource.once('load', () => {
                if (current() && activeMap._basemap === layer) endInitialBasemapWait?.();
            });
        }
    }
    if (isStandardView) {
        useLayer(L.tileLayer('https://data.geopf.fr/wmts?REQUEST=GetTile&SERVICE=WMTS&VERSION=1.0.0&STYLE={style}&TILEMATRIXSET=PM&FORMAT={format}&LAYER=ORTHOIMAGERY.ORTHOPHOTOS&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}', {
            minZoom: 6, maxZoom: 19, format: 'image/jpeg', style: 'normal'
        }));
        return;
    }
    useLayer(L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19, attribution: '© OpenStreetMap contributors'
    }));
    window.vectorMapReady.then(async ready => {
        if (!ready || !current() || typeof L.maplibreGL !== 'function') return;
        const { data: style } = await Transit.request('https://tiles.openfreemap.org/styles/liberty', { signal: controller.signal }, 8000);
        if (!current()) return;
        if (style.sources?.openmaptiles) style.layers.push({
            id: '3d-buildings', source: 'openmaptiles', 'source-layer': 'building', type: 'fill-extrusion', minzoom: 15,
            paint: { 'fill-extrusion-color': '#cccccc', 'fill-extrusion-height': ['get', 'height'],
                'fill-extrusion-base': ['get', 'min_height'], 'fill-extrusion-opacity': 0.7 }
        });
        // MapLibre keeps the tiles of five zoom levels around the view by default: flying to a vehicle (three or four
        // levels crossed) leaves hundreds of MB of parsed tiles and GPU buffers behind. One level is what a pan needs;
        // anything else comes back from the HTTP cache.
        const layer = L.maplibreGL({ style, maxZoom: 19, maxTileCacheZoomLevels: 1 });
        useLayer(layer);
        // Leaflet drives this map (jumpTo on every move): MapLibre must take its view as is. Its own limits (a
        // minimum zoom, the world filling the canvas) froze the basemap once zoomed out while the markers and the
        // network labels kept following Leaflet.
        const transform = layer.getMaplibreMap?.()?.transform;
        if (transform && typeof transform.getConstrained === 'function') transform.getConstrained = (center, zoom) => ({ center, zoom });
    }).catch(error => { if (current()) console.warn('Fond de carte vectoriel indisponible', error); });
}

async function shareVehicleId(id) {
    if (!id) return;
    const url = new URL(location.pathname, location.origin);
    const [network, vehicle] = splitNetworkKey(id);
    url.searchParams.set('network', network || window.ACTIVE_NETWORK);
    url.searchParams.set('vehicle', vehicle);
    const text = t('shareMessage').replace('{{vehicleId}}', vehicle);
    try {
        if (navigator.share) await navigator.share({ title: 'My Bus Finder', text, url: url.href });
        else if (navigator.clipboard) {
            await navigator.clipboard.writeText(url.href);
            toastBottomRight.success('Lien copié');
        }
    } catch (error) {
        if (error.name !== 'AbortError') console.warn('Lien du véhicule indisponible', error);
    }
}

function getVehicleFromUrl() {
  const params = new URLSearchParams(window.location.search);
  const id = params.get('vehicle');
  return id ? networkKey(params.get('network') || window.ACTIVE_NETWORK, id) : null;
}

let requestedVehicleId;

function openRequestedVehicle() {
    if (!requestedVehicleId || !map) return;
    const marker = findMarkerByVehicleId(requestedVehicleId);
    if (!marker) return;
    mountVehicleMarker(marker);
    requestedVehicleId = null;
    map.setView(marker.getLatLng(), 17);
    marker.openPopup();
    updateMapNetworkContext();
    networkManager?.pin('requestedVehicle', null);
}

function debounce(func, wait) {
    let timeout;
    return function executedFunction(...args) {
        clearTimeout(timeout);
        timeout = setTimeout(() => func(...args), wait);
    };
}

function getTextColor(bgColor, options = {}) {
    const {
        contrastRatio = 4.5,
        darkColor = '#1a1a1a',
        lightColor = '#f8f9fa',
        useGradient = false 
    } = options;

    let r, g, b, a = 1;

    if (!bgColor) return darkColor;

    bgColor = bgColor.trim();

    if (bgColor.startsWith('rgb')) {
        const values = bgColor.match(/\d+(\.\d+)?/g);
        if (values) {
            r = parseInt(values[0]);
            g = parseInt(values[1]);
            b = parseInt(values[2]);
            a = values[3] ? parseFloat(values[3]) : 1;
        } else {
            return darkColor;
        }
    } else {
        // Parse hex colors
        if (/^#([a-f\d])([a-f\d])([a-f\d])$/i.test(bgColor)) {
            bgColor = bgColor.replace(/^#([a-f\d])([a-f\d])([a-f\d])$/i,
                (_, r, g, b) => '#' + r + r + g + g + b + b);
        }

        if (bgColor.length === 7) {
            r = parseInt(bgColor.slice(1, 3), 16);
            g = parseInt(bgColor.slice(3, 5), 16);
            b = parseInt(bgColor.slice(5, 7), 16);
        } else if (bgColor.length === 9) {
            r = parseInt(bgColor.slice(1, 3), 16);
            g = parseInt(bgColor.slice(3, 5), 16);
            b = parseInt(bgColor.slice(5, 7), 16);
            a = parseInt(bgColor.slice(7, 9), 16) / 255;
        } else if (bgColor.length === 8 && bgColor.startsWith('#')) {
            r = parseInt(bgColor.slice(1, 3), 16);
            g = parseInt(bgColor.slice(3, 5), 16);
            b = parseInt(bgColor.slice(5, 7), 16);
            a = parseInt(bgColor.slice(7, 9), 16) / 255;
        } else {
            return darkColor;
        }
    }

    // Clamp values
    r = Math.max(0, Math.min(255, r));
    g = Math.max(0, Math.min(255, g));
    b = Math.max(0, Math.min(255, b));

    // Calculate luminance of background
    const srgb = [r, g, b].map(c => {
        const val = c / 255;
        return val <= 0.03928 ? val / 12.92 : Math.pow((val + 0.055) / 1.055, 2.4);
    });
    const luminance = 0.2126 * srgb[0] + 0.7152 * srgb[1] + 0.0722 * srgb[2];

    // Helper function to calculate luminance from hex
    const getLuminance = (color) => {
        const hex = color.replace('#', '');
        const r = parseInt(hex.substr(0, 2), 16) / 255;
        const g = parseInt(hex.substr(2, 2), 16) / 255;
        const b = parseInt(hex.substr(4, 2), 16) / 255;
        const srgb = [r, g, b].map(c => 
            c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
        );
        return 0.2126 * srgb[0] + 0.7152 * srgb[1] + 0.0722 * srgb[2];
    };

    // Calculate contrast ratios
    const darkLuminance = getLuminance(darkColor);
    const lightLuminance = getLuminance(lightColor);

    const contrastWithDark = luminance > darkLuminance 
        ? (luminance + 0.05) / (darkLuminance + 0.05)
        : (darkLuminance + 0.05) / (luminance + 0.05);
    
    const contrastWithLight = luminance > lightLuminance 
        ? (luminance + 0.05) / (lightLuminance + 0.05)
        : (lightLuminance + 0.05) / (luminance + 0.05);

    const isMediumDark = luminance >= 0.12 && luminance <= 0.35;

    if (contrastWithDark >= contrastRatio && contrastWithLight >= contrastRatio) {
        if (isMediumDark) {
            return lightColor;
        }
        return luminance > 0.18 ? darkColor : lightColor;
    } 
    else if (contrastWithDark >= contrastRatio) {
        if (isMediumDark) {
            return lightColor;
        }
        return darkColor;
    } 
    // Si seule la couleur claire passe
    else if (contrastWithLight >= contrastRatio) {
        return lightColor;
    } 
    // Aucune ne passe vraiment le test
    else {
        // Pour les couleurs moyennes-foncées, forcer le clair
        if (isMediumDark) {
            return lightColor;
        }
        
        // Seuil abaissé à 0.15 pour préférer le clair sur les fonds sombres
        if (luminance < 0.15) {
            return lightColor; 
        }
        
        // Sinon prendre le meilleur contraste disponible
        return contrastWithDark > contrastWithLight ? darkColor : lightColor;
    }
}


// Keep the full list scrollable while mounting cards only near the viewport.
class VehicleMenuRows {
    constructor(container, estimate, key, create, update) {
        this.container = container;
        this.estimate = estimate;
        this.key = key;
        this.create = create;
        this.update = update;
        this.items = [];
        this.heights = new Map();
        this.mounted = new Map();
        this.offsets = new Float64Array(1);
        this.start = this.end = 0;
        this.revision = 0;
        this.top = this._spacer();
        this.bottom = this._spacer();
        container.style.display = 'flow-root';
        container.append(this.top, this.bottom);
    }

    _spacer() {
        const spacer = document.createElement('div');
        spacer.setAttribute('aria-hidden', 'true');
        return spacer;
    }

    setItems(items) {
        const reordered = items.length !== this.items.length ||
            items.some((item, index) => this.key(item) !== this.key(this.items[index]));
        this.revision++;
        if (!reordered) {
            this.items = items;
            return;
        }

        // Preserve the visible cards when a change only affects vehicles outside the window.
        let keepMounted = this.end <= items.length;
        for (let i = this.start; keepMounted && i < this.end; i++) {
            keepMounted = this.key(this.items[i]) === this.key(items[i]);
        }
        if (!keepMounted) this.clear();
        this.items = items;
        if (this.heights.size) {
            const keys = new Set(items.map(this.key));
            for (const id of this.heights.keys()) {
                if (!keys.has(id)) this.heights.delete(id);
            }
        }
        this.offsets = new Float64Array(items.length + 1);
        this._updateOffsets();
        this._spaceRows();
    }

    _updateOffsets() {
        for (let i = 0; i < this.items.length; i++) {
            this.offsets[i + 1] = this.offsets[i] + (this.heights.get(this.key(this.items[i])) ?? this.estimate);
        }
    }

    _spaceRows() {
        const top = `${this.offsets[this.start]}px`;
        const bottom = `${this.offsets[this.items.length] - this.offsets[this.end]}px`;
        if (this.top.style.height !== top) this.top.style.height = top;
        if (this.bottom.style.height !== bottom) this.bottom.style.height = bottom;
    }

    clear() {
        for (const element of this.mounted.values()) element.remove();
        this.mounted.clear();
        this.start = this.end = 0;
        this._spaceRows();
    }

    measure(viewport) {
        const rect = this.container.getBoundingClientRect();
        const overscan = 230;
        if (this.collapsed || !rect.width || rect.bottom < viewport.top - overscan ||
            rect.top > viewport.bottom + overscan || !this.items.length) return null;

        let changed = false;
        // A newly created row can wrap at the current width. Use its actual height on the next frame.
        for (const [id, element] of this.mounted) {
            const height = element.offsetHeight + 8;
            if (height === this.heights.get(id) || height <= 8) continue;
            this.heights.set(id, height);
            changed = true;
        }
        if (changed) this._updateOffsets();

        const scale = rect.height / this.container.offsetHeight;
        const start = this._rowAt((viewport.top - overscan - rect.top) / scale);
        const end = Math.min(this.items.length, this._rowAt((viewport.bottom + overscan - rect.top) / scale) + 1);
        return { start, end, changed };
    }

    _rowAt(y) {
        let start = 0;
        let end = this.items.length;
        while (start < end) {
            const middle = Math.floor((start + end) / 2);
            if (this.offsets[middle + 1] <= y) start = middle + 1;
            else end = middle;
        }
        return start;
    }

    render(range) {
        if (!range) {
            if (this.mounted.size) this.clear();
            return false;
        }
        const { start, end, changed } = range;
        if (!changed && start === this.start && end === this.end && this.renderedRevision === this.revision) return false;
        const visible = new Set();
        for (let i = start; i < end; i++) visible.add(this.key(this.items[i]));
        for (const [id, row] of this.mounted) {
            if (visible.has(id)) continue;
            row.remove();
            this.mounted.delete(id);
        }
        let anchor = this.bottom;
        let needsMeasure = changed;
        for (let i = end - 1; i >= start; i--) {
            const item = this.items[i];
            const key = this.key(item);
            let row = this.mounted.get(key);
            if (row) {
                if (this.renderedRevision !== this.revision) {
                    needsMeasure = this.update(row, item) || needsMeasure;
                }
            } else {
                row = this.create(item);
                this.mounted.set(key, row);
                needsMeasure = true;
            }
            if (row.nextSibling !== anchor) this.container.insertBefore(row, anchor);
            anchor = row;
        }
        this.start = start;
        this.end = end;
        this.renderedRevision = this.revision;
        this._spaceRows();
        return needsMeasure;
    }
}

const MenuManager = {
    container: null,
    sections: new Map(),
    outOfServiceSection: null,
    busesByLineAndDestination: {},
    isInitialized: false,
    searchInput: null,
    searchResults: null,
    isSearchActive: false,
    busIndex: null,
    detachScroll: null,
    lineFrame: null,
    cancelBusIndex: null,
    rowLists: new Set(),
    rowFrame: null,

    _clearRowLists() {
        if (this.rowFrame != null) cancelAnimationFrame(this.rowFrame);
        this.rowFrame = null;
        for (const rows of this.rowLists) rows.clear();
    },

    _scheduleVehicleRows() {
        if (this.rowFrame != null) return;
        this.rowFrame = requestAnimationFrame(() => {
            this.rowFrame = null;
            if (!this.container || this.container.style.display === 'none') return;
            const viewport = this.container.getBoundingClientRect();
            const ranges = [];
            for (const rows of this.rowLists) ranges.push([rows, rows.measure(viewport)]);
            let needsMeasure = false;
            for (const [rows, range] of ranges) needsMeasure = rows.render(range) || needsMeasure;
            if (needsMeasure) this._scheduleVehicleRows();
        });
    },

    _vehicleRows(container, lineSection, dimmed = false) {
        const rows = new VehicleMenuRows(container, dimmed ? 38 : 50, bus => bus.parkNumber, bus => {
            const row = this._createBusItem(bus, lineSection.textColor);
            if (dimmed) {
                row.style.opacity = '0.55';
                row.style.filter = 'saturate(0.4)';
            }
            return row;
        }, (row, bus) => this._updateBusItem(row, bus));
        this.rowLists.add(rows);
        return rows;
    },

    cleanup() {
        this.detachScroll?.();
        this.detachScroll = null;
        if (this.lineFrame != null) cancelAnimationFrame(this.lineFrame);
        this.lineFrame = null;
        this.cancelBusIndex?.();
        this.cancelBusIndex = null;
        this.busIndex = null;
        this._clearRowLists();
        this.rowLists.clear();
        this.sections.clear();
        this.outOfServiceSection = null;
        this.searchInput = this.searchResults = null;
        this.isSearchActive = this.isInitialized = false;
        this.busesByLineAndDestination = null;
    },

    init() {
        this.container = document.getElementById('menu');
        if (!this.container) {
            console.error('Menu container not found');
            return false;
        }
        this.isInitialized = true;
        return true;
    },
    
    generateInitialStructure(busesByLineAndDestination) {
        if (!this.isInitialized && !this.init()) return;

        this.busesByLineAndDestination = busesByLineAndDestination;
        this.needsRefresh = false;
        this.detachScroll?.();
        this._clearRowLists();
        this.rowLists.clear();
        this.sections.clear();
        this.outOfServiceSection = null;
        this.container.innerHTML = '';
        
        this._createTopBar();
        this._createSearchBar();
        
        const spacer = document.createElement('div');
        spacer.style.height = '15px';
        spacer.id = 'menu-spacer';
        this.container.appendChild(spacer);
        const status = document.createElement('p');
        status.className = 'menu-network-status';
        status.setAttribute('role', 'status');
        this.container.append(status);
        this._updateContextMessage();
        
        this._insertLinesInBatches(this._getSortedLines(), busesByLineAndDestination);
    },

    _insertLinesInBatches(sortedLines, busesByLineAndDestination, index = 0) {
        const BATCH_SIZE = 3;
        const end = Math.min(index + BATCH_SIZE, sortedLines.length);
        
        for (let i = index; i < end; i++) {
            const line = sortedLines[i];
            if (this.sections.has(line)) continue;
            const lineSection = this._createLineSection(line);
            this.sections.set(line, lineSection);
            
            const destinations = busesByLineAndDestination[line];
            this._updateLineDestinations(lineSection, destinations);
            
            this.container.appendChild(lineSection.element);
        }
        
        if (end < sortedLines.length) {
            this.lineFrame = requestAnimationFrame(() => {
                this.lineFrame = null;
                this._insertLinesInBatches(sortedLines, busesByLineAndDestination, end);
            });
        } else {
            this._updateStatistics();
            this._renderOutOfServiceSection();
            this._groupNetworkLines();
        }
        this._scheduleVehicleRows();
    },

    _createSearchBar() {
        const searchContainer = document.createElement('div');
        searchContainer.id = 'search-container';
        searchContainer.style.cssText = `
            top: 78px;
            left: 0;
            right: 0;
            padding: 0 16px 10px;
            z-index: 0;
            transition: transform 0.3s ease;
            margin-top: 10px;
        `;
        
        const searchWrapper = document.createElement('div');
        // z-index: this blurred bar owns a compositing layer. Painted below the line sections (tree order), it forces
        // the first section into a layer of its own through its shadow, which forces the next one, and so on: one
        // full-height layer per line on WebKit. Stacked above them, the sections all paint into the menu's layer.
        searchWrapper.style.cssText = `
            position: relative;
            z-index: 1;
            display: flex;
            align-items: center;
            gap: 8px;
            box-shadow: rgba(0, 0, 0, 0.2) 0px 2px 10px;
            backdrop-filter: blur(17px);
            background-color: rgba(0, 0, 0, 0.46);
            border-radius: 100px;
        `;
        
        // Icône de recherche
        const searchIcon = document.createElement('div');
        searchIcon.innerHTML = `
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                <circle cx="11" cy="11" r="8" stroke="white" stroke-width="2"/>
                <path d="M21 21L16.65 16.65" stroke="white" stroke-width="2" stroke-linecap="round"/>
            </svg>
        `;
        searchIcon.style.cssText = `
            position: absolute;
            left: 15px;
            top: 50%;
            transform: translateY(-50%);
            pointer-events: none;
            opacity: 0.7;
            z-index: 2;
        `;
        
        // Input de recherche
        this.searchInput = document.createElement('input');
        this.searchInput.type = 'text';
        this.searchInput.placeholder = t('search_placeholder') || 'Rechercher ligne, destination, bus...';
        this.searchInput.id = 'menu-search-input';
        this.searchInput.style.cssText = `
            flex: 1;
            padding: 12px 45px 12px 45px;
            background: rgba(255, 255, 255, 0.1);
            border: 1px solid rgba(255, 255, 255, 0.2);
            border-radius: 25px;
            color: white;
            font-size: 15px;
            font-family: 'League Spartan', sans-serif;
            outline: none;
            transition: all 0.3s ease;
        `;
        
        // Bouton clear
        const clearButton = document.createElement('button');
        clearButton.innerHTML = `
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                <path d="M18 6L6 18M6 6L18 18" stroke="white" stroke-width="2" stroke-linecap="round"/>
            </svg>
        `;
        clearButton.style.cssText = `
            position: absolute;
            right: 7px;
            top: 50%;
            transform: translateY(-50%);
            background: rgba(255, 255, 255, 0.1);
            border: none;
            border-radius: 50%;
            width: 28px;
            height: 28px;
            display: none;
            align-items: center;
            justify-content: center;
            cursor: pointer;
            transition: all 0.2s ease;
            z-index: 2;
        `;
        
        clearButton.onmouseover = () => {
            clearButton.style.background = 'rgba(255, 255, 255, 0.2)';
            clearButton.style.transform = 'translateY(-50%) scale(1.1)';
        };
        clearButton.onmouseout = () => {
            clearButton.style.background = 'rgba(255, 255, 255, 0.1)';
            clearButton.style.transform = 'translateY(-50%) scale(1)';
        };
        
        clearButton.onclick = () => {
            this.searchInput.value = '';
            this._performSearch('');
            this.searchInput.focus();
        };
        
    this.searchInput.addEventListener('input', (e) => {
        const value = e.target.value.trim();
        clearButton.style.display = value ? 'flex' : 'none';
        this._performSearch(value);
    });

    this.searchInput.addEventListener('focus', () => {
        searchWrapper.classList.add('search-active');
        var soundAi = new Audio('../soundsUX/becabintell.wav');
        soundAi.play();
        
        this.searchInput.style.background = 'rgba(255, 255, 255, 0.15)';
        this.searchInput.style.borderColor = 'rgba(255, 255, 255, 0.4)';
        this.searchInput.style.boxShadow = '0 0 0 3px rgba(255, 255, 255, 0.1)';
    });

    this.searchInput.addEventListener('blur', () => {
        if (!this.searchInput.value.trim()) {
            searchWrapper.classList.remove('search-active');
        }
        
        this.searchInput.style.background = 'rgba(255, 255, 255, 0.1)';
        this.searchInput.style.borderColor = 'rgba(255, 255, 255, 0.2)';
        this.searchInput.style.boxShadow = 'none';
    });
        
        searchWrapper.appendChild(searchIcon);
        searchWrapper.appendChild(this.searchInput);
        searchWrapper.appendChild(clearButton);
        searchContainer.appendChild(searchWrapper);
        
        // Résultats de recherche
        this.searchResults = document.createElement('div');
        this.searchResults.id = 'search-results';
        this.searchResults.style.cssText = `
            margin-top: 10px;
            padding: 10px;
            background: rgba(0, 0, 0, 0.4);
            border-radius: 12px;
            backdrop-filter: blur(10px);
            -webkit-backdrop-filter: blur(10px);
            display: none;
            position: sticky;
        `;
        searchContainer.appendChild(this.searchResults);
        
        this.container.appendChild(searchContainer);
    },
        
    getBusIndex() {
        if (this.busIndex) return this.busIndex;
        const result = [];
        for (const [line, destinations] of Object.entries(currentVehicleMenuData())) {
            for (const [destination, buses] of Object.entries(destinations)) {
                for (const bus of buses) {
                    const vehicleLabel = bus.vehicleData?.vehicle?.label || bus.vehicleData?.vehicle?.id || 'inconnu';
                    result.push({ line, destination, vehicleLabel, parkNumber: bus.parkNumber, bus });
                }
            }
        }
        this.busIndex = result;
        return result;
    },

    _performSearch(query) {
        const searchWrapper = document.querySelector('#search-container > div');
        
        if (!query) {
            this.isSearchActive = false;
            this.searchResults.style.display = 'none';
            
            if (searchWrapper) {
                searchWrapper.classList.remove('search-active');
            }
            
            this._showAllSections();
            return;
        }
        
        this.isSearchActive = true;
        const normalizedQuery = query.toLowerCase().trim();
        
        const results = this.getBusIndex().map(item => {
            const score = this._calculateScore(item, normalizedQuery);
            return { ...item, score };
        })
        .filter(item => item.score > 0)
        .sort((a, b) => b.score - a.score);
        
        if (results.length === 0) {
            this._showNoResults();
            this._hideAllSections();
            this._scheduleVehicleRows();
            return;
        }
        
        const resultsByLine = new Map();
        results.forEach(result => {
            if (!resultsByLine.has(result.line)) {
                resultsByLine.set(result.line, []);
            }
            resultsByLine.get(result.line).push(result);
        });
        
        this._displaySearchResults(resultsByLine, normalizedQuery);
        
        this._filterSections(resultsByLine);
        this._scheduleVehicleRows();
    },

    _calculateScore(item, query) {
        let score = 0;
        const line = normalizedSearch(lineName[item.line] || rawId(item.line));
        const name = normalizedSearch(networkName(networkOf(item.line)));
        if (name.includes(query)) score += 20;
        if (line === query) score += 100;
        if (item.destination.toLowerCase() === query) score += 80;
        if (item.vehicleLabel.toLowerCase() === query) score += 90;
        
        if (line.startsWith(query)) score += 50;
        if (item.destination.toLowerCase().startsWith(query)) score += 40;
        if (item.vehicleLabel.toLowerCase().startsWith(query)) score += 45;
        
        if (line.includes(query)) score += 30;
        if (item.destination.toLowerCase().includes(query)) score += 25;
        if (item.vehicleLabel.toLowerCase().includes(query)) score += 28;
        
        if (this._fuzzyMatch(line, query)) score += 15;
        if (this._fuzzyMatch(item.destination, query)) score += 12;
        if (this._fuzzyMatch(item.vehicleLabel, query)) score += 13;
        
        if (score > 0) {
            const stops = item.bus._nextStops || [];
            const stopNames = stops.map(s => stopNameMap[s.stopId] || s.stopId).join(' ');
            
            if (stopNames.toLowerCase() === query) score += 85;
            else if (stopNames.toLowerCase().startsWith(query)) score += 42;
            else if (stopNames.toLowerCase().includes(query)) score += 27;
            
            if (this._fuzzyMatch(stopNames, query)) score += 10;
        }
        
        const matchCount = [
            line.includes(query),
            item.destination.toLowerCase().includes(query),
            item.vehicleLabel.toLowerCase().includes(query)
        ].filter(Boolean).length;
        
        if (matchCount > 1) score += 20 * matchCount;
        
        return score;
    },

    _fuzzyMatch(text, query) {
        if (!text) return false;
        text = text.toLowerCase();
        
        // Match exact
        if (text.includes(query)) return true;
        
        // Match avec caractères manquants (ex: "cnn" match "cannes")
        let textIndex = 0;
        for (let char of query) {
            textIndex = text.indexOf(char, textIndex);
            if (textIndex === -1) return false;
            textIndex++;
        }
        return true;
    },
    
    _displaySearchResults(resultsByLine, query) {
        this.searchResults.innerHTML = '';
        this.searchResults.style.display = 'block';
        
        const summary = document.createElement('div');
        summary.style.cssText = `
            color: white;
            font-size: 14px;
            margin-bottom: 15px;
            opacity: 0.8;
            font-weight: 500;
        `;
        
        const totalResults = Array.from(resultsByLine.values()).reduce((sum, arr) => sum + arr.length, 0);
        summary.textContent = `${totalResults} ${t('result' + (totalResults > 1 ? 's' : ''))} • ${resultsByLine.size} ${t('line' + (resultsByLine.size > 1 ? 's' : ''))}`;
        this.searchResults.appendChild(summary);
        
        // Afficher par ligne avec les véhicules
        Array.from(resultsByLine.entries()).slice(0, 2).forEach(([line, items]) => {
            const lineColor = lineColors[line] || '#000000';
            const textColor = getTextColor(lineColor);
            
            const lineResult = document.createElement('div');
            lineResult.style.cssText = `
                background: ${lineColor}40;
                padding: 12px;
                margin-bottom: 10px;
                border-radius: 12px;
                cursor: pointer;
                transition: all 0.2s ease;
                border: 2px solid transparent;
            `;
            
            lineResult.onmouseover = () => {
                lineResult.style.background = `${lineColor}60`;
                lineResult.style.borderColor = `${lineColor}80`;
                lineResult.style.transform = 'scale(0.98)';
            };
            
            lineResult.onmouseout = () => {
                lineResult.style.background = `${lineColor}40`;
                lineResult.style.borderColor = 'transparent';
                lineResult.style.transform = 'scale(1)';
            };
            
            lineResult.onclick = () => {
                this.searchInput.value = '';
                this._performSearch('');
                
                const lineSection = this.sections.get(line);
                if (lineSection) {
                    lineSection.element.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    lineSection.element.style.animation = 'pulse 0.5s ease';
                    setTimeout(() => {
                        lineSection.element.style.animation = '';
                    }, 500);
                }
            };
            
            const lineHeader = document.createElement('div');
            lineHeader.style.cssText = `
                display: flex;
                justify-content: space-between;
                align-items: center;
                margin-bottom: 10px;
            `;
            
            const lineTitle = document.createElement('div');
            lineTitle.style.cssText = `
                color: white;
                font-weight: 600;
                font-size: 16px;
            `;
            lineTitle.textContent = [networkName(networkOf(line)), `${t('line')} ${lineName[line] || rawId(line)}`].join(' · ');
            
            const vehicleCount = document.createElement('div');
            vehicleCount.style.cssText = `
                color: white;
                font-size: 12px;
                opacity: 0.9;
                background: rgba(0, 0, 0, 0.2);
                padding: 4px 8px;
                border-radius: 12px;
            `;
            vehicleCount.textContent = `${items.length} ${t('vehicle' + (items.length > 1 ? 's' : ''))}`;
            
            lineHeader.appendChild(lineTitle);
            lineHeader.appendChild(vehicleCount);
            
            // Destinations
            const destinationsText = document.createElement('div');
            destinationsText.style.cssText = `
                color: white;
                font-size: 13px;
                opacity: 0.85;
                margin-bottom: 10px;
            `;
            const uniqueDestinations = [...new Set(items.map(i => i.destination))];
            destinationsText.textContent = `➜ ${uniqueDestinations.join(', ')}`;
            
            const vehiclesList = document.createElement('div');
            vehiclesList.style.cssText = `
                display: flex;
                flex-direction: column;
                gap: 6px;
                margin-top: 8px;
            `;
            
            items.slice(0, 3).forEach((item, index) => {
                const vehicleItem = document.createElement('div');
                vehicleItem.style.cssText = `
                    background: rgba(0, 0, 0, 0.2);
                    padding: 8px 10px;
                    border-radius: 8px;
                    display: flex;
                    align-items: center;
                    gap: 10px;
                    transition: all 0.2s ease;
                    cursor: pointer;
                `;
                
                vehicleItem.onmouseover = () => {
                    vehicleItem.style.background = 'rgba(0, 0, 0, 0.35)';
                    vehicleItem.style.transform = 'scale(1.02)';
                };
                
                vehicleItem.onmouseout = () => {
                    vehicleItem.style.background = 'rgba(0, 0, 0, 0.2)';
                    vehicleItem.style.transform = 'scale(1)';
                };
                
                vehicleItem.onclick = (e) => {
                    e.stopPropagation();
                    safeVibrate([50, 300, 50, 30, 50], true);
                    soundsUX('MBF_Menu_VehicleSelect');
                    const marker = markerPool.get(item.bus.parkNumber);
                    if (!marker) return;
                    mountVehicleMarker(marker);
                    map.setView(marker.getLatLng(), 15);
                    marker.openPopup();
                    closeMenu();
                    this.searchInput.value = '';
                    this._performSearch('');
                };
                
                const vehicleBadge = document.createElement('span');
                vehicleBadge.style.cssText = `
                    background: rgba(255, 255, 255, 0.2);
                    color: white;
                    padding: 4px 8px;
                    border-radius: 6px;
                    font-weight: 600;
                    font-size: 12px;
                    min-width: 50px;
                    text-align: center;
                `;
                vehicleBadge.textContent = item.vehicleLabel.replace(/Véhicule inconnu\.?/, "inconnu");
                
                const destInfo = document.createElement('span');
                destInfo.style.cssText = `
                    color: white;
                    font-size: 13px;
                    opacity: 0.9;
                    flex: 1;
                `;
                destInfo.textContent = item.destination;
                
                vehicleItem.appendChild(vehicleBadge);
                vehicleItem.appendChild(destInfo);
                
                vehiclesList.appendChild(vehicleItem);
            });
                
            if (items.length > 3) {
                const moreVehicles = document.createElement('div');
                moreVehicles.style.cssText = `
                    color: white;
                    font-size: 12px;
                    opacity: 0.6;
                    text-align: center;
                    margin-top: 4px;
                    font-style: italic;
                `;
                moreVehicles.textContent = `+ ${items.length - 3} ${t('other')} ${t('vehicles')}`;
                vehiclesList.appendChild(moreVehicles);
            }
            
            lineResult.appendChild(lineHeader);
            lineResult.appendChild(destinationsText);
            lineResult.appendChild(vehiclesList);
            this.searchResults.appendChild(lineResult);
        });
        
        if (resultsByLine.size > 10) {
            const more = document.createElement('div');
            more.style.cssText = `
                color: white;
                font-size: 13px;
                opacity: 0.6;
                text-align: center;
                margin-top: 10px;
                padding: 8px;
                background: rgba(255, 255, 255, 0.05);
                border-radius: 8px;
            `;
            more.textContent = `+ ${resultsByLine.size - 10} ${t('other_lines')}`;
            this.searchResults.appendChild(more);
        }
    },    

    _showNoResults() {
        this.searchResults.innerHTML = '';
        this.searchResults.style.display = 'block';
        
        const noResults = document.createElement('div');
        noResults.style.cssText = `
            color: white;
            text-align: center;
            padding: 20px;
            opacity: 0.6;
        `;
        noResults.innerHTML = `
            <div style="font-size: 40px; margin-bottom: 10px;">🔍</div>
            <div style="font-size: 16px;">${t('no_results') || 'Aucun résultat'}</div>
        `;
        this.searchResults.appendChild(noResults);
    },
    
    _showAllSections() {
        this.sections.forEach((section) => {
            section.element.style.display = '';
            section.element.style.opacity = '1';
            section.element.style.transform = '';
            section.element.style.transition = '';
        });
        this._scheduleVehicleRows();
    },

    _hideAllSections() {
        this.sections.forEach((section) => {
            section.element.style.display = 'none';
            section.element.style.opacity = '';
            section.element.style.transform = '';
        });
    },

    _filterSections(resultsByLine) {
        let visibleIndex = 0;
        const MAX_ANIMATED = 8; // Au-delà, pas d'animation

        this.sections.forEach((section, line) => {
            if (resultsByLine.has(line)) {
                section.element.style.display = '';
                if (visibleIndex < MAX_ANIMATED) {
                    section.element.style.opacity = '0';
                    section.element.style.transform = 'translateY(20px)';
                    const idx = visibleIndex;
                    setTimeout(() => {
                        section.element.style.transition = 'opacity 0.3s ease, transform 0.3s ease';
                        section.element.style.opacity = '1';
                        section.element.style.transform = 'translateY(0)';
                    }, idx * 50);
                } else {
                    section.element.style.opacity = '1';
                    section.element.style.transform = '';
                    section.element.style.transition = '';
                }
                visibleIndex++;
            } else {
                section.element.style.display = 'none';
                section.element.style.opacity = '';
                section.element.style.transform = '';
                section.element.style.transition = '';
            }
        });
    },

    updateData(busesByLineAndDestination) {
        if (!this.isInitialized) return;
        const interrupted = this.lineFrame != null;
        if (interrupted) cancelAnimationFrame(this.lineFrame);
        this.lineFrame = null;
        this._updateContextMessage();
        this.busesByLineAndDestination = busesByLineAndDestination;
        this.busIndex = null;

        const newLines = new Set(Object.keys(busesByLineAndDestination));
        const currentLines = new Set(this.sections.keys());
        if (!currentLines.size && newLines.size) {
            this._insertLinesInBatches(this._getSortedLines(), busesByLineAndDestination);
            return;
        }

        for (const line of currentLines) {
            if (!newLines.has(line)) {
                this._removeLine(line);
            }
        }
        
        for (const line of newLines) {
            if (this.sections.has(line)) {
                this._updateLineDestinations(this.sections.get(line), busesByLineAndDestination[line]);
            } else {
                this._addLine(line, busesByLineAndDestination[line]);
            }
        }
        
        this._updateStatistics();
        this._renderOutOfServiceSection();
        if (interrupted || newLines.size !== currentLines.size || [...newLines].some(line => !currentLines.has(line))) this._groupNetworkLines();
        this._scheduleVehicleRows();

        if (!this.isSearchActive || this.cancelBusIndex) return;
        const refreshIndex = () => {
            this.cancelBusIndex = null;
            if (this.isSearchActive && this.searchInput) this._performSearch(this.searchInput.value);
        };
        if (window.requestIdleCallback && window.cancelIdleCallback) {
            const id = window.requestIdleCallback(refreshIndex, { timeout: 250 });
            this.cancelBusIndex = () => window.cancelIdleCallback(id);
        } else {
            const id = setTimeout(refreshIndex, 50);
            this.cancelBusIndex = () => clearTimeout(id);
        }
    },
    
    _updateContextMessage() {
        const status = this.container.querySelector('.menu-network-status');
        if (!status) return;
        status.textContent = contextMessage('vehicles');
        status.hidden = !status.textContent;
    },

    _groupNetworkLines() {
        const target = document.getElementById('menu-main-content-wrapper') || this.container;
        target.querySelectorAll('.menu-network-heading').forEach(heading => heading.remove());
        if (visibleNetworkIds.size < 2) return;
        let last;
        for (const line of this._getSortedLines()) {
            const section = this.sections.get(line)?.element;
            if (!section) continue;
            const id = networkOf(line);
            if (id !== last) {
                const heading = document.createElement('h2');
                heading.className = 'menu-network-heading';
                heading.textContent = networkName(id);
                target.insertBefore(heading, this.outOfServiceSection?.element?.parentElement === target ? this.outOfServiceSection.element : null);
                last = id;
            }
            target.insertBefore(section, this.outOfServiceSection?.element?.parentElement === target ? this.outOfServiceSection.element : null);
        }
    },

    _createTopBar() {
        const topBar = document.createElement('div');
        topBar.id = 'menu-top-bar';
        topBar.classList.add('menu-top-bar', 'animate-zoom-ripple', 'ripple-container');
        topBar.style.cssText = `
            position: sticky;
            top: 10px;
            left: 0;
            background-color: #00000075;
            color: white;
            padding: 9px;
            display: flex;
            align-items: center;
            justify-content: space-between;
            z-index: 1001;
            transition: transform 0.3s ease;
            box-shadow: 0 2px 10px rgba(0, 0, 0, 0.2);
            backdrop-filter: blur(17px);
            -webkit-backdrop-filter: blur(17px);
            width: fit-content;
            margin: 10px 15px 0px;
            border-radius: 33px;
            gap: 12px;
        `;
        
        const backButton = document.createElement('div');
        backButton.innerHTML = `
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                <path d="M15 6L9 12L15 18" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
        `;
        backButton.style.cssText = `
            display: flex;
            align-items: center;
            justify-content: center;
            cursor: pointer;
            padding: 8px;
            margin-right: 5px;
            border-radius: 33px;
            transition: background 0.2s ease;
        `;
        backButton.onmouseover = () => backButton.style.background = 'rgba(255, 255, 255, 0.1)';
        backButton.onmouseout = () => backButton.style.background = 'transparent';
        backButton.onclick = closeMenu;
        
        const title = document.createElement('div');
        title.className = 'menu-title';
        title.id = 'menu-statistics';
        title.textContent = networkText("vehiclesInService");
        title.style.cssText = `font-size: 20px; font-weight: 500;`;

        const statsButton = document.createElement('div');
        statsButton.id = 'menu-stats-toggle-btn';
        statsButton.innerHTML = `
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                <path d="M3 3V21H21" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                <path d="M7 16L11 10L15 13L20 7" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
        `;
        statsButton.style.cssText = `
            display: flex;
            align-items: center;
            justify-content: center;
            cursor: pointer;
            padding: 8px;
            border-radius: 33px;
            transition: background 0.2s ease;
            opacity: 0.85;
        `;
        statsButton.onmouseover = () => statsButton.style.background = 'rgba(255, 255, 255, 0.15)';
        statsButton.onmouseout = () => statsButton.style.background = 'transparent';
        statsButton.onclick = () => this._toggleStatsView();

        topBar.appendChild(backButton);
        topBar.appendChild(title);
        topBar.appendChild(statsButton);
        this.container.appendChild(topBar);

        let lastScrollTop = 0;
        let frame;
        const refreshRows = () => this._scheduleVehicleRows();
        const onScroll = () => {
            refreshRows();
            if (frame != null) return;
            frame = requestAnimationFrame(() => {
                frame = null;
                const scrollTop = this.container.scrollTop;
                topBar.style.transform = scrollTop > lastScrollTop && scrollTop > 50
                    ? 'translateY(-130%)' : 'translateY(0)';
                lastScrollTop = scrollTop;
                this._handleScrollAnimations();
            });
        };
        this.container.addEventListener('scroll', onScroll, { passive: true });
        window.addEventListener('resize', refreshRows);
        this.detachScroll = () => {
            this.container.removeEventListener('scroll', onScroll);
            window.removeEventListener('resize', refreshRows);
            if (frame != null) cancelAnimationFrame(frame);
        };
    },

    _handleScrollAnimations() {
        const wrapper = document.getElementById('menu-main-content-wrapper');
        const containerToCheck = wrapper || this.container;
        // Only sections still waiting for their reveal can change: skip the layout reads (one per line, at every
        // scroll frame, right after the row lists wrote to the DOM) when none is pending.
        const sections = [...containerToCheck.querySelectorAll('.linesection')].filter(section =>
            section.style.opacity === '0' || section.style.transform === 'translateY(20px)');
        if (!sections.length) return;
        const containerRect = this.container.getBoundingClientRect();

        const visibleSections = [];
        sections.forEach(section => {
            const sectionRect = section.getBoundingClientRect();
            const sectionTop = sectionRect.top - containerRect.top;
            const sectionBottom = sectionRect.bottom - containerRect.top;
            const isVisible = sectionBottom > 0 && sectionTop < containerRect.height;

            if (isVisible) visibleSections.push(section);
        });
        for (const section of visibleSections) {
            if (section.style.opacity === '0') section.style.opacity = '1';
            if (section.style.transform === 'translateY(20px)') section.style.transform = '';
        }
    },
    
    // The press feedback of a section (transform and opacity transition) gives it a compositing layer for the
    // duration. WebKit then promotes every section painted after it whose box touches its shadow, one after the
    // other down to the last line: hundreds of full-height layers at the very moment a line or a vehicle is tapped.
    // Painting the pressed section last removes the chain; the clip keeps its lower shadow limited to the gap where
    // the next card used to cover it, so the rendering is unchanged.
    _raiseSection(section, raised) {
        clearTimeout(section._restTimer);
        if (raised) {
            section.style.zIndex = '2';
            section.style.clipPath = section.nextElementSibling?.classList.contains('linesection')
                ? 'inset(-60px -60px -10px -60px)' : '';
        } else {
            // Kept until the release transition (0.2 s) has ended.
            section._restTimer = setTimeout(() => { section.style.zIndex = section.style.clipPath = ''; }, 400);
        }
    },

    _createLineSection(line) {
        const lineNameText = lineName[line] || t("unknown_line");
        const lineColor = lineColors[line] || '#000000e6';
        const textColor = getTextColor(lineColor);
        
        const lineSection = document.createElement('div');
        lineSection.dataset.line = line;
        lineSection.classList.add('linesection', 'ripple-container');
        
        lineSection.style.cssText = `
            background-color: ${lineColor}f0 !important;
            margin-bottom: 10px;
            margin-left: 10px;
            margin-right: 10px;
            padding: 10px;
            border-radius: 16px;
            position: relative;
            overflow: hidden;
            transition: transform 0.2s ease, opacity 0.2s ease, box-shadow 0.2s ease;
            box-shadow: 0 0px 20px 3px rgba(0, 0, 0, 0.1);
        `;

        
        // Beams
        const beam1 = document.createElement('div');
        beam1.classList.add('light-beam', 'beam1');
        lineSection.appendChild(beam1);
        
        const beam2 = document.createElement('div');
        beam2.classList.add('light-beam', 'beam2');
        lineSection.appendChild(beam2);
        
        const beam3 = document.createElement('div');
        beam3.classList.add('light-beam', 'beam3');
        lineSection.appendChild(beam3);
        
        // Favorite button
        const favoriteButton = document.createElement('button');
        favoriteButton.className = 'favorite-button';
        favoriteButton.style.cssText = `
            position: absolute;
            right: 5px;
            top: 5px;
            background: none;
            border: none;
            color: ${textColor};
            font-size: 20px;
            cursor: pointer;
            z-index: 10;
        `;
        favoriteButton.innerHTML = favoriteLines.has(line) ? '🌟' : '☆';
        favoriteButton.onclick = async (e) => {
            e.stopPropagation();
            const isFavorite = favoriteLines.has(line);
            await animateFavoriteTransition(e.target, lineSection, line, isFavorite);
        };
        
        // Title
        const lineTitle = document.createElement('div');
        lineTitle.className = 'line-title';
        lineTitle.textContent = `${t("line")} ${lineNameText}`;
        lineTitle.style.cssText = `
            font-size: 23px;
            font-weight: 500;
            color: ${textColor};
            padding-right: 30px;
            padding-left: 10px;
            position: relative;
            z-index: 1;
        `;
        
        // Destinations container
        const destinationsContainer = document.createElement('div');
        destinationsContainer.className = 'destinations-container';
        destinationsContainer.style.cssText = `
            position: relative;
            z-index: 1;
        `;
        
        lineSection.appendChild(lineTitle);
        lineSection.appendChild(favoriteButton);
        lineSection.appendChild(destinationsContainer);

        const unavailableContainer = document.createElement('div');
        unavailableContainer.className = 'unavailable-container';
        unavailableContainer.style.cssText = `position: relative; z-index: 1;`;
        lineSection.appendChild(unavailableContainer);
        
        lineSection.onmouseenter = () => {
            this._raiseSection(lineSection, true);
            lineSection.style.transform = 'scale(0.99)';
            lineSection.style.opacity = '0.9';
            lineSection.style.boxShadow = '0 0px 20px 11px rgba(0, 0, 0, 0.1)';
            lineSection.style.backgroundColor = lineColor;
        };

        lineSection.onmouseleave = () => {
            this._raiseSection(lineSection, false);
            lineSection.style.transform = '';
            lineSection.style.opacity = '1';
            lineSection.style.boxShadow = '0 0px 20px 3px rgba(0, 0, 0, 0.1)';
            lineSection.style.backgroundColor = lineColor;
        };
        
        lineSection.onclick = () => {
            if (localStorage.getItem('astuce') !== 'true') {
                localStorage.setItem('astuce', 'true');
                toastBottomRight.info(`${t("astuceselectligne")}`);
            }
            safeVibrate([50, 30, 50], true);
            soundsUX('MBF_Menu_LineSelect');
            const lc = parseInt(localStorage.getItem('mbf_lines_consulted') || '0', 10);
            localStorage.setItem('mbf_lines_consulted', (lc + 1).toString());
            selectedLine = line;
            filterByLine(line);
            closeMenu();
        };
        
        return {
            element: lineSection,
            destinationsContainer: destinationsContainer,
            unavailableContainer: unavailableContainer,
            destinations: new Map(),
            lineColor: lineColor,
            textColor: textColor
        };
    },
    
    _addDestinationToSection(lineSection, destination) {
        const destinationSection = document.createElement('div');
        destinationSection.className = 'destination-section';
        destinationSection.dataset.destination = destination;
        destinationSection.style.cssText = `
            margin-top: 5px;
            padding-left: 10px;
        `;
        
        const destinationTitle = document.createElement('div');
        destinationTitle.className = 'destination-title';
        destinationTitle.textContent = `➜ ${destination}`;
        destinationTitle.style.cssText = `
            font-size: 19px;
            font-weight: normal;
            margin-bottom: 4px;
            color: ${lineSection.textColor};
        `;
        
        const busesContainer = document.createElement('div');
        busesContainer.className = 'buses-container';
        
        destinationSection.appendChild(destinationTitle);
        destinationSection.appendChild(busesContainer);
        
        const destData = { element: destinationSection, rows: this._vehicleRows(busesContainer, lineSection) };
        lineSection.destinations.set(destination, destData);
        lineSection.destinationsContainer.appendChild(destinationSection);
        return destData;
    },

    _formatOutOfServiceTimestamp(ts) {
        if (ts === undefined || ts === null || ts === '') return t('unknownarrival');

        const value = Number(ts);
        if (!Number.isFinite(value)) return t('unknownarrival');

        const d = new Date(value * 1000);
        const now = new Date();
        const hh = String(d.getHours()).padStart(2, '0');
        const mm = String(d.getMinutes()).padStart(2, '0');
        const timeText = `${hh}:${mm}`;

        const isSameDay = d.getFullYear() === now.getFullYear()
            && d.getMonth() === now.getMonth()
            && d.getDate() === now.getDate();

        if (isSameDay) {
            return timeText;
        }

        const dd = String(d.getDate()).padStart(2, '0');
        const MM = String(d.getMonth() + 1).padStart(2, '0');
        return `${dd}/${MM} ${timeText}`;
    },

    _createOutOfServiceBusItem(id, textColor) {
        const marker = markerPool.active.get(id);
        const vehicleLabel = marker?.vehicleData?.vehicle?.label || marker?.vehicleData?.vehicle?.id || rawId(id) || 'inconnu';
        const displayLabel = vehicleLabel.toString()
            .replace('TCAR:Vehicle::', '')
            .replace(':LOC', '')
            .replace(/^(RLA|SUM|TCA)/, '')
            .padStart(3, '0');

        const busItem = document.createElement('div');
        busItem.className = 'bus-item ripple-container menu-item';
        busItem.style.cssText = `
            display: flex;
            align-items: center;
            gap: 10px;
            overflow: hidden;
            box-shadow: 0 0 7px 0px rgb(0 0 0 / 24%);
            cursor: pointer;
            font-family: League Spartan;
            color: ${textColor};
            padding: 5px 10px;
            margin-bottom: 8px;
            background-color: rgba(0, 0, 0, 0.05);
            border-radius: 8px;
            position: relative;
        `;

        const backgroundContainer = document.createElement('div');
        backgroundContainer.className = 'background-thumbnail';
        backgroundContainer.style.cssText = `
            position: absolute;
            right: 8px;
            bottom: 0;
            display: flex;
            align-items: center;
            justify-content: flex-end;
            pointer-events: none;
            opacity: 0.15;
            z-index: 0;
            scale: 1.7;
        `;
        backgroundContainer.innerHTML = getVehicleBrandHtmlLight(vehicleLabel, networkOf(id));

        const thumbnailImg = backgroundContainer.querySelector('.vehicle-thumbnaill');
        if (thumbnailImg) {
            thumbnailImg.style.height = '80%';
            thumbnailImg.style.width = 'auto';
            thumbnailImg.style.maxHeight = '40px';
            thumbnailImg.style.objectFit = 'contain';
        }

        const frontContent = document.createElement('div');
        frontContent.className = 'bus-front-content';
        frontContent.style.cssText = `
            display: flex;
            align-items: center;
            gap: 10px;
            width: 100%;
            position: relative;
            z-index: 1;
        `;

        const busIdBox = document.createElement('div');
        busIdBox.className = 'bus-id';
        busIdBox.textContent = displayLabel;
        busIdBox.style.cssText = `
            padding: 5px 10px;
            background-color: #00000017;
            border-radius: 6px;
            font-weight: bold;
            color: ${textColor};
            display: inline-block;
            text-align: center;
            min-width: 40px;
        `;

        const contentContainer = document.createElement('div');
        contentContainer.className = 'bus-info-container';
        contentContainer.style.cssText = `
            display: flex;
            flex-direction: column;
            flex-grow: 1;
        `;

        const mainText = document.createElement('div');
        mainText.className = 'bus-main-text';
        mainText.style.cssText = `
            display: flex;
            align-items: center;
            gap: 8px;
            font-size: 1.1em;
            font-weight: 500;
            color: ${textColor};
        `;

        const arrivalText = document.createElement('div');
        arrivalText.className = 'bus-arrival-text';
        arrivalText.style.cssText = `
            font-size: 0.9em;
            opacity: 0.8;
            color: ${textColor};
        `;

        contentContainer.appendChild(mainText);
        contentContainer.appendChild(arrivalText);
        frontContent.appendChild(busIdBox);
        frontContent.appendChild(contentContainer);
        busItem.appendChild(backgroundContainer);
        busItem.appendChild(frontContent);

        this._updateOutOfServiceBusItem(busItem, id);
        busItem.onclick = (event) => {
            event.stopPropagation();
            safeVibrate([50, 300, 50, 30, 50], true);
            soundsUX('MBF_Menu_VehicleSelect');
            const marker = markerPool.active.get(id);
            if (marker) {
                mountVehicleMarker(marker);
                smoothFlyTo(marker.getLatLng(), 15);
                marker.openPopup();
                closeMenu();
                if (selectedLine) resetMapView();
            } else {
                toastBottomRight.info(t("unavailabletrip"));
            }
        };

        return busItem;
    },

    _updateOutOfServiceBusItem(row, id) {
        const marker = markerPool.active.get(id);
        const lastRouteId = marker?.line && rawId(marker.line) !== 'Inconnu'
            ? marker.line
            : window.vehicleLastRoute?.[id];
        const lastLineName = lastRouteId ? (lineName[lastRouteId] || lastRouteId) : t('unknown_line');
        const end = this._formatOutOfServiceTimestamp(window.vehicleServiceEnd?.[id]);
        return this._setBusItemText(row, '.bus-main-text', `${t('last_known_line')} : ${lastLineName}`, `${t('service_end')} : ${end}`);
    },

    _renderOutOfServiceSection() {
        const cutoff = Date.now() / 1000 - 90 * 3600;
        const times = window.vehicleServiceEnd || {};
        const ids = Object.keys(times).filter(id => {
            const end = Number(times[id]);
            return visibleNetworkIds.has(networkOf(id)) && times[id] != null && Number.isFinite(end) && end > cutoff;
        });
        if (!ids.length) {
            if (this.outOfServiceSection) {
                this.rowLists.delete(this.outOfServiceSection.rows);
                this.outOfServiceSection.element.remove();
                this.outOfServiceSection = null;
            }
            return;
        }
        ids.sort((a, b) => a.localeCompare(b));
        if (!this.outOfServiceSection) this._createOutOfServiceSection();
        this.outOfServiceSection.rows.setItems(ids);
    },

    _createOutOfServiceSection() {
        const lineColor = '#404040';
        const textColor = getTextColor(lineColor);
        const section = document.createElement('div');
        section.classList.add('linesection', 'ripple-container', 'out-of-service-section');
        section.dataset.type = 'out-of-service';
        section.style.cssText = `
            background-color: ${lineColor}f0 !important;
            margin-bottom: 10px;
            margin-left: 10px;
            margin-right: 10px;
            padding: 10px;
            border-radius: 16px;
            position: relative;
            overflow: hidden;
            transition: transform 0.2s ease, opacity 0.2s ease, box-shadow 0.2s ease;
            box-shadow: 0 0px 20px 3px rgba(0, 0, 0, 0.1);
        `;

        const beam1 = document.createElement('div');
        beam1.classList.add('light-beam', 'beam1');
        const beam2 = document.createElement('div');
        beam2.classList.add('light-beam', 'beam2');
        const beam3 = document.createElement('div');
        beam3.classList.add('light-beam', 'beam3');
        section.appendChild(beam1);
        section.appendChild(beam2);
        section.appendChild(beam3);

        const title = document.createElement('div');
        title.className = 'line-title';
        title.textContent = t('out_of_service_title');
        title.style.cssText = `
            font-size: 23px;
            font-weight: 500;
            color: ${textColor};
            padding-right: 30px;
            padding-left: 10px;
            position: relative;
            z-index: 1;
        `;

        const container = document.createElement('div');
        container.className = 'destinations-container';
        container.style.cssText = `position: relative; z-index: 1;`;

        const destinationSection = document.createElement('div');
        destinationSection.className = 'destination-section';
        destinationSection.style.cssText = `
            margin-top: 5px;
            padding-left: 10px;
        `;

        const destinationTitle = document.createElement('div');
        destinationTitle.className = 'destination-title';
        destinationTitle.textContent = `➜ ${t('out_of_service_title')}`;
        destinationTitle.style.cssText = `
            font-size: 19px;
            font-weight: normal;
            margin-bottom: 4px;
            color: ${textColor};
        `;

        const busesContainer = document.createElement('div');
        busesContainer.className = 'buses-container';

        const rows = new VehicleMenuRows(busesContainer, 48, id => id,
            id => this._createOutOfServiceBusItem(id, textColor),
            (row, id) => this._updateOutOfServiceBusItem(row, id));
        this.rowLists.add(rows);

        destinationSection.appendChild(destinationTitle);
        destinationSection.appendChild(busesContainer);
        container.appendChild(destinationSection);
        section.appendChild(title);
        section.appendChild(container);

        section.onmouseenter = () => {
            section.style.transform = 'scale(0.99)';
            section.style.opacity = '0.9';
            section.style.boxShadow = '0 0px 20px 11px rgba(0, 0, 0, 0.1)';
            section.style.backgroundColor = lineColor;
        };
        section.onmouseleave = () => {
            section.style.transform = '';
            section.style.opacity = '1';
            section.style.boxShadow = '0 0px 20px 3px rgba(0, 0, 0, 0.1)';
            section.style.backgroundColor = lineColor;
        };

        this.outOfServiceSection = { element: section, rows };
        const target = document.getElementById('menu-main-content-wrapper') || this.container;
        target.appendChild(section);
    },
    
    _createBusItem(bus, textColor) {
        const marker = bus.vehicle;
        const { nextStopInfo, terminusInfo } = this._getBusInfo(marker);
        
        const busItem = document.createElement('div');
        const isUnavailable = nextStopInfo === t("unavailabletrip");
        busItem.dataset.unavailable = isUnavailable ? 'true' : 'false';
        busItem.className = 'bus-item ripple-container menu-item';
        busItem.dataset.busId = bus.parkNumber;
        busItem.style.cssText = `
            display: flex;
            align-items: center;
            gap: 10px;
            overflow: hidden;
            box-shadow: 0 0 7px 0px rgb(0 0 0 / 24%);
            cursor: pointer;
            font-family: League Spartan;
            color: ${textColor};
            padding: 5px 10px;
            margin-bottom: 8px;
            background-color: rgba(0, 0, 0, 0.05);
            border-radius: 8px;
            position: relative;
        `;
        
        const vehicleLabel = bus.vehicleData?.vehicle?.label || 
                            bus.vehicleData?.vehicle?.id || 
                            "Véhicule inconnu";
        const vehicleBrandHtmlLight = getVehicleBrandHtmlLight(vehicleLabel, marker._network);
        
        const backgroundContainer = document.createElement('div');
        backgroundContainer.className = 'background-thumbnail';
        backgroundContainer.style.cssText = `
            position: absolute;
            right: 8px;
            bottom: 0;
            display: flex;
            align-items: center;
            justify-content: flex-end;
            pointer-events: none;
            opacity: 0.2;
            z-index: 0;
            scale: 1.7;
        `;
        backgroundContainer.innerHTML = vehicleBrandHtmlLight;
        
        const thumbnailImg = backgroundContainer.querySelector('.vehicle-thumbnaill');
        if (thumbnailImg) {
            thumbnailImg.style.height = '80%';
            thumbnailImg.style.width = 'auto';
            thumbnailImg.style.maxHeight = '40px';
            thumbnailImg.style.objectFit = 'contain';
        }
        
        const frontContent = document.createElement('div');
        frontContent.className = 'bus-front-content';
        frontContent.style.cssText = `
            display: flex;
            align-items: center;
            gap: 10px;
            width: 100%;
            position: relative;
            z-index: 1;
        `;
        
        const displayLabel = vehicleLabel?.toString().padStart(3, '0').replace("TCAR:Vehicle::", "").replace(":LOC", "").replace("RLA", "").replace("SUM", "").replace("TCA", "").replace(/Véhicule inconnu\.?/, "inconnu");
        const busIdBox = document.createElement('div');
        busIdBox.className = 'bus-id';
        busIdBox.textContent = displayLabel;
        busIdBox.style.cssText = `
            padding: 2px 8px;
            background-color: #00000017;
            border-radius: 6px;
            font-weight: bold;
            color: ${textColor};
            display: inline-block;
            text-align: center;
            padding: 5px 10px;
        `;
        
        const contentContainer = document.createElement('div');
        contentContainer.className = 'bus-info-container';
        contentContainer.style.cssText = `
            display: flex;
            flex-direction: column;
            flex-grow: 1;
        `;
        
        const mainText = document.createElement('div');
        mainText.className = 'bus-main-text';
        mainText.style.cssText = `
            display: flex;
            align-items: center;
            gap: 10px;
            font-size: 1.2em;
            font-weight: 500;
            color: ${textColor};
        `;
        
        const infoText = document.createElement('span');
        infoText.textContent = nextStopInfo;
        mainText.appendChild(infoText);
        
        const arrivalText = document.createElement('div');
        arrivalText.className = 'bus-arrival-text';
        arrivalText.textContent = terminusInfo;
        arrivalText.style.cssText = `
            font-size: 0.9em;
            opacity: 0.8;
            color: ${textColor};
        `;
        
        contentContainer.appendChild(mainText);
        contentContainer.appendChild(arrivalText);
        
        frontContent.appendChild(busIdBox);
        frontContent.appendChild(contentContainer);
        
        busItem.appendChild(backgroundContainer);
        busItem.appendChild(frontContent);
        try {
        
        const navBtn = document.createElement('button');
        navBtn.style.cssText = `
            position: absolute;
            right: 8px;
            top: 50%;
            transform: translateY(-50%);
            background: rgba(0,0,0,0.18);
            border: none;
            border-radius: 50%;
            width: 32px; height: 32px;
            display: flex; align-items: center; justify-content: center;
            cursor: pointer;
            z-index: 2;
            transition: background 0.2s, transform 0.15s;
        `;
        navBtn.innerHTML = `
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none"
                stroke="#ffffff" stroke-width="2.2"
                stroke-linecap="round" stroke-linejoin="round">
            <polygon points="3 11 22 2 13 21 11 13 3 11"/>
            </svg>`;
        navBtn.title = "Naviguer vers ce véhicule";
        navBtn.addEventListener('mousedown', e => e.stopPropagation());
        navBtn.addEventListener('touchstart', e => e.stopPropagation(), { passive: true });
        navBtn.onclick = (e) => {
            e.stopPropagation();
            safeVibrate([30, 40, 30], true);
            soundsUX('MBF_SelectedVehicle_DoorOpen');
            const marker = markerPool.get(bus.parkNumber);
            if (marker) openVehicleNavigation(bus.parkNumber, marker);
        };

        frontContent.style.paddingRight = '42px'; 
        busItem.appendChild(navBtn);
        } catch(e) {
            console.warn('NavBtn error:', e);
        }

        busItem.onclick = (event) => {
            event.stopPropagation();
            safeVibrate([50, 300, 50, 30, 50], true);
            soundsUX('MBF_Menu_VehicleSelect');
            const marker = markerPool.get(bus.parkNumber);
            if (!marker) return;
            mountVehicleMarker(marker);
            smoothFlyTo(marker.getLatLng(), 15);
            marker.openPopup();
            closeMenu();
            if (selectedLine) resetMapView();
        };
        
        return busItem;
    },

    _createUnavailableRows(lineSection) {
        const container = lineSection.unavailableContainer;
        // btn toggle
        const toggle = document.createElement('div');
        toggle.style.cssText = `
            display: flex;
            align-items: center;
            gap: 8px;
            cursor: pointer;
            padding: 6px 16px;
            margin-top: 4px;
            border-radius: 8px;
            transition: background 0.2s;
            user-select: none;
        `;

        const arrow = document.createElement('span');
        arrow.textContent = '↬';
        arrow.style.cssText = `
            font-size: 14px;
            color: ${lineSection.textColor};
            opacity: 0.6;
            transition: transform 0.25s ease;
            display: inline-block;
        `;

        const label = document.createElement('span');
        label.style.cssText = `
            font-size: 14px;
            color: ${lineSection.textColor};
            opacity: 0.65;
        `;

        toggle.appendChild(arrow);
        toggle.appendChild(label);

        const fold = document.createElement('div');
        fold.style.cssText = 'display:grid;grid-template-rows:0fr;transition:grid-template-rows 0.35s cubic-bezier(0.4,0,0.2,1);padding-left:10px';
        const clip = document.createElement('div');
        clip.style.overflow = 'hidden';
        const list = document.createElement('div');
        const rows = this._vehicleRows(list, lineSection, true);
        rows.collapsed = true;
        clip.append(list);
        fold.append(clip);

        toggle.onclick = event => {
            event.stopPropagation();
            rows.collapsed = !rows.collapsed;
            arrow.style.transform = rows.collapsed ? '' : 'rotate(90deg)';
            fold.style.gridTemplateRows = rows.collapsed ? '0fr' : '1fr';
            this._scheduleVehicleRows();
        };
        fold.ontransitionend = () => this._scheduleVehicleRows();
        container.append(toggle, fold);
        return { label, rows };
    },

    _updateLineDestinations(lineSection, destinations) {
        const now = Date.now() / 1000;
        const unavailable = [];
        for (const [destination, group] of lineSection.destinations) {
            if (Object.hasOwn(destinations, destination)) continue;
            this.rowLists.delete(group.rows);
            group.element.remove();
            lineSection.destinations.delete(destination);
        }
        for (const destination of Object.keys(destinations).sort()) {
            const group = lineSection.destinations.get(destination) || this._addDestinationToSection(lineSection, destination);
            const available = [];
            for (const bus of destinations[destination]) {
                const marker = bus.vehicle;
                const servesStop = Transit.vehicleServesUpcomingStop(marker._resolvedJourney.journey.stops,
                    marker._positionRecord.vehicle, now, marker._minimumSequence, marker._observedSequence);
                (servesStop ? available : unavailable).push(bus);
            }
            group.element.hidden = !available.length;
            group.rows.setItems(available);
        }
        if (unavailable.length || lineSection.unavailable) {
            const group = lineSection.unavailable ||= this._createUnavailableRows(lineSection);
            group.label.textContent = `${unavailable.length} ${t('unavailabletrip_count') || 'hors service / sans données'}`;
            group.rows.setItems(unavailable);
            lineSection.unavailableContainer.hidden = !unavailable.length;
        }
    },

    _addLine(line, destinations) {
        const lineSection = this._createLineSection(line);
        this.sections.set(line, lineSection);

        const wrapper = document.getElementById('menu-main-content-wrapper');
        const target = wrapper || this.container;

        const sortedLines = this._getSortedLines();
        const index = sortedLines.indexOf(line);

        const nextElement = this.sections.get(sortedLines[index + 1])?.element;
        const history = this.outOfServiceSection?.element;
        const before = nextElement?.parentElement === target ? nextElement : history;
        target.insertBefore(lineSection.element, before?.parentElement === target ? before : null);

        this._updateLineDestinations(lineSection, destinations);
    },
    
    _removeLine(line) {
        const lineSection = this.sections.get(line);
        if (!lineSection) return;
        
        for (const group of lineSection.destinations.values()) this.rowLists.delete(group.rows);
        if (lineSection.unavailable) this.rowLists.delete(lineSection.unavailable.rows);
        lineSection.element.remove();
        this.sections.delete(line);
    },

    _setBusItemText(row, mainSelector, nextStopInfo, terminusInfo) {
        const main = row.querySelector(mainSelector);
        const arrival = row.querySelector('.bus-arrival-text');
        let changed = false;
        if (main.textContent !== nextStopInfo) {
            main.textContent = nextStopInfo;
            changed = true;
        }
        if (arrival.textContent !== terminusInfo) {
            arrival.textContent = terminusInfo;
            changed = true;
        }
        return changed;
    },

    _updateBusItem(busItem, bus) {
        const { nextStopInfo, terminusInfo } = this._getBusInfo(bus.vehicle);
        busItem.dataset.unavailable = String(nextStopInfo === t("unavailabletrip"));
        return this._setBusItemText(busItem, '.bus-main-text span', nextStopInfo, terminusInfo);
    },

    _getBusInfo(marker) {
        const line = marker.line;
        const filteredStops = upcomingVehicleStops(marker, Date.now() / 1000);

        let nextStopInfo = '';
        let terminusInfo = '';
        
        if (filteredStops.length === 0) {
            nextStopInfo = t("unavailabletrip");
        } else {
            const firstStopName = stopNameMap[filteredStops[0].stopId] || filteredStops[0].stopId;
            
            if (rawId(line) === 'Inconnu') {
                nextStopInfo = t("unknownline");
            } else {
                nextStopInfo = firstStopName;
            }

            const rawServiceSinceTs = window.vehicleServiceSince?.[marker.id];
            const serviceSinceTs = rawServiceSinceTs !== undefined && rawServiceSinceTs !== null
                ? Number(rawServiceSinceTs)
                : null;
            const shouldShowServiceSince = Number.isFinite(serviceSinceTs);
            const formattedServiceSince = shouldShowServiceSince ? formatServiceSince(marker.id) : null;

            const timeLeft = filteredStops[filteredStops.length - 1].remaining;
            if (filteredStops.length > 1 && timeLeft != null) {
                const timeLeftText = timeLeft <= 1 ? t("imminent") : `${t("in")} ${timeLeft} min`;
                const arrivalText = `${t("arrival")} ${timeLeftText}`;
                terminusInfo = formattedServiceSince ? `${arrivalText} - ${formattedServiceSince}` : arrivalText;
            } else {
                const directionText = `${t("indirectionof")} ${marker.destination}.`;
                terminusInfo = formattedServiceSince ? `${formattedServiceSince}` : directionText;
            }
            
        }
        
        return { nextStopInfo, terminusInfo };
    },
    
    _updateStatistics() {
        const statsElement = document.getElementById('menu-statistics');
        if (!statsElement) return;

        const statsView = document.getElementById('menu-stats-view');
        if (statsView && statsView.style.display !== 'none') return;

        let totalLines = Object.keys(this.busesByLineAndDestination).length;
        let totalVehicles = 0;
        let activeLines = 0;

        Object.values(this.busesByLineAndDestination).forEach(destinations => {
            let lineVehicleCount = 0;
            Object.values(destinations).forEach(buses => {
                lineVehicleCount += buses.length;
            });
            totalVehicles += lineVehicleCount;
            if (lineVehicleCount > 0) activeLines++;
        });

        const sameNumber = (activeLines === totalLines);

        if (sameNumber) {
            statsElement.innerHTML = `
                <div>${networkText("vehiclesInService")}</div>
                <div style="font-size: 12px; opacity: 0.8;">
                    ${totalLines} ${t('lines')} • ${totalVehicles} ${t('vehicles')}
                </div>
            `;
        } else {
            statsElement.innerHTML = `
                <div>${networkText("vehiclesInService")}</div>
                <div style="font-size: 12px; opacity: 0.8;">
                    ${activeLines}/${totalLines} ${t('lines')} • ${totalVehicles} ${t('vehicles')}
                </div>
            `;
        }
},
    
    _getSortedLines() {
        return Object.keys(this.busesByLineAndDestination).sort((a, b) => {
            const networkOrder = networkName(networkOf(a)).localeCompare(networkName(networkOf(b))) ||
                String(networkOf(a)).localeCompare(String(networkOf(b)));
            if (networkOrder) return networkOrder;
            const aIsFavorite = favoriteLines.has(a);
            const bIsFavorite = favoriteLines.has(b);
            
            if (aIsFavorite && !bIsFavorite) return -1;
            if (!aIsFavorite && bIsFavorite) return 1;
            
            const getSortKey = (line) => {
                let typeValue = 1000;
                
                if (/^[A-Za-z]$/.test(line)) {
                    typeValue = 100;
                } else if (/^\d+$/.test(line)) {
                    typeValue = 200;
                } else if (/^\d+[A-Za-z]+$/.test(line)) {
                    const numPart = parseInt(line.match(/^\d+/)[0], 10);
                    return 200 + numPart + 0.5;
                }
                
                if (typeValue === 200) {
                    return typeValue + parseInt(line, 10);
                }
                
                if (typeValue === 100) {
                    return typeValue + line.charCodeAt(0);
                }
                
                return typeValue;
            };
            
            const valueA = getSortKey(lineName[a] || rawId(a));
            const valueB = getSortKey(lineName[b] || rawId(b));
            
            if (valueA !== valueB) {
                return valueA - valueB;
            }
            
            return a.localeCompare(b);
        });
    },

    _toggleStatsView() {
        const statsView = document.getElementById('menu-stats-view');
        const mainContent = document.getElementById('menu-main-content-wrapper');
        const searchContainer = document.getElementById('search-container');
        const spacer = document.getElementById('menu-spacer');
        const statsBtn = document.getElementById('menu-stats-toggle-btn');
        const titleEl = document.getElementById('menu-statistics');

        if (!statsView) {
            this._buildStatsView();
            return;
        }

        const isStatsVisible = statsView.style.display !== 'none';

        if (isStatsVisible) {
            statsView.style.opacity = '0';
            statsView.style.transform = 'translateX(100%)';
            setTimeout(() => { statsView.style.display = 'none'; }, 350);

            if (mainContent) {
                mainContent.style.display = 'block';
                this._scheduleVehicleRows();
                mainContent.style.opacity = '0';
                mainContent.style.transform = 'translateX(-30px)';
                setTimeout(() => {
                    mainContent.style.transition = 'opacity 0.35s ease, transform 0.35s cubic-bezier(0,.45,.18,1)';
                    mainContent.style.opacity = '1';
                    mainContent.style.transform = 'translateX(0)';
                }, 20);
            }
            if (searchContainer) searchContainer.style.display = '';
            if (spacer) spacer.style.display = '';

            statsBtn.innerHTML = `
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
                    <path d="M3 3V21H21" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                    <path d="M7 16L11 10L15 13L20 7" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                </svg>`;
            if (titleEl) titleEl.innerHTML = `<div>${networkText("vehiclesInService")}</div><div style="font-size:12px;opacity:.8;">${Object.keys(this.busesByLineAndDestination).length} ${t('lines')} • ${this._countTotalVehicles()} ${t('vehicles')}</div>`;
            const topBar = document.getElementById('menu-top-bar');
            if (topBar) {
                topBar.classList.remove('topbar-anim-expand', 'topbar-anim-shrink');
                void topBar.offsetWidth;
                topBar.classList.add('topbar-anim-shrink');
            }
        } else {
            this._refreshStatsView();
            statsView.style.display = 'block';
            statsView.style.opacity = '0';
            statsView.style.transform = 'translateX(30px)';
            setTimeout(() => {
                statsView.style.transition = 'opacity 0.35s ease, transform 0.35s cubic-bezier(.98,0,.03,.99)';
                statsView.style.opacity = '1';
                statsView.style.transform = 'translateX(0)';
            }, 20);

            if (mainContent) {
                mainContent.style.transition = 'opacity 0.2s ease, transform 0.2s cubic-bezier(.98,0,.03,.99)';
                mainContent.style.opacity = '0';
                mainContent.style.transform = 'translateX(-30px)';
                setTimeout(() => {
                    mainContent.style.display = 'none';
                    this._scheduleVehicleRows();
                }, 200);
            }
            if (searchContainer) searchContainer.style.display = 'none';
            if (spacer) spacer.style.display = 'none';

            statsBtn.innerHTML = `
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
                    <path d="M9 3H5C3.89543 3 3 3.89543 3 5V9C3 10.1046 3.89543 11 5 11H9C10.1046 11 11 10.1046 11 9V5C11 3.89543 10.1046 3 9 3Z" stroke="white" stroke-width="2"/>
                    <path d="M19 3H15C13.8954 3 13 3.89543 13 5V9C13 10.1046 13.8954 11 15 11H19C20.1046 11 21 10.1046 21 9V5C21 3.89543 20.1046 3 19 3Z" stroke="white" stroke-width="2"/>
                    <path d="M9 13H5C3.89543 13 3 13.8954 3 15V19C3 20.1046 3.89543 21 5 21H9C10.1046 21 11 20.1046 11 19V15C11 13.8954 10.1046 13 9 13Z" stroke="white" stroke-width="2"/>
                    <path d="M19 13H15C13.8954 13 13 13.8954 13 15V19C13 20.1046 13.8954 21 15 21H19C20.1046 21 21 20.1046 21 19V15C21 13.8954 20.1046 13 19 13Z" stroke="white" stroke-width="2"/>
                </svg>`;
            if (titleEl) titleEl.innerHTML = `<div>${t('statistics')}</div>`;
            const topBar = document.getElementById('menu-top-bar');
            if (topBar) {
                topBar.classList.remove('topbar-anim-expand', 'topbar-anim-shrink');
                void topBar.offsetWidth;
                topBar.classList.add('topbar-anim-expand');
            }
        }
    },

    _countTotalVehicles() {
        let total = 0;
        Object.values(this.busesByLineAndDestination).forEach(destinations => {
            Object.values(destinations).forEach(buses => { total += buses.length; });
        });
        return total;
    },

    _computeNetworkStats() {
        const now = Date.now() / 1000;

        // Compteurs de base
        let totalVehicles = 0;
        let totalLines = Object.keys(this.busesByLineAndDestination).length;
        const lineVehicleCounts = {};
        const destinationSet = new Set();

        Object.entries(this.busesByLineAndDestination).forEach(([line, destinations]) => {
            let lineCount = 0;
            Object.entries(destinations).forEach(([dest, buses]) => {
                destinationSet.add(dest);
                lineCount += buses.length;
                totalVehicles += buses.length;
            });
            lineVehicleCounts[line] = lineCount;
        });

        // Ligne la plus chargée
        let busiestLine = null, busiestCount = 0;
        Object.entries(lineVehicleCounts).forEach(([line, count]) => {
            if (count > busiestCount) { busiestCount = count; busiestLine = line; }
        });

        // Ligne la moins chargée (au moins 1 véhicule)
        let quietestLine = null, quietestCount = Infinity;
        Object.entries(lineVehicleCounts).forEach(([line, count]) => {
            if (count > 0 && count < quietestCount) { quietestCount = count; quietestLine = line; }
        });

        // Calcul retard moyen + distrib
        let delaySum = 0, delayCount = 0;
        let onTimeCount = 0, lateCount = 0, earlyCount = 0;
        let maxDelay = 0, maxDelayLine = null;
        let delayBuckets = { 'early_big': 0, 'early': 0, 'ontime': 0, 'late_small': 0, 'late_mid': 0, 'late_big': 0 };

        markerPool.active.forEach((marker) => {
            const nextStops = marker._nextStops || [];

            nextStops.slice(0, 3).forEach(stop => {
                const computed = stop.computedDelay;
                if (computed !== null) {
                    delaySum += computed;
                    delayCount++;
                    const mins = computed / 60;
                    if (Math.abs(mins) <= 1) onTimeCount++;
                    else if (mins > 1) lateCount++;
                    else earlyCount++;

                    if (mins > maxDelay) {
                        maxDelay = mins;
                        maxDelayLine = marker.line;
                    }

                    if (mins < -5) delayBuckets['early_big']++;
                    else if (mins < -2) delayBuckets['early']++;
                    else if (mins <= 2) delayBuckets['ontime']++;
                    else if (mins <= 5) delayBuckets['late_small']++;
                    else if (mins <= 10) delayBuckets['late_mid']++;
                    else delayBuckets['late_big']++;
                }
            });
        });

        const avgDelaySeconds = delayCount > 0 ? delaySum / delayCount : 0;
        const avgDelayMinutes = avgDelaySeconds / 60;
        const onTimePercent = delayCount > 0 ? Math.round((onTimeCount / delayCount) * 100) : null;

        // Véhicules par type
        let elecCount = 0, hybridCount = 0, gnvCount = 0;
        let usbCount = 0, acCount = 0;
        markerPool.active.forEach((marker) => {
            const id = String(marker.vehicleData?.vehicle?.label || marker.vehicleData?.vehicle?.id || '');
            const vehicleTypes = networkManager.entries.get(marker._network)?.vehicleTypes;
            if (!id || !vehicleTypes) return;
            if (vehicleTypes['elec']?.has(id)) elecCount++;
            if (vehicleTypes['hybrid']?.has(id)) hybridCount++;
            if (vehicleTypes['gnv']?.has(id)) gnvCount++;
            if (vehicleTypes['usb']?.has(id)) usbCount++;
            if (vehicleTypes['clim']?.has(id)) acCount++;
        });
        const greenCount = elecCount + hybridCount + gnvCount;
        const greenPercent = totalVehicles > 0 ? Math.round((greenCount / totalVehicles) * 100) : 0;

        // Vitesse moyenne estimée (depuis les données position)
        let speedSum = 0, speedCount = 0, stoppedCount = 0, movingCount = 0;
        markerPool.active.forEach((marker) => {
            const speed = Transit.finiteNumber(marker.vehicleData?.position?.speed);
            if (speed !== null && speed >= 0) {
                speedSum += speed * 3.6;
                speedCount++;
                if (speed < 2) stoppedCount++;
                else movingCount++;
            }
        });
        const avgSpeed = speedCount > 0 ? (speedSum / speedCount).toFixed(1) : null;
        const movingPercent = speedCount > 0 ? Math.round((movingCount / speedCount) * 100) : null;

        // Occupancy globale
        let occupancySum = 0, occupancyCount = 0;
        let fullCount = 0, emptyCount = 0;
        markerPool.active.forEach((marker) => {
            const occ = marker.vehicleData?.occupancyStatus;
            if (Number.isInteger(occ) && occ >= 0 && occ <= 5) {
                occupancySum += occ;
                occupancyCount++;
                if (occ >= 5) fullCount++;
                if (occ <= 1) emptyCount++;
            }
        });
        const avgOccupancy = occupancyCount > 0 ? occupancySum / occupancyCount : null;
        const occupancyLabels = [t('empty'), t('slightly_full'), t('available_seats'), t('standing_room'), t('crowded'), t('full'), t('not_applicable')];
        const avgOccupancyLabel = avgOccupancy !== null ? occupancyLabels[Math.min(Math.round(avgOccupancy), 6)] : null;

        // Destinations uniques
        const uniqueDestinations = destinationSet.size;

        // Stats personnelles
        const firstUse = localStorage.getItem('mbf_first_use') || new Date().toISOString();
        if (!localStorage.getItem('mbf_first_use')) localStorage.setItem('mbf_first_use', firstUse);
        const vehiclesConsulted = parseInt(localStorage.getItem('mbf_vehicles_consulted') || '0', 10);
        const linesConsulted = parseInt(localStorage.getItem('mbf_lines_consulted') || '0', 10);
        const historicMax = Math.max(parseInt(localStorage.getItem('mbf_max_vehicles') || '0', 10), totalVehicles);
        localStorage.setItem('mbf_max_vehicles', historicMax.toString());
        const daysSinceFirst = Math.floor((Date.now() - new Date(firstUse).getTime()) / (1000 * 60 * 60 * 24));

        // Sessions (incrémente à chaque ouverture du menu stats)
        const sessionsCount = parseInt(localStorage.getItem('mbf_stats_opened') || '0', 10);

        // Heure de pointe
        const hour = new Date().getHours();
        const isPeakHour = (hour >= 7 && hour <= 9) || (hour >= 17 && hour <= 19);

        // Score de santé réseau (0-100)
        let healthScore = 100;
        if (onTimePercent !== null) healthScore = Math.round(onTimePercent * 0.6 + (movingPercent ?? 50) * 0.2 + Math.min(greenPercent, 100) * 0.2);
        const healthColor = healthScore >= 60 ? '#40e981' : healthScore >= 40 ? '#b0e57c' : '#c69090';
        const healthLabel = healthScore >= 60 ? t('excellent') : healthScore >= 40 ? t('correct') : t('degraded');

        // Tendance retard (comparaison avec dernière valeur stockée)
        const lastAvgDelay = parseFloat(localStorage.getItem('mbf_last_avg_delay') || '0');
        const delayTrend = avgDelayMinutes - lastAvgDelay;
        localStorage.setItem('mbf_last_avg_delay', avgDelayMinutes.toFixed(2));
        const delayTrendLabel = Math.abs(delayTrend) < 0.3 ? t('stable')
            : delayTrend > 0 ? `+${Math.round(delayTrend)} min`
            : `${Math.round(delayTrend)} min`;
        const delayTrendColor = Math.abs(delayTrend) < 0.3 ? '#aaa'
            : delayTrend > 0 ? '#c89292' : '#a5d1b5';

        return {
            totalVehicles, totalLines, uniqueDestinations,
            busiestLine, busiestCount, quietestLine, quietestCount,
            avgDelayMinutes, avgDelaySeconds, onTimePercent,
            onTimeCount, lateCount, earlyCount, delayCount,
            maxDelay, maxDelayLine, delayBuckets,
            delayTrend, delayTrendLabel, delayTrendColor,
            elecCount, hybridCount, gnvCount, usbCount, acCount,
            greenCount, greenPercent,
            avgSpeed, movingPercent, stoppedCount, movingCount,
            avgOccupancy, avgOccupancyLabel, fullCount, emptyCount, occupancyCount,
            vehiclesConsulted, linesConsulted, historicMax,
            daysSinceFirst, firstUse, sessionsCount,
            isPeakHour, healthScore, healthColor, healthLabel,
            lineVehicleCounts
        };
    },

    _buildStatsView() {
        const statsView = document.createElement('div');
        statsView.id = 'menu-stats-view';
        statsView.style.cssText = `
            padding: 10px 10px 20px;
            display: none;
            opacity: 0;
            transform: translateX(30px);
            transition: opacity 0.35s ease, transform 0.35s ease;
        `;
        this.container.appendChild(statsView);

        // Wrapper le contenu existant (sections de lignes + search)
        const existingSections = this.container.querySelectorAll('.linesection');
        const searchContainer = document.getElementById('search-container');
        const spacer = document.getElementById('menu-spacer');

        let wrapper = document.getElementById('menu-main-content-wrapper');
        if (!wrapper) {
            wrapper = document.createElement('div');
            wrapper.id = 'menu-main-content-wrapper';
            wrapper.style.cssText = `transition: opacity 0.2s ease, transform 0.2s ease;`;

            if (searchContainer) this.container.insertBefore(wrapper, searchContainer);
            else this.container.appendChild(wrapper);

            if (searchContainer) wrapper.appendChild(searchContainer);
            if (spacer) wrapper.appendChild(spacer);
            existingSections.forEach(s => wrapper.appendChild(s));
        }

        this._refreshStatsView();

        statsView.style.display = 'block';
        statsView.style.opacity = '0';
        statsView.style.transform = 'translateX(30px)';
        setTimeout(() => {
            statsView.style.transition = 'opacity 0.35s ease, transform 0.35s ease';
            statsView.style.opacity = '1';
            statsView.style.transform = 'translateX(0)';
        }, 20);

        if (wrapper) {
            wrapper.style.transition = 'opacity 0.2s ease, transform 0.2s ease';
            wrapper.style.opacity = '0';
            wrapper.style.transform = 'translateX(-30px)';
            setTimeout(() => {
                wrapper.style.display = 'none';
                this._scheduleVehicleRows();
            }, 200);
        }
        if (searchContainer) searchContainer.style.display = 'none';
        if (spacer) spacer.style.display = 'none';

        const statsBtn = document.getElementById('menu-stats-toggle-btn');
        const titleEl = document.getElementById('menu-statistics');
        if (statsBtn) statsBtn.innerHTML = `
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
                <path d="M9 3H5C3.89543 3 3 3.89543 3 5V9C3 10.1046 3.89543 11 5 11H9C10.1046 11 11 10.1046 11 9V5C11 3.89543 10.1046 3 9 3Z" stroke="white" stroke-width="2"/>
                <path d="M19 3H15C13.8954 3 13 3.89543 13 5V9C13 10.1046 13.8954 11 15 11H19C20.1046 11 21 10.1046 21 9V5C21 3.89543 20.1046 3 19 3Z" stroke="white" stroke-width="2"/>
                <path d="M9 13H5C3.89543 13 3 13.8954 3 15V19C3 20.1046 3.89543 21 5 21H9C10.1046 21 11 20.1046 11 19V15C11 13.8954 10.1046 13 9 13Z" stroke="white" stroke-width="2"/>
                <path d="M19 13H15C13.8954 13 13 13.8954 13 15V19C13 20.1046 13.8954 21 15 21H19C20.1046 21 21 20.1046 21 19V15C21 13.8954 20.1046 13 19 13Z" stroke="white" stroke-width="2"/>
            </svg>`;
        if (titleEl) titleEl.innerHTML = `<div>${t('statistics')}</div>`;
    },

    _refreshStatsView() {
        const statsView = document.getElementById('menu-stats-view');
        if (!statsView) return;

        // Incrémenter le compteur d'ouvertures
        const sessionsCount = parseInt(localStorage.getItem('mbf_stats_opened') || '0', 10);
        localStorage.setItem('mbf_stats_opened', (sessionsCount + 1).toString());

        const s = this._computeNetworkStats();

        const delayColor = Math.abs(s.avgDelayMinutes) <= 1 ? '#15d85d'
            : s.avgDelayMinutes > 5 ? '#c07c7c'
            : s.avgDelayMinutes > 1 ? '#d7ab8b' : '#829cc7';

        const delayLabel = s.delayCount === 0 ? '-'
            : Math.abs(s.avgDelayMinutes) <= 1 ? t('on_time')
            : s.avgDelayMinutes > 0 ? `+${Math.round(s.avgDelayMinutes)} min`
            : `${Math.round(s.avgDelayMinutes)} min`;

        const peakBadge = s.isPeakHour
            ? `<span style="font-size:19px;opacity:.7;color:#ff9f0a;">${t('peak_hour')}</span>`
            : `<span style="font-size:19px;opacity:.7;color:#15d85d;">${t('normal_traffic')}</span>`;

        const onTimePct = s.onTimePercent ?? 0;
        const latePct = s.delayCount > 0 ? Math.round((s.lateCount / s.delayCount) * 100) : 0;
        const earlyPct = s.delayCount > 0 ? Math.round((s.earlyCount / s.delayCount) * 100) : 0;

        // Top 3 lignes
        const topLines = Object.entries(s.lineVehicleCounts)
            .sort((a, b) => b[1] - a[1]).slice(0, 5);

        const topLinesHTML = topLines.map(([line, count]) => {
            const color = lineColors[line] || '#555';
            const name = lineName[line] || line;
            const width = topLines[0][1] > 0 ? Math.round((count / topLines[0][1]) * 100) : 0;
            return `
                <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px;">
                    <div style="background:${color};color:${getTextColor(color)};padding:3px 10px;border-radius:8px;font-weight:600;font-size:13px;min-width:38px;text-align:center;">${escapeTransitHtml(name)}</div>
                    <div style="flex:1;background:rgba(255,255,255,0.1);border-radius:6px;height:8px;overflow:hidden;">
                        <div style="width:${width}%;height:100%;background:${color};border-radius:6px;transition:width 0.8s ease;"></div>
                    </div>
                    <div style="font-size:12px;opacity:0.75;min-width:24px;text-align:right;">${count}</div>
                </div>`;
        }).join('');

        const bucketLabels = {
            'early_big':   t('early_big'),
            'early':       t('early'),
            'ontime':      t('on_time'),
            'late_small':  t('late_small'),
            'late_mid':    t('late_mid'),
            'late_big':    t('late_big')
        };
        const bucketColors = {
            'early_big':  '#0a84ff',
            'early':      '#40c8e0',
            'ontime':     '#15d85d',
            'late_small': '#ff9f0a',
            'late_mid':   '#ff6b3a',
            'late_big':   '#ff453a'
        };

        const bucketMax = Math.max(...Object.values(s.delayBuckets), 1);

        const distributionHTML = s.delayCount > 0 ? `
            <div style="display:flex;gap:6px;align-items:flex-end;justify-content:center;height:90px;margin-bottom:10px;">
                ${Object.entries(s.delayBuckets).map(([key, val]) => {
                    const pct = Math.round((val / bucketMax) * 100);
                    const heightPx = Math.max(val > 0 ? Math.round(pct * 0.6) : 0, val > 0 ? 6 : 0);
                    return `
                    <div style="flex:1;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;gap:4px;height:100%;">
                        <div style="
                            width:100%;
                            height:${heightPx}px;
                            background:${bucketColors[key]};
                            opacity:${val > 0 ? 0.85 : 0.12};
                            border-radius:5px 5px 0 0;
                            transition:height 0.8s cubic-bezier(0.4,0,0.2,1);
                            min-height:3px;
                        "></div>
                    </div>`;
                }).join('')}
            </div>
            <div style="display:flex;gap:6px;justify-content:center;">
                ${Object.entries(bucketLabels).map(([key, label]) => `
                <div style="flex:1;text-align:center;">
                    <div style="width:8px;height:8px;border-radius:50%;background:${bucketColors[key]};margin:0 auto 3px;"></div>
                    <div style="font-size:8.5px;color:rgba(255,255,255,0.45);line-height:1.3;white-space:pre-line;">${escapeTransitHtml(label)}</div>
                </div>`).join('')}
            </div>
        ` : '';

        // Flotte
        const fleetItems = [
            { label: t('electric'), count: s.elecCount, color: '#15d85d', emoji: '⚡' },
            { label: t('hybrid'), count: s.hybridCount, color: '#1a5ecc', emoji: '🔋' },
            { label: t('gnv'), count: s.gnvCount, color: '#db6a18', emoji: '🌿' },
            { label: t('usb'), count: s.usbCount, color: '#a855f7', emoji: '🔌' },
            { label: t('ac'), count: s.acCount, color: '#38bdf8', emoji: '❄️' },
        ].filter(f => f.count > 0);

        const fleetHTML = fleetItems.length > 0 ? fleetItems.map(f => `
            <div style="flex:1;min-width:60px;background:${f.color}22;border:1px solid ${f.color}44;border-radius:12px;padding:10px 8px;text-align:center;">
                <div style="font-size:18px;">${f.emoji}</div>
                <div style="font-size:18px;font-weight:700;color:white;">${f.count}</div>
                <div style="font-size:10px;opacity:.7;">${f.label}</div>
            </div>`).join('')
            : `<div style="opacity:.5;font-size:13px;padding:8px 0;">${t('nodata')}</div>`;

        const r = 40, cx = 50, cy = 56;
        const toRad = a => (a - 180) * Math.PI / 180;
        const arcAngle = Math.min((s.healthScore / 100) * 180, 179.9);
        const x2 = cx + r * Math.cos(toRad(arcAngle));
        const y2 = cy + r * Math.sin(toRad(arcAngle));

        const busiestLineName = s.busiestLine ? (lineName[s.busiestLine] || s.busiestLine) : '-';
        const busiestLineColor = s.busiestLine ? (lineColors[s.busiestLine] || '#555') : '#555';
        const quietestLineName = s.quietestLine ? (lineName[s.quietestLine] || s.quietestLine) : '-';
        const quietestLineColor = s.quietestLine ? (lineColors[s.quietestLine] || '#555') : '#555';
        const maxDelayLineName = s.maxDelayLine ? (lineName[s.maxDelayLine] || s.maxDelayLine) : '-';
        const maxDelayLineColor = s.maxDelayLine ? (lineColors[s.maxDelayLine] || '#555') : '#555';

        const daysSinceFirstLabel = s.daysSinceFirst === 0 ? t('today')
            : s.daysSinceFirst === 1 ? t('yesterday')
            : `${s.daysSinceFirst} ${t('days')}`;

        statsView.innerHTML = `
        <style>
            .stats-card {
                background: rgba(28, 28, 30, 0.75);
                border-radius: 14px;
                padding: 14px 16px;
                margin-bottom: 8px;
                backdrop-filter: blur(20px);
                -webkit-backdrop-filter: blur(20px);
                border: 1px solid rgba(255,255,255,0.06);
                color: white;
                font-family: 'League Spartan', sans-serif;
                animation: scaleIn 0.4s cubic-bezier(0.34,1.56,0.64,1) both;
            }
            .stats-card-title {
                font-size: 10px;
                text-transform: uppercase;
                letter-spacing: 0.8px;
                color: rgba(255,255,255,0.5);
                margin-bottom: 10px;
                font-weight: 600;
            }
            .stats-row {
                display: flex;
                gap: 8px;
                margin-bottom: 8px;
            }
            .stats-tile {
                flex: 1;
                background: rgba(44, 44, 46, 0.8);
                border-radius: 12px;
                padding: 12px 10px;
                text-align: center;
                border: 1px solid rgba(255,255,255,0.05);
                min-width: 0;
                display: flex;
                flex-direction: column;
                align-items: center;
                justify-content: center;
            }

            .stats-tile-value {
                font-size: 24px;
                font-weight: 700;
                line-height: 1.1;
                color: white;
                letter-spacing: -0.5px;
            }
            .stats-tile-label {
                font-size: 13px;
                color: rgba(255,255,255,0.5);
                margin-top: 3px;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }
            .stats-inline-row {
                display: flex;
                align-items: center;
                justify-content: space-between;
                padding: 8px 0;
                border-bottom: 1px solid rgba(255,255,255,0.05);
            }
            .stats-inline-row:last-child { border-bottom: none; }
            .stats-inline-label {
                font-size: 13px;
                color: rgba(255,255,255,0.6);
            }
            .stats-inline-value {
                font-size: 13px;
                font-weight: 600;
                color: white;
                text-align: right;
            }
            .stats-line-badge {
                padding: 2px 9px;
                border-radius: 6px;
                font-weight: 700;
                font-size: 12px;
                display: inline-block;
            }
            .stats-pill {
                display: inline-flex;
                align-items: center;
                gap: 5px;
                background: rgba(255,255,255,0.07);
                border-radius: 20px;
                padding: 3px 10px;
                font-size: 11px;
                color: rgba(255,255,255,0.7);
                border: 1px solid rgba(255,255,255,0.06);
            }
            .stats-progress-track {
                height: 5px;
                border-radius: 3px;
                background: rgba(255,255,255,0.08);
                overflow: hidden;
                margin: 2px 0;
            }
            .stats-progress-fill {
                height: 100%;
                border-radius: 3px;
                transition: width 0.9s cubic-bezier(0.4,0,0.2,1);
            }
        </style>

        <div class="stats-row" style="animation:scaleIn 0.4s cubic-bezier(0.34,1.56,0.64,1) 0s both">
            <div style="
                flex:1.2;
                background: rgba(28,28,30,0.75);
                border-radius:14px;
                padding:14px;
                border:1px solid rgba(255,255,255,0.06);
                display:flex;
                flex-direction:column;
                justify-content:space-between;
                backdrop-filter:blur(20px);
                color:white;
            ">
                <div style="font-size:10px;text-transform:uppercase;letter-spacing:.8px;opacity:.4;margin-bottom:8px;">${t('networkhealth')}</div>
                <div style="display:flex;align-items:center;justify-content:center;gap:12px;margin-top:4px;">
                    <svg width="90" height="52" viewBox="0 0 100 58">
                        <path d="M 10 56 A 40 40 0 0 1 90 56" fill="none" stroke="rgba(255,255,255,0.1)" stroke-width="8" stroke-linecap="round"/>
                        <path d="M 10 56 A 40 40 0 ${arcAngle > 179.9 ? 1 : 0} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}" fill="none" stroke="${s.healthColor}" stroke-width="8" stroke-linecap="round"/>
                    </svg>
                    <div style="display:flex;flex-direction:column;align-items:flex-start;justify-content:center;">
                        <div style="font-size:26px;font-weight:700;color:${s.healthColor};line-height:1;">${s.healthScore}</div>
                        <div style="font-size:11px;color:rgba(255,255,255,0.5);margin-top:2px;">${s.healthLabel}</div>
                    </div>
                </div>
                <div style="margin-top:10px;display:flex;justify-content:center;">${peakBadge}</div>
            </div>
            <div style="flex:1;display:flex;flex-direction:column;gap:8px;">
                <div class="stats-tile">
                    <div class="stats-tile-value">${s.totalVehicles}</div>
                    <div class="stats-tile-label">${t('vehicles')}</div>
                </div>
                <div class="stats-tile">
                    <div class="stats-tile-value">${s.totalLines}</div>
                    <div class="stats-tile-label">${t('lines')}</div>
                </div>
            </div>
        </div>

        <!-- Retard + vitesse -->
        <div class="stats-row" style="animation:scaleIn 0.4s cubic-bezier(0.34,1.56,0.64,1) 0.05s both">
            <div class="stats-tile">
                <div class="stats-tile-value" style="color:${delayColor};">${delayLabel}</div>
                <div class="stats-tile-label">${t('avgdelay')}</div>
            </div>
            <div class="stats-tile">
                <div class="stats-tile-value">${s.uniqueDestinations}</div>
                <div class="stats-tile-label">${t('destinations')}</div>
            </div>
            ${s.avgSpeed !== null ? `
            <div class="stats-tile">
                <div class="stats-tile-value">${Math.round(s.avgSpeed)}<span style="font-size:12px;font-weight:400;opacity:.6;"> km/h</span></div>
                <div class="stats-tile-label">${t('avgspeed')}</div>
            </div>` : ''}
        </div>

        <!-- Ponctualité -->
        ${s.delayCount > 0 ? `
        <div class="stats-card" style="animation-delay:0.08s">
            <div class="stats-card-title">${t('punctuality')}</div>
            <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:8px;">
                <div>
                    <span style="font-size:28px;font-weight:700;color:${delayColor};letter-spacing:-1px;">${onTimePct}%</span>
                    <span style="font-size:12px;opacity:.45;margin-left:4px;">${t('onTime')}</span>
                </div>
            </div>
            <div style="height:5px;border-radius:3px;overflow:hidden;display:flex;gap:2px;margin-bottom:8px;">
                <div style="width:${onTimePct}%;background:#15d85d;transition:width 1s ease;border-radius:3px;"></div>
                <div style="width:${earlyPct}%;background:#0a84ff;transition:width 1s ease;border-radius:3px;"></div>
                <div style="width:${latePct}%;background:${latePct > 20 ? '#ff453a' : '#ff9f0a'};transition:width 1s ease;border-radius:3px;"></div>
            </div>
            <div style="display:flex;gap:14px;font-size:11px;">
                <span style="color:#15d85d;">● ${onTimePct}% ${t('onTime')}</span>
                <span style="color:#0a84ff;">● ${earlyPct}% ${t('early')}</span>
                <span style="color:${latePct > 20 ? '#ff453a' : '#ff9f0a'};">● ${latePct}% ${t('late')}</span>
            </div>
            ${s.maxDelay > 2 ? `
            <div style="margin-top:10px;padding:8px 10px;background:rgba(255,69,58,0.1);border-radius:10px;border:1px solid rgba(255,69,58,0.2);display:flex;align-items:center;justify-content:space-between;">
                <span style="font-size:12px;opacity:.6;">${t('maxdelay')}</span>
                <div style="display:flex;align-items:center;gap:8px;">
                    <span class="stats-line-badge" style="background:${maxDelayLineColor};color:${getTextColor(maxDelayLineColor)};">${escapeTransitHtml(maxDelayLineName)}</span>
                    <span style="color:#ff453a;font-weight:700;font-size:13px;">+${Math.round(s.maxDelay)} min</span>
                </div>
            </div>` : ''}
        </div>` : ''}

        <!-- Distribution retards -->
        ${s.delayCount > 0 ? `
        <div class="stats-card" style="animation-delay:0.11s">
            <div class="stats-card-title">${t('regulation')}</div>
            <div style="display:contents;align-items:flex-end;height:64px;margin-bottom:6px;">
                ${distributionHTML}
            </div>
        </div>` : ''}

        <!-- Répartition véhicules par ligne -->
        ${topLines.length > 0 ? `
        <div class="stats-card" style="animation-delay:0.14s">
            <div class="stats-card-title">${t('vehiclesbyline')}</div>
            ${topLines.map(([line, count]) => {
                const color = lineColors[line] || '#555';
                const name = lineName[line] || line;
                const width = topLines[0][1] > 0 ? Math.round((count / topLines[0][1]) * 100) : 0;
                return `
                <div style="display:flex;align-items:center;gap:10px;margin-bottom:9px;">
                    <span class="stats-line-badge" style="background:${color};color:${getTextColor(color)};min-width:32px;text-align:center;">${escapeTransitHtml(name)}</span>
                    <div style="flex:1;">
                        <div class="stats-progress-track">
                            <div class="stats-progress-fill" style="width:${width}%;background:${color};"></div>
                        </div>
                    </div>
                    <span style="font-size:12px;opacity:.5;min-width:20px;text-align:right;">${count}</span>
                </div>`;
            }).join('')}
            <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:4px;">
                <div class="stats-pill">
                    +
                    <span class="stats-line-badge" style="background:${busiestLineColor};color:${getTextColor(busiestLineColor)};">${escapeTransitHtml(busiestLineName)}</span>
                    <span>${s.busiestCount} bus</span>
                </div>
                ${s.quietestLine ? `
                <div class="stats-pill">
                    -
                    <span class="stats-line-badge" style="background:${quietestLineColor};color:${getTextColor(quietestLineColor)};">${escapeTransitHtml(quietestLineName)}</span>
                    <span>${s.quietestCount} bus</span>
                </div>` : ''}
            </div>
        </div>` : ''}

        <!-- Mobilité -->
        ${s.movingPercent !== null ? `
        <div class="stats-card" style="animation-delay:0.17s">
            <div class="stats-card-title">${t('mobility')}</div>
            <div class="stats-inline-row">
                <span class="stats-inline-label">${t('moving')}</span>
                <span class="stats-inline-value" style="color:#15d85d;">${s.movingCount} <span style="opacity:.4;font-weight:400;">(${s.movingPercent}%)</span></span>
            </div>
            <div class="stats-inline-row">
                <span class="stats-inline-label">${t('stopped')}</span>
                <span class="stats-inline-value" style="color:#ff453a;">${s.stoppedCount}</span>
            </div>
            ${s.avgSpeed !== null ? `
            <div class="stats-inline-row">
                <span class="stats-inline-label">${t('avgspeed')}</span>
                <span class="stats-inline-value">${s.avgSpeed} km/h</span>
            </div>` : ''}
        </div>` : ''}

        <!-- Fréquentation -->
        ${s.occupancyCount > 0 ? `
        <div class="stats-card" style="animation-delay:0.2s">
            <div class="stats-card-title">${t('occupancy')}</div>
            <div class="stats-inline-row">
                <span class="stats-inline-label">${t('avgoccupancy')}</span>
                <span class="stats-inline-value">${s.avgOccupancyLabel || '-'}</span>
            </div>
            <div class="stats-inline-row">
                <span class="stats-inline-label">${t('fullvehicles')}</span>
                <span class="stats-inline-value" style="color:#ff453a;">${s.fullCount}</span>
            </div>
            <div class="stats-inline-row">
                <span class="stats-inline-label">${t('emptyvehicles')}</span>
                <span class="stats-inline-value" style="color:#15d85d;">${s.emptyCount}</span>
            </div>
        </div>` : ''}

        <!-- Flotte -->
        ${s.totalVehicles > 0 ? `
        <div class="stats-card" style="animation-delay:0.23s">
            <div class="stats-card-title">${t('fleet')}</div>
            <div style="display:flex;align-items:baseline;gap:5px;margin-bottom:10px;">
                <span style="font-size:28px;font-weight:700;color:#15d85d;letter-spacing:-1px;">${s.greenPercent}%</span>
                <span style="font-size:11px;opacity:.4;">propre en service</span>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
                ${fleetItems.length > 0 ? fleetItems.map(f => `
                <div style="flex:1;min-width:56px;background:rgba(44,44,46,0.8);border-radius:10px;padding:9px 6px;text-align:center;border:1px solid ${f.color}30;">
                    <div style="font-size:16px;">${f.emoji}</div>
                    <div style="font-size:18px;font-weight:700;color:${f.color};">${f.count}</div>
                    <div style="font-size:9px;opacity:.5;">${f.label}</div>
                </div>`).join('') : `<span style="opacity:.4;font-size:12px;">Aucune donnée disponible</span>`}
            </div>
        </div>` : ''}

        <!-- Votre utilisation -->
        <div class="stats-card" style="animation-delay:0.26s">
            <div class="stats-card-title">${t('yourusage')}</div>
            <div class="stats-inline-row">
                <span class="stats-inline-label">${t('vehiclesconsulted')}</span>
                <span class="stats-inline-value" style="color:#0a84ff;">${s.vehiclesConsulted}</span>
            </div>
            <div class="stats-inline-row">
                <span class="stats-inline-label">${t('historicmax')}</span>
                <span class="stats-inline-value">${s.historicMax} ${t('vehicles')}</span>
            </div>
            <div class="stats-inline-row">
                <span class="stats-inline-label">${t('statsconsulted')}</span>
                <span class="stats-inline-value">${s.sessionsCount} ${t('times')}</span>
            </div>
            <div class="stats-inline-row">
                <span class="stats-inline-label">${t('usagefrom')}</span>
                <span class="stats-inline-value" style="opacity:.6;">${new Date(s.firstUse).toLocaleDateString('fr-FR')}</span>
            </div>
        </div>

        <!-- Actualiser -->
        <div style="text-align:center;margin-top:4px;margin-bottom:4px;">
            <div onclick="MenuManager._refreshStatsView()" style="
                display:inline-flex;align-items:center;gap:6px;
                background:rgba(0, 0, 0, 0.6);
                border:1px solid rgba(255,255,255,0.08);
                border-radius:20px;padding:7px 18px;
                cursor:pointer;font-size:12px;
                color:rgba(255,255,255,0.5);
                transition:all 0.2s;
            " onmouseover="this.style.background='rgba(255,255,255,0.1)';this.style.color='white'"
            onmouseout="this.style.background='rgba(255,255,255,0.06)';this.style.color='rgba(255,255,255,0.5)'">
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                    <polyline points="23 4 23 10 17 10"/>
                    <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>
                </svg>
                <div>${t('refresh')}</div>
            </div>
        </div>
        `;

}
};

let vehicleMenuData;

function currentVehicleMenuData() {
    if (vehicleMenuData) return vehicleMenuData;
    const grouped = Object.create(null);
    for (const marker of markerPool.active.values()) {
        if (!visibleNetworkIds.has(marker._network)) continue;
        const line = grouped[marker.line] ||= Object.create(null);
        const destination = marker.destination || 'Inconnue';
        (line[destination] ||= []).push({
            parkNumber: marker.id,
            vehicle: marker,
            vehicleData: marker.vehicleData
        });
    }
    vehicleMenuData = grouped;
    return grouped;
}

function clearHiddenVehicleMenu(menu) {
    if (!MenuManager.isInitialized) return;
    MenuManager.cleanup();
    menu.replaceChildren();
}

function updateMenu() {
    vehicleMenuData = null;
    MenuManager.busIndex = null;
    const menu = document.getElementById('menu');
    if (!window.isMenuShowed || menu.classList.contains('hidden')) {
        MenuManager.needsRefresh = true;
        if (menu.style.display === 'none') clearHiddenVehicleMenu(menu);
        return;
    }
    if (MenuManager.isInitialized) MenuManager.updateData(currentVehicleMenuData());
    else if (menu.style.display === 'block') MenuManager.generateInitialStructure(currentVehicleMenuData());
}


const favoriteLines = new Set();
// Migration adapter: before the multi-network version, favourites had no network suffix and belonged to Palm Bus.
// They are still read for that network only and are never rewritten.
const LEGACY_UNSCOPED_NETWORK = 'palmbus';
function readFavoriteList(key, id) {
    try {
        const legacy = id === LEGACY_UNSCOPED_NETWORK && key !== 'favoriteStops' ? localStorage.getItem(key) : null;
        const values = JSON.parse(readNetworkPreference(key, id) ?? legacy ?? '[]');
        return Array.isArray(values) ? values : [];
    } catch { return []; }
}

function favoriteNetworkIds() {
    return networkManager ? [...networkManager.entries.keys()] : [window.ACTIVE_NETWORK];
}

function loadFavoriteLines() {
    favoriteLines.clear();
    for (const id of favoriteNetworkIds()) {
        for (const line of readFavoriteList('favoriteLines', id)) {
            if (typeof line === 'string') favoriteLines.add(networkKey(id, line));
        }
    }
}

function saveFavoriteLines(line) {
    const id = networkOf(line);
    if (!id) return;
    const favorites = [...favoriteLines].filter(value => networkOf(value) === id).map(rawId);
    return writeNetworkPreference('favoriteLines', JSON.stringify(favorites), id);
}

const ANIMATION_CONFIG = {
    DURATION: 400,
    POP_DURATION: 100,
    SPRING_TIMING: 'cubic-bezier(0.34, 1.56, 0.64, 1)',
    SCALE_UP: 1.03,
    ITEM_MARGIN: 10
};

let isAnimating = false;

function getAbsolutePositions(menu) {
    const sections = Array.from(menu.querySelectorAll('.linesection'));
    const positions = new Map();
    let accumulatedHeight = 0;
    
    sections.forEach(section => {
        const rect = section.getBoundingClientRect();
        positions.set(section, {
            top: accumulatedHeight,
            height: rect.height,
            index: sections.indexOf(section)
        });
        accumulatedHeight += rect.height + ANIMATION_CONFIG.ITEM_MARGIN;
    });
    
    return { sections, positions };
}

function getTargetIndex(sections, movingSection, isFavorite, favoriteLines) {
    const movingLine = movingSection.dataset.line;
    
    if (isFavorite) {
        const firstNonFavoriteIndex = sections.findIndex(section => 
            !favoriteLines.has(section.dataset.line)
        );
        
        if (firstNonFavoriteIndex === sections.indexOf(movingSection)) {
            return -1;
        }
        
        return firstNonFavoriteIndex === -1 ? sections.length : firstNonFavoriteIndex;
    } else {
        let targetIndex = 0; 
        
        for (let i = 0; i < sections.length; i++) {
            const sectionLine = sections[i].dataset.line;
            
            if (favoriteLines.has(sectionLine)) {
                const movingNum = parseInt(movingLine);
                const sectionNum = parseInt(sectionLine);
                
                if (!isNaN(movingNum) && !isNaN(sectionNum)) {
                    if (movingNum < sectionNum) {
                        return i;
                    }
                } else if (movingLine.localeCompare(sectionLine) < 0) {
                    return i;
                }
            } else {
                return i; 
            }
        }
        
        return sections.length;
    }
}

function prepareSectionsForAnimation(sections) {
    sections.forEach(section => {
        section.style.transition = 'none';
        section.style.position = 'relative';
        section.style.zIndex = '1';
        section.style.transform = 'translateY(0)';
    });
    
    sections[0].offsetHeight;
}

async function animateFavoriteTransition(button, lineSection, line, isFavorite) {
    const epoch = networkEpoch;
    const menu = document.getElementById('menu');
    if (isAnimating || !menu || !lineSection) return;
    isAnimating = true;
    
    try {
        menu.style.pointerEvents = 'none';
        button.style.pointerEvents = 'none';
        
        const { sections, positions } = getAbsolutePositions(menu);
        const currentIndex = sections.indexOf(lineSection);
        
        if (isFavorite) {
            favoriteLines.delete(line);
        } else {
            favoriteLines.add(line);
        }
        
        const targetIndex = getTargetIndex(sections, lineSection, isFavorite, favoriteLines);
        
        if (targetIndex === -1 || currentIndex === -1 || targetIndex === currentIndex) {
            await animateRemoveFavorite(button, lineSection, sections, positions, currentIndex, targetIndex);
            try {
                if (epoch === networkEpoch) void saveFavoriteLines(line);
            } catch (error) {
                console.error('Error saving favorite', error);
            }
            await cleanup(menu, button);
            return;
        }
        
        if (isFavorite) {
            await animateRemoveFavorite(button, lineSection, sections, positions, currentIndex, targetIndex);
            button.innerHTML = '☆';
        } else {
            await animateAddFavorite(button, lineSection, sections, positions, currentIndex, targetIndex);
        }
        
        try {
            if (epoch === networkEpoch) void saveFavoriteLines(line);
        } catch (error) {
            console.error('Error saving favorite', error);
        }
        
    } catch (error) {
        console.error('Animation err', error);
    } finally {
        await cleanup(menu, button);
    }
}

async function animateAddFavorite(button, lineSection, sections, positions, currentIndex, targetIndex) {
    prepareSectionsForAnimation(sections);
    
    lineSection.style.zIndex = '2';
    lineSection.style.transition = `all ${ANIMATION_CONFIG.DURATION}ms cubic-bezier(0.34, 1.56, 0.64, 1)`;
    
    const currentPos = positions.get(lineSection);
    let targetY = 0;
    
    for (let i = 0; i < targetIndex; i++) {
        if (i !== currentIndex) {
            const section = sections[i];
            const sectionPos = positions.get(section);
            targetY += sectionPos.height + ANIMATION_CONFIG.ITEM_MARGIN;
        }
    }
    
    const deltaY = targetY - currentPos.top;
    
    sections.forEach((section, index) => {
        if (section !== lineSection) {
            let displacement = 0;
            
            if (currentIndex < targetIndex) {
                if (index > currentIndex && index <= targetIndex) {
                    displacement = -(currentPos.height + ANIMATION_CONFIG.ITEM_MARGIN);
                }
            } else {
                if (index >= targetIndex && index < currentIndex) {
                    displacement = currentPos.height + ANIMATION_CONFIG.ITEM_MARGIN;
                }
            }
            
            if (displacement !== 0) {
                section.style.transition = `transform ${ANIMATION_CONFIG.DURATION}ms cubic-bezier(0.34, 1.56, 0.64, 1)`;
                section.style.transform = `translateY(${displacement}px)`;
            }
        }
    });
    
    lineSection.style.transform = `scale(0.95)`;
    await new Promise(r => setTimeout(r, 100));
    lineSection.style.transform = `translateY(${deltaY}px) scale(0.95)`;
    await new Promise(r => setTimeout(r, ANIMATION_CONFIG.DURATION - 150));
    lineSection.style.transform = `translateY(${deltaY}px) scale(1)`;
    
    button.innerHTML = '🌟';
    button.style.transform = 'scale(1.2)';
    await new Promise(r => setTimeout(r, 100));
    button.style.transform = 'scale(1)';
}

async function animateRemoveFavorite(button, lineSection, sections, positions, currentIndex, targetIndex) {
    prepareSectionsForAnimation(sections);
    
    lineSection.style.zIndex = '2';
    lineSection.style.transition = `all ${ANIMATION_CONFIG.DURATION}ms ${ANIMATION_CONFIG.SPRING_TIMING}`;
    
    const currentPos = positions.get(lineSection);
    let targetY = 0;
    
    if (targetIndex === -1) {
        targetIndex = sections.length;
        sections.forEach((section, idx) => {
            if (idx !== currentIndex) {
                const sectionPos = positions.get(section);
                targetY += sectionPos.height + ANIMATION_CONFIG.ITEM_MARGIN;
            }
        });
    } else {
        for (let i = 0; i < targetIndex; i++) {
            if (i !== currentIndex) {
                const section = sections[i];
                const sectionPos = positions.get(section);
                targetY += sectionPos.height + ANIMATION_CONFIG.ITEM_MARGIN;
            }
        }
    }
    
    const deltaY = targetY - currentPos.top;
    
    sections.forEach((section, index) => {
        if (section !== lineSection) {
            let displacement = calculateDisplacement(index, currentIndex, targetIndex, 
                currentPos.height + ANIMATION_CONFIG.ITEM_MARGIN);
            
            if (displacement !== 0) {
                section.style.transition = `transform ${ANIMATION_CONFIG.DURATION}ms ${ANIMATION_CONFIG.SPRING_TIMING}`;
                section.style.transform = `translateY(${displacement}px)`;
            }
        }
    });
    
    await animateMovingSection(lineSection, deltaY);
    
    button.style.transform = 'scale(0.8)';
    button.innerHTML = '☆';
    await new Promise(r => setTimeout(r, 100));
    button.style.transform = 'scale(1)';
}

function calculateDisplacement(index, currentIndex, targetIndex, sectionHeight) {
    if (targetIndex === -1) {
        return index > currentIndex ? -sectionHeight : 0;
    }
    
    if (currentIndex < targetIndex) {
        return (index > currentIndex && index <= targetIndex) ? -sectionHeight : 0;
    } else {
        return (index >= targetIndex && index < currentIndex) ? sectionHeight : 0;
    }
}

async function animateMovingSection(section, deltaY) {
    section.style.transform = `scale(${ANIMATION_CONFIG.SCALE_UP})`;
    await new Promise(r => setTimeout(r, ANIMATION_CONFIG.POP_DURATION));
    
    section.style.transform = `translateY(${deltaY}px) scale(${ANIMATION_CONFIG.SCALE_UP})`;
    await new Promise(r => setTimeout(r, ANIMATION_CONFIG.DURATION - 150));
    
    section.style.transform = `translateY(${deltaY}px) scale(1)`;
}

function updateFavoriteState(button, line, isFavorite) {
    if (isFavorite) {
        favoriteLines.delete(line);
        button.innerHTML = '☆';
    } else {
        favoriteLines.add(line);
        button.innerHTML = '🌟';
    }
    
    try {
        void saveFavoriteLines(line);
    } catch (error) {
        console.error('Error saving favorite', error);
    }
}

async function cleanup(menu, button) {
    await new Promise(r => setTimeout(r, 50));
    
    const sections = menu.querySelectorAll('.linesection');
    sections.forEach(section => {
        section.style.transform = '';
        section.style.transition = '';
        section.style.zIndex = '';
        section.style.position = '';
    });
    
    menu.style.pointerEvents = 'auto';
    button.style.pointerEvents = 'auto';
    
    updateMenu();
    isAnimating = false;
}

const animationStyle = document.createElement('style');
animationStyle.textContent = `
    @keyframes topBarExpand {
        0%   { filter: blur(4px); transform: scale(0.96); opacity: 0.6; }
        60%  { filter: blur(1px); transform: scale(1.01); opacity: 1; }
        100% { filter: blur(0px); transform: scale(1);    opacity: 1; }
    }

    @keyframes topBarShrink {
        0%   { filter: blur(4px); transform: scale(1.04); opacity: 0.6; }
        60%  { filter: blur(1px); transform: scale(0.99); opacity: 1; }
        100% { filter: blur(0px); transform: scale(1);    opacity: 1; }
    }

    .topbar-anim-expand {
        animation: topBarExpand 0.4s cubic-bezier(0.34, 1.56, 0.64, 1) both;
    }

    .topbar-anim-shrink {
        animation: topBarShrink 0.4s cubic-bezier(0.34, 1.56, 0.64, 1) both;
    }

    .linesection {
        transition: transform 0.2s cubic-bezier(0.25, 1.5, 0.5, 1), box-shadow 0.2s cubic-bezier(0.25, 1.5, 0.5, 1);
    }
    
    .linesection.removing {
        animation: remove-favorite 0.3s ease-out forwards;
    }
    
    @keyframes remove-favorite {
        0% {
            transform: scale(1);
            opacity: 1;
        }
        50% {
            transform: scale(1.05);
            opacity: 0.8;
        }
        100% {
            transform: scale(1);
            opacity: 1;
        }
    }
    
    @keyframes pulse {
        0%, 100% {
            transform: scale(1);
        }
        50% {
            transform: scale(1.02);
        }
    }
    
    .favorite-button {
        transition: transform 0.2s ease-out, opacity 0.2s ease-out;
    }
    
    .favorite-button:hover {
        transform: scale(1.1);
    }
    
    .favorite-button:active {
        transform: scale(0.9);
    }
    
    #menu-search-input::placeholder {
        color: rgba(255, 255, 255, 0.75);
    }
    
    .quick-filter-btn.active {
        background: rgba(0, 0, 0, 0.69) !important;
        border-color: rgba(255, 255, 255, 0.4) !important;
    }

    @keyframes scaleIn {
        0% {
            opacity: 0;
            filter: blur(8px);
            transform: scale(0.85) translateY(20px);
        }
        100% {
            opacity: 1;
            filter: blur(0px);
            transform: scale(1) translateY(0);
        }
    }

    @keyframes borderExplosion {
        0% {
            box-shadow: 
                0 0 0 0 rgba(255, 0, 0, 0) inset,
                0 0 0 0 rgba(255, 255, 0, 0) inset,
                0 0 0 0 rgba(0, 255, 0, 0) inset,
                0 0 0 0 rgba(0, 255, 255, 0) inset,
                0 0 0 0 rgba(0, 0, 255, 0) inset,
                0 0 0 0 rgba(255, 0, 255, 0) inset;
        }
        33% {
            box-shadow: 
                0 0 0 0 rgba(255, 0, 0, 0) inset,
                0 0 0 0 rgba(255, 255, 0, 0) inset,
                0 0 10px 0 rgba(0, 255, 0, 0.7) inset,
                2px 0 10px 0 rgba(0, 255, 255, 0.6) inset,
                0 0 0 0 rgba(0, 0, 255, 0) inset,
                0 0 0 0 rgba(255, 0, 255, 0) inset;
        }
        66% {
            box-shadow: 
                0 0 0 0 rgba(255, 0, 0, 0) inset,
                -2px 0 10px 0 rgba(255, 255, 0, 0.6) inset,
                0 0 10px 0 rgba(0, 255, 0, 0.7) inset,
                2px 0 10px 0 rgba(0, 255, 255, 0.6) inset,
                5px 0 10px 0 rgba(0, 0, 255, 0.7) inset,
                0 0 0 0 rgba(255, 0, 255, 0) inset;
        }
        100% {
            box-shadow: 
                -5px 0 10px 0 rgba(255, 0, 0, 0.7) inset,
                -2px 0 10px 0 rgba(255, 255, 0, 0.6) inset,
                0 0 10px 0 rgba(0, 255, 0, 0.7) inset,
                2px 0 10px 0 rgba(0, 255, 255, 0.6) inset,
                5px 0 10px 0 rgba(0, 0, 255, 0.7) inset,
                3px 0 10px 0 rgba(255, 0, 255, 0.6) inset;
        }
    }

    @keyframes borderPulse {
        0%, 100% {
            box-shadow: 
                -5px 0 10px 0 rgba(255, 0, 0, 0.7) inset,
                -2px 0 10px 0 rgba(255, 255, 0, 0.6) inset,
                0 0 10px 0 rgba(0, 255, 0, 0.7) inset,
                2px 0 10px 0 rgba(0, 255, 255, 0.6) inset,
                5px 0 10px 0 rgba(0, 0, 255, 0.7) inset,
                3px 0 10px 0 rgba(255, 0, 255, 0.6) inset;
        }
        50% {
            box-shadow: 
                -6px 0 14px 0 rgba(255, 0, 128, 0.8) inset,
                -3px 0 14px 0 rgba(255, 128, 0, 0.7) inset,
                0 0 14px 0 rgba(128, 255, 0, 0.8) inset,
                3px 0 14px 0 rgba(0, 255, 128, 0.7) inset,
                6px 0 14px 0 rgba(128, 0, 255, 0.8) inset,
                4px 0 14px 0 rgba(255, 0, 255, 0.7) inset;
        }
    }

    @keyframes explosion {
        0% {
            transform: scaleX(1);
        } 
        33% {
            transform: scaleX(0.98);
        }
        66% {
            transform: scaleX(1.02);
        }
        100% {
            transform: scaleX(1);
        }
    }     

    .search-active {
        animation: borderExplosion 0.6s cubic-bezier(0.25, 0.46, 0.45, 0.94), 
                borderPulse 2s ease-in-out 0.6s infinite !important;
        border-color: transparent !important;
    }

    .search-clique {
        animation: explosion 0.6s cubic-bezier(0.25, 1.5, 0.5, 1);
    }

`;
document.head.appendChild(animationStyle);


function hideClosedMenu(event) {
    const menu = event.currentTarget;
    if (event.target !== menu || event.animationName !== 'slideInBounceInv' || !menu.classList.contains('hidden')) return;
    menu.style.display = 'none';
    if (MenuManager.needsRefresh) clearHiddenVehicleMenu(menu);
    else MenuManager._clearRowLists();
}

function closeMenu() {
    safeVibrate([30], true);
    soundsUX('MBF_SelectedVehicle_DoorClose');
    const menu = document.getElementById('menu');
    const mapp = document.getElementById('map');
    mapp.style.opacity = '1';

    menu.classList.add('hidden');
    if (localStorage.getItem('transparency') === 'true') {
        const map = document.getElementById('map');
        map.classList.remove('hiddennotransition');
        map.classList.add('appearnotransition');
        map.classList.remove('hidden');
        map.classList.remove('appear');
    } else {
        const map = document.getElementById('map');
        map.classList.remove('hidden');
        map.classList.add('appear');
        map.classList.remove('hiddennotransition');
        map.classList.remove('appearnotransition');
    }
    window.isMenuShowed = false;
    isMenuVisible = false;
}

function toggleVehicleOptions(vehicleId) {
    const optionsEl = document.getElementById(`vehicle-options-${vehicleId}`);
    const badgeEl   = document.getElementById(`parc-badge-${vehicleId}`);
    if (!optionsEl) return;

    const isOpen = optionsEl.dataset.open === 'true';

    if (isOpen) {
        optionsEl.style.maxHeight = '0';
        optionsEl.style.opacity   = '0';
        optionsEl.style.marginTop = '0';
        optionsEl.dataset.open    = 'false';
        if (badgeEl) {
            badgeEl.style.background = '';
            badgeEl.style.transform  = '';
        }
    } else {
        // mesure la hauteur naturelle avant d'animer
        optionsEl.style.maxHeight = optionsEl.scrollHeight + 'px';
        optionsEl.style.opacity   = '1';
        optionsEl.style.marginTop = '6px';
        optionsEl.dataset.open    = 'true';
        if (badgeEl) {
            badgeEl.style.transform  = 'scale(1.06)';
            setTimeout(() => {
                if (badgeEl) badgeEl.style.transform = 'scale(1)';
            }, 300);
        }
    }

    safeVibrate?.([20], true);
    soundsUX('MBF_SettingOn');
}

window.toggleVehicleOptions = toggleVehicleOptions;



function removeMinimalTooltip(marker) {
    if (!marker.minimalPopup) return;
    marker.minimalPopup.remove();
    marker.minimalPopup = null;
    marker._tooltipContent = null;
}

let transportClock;
let tripExpiry = Infinity;
let openVehicleMarker;

const predictionPreference = 'improvedVehiclePositions';
let vehiclePrediction;

function isVehiclePredictionEnabled() {
    return (localStorage.getItem(predictionPreference) ?? 'true') === 'true';
}

function applyVehiclePredictionPreference() {
    const enabled = isVehiclePredictionEnabled();
    FluentSettingsMenu.setToggleValue(predictionPreference, enabled);
    if (!map || enabled === Boolean(vehiclePrediction)) return;
    if (enabled) {
        const debug = new URLSearchParams(location.search);
        vehiclePrediction = {
            metrics: debug.has('debug') ? { ticks: 0, showPositions: debug.has('gps') || debug.has('positions'), traceId: debug.get('trace'), trace: [] } : null,
            engine: VehiclePrediction.createEngine(), renderToken: {}, rendering: new Set(), parked: new Set()
        };
    } else {
        clearVehiclePrediction();
    }
    for (const marker of markerPool.active.values()) {
        const record = marker._positionRecord;
        AnimationManager.cancelAnimation(marker.id);
        if (!enabled) {
            marker.getElement()?.classList.remove('vehicle-prediction-offscreen');
            marker.setLatLng([record.latitude, record.longitude]);
        }
        // A canvas icon hidden as offscreen shows again, even if this write does not move it.
        if (marker._predictionOffscreen && marker._canvasDrawn) vehicleCanvas.invalidate();
        delete marker._predictionOffscreen;
        delete marker._predictionBearingAt;
        delete marker._heading;
        delete marker._predictionStats;
        if (vehiclePrediction?.metrics) marker._predictionStats = { writes: [], initialization: 'activation sur la carte' };
        updateVehicleBearing(marker);
    }
    scheduleTransportRender();
    if (openVehicleMarker) updateVehiclePopupPrediction(openVehicleMarker);
}

function predictionGeometry(entry) {
    const revision = entry.core?.revision;
    if (entry.predictionGeometry?.revision !== revision || !entry.predictionGeometry) {
        entry.predictionGeometry?.request?.abort();
        entry.predictionGeometry = { revision, shapes: new Map(), routes: new WeakMap(), renderToken: {}, generation: 0, points: 0, retryAt: 0 };
    }
    return entry.predictionGeometry;
}

function clearVehiclePrediction() {
    if (!vehiclePrediction) return;
    for (const entry of networkManager?.entries.values() || []) {
        entry.predictionGeometry?.request?.abort();
        entry.predictionGeometry = null;
    }
    pauseVehiclePredictionAnimation(vehiclePrediction);
    clearPredictionDiagnosticMarkers(vehiclePrediction);
    vehiclePrediction = null;
}

function loadPredictionShapes(entry, prediction, needed) {
    // Keep geometry in use while making space for the current set of trips.
    for (const [id, entry] of prediction.shapes) {
        if (needed.has(id)) continue;
        prediction.shapes.delete(id);
        prediction.points -= entry?.points ?? 0;
    }
    if (!needed.size || !prediction.revision || prediction.request || Date.now() < prediction.retryAt) return;
    const ids = [...needed].filter(id => !prediction.shapes.has(id)).slice(0, 12);
    if (!ids.length) return;
    const controller = new AbortController();
    const revision = prediction.revision;
    prediction.request = controller;
    entry.source.batch('prediction_shapes', 'shape_id', ids, controller.signal).then(result => {
        if (entry.predictionGeometry !== prediction || controller.signal.aborted) return;
        if (result.revision !== revision) {
            prediction.retryAt = Date.now() + 30000;
            scheduleTransportRender(entry.id);
            return;
        }
        for (const id of ids) {
            const rows = Object.hasOwn(result.data, id) ? result.data[id] : null;
            const shape = Array.isArray(rows) && prediction.points + rows.length <= 120000
                ? VehiclePrediction.buildShape(rows) : null;
            prediction.shapes.set(id, shape ? { shape, points: rows.length } : null);
            if (shape) prediction.points += rows.length;
        }
        prediction.generation++;
        scheduleTransportRender(entry.id);
    }).catch(error => {
        if (controller.signal.aborted || entry.predictionGeometry !== prediction) return;
        prediction.retryAt = Date.now() + 30000;
        console.warn('Tracés de prédiction indisponibles', error);
        scheduleTransportRender(entry.id);
    }).finally(() => {
        if (prediction.request === controller) prediction.request = null;
    });
}

function predictionShapeStatus(entry, prediction, journey, cached, tripId) {
    const shapeId = journey.shapeId;
    if (!entry.core && tripId) return entry.errors.has('core') ? 'GTFS statique indisponible' : 'chargement du GTFS statique';
    if (entry.core && !entry.core.revision) return 'GTFS statique indisponible';
    if (tripId && !cached) return entry.journeyRetryAt > Date.now() ? 'horaires indisponibles' : 'chargement des horaires';
    if (shapeId == null) return 'aucun tracé de course';
    if (prediction.shapes.has(shapeId)) return prediction.shapes.get(shapeId) ? null : 'tracé indisponible';
    return prediction.retryAt > Date.now() ? 'tracé indisponible' : 'chargement du tracé';
}

function predictionJourney(prediction, id, record) {
    const trip = record.vehicle.trip;
    const prior = prediction.engine.get(id);
    const previous = prior?.record.identity === record.identity ? prior.context.trip : null;
    const compatible = VehiclePrediction.sameJourney(previous, trip);
    const descriptor = compatible ? { ...trip,
        routeId: trip.routeId || previous.routeId, directionId: trip.directionId ?? previous.directionId,
        startDate: trip.startDate || previous.startDate, startTime: trip.startTime || previous.startTime
    } : trip;
    const instance = compatible ? prior.instance : JSON.stringify([trip?.tripId, trip?.routeId, trip?.directionId, trip?.startDate, trip?.startTime]);
    return { descriptor, instance };
}

function observeVehicleForPrediction(prediction, geometry, core, id, record, journey, staticJourney, shapeStatus, identity, now) {
    const existing = prediction.engine.get(id);
    let shape = geometry.shapes.get(journey.shapeId)?.shape;
    let route;
    if (shape && staticJourney) {
        route = geometry.routes.get(staticJourney);
        if (!route) {
            route = VehiclePrediction.locateStops(shape, staticJourney.stops, core.stops);
            geometry.routes.set(staticJourney, route);
        }
    }
    let shapeId = journey.shapeId;
    if (!shape && shapeStatus?.startsWith('chargement') && existing?.context.shape && existing.record.identity === record.identity &&
        existing.instance === identity.instance && (shapeId == null || shapeId === existing.context.shapeId)) {
        ({ shape, shapeId, route } = existing.context);
    }
    return prediction.engine.update(id, {
        record, instance: identity.instance, trip: identity.descriptor, shape, shapeId, shapeStatus, route,
        stops: journey.date ? journey.stops : null, stopCoordinates: core.stops, updateTimestamp: journey.updateTimestamp
    }, now);
}

function predictionTime(prediction, monotonic = performance.now()) {
    // Keep the feed epoch and frame timestamps on the same monotonic clock.
    if (prediction.clockOrigin == null) prediction.clockOrigin = Date.now() - monotonic;
    return (prediction.clockOrigin + monotonic) / 1000;
}

// Smoothed heading the arrow should show at this frame (the DOM is only touched past a visible threshold).
function predictedHeading(marker, pose, time) {
    const bearing = pose.shape && pose.speed > 0.2 ? VehiclePrediction.bearingAt(pose.shape, pose.progress) : null;
    const wanted = bearing ?? pose.bearing ?? marker._bearing ?? marker._heading ?? marker._displayBearing;
    const heading = wanted == null ? null : VehiclePrediction.turnTowards(marker._heading ?? marker._displayBearing, wanted,
        Math.max(0, Math.min(1, (time - (marker._predictionBearingAt ?? time - 120)) / 115)));
    marker._predictionBearingAt = time;
    marker._heading = heading;
    return heading;
}

function paintPredictionPose(marker, pose, time, now, point = null) {
    const current = marker.getLatLng();
    const stats = marker._predictionStats;
    if (current.lat !== pose.latitude || current.lng !== pose.longitude) {
        if (stats) {
            stats.writing = pose.origin ?? 'position du moteur';
            stats.time = now;
        }
        try {
            if (point && !stats) marker._paintPose(L.latLng(pose.latitude, pose.longitude), point);
            else marker.setLatLng([pose.latitude, pose.longitude]);
        } finally {
            if (stats) stats.writing = stats.time = null;
        }
        if (stats) {
            const last = stats.writes[stats.writes.length - 1];
            stats.speed = last != null && time > last ? current.distanceTo(marker.getLatLng()) * 1000 / (time - last) : null;
            stats.writes.push(time);
            while (stats.writes[0] < time - 1000) stats.writes.shift();
        }
    }
    const heading = pose.heading !== undefined ? pose.heading : predictedHeading(marker, pose, time);
    if (heading !== marker._displayBearing) updateVehicleBearing(marker, heading);
}

// Schedules the next prediction frame. An animation frame request alone makes the browser run a full rendering
// update (style, paint, commit) at every frame, so when no vehicle needs a visible update soon the loop sleeps
// on a timer instead and wakes right before the next batch of writes is due.
function requestPredictionFrame(prediction, delay = 0) {
    if (prediction.frame != null) return;
    if (delay > 17) {
        const at = performance.now() + delay;
        if (prediction.timer != null && prediction.timerAt <= at) return;
        clearTimeout(prediction.timer);
        prediction.timerAt = at;
        prediction.timer = setTimeout(() => {
            prediction.timer = null;
            if (vehiclePrediction === prediction && !document.hidden) requestPredictionFrame(prediction);
        }, delay);
        return;
    }
    clearTimeout(prediction.timer);
    prediction.timer = null;
    prediction.frame = requestAnimationFrame(time => renderPredictionFrame(prediction, time));
}

function queuePredictionRender(source) {
    const prediction = vehiclePrediction;
    if (!prediction || document.hidden) return;
    if (source === 'horloge' && prediction.metrics) {
        const time = performance.now();
        const metrics = prediction.metrics;
        const gap = time - (metrics.lastTick ?? time);
        if (gap > 0 && gap < 1750) metrics.tickInterval = (metrics.tickInterval ?? gap) * 0.8 + gap * 0.2;
        metrics.lastTick = time;
        metrics.ticks++;
    }
    if (source === 'carte' || source === 'horloge') prediction.checkViewport = true;
    // A map movement only changes which hidden vehicles are visible; data and clock ticks revisit every vehicle.
    if (source !== 'carte') prediction.refreshAll = true;
    prediction.refreshViewport = true;
    requestPredictionFrame(prediction);
}

function trackPredictionMarker(marker) {
    const prediction = vehiclePrediction;
    if (!prediction || document.hidden) return;
    prediction.parked.delete(marker);
    prediction.rendering.add(marker);
    requestPredictionFrame(prediction);
}

function pauseVehiclePredictionAnimation(prediction) {
    if (prediction.frame != null) cancelAnimationFrame(prediction.frame);
    prediction.frame = null;
    clearTimeout(prediction.timer);
    prediction.timer = null;
    prediction.rendering.clear();
    prediction.parked.clear();
    prediction.refreshAll = true;
    prediction.frameCost = null;
    prediction.clockOrigin = null;
    prediction.lastFrame = null;
    if (prediction.metrics) {
        prediction.metrics.tickInterval = prediction.metrics.lastTick = prediction.metrics.frameInterval = null;
    }
}

function renderPredictionFrame(prediction, time) {
    prediction.frame = null;
    // A covered map resumes with a full refresh (setVehicleMapCovered): poses are a function of time.
    if (vehiclePrediction !== prediction || document.hidden || vehicleMapCovered) return;
    // Leaflet controls the CSS transform during an animated zoom.
    if (map._animatingZoom) {
        requestPredictionFrame(prediction);
        return;
    }
    const elapsed = time - (prediction.lastFrame ?? -Infinity);
    // Render every frame while frames stay cheap; spread the work over two frames only when measured cost grows.
    const heavy = prediction.frameCost > 6;
    if (!heavy || elapsed >= 31 || prediction.refreshViewport) {
        const started = performance.now();
        if (prediction.refreshViewport) {
            const full = prediction.refreshAll;
            prediction.refreshAll = false;
            if (prediction.checkViewport) {
                prediction.checkViewport = false;
                updateVehicleViewport(undefined, undefined, undefined, !full);
            }
            prediction.bounds = map.getBounds().pad(0.12);
            if (full) {
                prediction.parked.clear();
                for (const marker of markerPool.mounted) prediction.rendering.add(marker);
            } else {
                // Only vehicles hidden off-screen can change state when just the map moved.
                for (const marker of prediction.parked) {
                    if (!prediction.bounds.contains(marker.getLatLng())) continue;
                    prediction.parked.delete(marker);
                    prediction.rendering.add(marker);
                }
            }
            prediction.refreshViewport = false;
        }
        if (prediction.metrics && Number.isFinite(elapsed) && elapsed > 0 && elapsed < 250) {
            const metrics = prediction.metrics;
            metrics.frameInterval = (metrics.frameInterval ?? elapsed) * 0.8 + elapsed * 0.2;
        }
        prediction.lastFrame = time;
        const now = predictionTime(prediction, time);
        const bounds = prediction.bounds;
        // First pass: logical poses. The frame only touches the DOM when at least one vehicle moved a visible step;
        // that frame then flushes every pending sub-pixel drift so most frames cost no style or paint work at all.
        const poses = prediction.poses ??= new Map();
        poses.clear();
        const metersPerPixel = 40075016.686 * Math.max(0.01, Math.cos(map.getCenter().lat * Math.PI / 180)) / (256 * Math.pow(2, map.getZoom()));
        const sinceLast = Math.min(1, Math.max(0.001, (time - (prediction.lastPassAt ?? time - 16)) / 1000));
        prediction.lastPassAt = time;
        let urgent = false, pending = false, nextUrgentIn = Infinity;
        for (const marker of prediction.rendering) {
            const pose = prediction.engine.at(marker.id, now);
            if (!pose) {
                prediction.rendering.delete(marker);
                continue;
            }
            if (marker._predictionStats) marker._predictionStats.calculatedAt = time;
            // Fractional layer point: Leaflet's latLngToLayerPoint rounds to whole pixels.
            const point = map.project(L.latLng(pose.latitude, pose.longitude)).subtract(map.getPixelOrigin());
            pose.point = point;
            pose.heading = predictedHeading(marker, pose, time);
            const last = marker._icon?._leaflet_pos ?? marker._canvasPoint;
            const shift = last ? Math.max(Math.abs(last.x - point.x), Math.abs(last.y - point.y)) : Infinity;
            const turn = pose.heading === marker._displayBearing ? 0
                : pose.heading == null || marker._displayBearing == null ? Infinity : Math.abs(pose.heading - marker._displayBearing);
            pose.pending = shift >= VEHICLE_ICON_PIXEL_STEP || turn >= VEHICLE_ARROW_DEGREE_STEP;
            // Screen speed from the model and from the displacement since the previous pass (corrections included).
            const previous = marker._lastPassPoint;
            const observed = previous ? Math.hypot(point.x - previous.x, point.y - previous.y) / sinceLast : 0;
            marker._lastPassPoint = point;
            const pixelsPerSecond = Math.max((pose.speed || 0) / metersPerPixel, observed);
            if (pose.active) nextUrgentIn = Math.min(nextUrgentIn, Math.max(0, VEHICLE_ICON_URGENT_PX - shift) / Math.max(pixelsPerSecond, 1e-6) * 1000);
            // A vehicle that came to rest with nothing left to paint leaves the animation set right away.
            if (!pose.active && !pose.pending) {
                prediction.rendering.delete(marker);
                continue;
            }
            poses.set(marker, pose);
            pending ||= pose.pending;
            urgent ||= shift >= VEHICLE_ICON_URGENT_PX;
        }
        // Expensive frames (many composited vehicles, slow device) space the full flushes out a little more; the
        // urgent path keeps fast vehicles smooth whatever the cadence.
        const interval = prediction.frameCost > 12 ? 2 * VEHICLE_WRITE_INTERVAL : prediction.frameCost > 6 ? 1.5 * VEHICLE_WRITE_INTERVAL : VEHICLE_WRITE_INTERVAL;
        const flush = pending && time - (prediction.lastWriteAt ?? -Infinity) >= interval;
        const writes = flush ? true : urgent ? 'urgent' : false;
        if (flush) prediction.lastWriteAt = time;
        // Sleep until the next batch is due: the cadence tick, or earlier when a vehicle approaches a visible step.
        // When a frame itself is expensive (thousands of vehicles, slow device) the wake-up rate is capped so the
        // main thread keeps time for input and the rest of the interface.
        const floor = prediction.frameCost > 6 ? Math.min(250, prediction.frameCost * 8) : 0;
        prediction.nextFrameDelay = Math.max(floor, Math.min(nextUrgentIn, Math.max(0, (prediction.lastWriteAt ?? time) + interval - time)));
        vehicleWriteFrame = writes;
        try {
            for (const [marker, pose] of poses) {
                paintPredictionPose(marker, pose, time, now, pose.point);
                const outside = marker !== openVehicleMarker && !bounds.contains(marker.getLatLng());
                // The pane can move an old offscreen DOM element before this frame runs.
                if (outside || marker._predictionOffscreen) {
                    if (!marker._canvasDrawn) marker.getElement()?.classList.toggle('vehicle-prediction-offscreen', outside);
                    else if (marker._predictionOffscreen !== outside) vehicleCanvas.invalidate();
                    marker._predictionOffscreen = outside;
                }
                if (outside) {
                    prediction.rendering.delete(marker);
                    prediction.parked.add(marker);
                } else if (!pose.active && writes === true) prediction.rendering.delete(marker);
            }
        } finally {
            vehicleWriteFrame = true;
        }
        // Drawn now so the frame cost below includes it.
        vehicleCanvas.flush();
        updatePredictionDiagnosticMarkers(prediction, time, now);
        const cost = performance.now() - started;
        prediction.frameCost = prediction.frameCost == null ? cost : prediction.frameCost * 0.7 + cost * 0.3;
    }
    if (prediction.rendering.size) requestPredictionFrame(prediction, prediction.metrics?.showPositions ? 0 : prediction.nextFrameDelay ?? 0);
}

function clearPredictionDiagnosticMarkers(prediction) {
    if (!prediction.diagnostic) return;
    for (const marker of prediction.diagnostic.layers) marker?.remove();
    prediction.diagnostic = null;
}

function updatePredictionDiagnosticMarkers(prediction, time, now) {
    const metrics = prediction.metrics;
    if (!metrics?.showPositions) return;
    const marker = metrics.traceId ? findMarkerByVehicleId(metrics.traceId) : openVehicleMarker;
    if (!marker || !map.hasLayer(marker)) {
        clearPredictionDiagnosticMarkers(prediction);
        return;
    }
    if (prediction.diagnostic?.id !== marker.id) {
        clearPredictionDiagnosticMarkers(prediction);
        prediction.diagnostic = { id: marker.id, layers: [], time: -Infinity };
    }
    const diagnostic = prediction.diagnostic;
    if (time - diagnostic.time < 100) return;
    diagnostic.time = time;
    const engine = prediction.engine;
    const raw = marker._positionRecord;
    const present = engine.referenceAt(marker.id, now, false);
    const anticipated = engine.referenceAt(marker.id, now);
    const points = [raw, present, anticipated].map(point => point && [point.latitude, point.longitude]);
    points.push(marker.getLatLng());
    const colors = ['#2678ef', '#9c48cf', '#168c43', '#e53936'];
    for (let index = 0; index < colors.length; index++) {
        const point = points[index];
        if (!point) continue;
        const layer = diagnostic.layers[index];
        if (layer) layer.setLatLng(point);
        else diagnostic.layers[index] = L.circleMarker(point, { radius: 10 - 3 * index, color: colors[index], fill: false,
            weight: 2, interactive: false }).addTo(map);
    }
}

function recordVehiclePositionTrace(marker, operation, previous = marker.getLatLng(), source = operation) {
    const prediction = vehiclePrediction;
    const metrics = prediction?.metrics;
    if (!metrics || (metrics.traceId ? metrics.traceId !== marker.id && metrics.traceId !== marker._rawId : openVehicleMarker !== marker)) return;
    const state = prediction.engine.get(marker.id);
    const current = marker.getLatLng();
    const now = Date.now();
    const modelTime = marker._predictionStats?.time ?? predictionTime(prediction);
    const metres = previous.distanceTo(current);
    const stats = marker._predictionStats;
    const lastWrite = stats && stats.writes[stats.writes.length - 1];
    const frameInterval = stats?.time != null && lastWrite != null ? 1000 * modelTime - (prediction.clockOrigin + lastWrite) : null;
    const speed = frameInterval > 0 ? 1000 * metres / frameInterval : null;
    const isSpike = metres >= 2 && (speed == null || speed > 30);
    if (operation === 'setLatLng' && stats && source !== 'écriture externe') {
        if (!isSpike && source === stats.traceSource && modelTime - stats.traceTime < 0.25) return;
        stats.traceTime = modelTime;
        stats.traceSource = source;
    }
    const expected = prediction.engine.at(marker.id, modelTime);
    const reference = prediction.engine.referenceAt(marker.id, modelTime);
    const raw = marker._positionRecord ?? state?.lastReceived;
    const entry = {
        id: marker.id, at: new Date(now).toISOString(), operation, source,
        previous: [previous.lat, previous.lng], position: [current.lat, current.lng], metres, frameInterval, speed,
        predictedSpeed: expected?.speed ?? null, progress: expected?.progress ?? null,
        gps: raw ? [raw.latitude, raw.longitude] : null, measuredAt: raw?.measuredAt ?? null,
        acceptedAt: state?.sample?.time ?? null, observation: state?.observation ?? null,
        predicted: expected ? [expected.latitude, expected.longitude] : null, modelTime,
        reference: reference ? [reference.latitude, reference.longitude] : null,
        gap: expected ? VehiclePrediction.distance({ latitude: current.lat, longitude: current.lng }, expected) : null,
        mode: expected?.mode ?? null, confidence: expected?.confidence ?? null,
        moving: expected?.active ?? false, reason: expected?.reason ?? null,
        historicalError: state?.reconciliation?.error ?? null,
        predictedAtMeasurement: state?.reconciliation ? [state.reconciliation.expected.latitude, state.reconciliation.expected.longitude] : null,
        transform: marker.getElement()?.style.transform ?? null
    };
    if (isSpike || source === 'écriture externe') entry.stack = new Error().stack;
    metrics.trace.push(entry);
    if (metrics.trace.length > 1200) metrics.trace.shift();
}

function vehiclePredictionTrace(id) {
    const metrics = vehiclePrediction?.metrics;
    const target = id ?? metrics?.traceId ?? openVehicleMarker?.id;
    return metrics ? metrics.trace.filter(entry => entry.id === target || (!networkOf(target) && rawId(entry.id) === target)) : [];
}

function vehiclePredictionDetails(vehicle) {
    const prediction = vehiclePrediction;
    const marker = typeof vehicle === 'string' ? findMarkerByVehicleId(vehicle) : vehicle;
    const id = marker?.id ?? vehicle;
    const state = prediction?.engine.get(id);
    if (!marker) return { enabled: Boolean(prediction), raw: state?.lastReceived };
    const stats = marker._predictionStats;
    const time = performance.now();
    const now = prediction ? predictionTime(prediction, time) : Date.now() / 1000;
    const expected = prediction?.engine.at(id, now);
    const anticipated = prediction?.engine.referenceAt(id, now);
    const present = prediction?.engine.referenceAt(id, now, false);
    const raw = marker._positionRecord;
    const timing = state?.timing ?? (raw && VehiclePrediction.timingOf(raw, now));
    const rawTiming = raw === state?.record ? timing : raw && VehiclePrediction.timingOf(raw, now);
    const latLng = marker.getLatLng();
    const display = { latitude: latLng.lat, longitude: latLng.lng };
    let pixelGap = null;
    const icon = marker.getElement();
    if (prediction?.metrics && icon && !map._animatingZoom) {
        const box = icon.getBoundingClientRect();
        const container = map.getContainer().getBoundingClientRect();
        const screen = map.layerPointToContainerPoint(map.project(latLng).subtract(map.getPixelOrigin()));
        const scaleX = container.width / map.getContainer().offsetWidth || 1;
        const scaleY = container.height / map.getContainer().offsetHeight || 1;
        pixelGap = Math.hypot((box.left - container.left) / scaleX - map.getContainer().clientLeft - screen.x - (parseFloat(icon.style.marginLeft) || 0),
            (box.top - container.top) / scaleY - map.getContainer().clientTop - screen.y - (parseFloat(icon.style.marginTop) || 0));
    }
    const tickInterval = time - (prediction?.metrics?.lastTick ?? -Infinity) < 1750 ? prediction.metrics.tickInterval : null;
    const frameInterval = time - (prediction?.lastFrame ?? -Infinity) < 250 ? prediction.metrics?.frameInterval : null;
    const writes = stats?.writes.filter(stamp => stamp >= time - 1000) ?? [];
    return {
        enabled: Boolean(prediction), raw, measuredAt: raw?.measuredAt,
        age: timing?.time != null ? Math.max(0, now - timing.time) : null,
        rawAge: rawTiming?.time != null ? Math.max(0, now - rawTiming.time) : null,
        timing, latency: timing?.latency, latencyMean: state?.latency,
        cadence: state?.cadence ?? prediction?.engine.profile.cadence, jitter: state?.jitter,
        horizon: anticipated?.horizon, lead: anticipated?.lead, horizonLimit: state?.trajectory?.horizon,
        projected: state?.match && state.context.shape ? VehiclePrediction.pointAt(state.context.shape, state.match.progress) : null,
        result: expected, target: anticipated, reference: anticipated, present, anticipated, display, pixelGap,
        gpsSpeed: Transit.finiteNumber(raw?.vehicle.position?.speed), speed: present?.speed,
        graphicSpeed: writes.length ? stats.speed : 0, confidence: anticipated?.confidence,
        progress: expected?.progress, correction: anticipated && expected ? VehiclePrediction.distance(anticipated, expected) : null,
        gpsDistance: raw ? VehiclePrediction.distance(raw, display) : null,
        graphicDistance: expected ? VehiclePrediction.distance(display, expected) : null,
        initialDistance: stats?.initialDistance, initialization: stats?.initialization, lastWrite: stats?.source,
        calculationHz: tickInterval ? 1000 / tickInterval : 0,
        graphicHz: writes.length > 1 ? (writes.length - 1) * 1000 / (writes[writes.length - 1] - writes[0]) : 0,
        frameHz: frameInterval ? 1000 / frameInterval : 0, writes: writes.length,
        sinceCalculation: stats?.calculatedAt == null ? null : (time - stats.calculatedAt) / 1000,
        animating: prediction?.rendering.has(marker) ?? false, animations: prediction?.rendering.size ?? 0, error: state?.error,
        observation: state?.observation, reconciliation: state?.reconciliation,
        method: anticipated?.method ?? 'GPS', reason: anticipated?.reason || (prediction && !expected ? 'en attente du premier calcul' : '')
    };
}

function paintPredictionDebug(marker) {
    const prediction = vehiclePrediction;
    const node = marker.getPopup()?._contentNode?.querySelector('.vehicle-prediction-debug');
    if (!node) return;
    node.hidden = !prediction?.metrics;
    if (node.hidden) return;
    const detail = vehiclePredictionDetails(marker);
    const coords = point => point ? `${point.latitude.toFixed(5)}, ${point.longitude.toFixed(5)}` : '—';
    const fixed = (value, digits = 1) => Number.isFinite(value) ? value.toFixed(digits) : '—';
    node.textContent = [
        `${detail.method} · ${detail.result?.mode ?? 'attente'}${detail.reason ? ' · ' + detail.reason : ''}`,
        `GPS (bleu) ${coords(detail.raw)} · t=${detail.measuredAt ?? '—'} · âge brut ${fixed(detail.rawAge)} s`,
        `Présent (violet) ${coords(detail.present)} · anticipation (vert) ${coords(detail.anticipated)}`,
        `Affiché (rouge) ${coords(detail.display)} · écart GPS ${fixed(detail.gpsDistance)} m · DOM ${fixed(detail.pixelGap, 2)} px`,
        `Raccord ${fixed(detail.correction)} m · progression ${fixed(detail.progress)} m`,
        `Âge utilisé ${fixed(detail.age)} s (${detail.timing?.source ?? '—'}) · horizon ${fixed(detail.horizon)} / ${fixed(detail.horizonLimit)} s · avance ${fixed(detail.lead, 2)} s`,
        `Latence à la réception ${fixed(detail.latency)} s · publication ${fixed(detail.timing?.publication)} s · livraison ${fixed(detail.timing?.delivery)} s`,
        `Après proxy ${fixed(detail.timing?.afterProxy)} s (cache ${fixed(detail.timing?.cache)} s) · requête ${fixed(detail.timing?.request)} s`,
        `Cadence observée ${fixed(detail.cadence)} s · variation ${fixed(detail.jitter)} s`,
        `GPS ${fixed(detail.gpsSpeed)} m/s · estimé ${fixed(detail.speed)} m/s · affiché ${fixed(detail.graphicSpeed)} m/s`,
        `Confiance ${fixed(100 * detail.confidence, 0)} % · écart au timestamp GPS ${fixed(detail.error)} m`,
        `Observation ${detail.observation ?? '—'} · trace disponible dans vehiclePredictionTrace()`,
        `Calcul ${fixed(detail.calculationHz, 2)} Hz · dernier ${fixed(detail.sinceCalculation, 2)} s · rendu ${fixed(detail.frameHz)} Hz`,
        `Écritures ${detail.writes}/s · animations ${detail.animations} · dernière écriture ${detail.lastWrite ?? '—'}`,
        `Initialisation ${detail.initialization ?? '—'} · compensation initiale ${fixed(detail.initialDistance)} m`
    ].join('\n');

}

function updateVehiclePopupPrediction(marker) {
    paintPredictionDebug(marker);
}

// Use the feed coordinates for proximity reports, statistics and navigation.
function vehicleReferenceLatLng(marker) {
    const record = marker._positionRecord;
    return vehiclePrediction && record ? L.latLng(record.latitude, record.longitude) : marker.getLatLng();
}

window.addEventListener('mbf-remote-setting-changed', event => {
    if (event.detail.key === predictionPreference) applyVehiclePredictionPreference();
});
window.addEventListener('storage', event => {
    if (event.key === predictionPreference || event.key === null) applyVehiclePredictionPreference();
});

function updateVehiclePopupTimes(marker, now, content = null, changed = false) {
    const node = marker.getPopup()?._contentNode;
    if (!node || !marker.isPopupOpen()) return;
    let times = marker._popupTimes;
    if (content || changed || !times || now >= times.refreshAt || times.translations !== i18n.translations) {
        const { header, stops, refreshAt } = content || buildVehiclePopupStops(marker, now);
        const headerChanged = marker._lastStopsHeader !== header;
        const stopsChanged = marker._lastNextStopsHTML !== stops;
        if (!content && headerChanged) {
            const headerNode = node.querySelector('.stops-header');
            if (headerNode) {
                headerNode.innerHTML = header;
                if (node.querySelector('.vehicle-options-container [data-open="true"]')) {
                    const badge = headerNode.querySelector('.parc-pill');
                    if (badge) {
                        badge.style.background = 'rgba(255,255,255,0.12)';
                        badge.style.transform = 'scale(1.06)';
                    }
                }
            }
        }
        if (!content && stopsChanged) {
            const stopsNode = node.querySelector('.next-stops-content');
            if (stopsNode) stopsNode.innerHTML = stops;
        }
        marker._lastStopsHeader = header;
        marker._lastNextStopsHTML = stops;
        if (!times || content || stopsChanged) {
            times = marker._popupTimes = { labels: node.querySelectorAll('.time-display[data-departure-time]') };
        }
        times.refreshAt = refreshAt;
        times.translations = i18n.translations;
    }

    updateVehiclePopupPrediction(marker);
    const absolute = Math.floor(now / 4) % 2 === 1;
    if (absolute === times.absolute) return;
    times.absolute = absolute;
    for (const display of times.labels) {
        const label = absolute ? display.dataset.departureTime : display.dataset.timeLeft;
        if (display.textContent !== label) display.textContent = label;
    }
}

let routeSweepAt = 0;

function tickTransportClock() {
    if (document.hidden || !map) return;
    const now = Date.now() / 1000;
    expireVehicleMarkers();
    if (now * 1000 >= routeSweepAt) {
        routeSweepAt = now * 1000 + 15000;
        sweepHiddenRouteLayers(now * 1000);
    }
    if (now > tripExpiry) {
        updateTripExpiry(now);
        scheduleTransportRender();
        refreshVisiblePassages();
    }
    if (vehiclePrediction) queuePredictionRender('horloge');
    else updateVehicleViewport();
    if (openVehicleMarker) {
        updateVehiclePopupTimes(openVehicleMarker, now);
        updateVehicleAlert(openVehicleMarker, now);
    }
    updateVisibleDepartureTimes(now);
}

function setDepartureLabel(label, time, absolute, now) {
    label.dataset.passageTime = time;
    label.dataset.passageAbsolute = absolute || '';
    paintDepartureLabel(label, now);
}

function paintDepartureLabel(label, now) {
    const minutes = Transit.minutesUntil(Number(label.dataset.passageTime), now);
    if (minutes === null) return false;
    const text = label.dataset.passageAbsolute || (minutes <= 1 ? t('imminent') : minutes + ' ' + t('min'));
    if (label.textContent !== text) label.textContent = text;
    return true;
}

function updateVisibleDepartureTimes(now) {
    const expired = new Set();
    for (const label of document.querySelectorAll('#bottom-sheet [data-passage-time]')) {
        if (!paintDepartureLabel(label, now)) expired.add(label.closest('.bs-departure-group'));
    }
    for (const group of expired) {
        if (group?.isConnected) departureGroupRenderers.get(group)?.(now);
    }
    if (expired.size) refreshVisiblePassages();
}

function updateTripExpiry(now) {
    tripExpiry = Infinity;
    for (const entry of networkManager?.entries.values() || []) {
        const updates = Transit.liveUpdates(entry.trips, now);
        for (const update of updates) tripExpiry = Math.min(tripExpiry, update.timestamp + Transit.REALTIME_MAX_AGE);
    }
}

const MinimalPopupAnimationManager = {
    rafId: null,
    schedule(callback) {
        this.cancel();
        this.rafId = requestAnimationFrame(callback);
    },
    cancel() {
        if (this.rafId) {
            cancelAnimationFrame(this.rafId);
            this.rafId = null;
        }
    },
    cleanup() { this.cancel(); }
};

function updateMinimalPopupsGlobal() {
    MinimalPopupAnimationManager.schedule(() => {
        if (!window.mapInstance) return;
        const currentZoom = window.mapInstance.getZoom();
        const showMinimal = currentZoom >= 17 && currentZoom < 20;
        if (!showMinimal) {
            for (const marker of markerPool.mounted) if (marker.minimalPopup) removeMinimalTooltip(marker);
            return;
        }
        const bounds = window.mapInstance.getBounds();
        for (const marker of markerPool.mounted) {
            const shouldShow = !marker.isPopupOpen() && bounds.contains(marker.getLatLng());
            if (shouldShow) createOrUpdateMinimalTooltip(marker.id, true);
            else if (marker.minimalPopup) removeMinimalTooltip(marker);
        }
    });
}

const mapEventHandlers = {
    _attached: false,
    _handlers: [],
    viewportFrame: null,
    attach(mapInstance) {
        if (this._attached) return;
        const onZoom = debounce(() => updateMinimalPopupsGlobal(), 10);
        const onMove = debounce(() => {
            if (map !== mapInstance) return;
            queuePredictionRender('carte');
            updateMinimalPopupsGlobal();
        }, 30);
        const onViewport = () => {
            if (map !== mapInstance || document.hidden) return;
            if (vehiclePrediction) {
                queuePredictionRender('carte');
            } else if (this.viewportFrame == null) {
                this.viewportFrame = requestAnimationFrame(() => {
                    this.viewportFrame = null;
                    if (map === mapInstance && !document.hidden) updateVehicleViewport(undefined, undefined, undefined, true);
                });
            }
        };
        const onZoomEnd = () => { if (map === mapInstance) refreshRouteDetail(); };
        mapInstance.on('zoomend', onZoomEnd);
        mapInstance.on('zoomend', onZoom);
        mapInstance.on('moveend', onMove);
        mapInstance.on('move', onViewport);
        this._handlers.push(
            { event: 'zoomend', fn: onZoomEnd },
            { event: 'zoomend', fn: onZoom },
            { event: 'moveend', fn: onMove },
            { event: 'move', fn: onViewport }
        );
        this._attached = true;
    },
    cleanup() {
        if (this.viewportFrame != null) cancelAnimationFrame(this.viewportFrame);
        this.viewportFrame = null;
        if (!window.mapInstance) return;
        this._handlers.forEach(({ event, fn }) => {
            window.mapInstance.off(event, fn);
        });
        this._handlers = [];
        this._attached = false;
    }
};

function createOrUpdateMinimalTooltip(markerId, shouldShow) {
    const marker = markerPool.get(markerId);
    if (!marker) return;
    if (!shouldShow || marker.isPopupOpen() || !map.hasLayer(marker)) {
        removeMinimalTooltip(marker);
        return;
    }
    const color = marker._lineColor;
    const textColor = TextColorUtils.getOptimal(color);
    const vehicleLabel = (marker.vehicleData.vehicle.label || marker.vehicleData.vehicle.id || markerId)
        .replace('TCAR:Vehicle::', '').replace(':LOC', '').replace(/^(RLA|SUM|TCA)/, '').padStart(3, '0');
    const model = getVehicleModel(vehicleLabel, marker._network);
    const hasThumbnail = Boolean(model?.thumbnail);
    const rotation = ((marker._bearing ?? 0) + 450) % 360;
    const destination = marker.destination || t('unknowndestination');
    const lineLabel = lineName[marker.line] || t('unknownline');
    const content = JSON.stringify([color, lineLabel, destination, vehicleLabel, model?.thumbnail, hasThumbnail ? rotation : null]);
    if (marker._tooltipContent === content) return;

    const minimalContent = hasThumbnail ? `
        <div class="minimal-popup minimal-popup-appear" style="
            position: relative;
            display: flex;
            flex-direction: column;
            align-items: center;
            gap: 17px;
            font-family: 'League Spartan', sans-serif;
            cursor: pointer;
            padding: 0 4px;
        ">
            <div style="display: flex; gap: 5px; align-items: center; justify-content: center;">
                <div style="
                    background: linear-gradient(135deg, ${color}f0, ${color}d0);
                    border: 1px solid ${color}60;
                    border-radius: 20px;
                    padding: 2px 9px;
                    font-size: 11px;
                    font-weight: 700;
                    color: ${textColor};
                    white-space: nowrap;
                    backdrop-filter: blur(12px);
                    -webkit-backdrop-filter: blur(12px);
                ">${escapeTransitHtml(lineName[marker.line] || marker.line)}</div>
                <div style="
                    background: rgba(0,0,0,0.45);
                    border-radius: 20px;
                    padding: 2px 9px;
                    font-size: 10px;
                    font-weight: 600;
                    color: white;
                    white-space: nowrap;
                    backdrop-filter: blur(12px);
                    -webkit-backdrop-filter: blur(12px);
                ">${escapeTransitHtml(vehicleLabel)}</div>
            </div>

            <img
                src="${escapeTransitHtml(model.thumbnail)}"
                alt=""
                draggable="false"
                style="
                    width: 80px;
                    height: 56px;
                    object-fit: contain;
                    filter: drop-shadow(0 2px 6px rgba(0,0,0,0.4));
                    pointer-events: none;
                    user-select: none;
                    transform: rotate(${rotation}deg);
                    transition: transform 0.6s cubic-bezier(0.4,0,0.2,1);
                "
            />

            <div style="
                background: linear-gradient(135deg, ${color}f0, ${color}d0);
                border: 1px solid ${color}60;
                border-radius: 20px;
                padding: 2px 10px;
                font-size: 10px;
                color: ${textColor};
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
                max-width: 140px;
                backdrop-filter: blur(12px);
                -webkit-backdrop-filter: blur(12px);
            ">➜ ${escapeTransitHtml(destination)}</div>
        </div>
    ` : `
        <div class="minimal-popup minimal-popup-appear" style="
            position: relative;
            font-family: 'League Spartan', sans-serif;
            font-size: 11px;
            color: ${textColor};
            background: linear-gradient(135deg, ${color}f0, ${color}d0);
            -webkit-backdrop-filter: blur(12px);
            backdrop-filter: blur(12px);
            border-radius: 12px;
            padding: 6px 10px;
            box-shadow: 0 4px 16px -2px ${color}80, 0 2px 8px -2px ${color}40;
            min-width: 80px;
            max-width: 140px;
            cursor: pointer;
            border: 1px solid ${color}60;
            transition: all 0.2s cubic-bezier(0.4, 0, 0.2, 1);
        ">
            <div style="display: flex; align-items: center; gap: 6px; white-space: nowrap;">
                <div style="
                    background: rgba(255,255,255,0.2);
                    border-radius: 6px;
                    padding: 2px 6px;
                    font-weight: 600;
                    font-size: 10px;
                    line-height: 1.2;
                ">${escapeTransitHtml(lineLabel)}</div>
                <div style="
                    background: rgba(0,0,0,0.3);
                    border-radius: 4px;
                    padding: 1px 4px;
                    font-size: 9px;
                    font-weight: 500;
                ">${escapeTransitHtml(vehicleLabel)}</div>
            </div>
            <div style="
                font-size: 9px;
                opacity: 0.85;
                margin-top: 2px;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
                font-weight: 400;
            ">➜ ${escapeTransitHtml(destination)}</div>
        </div>
    `;

    if (!marker.minimalPopup) {
        const tooltip = L.tooltip({
            permanent: true, direction: 'center', interactive: true,
            className: 'minimal-tooltip-container', offset: [0, 0], opacity: 1
        }).setLatLng(marker.getLatLng()).setContent(minimalContent).addTo(map);
        tooltip.on('click', event => {
            L.DomEvent.stopPropagation(event);
            if (markerPool.get(markerId) === marker) marker.openPopup();
        });
        marker.minimalPopup = tooltip;
    } else {
        marker.minimalPopup.setContent(minimalContent);
    }
    marker._tooltipContent = content;
}

function getCorrespondencesForStop(stopId, currentLine) {
    const lines = new Set();
    const cluster = stopClustersById.get(stopId);
    const platforms = new Map();
    for (const id of cluster?.stopIds || [stopId]) {
        const [network, raw] = splitNetworkKey(id);
        if (!platforms.has(network)) platforms.set(network, new Set());
        platforms.get(network).add(raw);
    }
    for (const marker of markerPool.active.values()) {
        const stops = platforms.get(marker._network);
        if (!stops || marker.line === currentLine || lines.has(marker.line) || rawId(marker.line) === 'Inconnu') continue;
        if (Transit.vehicleServesUpcomingStop(marker._resolvedJourney.journey.stops, marker._positionRecord.vehicle,
            marker._stopsAt, marker._minimumSequence, marker._observedSequence, stops)) lines.add(marker.line);
    }
    return [...lines];
}

function getStopPlatform(stopId) {
    if (transitCore?.stops?.[stopId]?.platform) return transitCore.stops[stopId].platform;
    return null;
}

window.vehicleServiceSince = window.vehicleServiceSince || {};
window.vehicleServiceEnd = window.vehicleServiceEnd || {};

window.vehicleServiceSince = window.vehicleServiceSince || {};
window.vehicleServiceEnd = window.vehicleServiceEnd || {};

window.vehicleLastRoute = window.vehicleLastRoute || {};

async function trackVehicleService(entry, ids) {
    if (entry.plugin || entry.catalog || !entry.source || ids?.length === 0 || entry.serviceRequest) return;
    const source = entry.source;
    entry.serviceRequest = Transit.limitedRequest(networkAsset(entry.id, 'proxy-cors/track_vehicule.php'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: source.signal, background: true,
        body: JSON.stringify(ids ? { ids } : {})
    }, 8000).then(({ data }) => {
        if (entry.source !== source) return;
        for (const [name, values] of [
            ['vehicleServiceSince', data?.firstSeen], ['vehicleServiceEnd', data?.outOfService], ['vehicleLastRoute', data?.lastRoute]
        ]) {
            for (const [id, value] of Object.entries(values || {})) {
                window[name][networkKey(entry.id, id)] = name === 'vehicleLastRoute' && value ? networkKey(entry.id, value) : value;
            }
        }
    }).catch(error => {
        if (error.name !== 'AbortError' && entry.source === source) console.warn('Service véhicules indisponible', entry.id, error);
    }).finally(() => {
        if (entry.source === source) entry.serviceRequest = null;
    });
}

function formatServiceSince(vehicleId) {
    const rawTs = window.vehicleServiceSince?.[vehicleId];
    const ts = rawTs !== undefined && rawTs !== null ? Number(rawTs) : null;
    if (!Number.isFinite(ts)) return null;

    const d = new Date(ts * 1000);
    const now = new Date();
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const timeText = `${hh}:${mm}`;

    const isSameDay = d.getFullYear() === now.getFullYear()
        && d.getMonth() === now.getMonth()
        && d.getDate() === now.getDate();

    if (isSameDay) {
        return `${t("inservicesince")} ${timeText}.`;
    }

    const dd = String(d.getDate()).padStart(2, '0');
    const MM = String(d.getMonth() + 1).padStart(2, '0');
    return `${t("inservicesince")} ${dd}/${MM} ${timeText}.`;
}

let transportRenderFrame;
const dirtyVehicleNetworks = new Set();
let renderAllNetworks = false;

function scheduleTransportRender(id) {
    // New data invalidates a render pass in progress; the next frame starts the network over.
    if (id) {
        dirtyVehicleNetworks.add(id);
        const entry = networkManager?.entries.get(id);
        if (entry) entry.renderPass = null;
    } else {
        renderAllNetworks = true;
        for (const entry of networkManager?.entries.values() || []) entry.renderPass = null;
    }
    requestTransportRenderFrame();
}

function requestTransportRenderFrame() {
    if (transportRenderFrame != null || !map || document.hidden) return;
    transportRenderFrame = requestAnimationFrame(() => {
        transportRenderFrame = null;
        const ids = renderAllNetworks ? [...networkManager.entries.keys()] : [...dirtyVehicleNetworks];
        renderAllNetworks = false;
        dirtyVehicleNetworks.clear();
        const open = openVehicleMarker;
        const previousLine = open?.line;
        const wasDense = markerPool.active.size > 280;
        if (ids.length > 1) {
            const priorities = new Map(ids.map(id => {
                const entry = networkManager.entries.get(id);
                const distance = id === open?._network ? -1 : entry?.location ? distanceToNetwork(entry) : Infinity;
                return [id, distance];
            }));
            ids.sort((a, b) => priorities.get(a) - priorities.get(b));
        }
        const start = performance.now();
        // Large fleets are processed in slices so the first vehicles paint while the rest are still being prepared.
        const deadline = start + RENDER_FRAME_BUDGET;
        let linesChanged = false, associationsChanged = false, rendered = false, refreshPopup = false;
        for (const network of ids) {
            const entry = networkManager.entries.get(network);
            if (!entry?.live || !entry.positions) continue;
            if (rendered && performance.now() > deadline) {
                dirtyVehicleNetworks.add(network);
                continue;
            }
            rendered = true;
            refreshPopup ||= network === open?._network;
            try {
                const changed = renderVehiclePositions(entry, deadline);
                associationsChanged ||= changed.associationsChanged;
                linesChanged ||= changed.linesChanged;
                queueRouteGeometry(entry);
                if (!changed.done) dirtyVehicleNetworks.add(network);
            } catch (error) {
                entry.renderPass = null;
                console.warn('Rendu des véhicules indisponible', network, error);
            }
        }
        if (linesChanged || wasDense !== (markerPool.active.size > 280)) updateLinesDisplay();
        else updateVehicleViewport();
        if (refreshPopup && open === openVehicleMarker) {
            const now = Date.now() / 1000;
            renderVehiclePopup(open, now);
            updateVehicleAlert(open, now);
            if (previousLine !== open.line) saveAndFilterSingleLine(open.line);
        }
        queuePredictionRender();
        updateMenu();
        updateMinimalPopupsGlobal();
        openRequestedVehicle();
        if (associationsChanged) refreshVisiblePassages();
        if (dirtyVehicleNetworks.size || renderAllNetworks) requestTransportRenderFrame();
    });
}

const vehicleUpdatesByFeed = new WeakMap();

function vehicleTripUpdates(feed, now) {
    const live = Transit.liveUpdates(feed, now);
    let byTrip = vehicleUpdatesByFeed.get(live);
    if (!byTrip) {
        byTrip = new Map();
        for (const update of live) {
            if (!byTrip.has(update.tripId)) byTrip.set(update.tripId, []);
            byTrip.get(update.tripId).push(update);
        }
        vehicleUpdatesByFeed.set(live, byTrip);
    }
    return byTrip;
}

function templateTripId(id, updates) {
    if (id) return updates.get(id)?.find(update => update.relationship === 'DUPLICATED')?.templateId || id;
}

async function loadCurrentVehicleJourneys(entry, updates) {
    if (entry.journeyRequest || !entry.core || !entry.positions || !entry.source || Date.now() < (entry.journeyRetryAt || 0)) return;
    const revision = entry.core.revision;
    const source = entry.source;
    const staticJourneys = entry.journeys ||= new Map();
    const active = new Set();
    for (const { vehicle } of entry.positions.vehicles.values()) {
        const id = templateTripId(vehicle.trip?.tripId, updates);
        if (id) active.add(id);
    }
    const batch = [];
    const now = Date.now();
    for (const id of active) {
        if (!(staticJourneys.get(id)?.until > now)) batch.push(id);
        if (batch.length === 250) break;
    }
    for (const [id, value] of staticJourneys) {
        if (!active.has(id) && (value.until <= now || staticJourneys.size > Math.max(1200, active.size))) staticJourneys.delete(id);
    }
    if (!batch.length) return;
    entry.journeyRequest = source.batch('stop_times_by_trips', 'trip_id', batch).then(result => {
        if (entry.source !== source || (revision && revision !== entry.core?.revision)) return;
        if (result.revision && revision && result.revision !== revision) {
            staticJourneys.clear();
            entry.journeyRetryAt = Date.now() + 30000;
            scheduleTransportRender(entry.id);
            return;
        }
        const until = Date.now() + 300000;
        for (const id of batch) {
            const data = Object.hasOwn(result.data, id) ? result.data[id] : null;
            const previous = result.revision && result.revision === revision ? staticJourneys.get(id)?.data : null;
            staticJourneys.set(id, { data: data && (previous || data), until });
        }
        scheduleTransportRender(entry.id);
    }).catch(error => {
        if (entry.source !== source) return;
        entry.journeyRetryAt = Date.now() + 30000;
        console.warn('Horaires des véhicules indisponibles', error);
        scheduleTransportRender(entry.id);
    }).finally(() => {
        if (entry.source === source) entry.journeyRequest = null;
    });
}

function updatePositionExpiry(entry, now) {
    let boundary = Infinity;
    for (const [id, record] of entry.positions.vehicles) {
        if (!Transit.isFresh(record.timestamp, now)) entry.positions.vehicles.delete(id);
        else boundary = Math.min(boundary, record.timestamp + Transit.REALTIME_MAX_AGE);
    }
    entry.positionExpiry = boundary;
}

function expireVehicleMarkers() {
    const now = Date.now() / 1000;
    const expiredNetworks = new Set();
    for (const entry of networkManager?.entries.values() || []) {
        if (!entry.positions || !(now > entry.positionExpiry)) continue;
        updatePositionExpiry(entry, now);
    }
    for (const [id, marker] of markerPool.active) {
        if (Transit.isFresh(marker._positionTimestamp, now)) continue;
        networkManager?.entries.get(marker._network)?.markerIds?.delete(id);
        markerPool.release(id);
        expiredNetworks.add(marker._network);
    }
    for (const id of expiredNetworks) scheduleTransportRender(id);
    if (expiredNetworks.size) refreshVisiblePassages();
}

function buildVehiclePopupStops(marker, now) {
    const { id, line, vehicleData: vehicle, _timezone: timezone } = marker;
    const statusMap = { 0: 'À l’approche', 1: t('dooropen'), 2: 'En route' };
    const status = statusMap[vehicle.currentStatus ?? 2] || '';
    const occupancyStatusMap = {
        0: t('empty'), 1: t('manyseatsavailable'), 2: t('fewseatsavailable'),
        3: t('standingroomonly'), 4: t('crushedstandingroomonly'), 5: t('full'), 6: t('notavailable')
    };
    const occupancyStatusText = occupancyStatusMap[vehicle.occupancyStatus] || '';
    const scheduleRelationshipMap = {
        0: t('scheduled'), 1: t('added'), 2: t('unscheduled'), 3: t('canceled'),
        5: t('replacement'), 6: t('duplicated'), 7: t('deleted'), 8: t('newvec')
    };
    const scheduleRelationshipText = scheduleRelationshipMap[vehicle.trip?.scheduleRelationship ?? 0] || '';
    const filteredStops = upcomingVehicleStops(marker, now);
    const origin = marker._resolvedJourney.journey.stops[0];
    const atOrigin = filteredStops[0]?.atStop && filteredStops[0]?.sequence === origin?.sequence;
    const wait = Transit.minutesUntil(origin?.departureTime, now);
    const terminusWait = atOrigin && wait !== null && wait <= 30 ? wait <= 1 ? 'imminent' : wait + ' min' : null;
    // The presentation only changes at a countdown boundary or with new transport data.
    function nextMinute(time, remaining) {
        return remaining === 0 ? time + 0.001 : time - (remaining - 1) * 60;
    }
    let refreshAt = atOrigin && wait !== null ? nextMinute(origin.departureTime, wait) : Infinity;
    for (const stop of filteredStops) {
        if (stop.remaining !== null) refreshAt = Math.min(refreshAt, nextMinute(stop.time, stop.remaining));
    }

    const firstStop = filteredStops.length > 0 ? filteredStops[0] : null;
    const delayMinutes = firstStop?.computedDelay != null
        ? Math.round(firstStop.computedDelay / 60)
        : null;

    const delayBadgeHTML = (delayMinutes !== null && filteredStops.length > 0) ? (() => {
        let icon, label, color;
        if (Math.abs(delayMinutes) <= 1) {
            icon = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`;
            label = t("ontime");
            color = "#15d85d";
        } else if (delayMinutes < -1) {
            icon = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="18 15 12 9 6 15"/></svg>`;
            label = `${Math.abs(delayMinutes)} ${t("min")} ${t("early")}`;
            color = "#1a5ecc";
        } else {
            icon = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>`;
            label = `${delayMinutes} ${t("min")} ${t("late")}`;
            color = delayMinutes > 5 ? "#b31313" : "#db6a18";
        }
        return `<span>
            <span class="stops-icon-badge" style="border: 2px solid ${color}44; ">
                <span style="display:flex; align-items:center;">${icon}</span>
                <span class="stops-badge-label">${label}</span>
            </span>
        </span>`;
    })() : "";

    const iconClock = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>`;

    const iconOccupancy = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>`;

    const occupancyBadge = occupancyStatusText !== "" ? `
        <span class="stops-icon-badge">
            ${iconOccupancy}
            <span class="stops-badge-label">${occupancyStatusText}</span>
        </span>` : "";

    const iconStatus = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"> <path d="M8 14V15M16 14V15M5 11H19M6 18V19.5C6 19.7761 6.22386 20 6.5 20V20C6.77614 20 7 19.7761 7 19.5V18M17 18V19.5C17 19.7761 17.2239 20 17.5 20V20C17.7761 20 18 19.7761 18 19.5V18M19 6V6C19 4.34315 17.6569 3 16 3H8C6.34315 3 5 4.34315 5 6V6M19 6V16C19 17.1046 18.1046 18 17 18H7C5.89543 18 5 17.1046 5 16V6M19 6H5" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path> </g></svg>`;

    const parcLabel = (vehicle.vehicle.label || vehicle.vehicle.id || '')
        .replace('TCAR:Vehicle::', '').replace(':LOC', '').replace(/^(RLA|SUM|TCA)/, '');

    const parcBadgeHTML = parcLabel ? `
    <span class="stops-icon-badge parc-pill"
        id="parc-badge-${escapeTransitHtml(id)}"
        onclick="${escapeTransitHtml('toggleVehicleOptions(' + JSON.stringify(id) + ')')}"
        style="cursor:pointer;">
        <span class="stops-badge-label" style="opacity:1 !important; max-width:none !important;">
            ${escapeTransitHtml(parcLabel.padStart(3, '0'))}
        </span>
    </span>` : '';


    const statusBadge = status !== "" ? `
        <span class="stops-icon-badge">
            ${iconStatus}
            <span class="stops-badge-label">${status}</span>
        </span>` : "";

    const terminusBadgeHTML = terminusWait ? `
        <span class="stops-icon-badge">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none"
                stroke="currentColor" stroke-width="2"
                stroke-linecap="round" stroke-linejoin="round">

                <path d="M16 16.01L16.01 15.9989"/>
                <path d="M6 16.01L6.01 15.9989"/>
                <path d="M20 22V15V8M20 8H18L18 2H22V8H20Z"/>
                <path d="M4 20V22H6V20H4Z"/>
                <path d="M14 20V22H16V20H14Z"/>
                <path d="M16 20H2.6C2.26863 20 2 19.7314 2 19.4V12.6C2 12.2686 2.26863 12 2.6 12H16"/>
                <path d="M14 8H6M14 2H6C3.79086 2 2 3.79086 2 6V8"/>

            </svg>
            <span class="stops-badge-label">${terminusWait === "imminent" ? t("imminentdeparture") : t("departurein") + " " + terminusWait}</span>
        </span>` : "";

    let stopsHeaderText;
    if (terminusWait) {
        stopsHeaderText = `
            <div class="stops-header-widget">
                <div class="stops-icons-row">
                    ${parcBadgeHTML}
                    ${terminusBadgeHTML}
                    ${statusBadge}
                </div>
            </div>`;
    } else if (filteredStops.length === 0) {
        stopsHeaderText = `
            <div class="stops-header-widget" style="margin-bottom: 8px;">
                <div class="stops-icons-row">
                    ${parcBadgeHTML}
                    <span class="stops-icon-badge">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/></svg>
                        <span class="stops-badge-label">${t("unavailabletrip")}</span>
                    </span>
                </div>
            </div>`;

    } else {
        const minutes = filteredStops[0].remaining;

        if (filteredStops.length === 1 && minutes === 0) {
            stopsHeaderText = `
                <div class="stops-header-widget">
                    <div class="stops-icons-row">
                        ${parcBadgeHTML}
                        ${terminusBadgeHTML}
                        ${delayBadgeHTML}
                        <span class="stops-icon-badge">
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 10c0 7-9 13-9 13S3 17 3 10a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>
                            <span class="stops-badge-label">${scheduleRelationshipText}</span>
                        </span>
                        ${occupancyBadge}
                        ${statusBadge}
                    </div>
                </div>`;

        } else if (filteredStops.length === 1) {
            stopsHeaderText = `
                <div class="stops-header-widget">
                    <div class="stops-icons-row">
                        ${parcBadgeHTML}
                        ${terminusBadgeHTML}
                        ${delayBadgeHTML}
                        <span class="stops-icon-badge">
                            ${iconClock}
                            <span class="stops-badge-label">${scheduleRelationshipText}</span>
                        </span>
                        ${occupancyBadge}
                        ${statusBadge}
                    </div>
                </div>`;

        } else if (minutes > 3) {
            stopsHeaderText = `
                <div class="stops-header-widget">
                    <div class="stops-icons-row">
                        ${parcBadgeHTML}
                        ${terminusBadgeHTML}
                        ${delayBadgeHTML}
                        <span class="stops-icon-badge">
                            ${iconClock}
                            <span class="stops-badge-label">${scheduleRelationshipText}</span>
                        </span>
                        ${occupancyBadge}
                        ${statusBadge}
                    </div>
                </div>`;

        } else {
            stopsHeaderText = `
                <div class="stops-header-widget">
                    <div class="stops-icons-row">
                        ${parcBadgeHTML}
                        ${terminusBadgeHTML}
                        ${delayBadgeHTML}
                        <span class="stops-icon-badge">
                            ${iconClock}
                            <span class="stops-badge-label">${scheduleRelationshipText}</span>
                        </span>
                        ${occupancyBadge}
                        ${statusBadge}
                    </div>
                </div>`;
        }
    }

    let stopsListHTML = '';
    if (filteredStops.length > 0) {
        stopsListHTML = filteredStops.map((stop, index) => {
            const timeLeftText = stop.atStop ? 'À l’arrêt' : stop.remaining === null ? '—' :
                stop.remaining <= 1 ? t('imminent') : stop.remaining + ' min';
            const timeLabel = stop.atStop ? timeLeftText :
                stop.time === null ? '—' : Transit.formatTime(stop.time, timezone);
            const stopName = stopNameMap[stop.stopId] || stop.stopId;
            const stopAction = escapeTransitHtml('openStopFromPopup(' + JSON.stringify(stop.stopId) + ',' + JSON.stringify(stopName) + ')');

            const corresLines = index === 0 ? getCorrespondencesForStop(stop.stopId, line) : [];
            const corresHTML = corresLines.length > 0
                ? `<div style="display:flex; gap:4px; flex-wrap:wrap; justify-content: right;">
                    ${corresLines.map(rid => {
                        const col = lineColors[rid] || '#444';
                        const tc  = getTextColor(col);
                        const ln  = lineName[rid] || rid;
                        return `<span
                            class="ripple-container"
                            onclick="event.stopPropagation(); ${stopAction}"
                            style="background:${col}; color:${tc};
                                padding: 4px 13px 2px; border-radius:6px;
                                font-size:10px; font-weight:700;
                                cursor:pointer; display:inline-flex;
                                align-items:center; gap:3px;
                                transition:transform 0.15s ease;"
                            onmouseenter="this.style.transform='scale(0.9)'"
                            onmouseleave="this.style.transform='scale(1)'"
                        >
                            ${ln}
                        </span>`;
                    }).join('')}
                </div>`
                : '';

            return `
            <li style="list-style: none; padding: 0px; display: flex; flex-direction: column; margin-bottom: 2px;">
                <div style="display:flex; justify-content: space-between; align-items:flex-start;">
                    <div class="stop-name-container" style="position: relative; overflow: hidden; max-width: 70%; white-space: nowrap;">
                        <div class="stop-name-wrapper" style="position: relative; display: inline-block; padding-right: 10px;">
                            <div class="stop-name"
                                style="position: relative; display: inline-block; cursor:pointer;
                                    text-decoration-style: dotted;
                                    transition: opacity 0.15s ease;"
                                onclick="${stopAction}"
                                onmouseenter="this.style.opacity='0.7'"
                                onmouseleave="this.style.opacity='1'"
                            >${escapeTransitHtml(stopName)}</div>
                        </div>
                    </div>
                    <div class="time-container" style="position: relative; min-height: 1.2em; text-align: right;">
                        <div class="time-display"
                            data-time-left="${timeLeftText}"
                            data-departure-time="${timeLabel}" style="${stop.realtime ? '' : 'font-style:italic'}">
                            ${timeLeftText}
                        </div>
                        <svg class="time-indicator" style="${stop.realtime ? '' : 'display:none'}" xmlns="http://www.w3.org/2000/svg" width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <g class="rss-waves">
                                <path class="rss-arc-large" d="M4 4a16 16 0 0 1 16 16"></path>
                                <path class="rss-arc-small" d="M4 11a9 9 0 0 1 9 9"></path>
                            </g>
                            <circle class="rss-dot" cx="5" cy="19" r="1"></circle>
                        </svg>
                    </div>
                </div>
                ${corresHTML}
            </li>`;
        }).join('');
    }

    const nextStopsHTML = `
        <div style="position: relative; max-height: 120px;">
            <ul style="padding: 0; margin: 0; list-style-type: none; max-height: 120px;">
                ${stopsListHTML}
            </ul>
        </div>
    `;

    return { header: stopsHeaderText, stops: nextStopsHTML, refreshAt };

}

function generatePopupContent(line, lastStopName, nextStopsHTML, vehicleOptionsBadges, vehicleBrandHtml, stopsHeaderText, backgroundColor, textColor, id) {
    const popupContent = `
        <div class="popup-container" data-vehicle-id="${escapeTransitHtml(id)}" style="box-shadow: 0px 0px 20px 0px ${backgroundColor}9c; background-color: ${backgroundColor}9c; color: ${textColor};">

            <div class="vehicle-info-section" style="color: ${textColor};">
                <div class="light-beam beam1"></div>
                <div class="light-beam beam2"></div>
                <div class="light-beam beam3"></div>
                <div class="vehicle-main-content">
                    <div class="vehicle-popup-heading">
                        <div class="vehicle-popup-heading-text">
                            <p class="vehicle-network-name">${escapeTransitHtml(networkName(networkOf(id)))}</p>
                            ${networkManager?.entries.get(networkOf(id))?.positions?.estimated ? `<span class="vehicle-estimated-pill" title="${escapeTransitHtml(networkText('estimatedPositionHint'))}">${escapeTransitHtml(networkText('capabilityEstimated'))}</span>` : ''}
                            <p class="line-title">${t("line")} ${escapeTransitHtml(lineName[line] || t("unknownarrival"))}</p>
                            <p class="vehicle-direction" id="popup-direction-${escapeTransitHtml(id)}">➜ ${escapeTransitHtml(lastStopName)}</p>
                        </div>
                        <div class="vehicle-popup-actions">
                            <div class="vehicle-popup-buttons">
                                <button onclick="openVehicleNavigation(${escapeTransitHtml(JSON.stringify(id))})" title="Naviguer" class="share-button">
                                    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="${textColor}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                                        <polygon points="3 11 22 2 13 21 11 13 3 11"/>
                                    </svg>
                                </button>
                                <button onclick="shareVehicleId(${escapeTransitHtml(JSON.stringify(id))})" title="${t("share")}" class="share-button">
                                    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="${textColor}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                                        <path d="M12 3C10.3431 3 9 4.34315 9 6C9 7.65685 10.3431 9 12 9C13.6569 9 15 7.65685 15 6" />
                                        <path d="M5.5 15C3.84315 15 2.5 16.3431 2.5 18C2.5 19.6569 3.84315 21 5.5 21C7.15685 21 8.5 19.6569 8.5 18" />
                                        <path d="M18.5 21C16.8431 21 15.5 19.6569 15.5 18C15.5 16.3431 16.8431 15 18.5 15C20.1569 15 21.5 16.3431 21.5 18" />
                                        <path d="M20 13C20 10.6106 18.9525 8.46589 17.2916 7M4 13C4 10.6106 5.04752 8.46589 6.70838 7M10 20.748C10.6392 20.9125 11.3094 21 12 21C12.6906 21 13.3608 20.9125 14 20.748" />
                                    </svg>
                                </button>
                            </div>
                        </div>
                    </div>
                    <div>
                        <div class="vehicle-brand-container">${vehicleBrandHtml}</div>
                        <div class="vehicle-options-container">
                            <div class="options-scroll-area">
                                <div id="vehicle-options-${escapeTransitHtml(id)}"
                                    style="
                                        max-height: 0;
                                        overflow: hidden;
                                        opacity: 0;
                                        transition: max-height 0.45s cubic-bezier(0.25,1.5,0.5,1),
                                                    opacity 0.3s ease,
                                                    margin-top 0.3s ease;
                                        margin-top: 0;
                                    ">
                                    <div class="options custom-scrollbar">
                                        ${vehicleOptionsBadges}
                                    </div>
                                </div>
                            </div>
                        </div>

                    </div>
                </div>
            </div>

            <div class="stops-section" style="color: ${textColor};">
                <div class="stops-header" id="popup-header-${escapeTransitHtml(id)}">${stopsHeaderText}</div>
                <p class="vehicle-service-alert" hidden></p>
                <ul>
                    <div id="popup-stops-${escapeTransitHtml(id)}" class="nextStopsContent next-stops-content">
                        ${nextStopsHTML}
                    </div>
                </ul>
                <pre class="vehicle-prediction-debug" hidden></pre>
            </div>
        </div>
    `;

    return popupContent;
}


function renderVehiclePopup(marker, now, force = false) {
    const { id, line, destination, _lineColor: backgroundColor, _network: network, vehicleData } = marker;
    const entry = networkManager.entries.get(network);
    const configuredText = entry?.plugin && entry.core?.routes[rawId(line)]?.t;
    const textColor = /^[a-f0-9]{6}$/i.test(configuredText || '') ? '#' + configuredText : TextColorUtils.getOptimal(backgroundColor);
    const parkNumber = vehicleData.vehicle.label || vehicleData.vehicle.id || marker._rawId;
    const model = getVehicleModel(parkNumber, network);
    const vehicleOptionsBadges = getVehicleOptionsBadges(model);
    const vehicleBrandHtml = getVehicleBrandHtml(model);
    const appearance = JSON.stringify([line, lineName[line], destination, backgroundColor, textColor, vehicleOptionsBadges, vehicleBrandHtml]);
    let content = null;
    if (force || marker._popupAppearance !== appearance) {
        content = buildVehiclePopupStops(marker, now);
        marker._popupAppearance = appearance;
        marker.getPopup().setContent(generatePopupContent(line, destination, content.stops, vehicleOptionsBadges,
            vehicleBrandHtml, content.header, backgroundColor, textColor, id));
    }
    updateVehiclePopupTimes(marker, now, content, true);
}

function upcomingVehicleStops(marker, now = marker._stopsAt) {
    const stops = Transit.vehicleUpcomingStops(marker._resolvedJourney.journey.stops, marker._positionRecord.vehicle,
        now, marker._minimumSequence, marker._observedSequence);
    for (const stop of stops) stop.stopId = networkKey(marker._network, stop.stopId);
    return stops;
}

const RENDER_FRAME_BUDGET = 9;

function startRenderPass(entry) {
    const now = Date.now() / 1000;
    const updates = vehicleTripUpdates(entry.trips, now);
    void loadCurrentVehicleJourneys(entry, updates);
    const core = entry.core || (entry.fallbackCore ||= { stops: Object.create(null), timezone: Transit.timezone(null, entry.feeds?.timezone || entry.plugin?.network.timezone) });
    const prediction = entry.plugin?.options.positionPrediction === false ? null : vehiclePrediction;
    const geometry = prediction ? predictionGeometry(entry) : null;
    // Vehicles inside the viewport come first so that they are the first to appear.
    const positions = entry.positions;
    const ids = [...positions.vehicles.keys()];
    if (ids.length > 64 && map) {
        const buffered = map.getBounds().pad(0.25);
        const inside = [], outside = [];
        for (const id of ids) {
            const record = positions.vehicles.get(id);
            (buffered.contains([record.latitude, record.longitude]) ? inside : outside).push(id);
        }
        ids.length = 0;
        ids.push(...inside, ...outside);
    }
    return { positions, ids, index: 0, now, updates, core, prediction, geometry, modelNow: prediction ? predictionTime(prediction) : now,
        activeVehicleIds: new Set(), activeLineIds: new Set(), neededShapes: prediction ? new Set() : null, associationsChanged: false,
        journeys: entry.journeys, errorsSize: entry.errors.size };
}

function renderVehiclePositions(entry, deadline = Infinity) {
    let pass = entry.renderPass;
    const core = entry.core || entry.fallbackCore;
    const prediction = entry.plugin?.options.positionPrediction === false ? null : vehiclePrediction;
    if (!pass || pass.positions !== entry.positions || (core && pass.core !== core) || pass.prediction !== prediction ||
        pass.journeys !== entry.journeys || pass.errorsSize !== entry.errors.size) {
        pass = entry.renderPass = startRenderPass(entry);
    }
    const { positions, ids, now, updates, geometry, modelNow, activeVehicleIds, activeLineIds, neededShapes } = pass;
    const passCore = pass.core;
    for (; pass.index < ids.length; pass.index++) {
        if ((pass.index & 7) === 7 && performance.now() > deadline) return { done: false, associationsChanged: false, linesChanged: false };
        const vehicleId = ids[pass.index];
        const record = positions.vehicles.get(vehicleId);
        if (!record) continue;
        const id = networkKey(entry.id, vehicleId);
        const { vehicle: position, latitude, longitude, timestamp } = record;
        if (!Transit.isFresh(timestamp, now)) continue;
        const tripId = position.trip?.tripId;
        const identity = prediction ? predictionJourney(prediction, id, record) : null;
        const templateId = templateTripId(tripId, updates);
        const cached = entry.journeys?.get(templateId);
        let old = markerPool.get(id);
        const descriptor = identity?.descriptor ?? position.trip;
        const prior = old?._resolvedJourney;
        const tripUpdates = updates.get(tripId);
        const vehicleIdentifier = position.vehicle?.id || null;
        const journey = prior && passCore === prior.core && cached?.data === prior.staticJourney && tripUpdates === prior.updates &&
            vehicleIdentifier === prior.vehicleId && (descriptor?.startDate || timestamp === prior.timestamp) &&
            Transit.sameTripDescriptor(descriptor, prior.descriptor)
            ? prior.journey
            : Transit.vehicleJourney(passCore, cached?.data, descriptor, updates, now, { vehicleId: vehicleIdentifier, positionTime: timestamp });
        if (journey.canceled) continue;
        activeVehicleIds.add(id);
        const routeId = journey.routeId || position.trip?.routeId || 'Inconnu';
        const line = networkKey(entry.id, routeId);
        activeLineIds.add(line);
        lineName[line] ||= routeId;
        const backgroundColor = lineColors[line] || entry.plugin?.network.routeColor || entry.plugin?.network.defaultColor || '#000000';
        if (old && old._positionRecord === record && journey === prior?.journey && old._lineColor === backgroundColor &&
            old._renderToken === prediction?.renderToken && old._renderGeometryToken === geometry?.renderToken && old._renderGeometryGeneration === geometry?.generation &&
            !entry.errors.has('core') && !(entry.journeyRetryAt > now * 1000) && !(geometry?.retryAt > now * 1000)) {
            old._stopsAt = now;
            if (journey.shapeId) neededShapes?.add(journey.shapeId);
            const state = prediction?.engine.get(id);
            if (state?.context.shape && state.context.shapeId) neededShapes?.add(state.context.shapeId);
            continue;
        }
        const vehicle = { ...position, vehicle: position.vehicle || {} };
        if (old && old._positionRecord?.identity !== record.identity) {
            markerPool.release(id);
            old = null;
        }
        let initial;
        if (prediction) {
            if (journey.shapeId) neededShapes.add(journey.shapeId);
            const status = predictionShapeStatus(entry, geometry, journey, cached, templateId);
            const state = observeVehicleForPrediction(prediction, geometry, passCore, id, record, journey, cached?.data, status, identity, modelNow);
            if (state.context.shape && state.context.shapeId) neededShapes.add(state.context.shapeId);
            if (!state.published) {
                const displayed = old?.getLatLng();
                initial = prediction.engine.initialPosition(id, predictionTime(prediction),
                    displayed && { latitude: displayed.lat, longitude: displayed.lng });
            }
        }
        const directionId = vehicle.trip?.directionId ?? (journey.directionId === '' ? undefined : journey.directionId);
        if (vehicle.trip) vehicle.trip = { ...vehicle.trip, routeId: line, tripId: tripId && networkKey(entry.id, tripId),
            directionId: directionId == null ? undefined : Number(directionId) };
        if (vehicle.stopId) vehicle.stopId = networkKey(entry.id, vehicle.stopId);
        const reportedBearing = Transit.finiteNumber(vehicle.position.bearing);
        const bearing = reportedBearing !== null && reportedBearing >= 0 && reportedBearing < 360 ? reportedBearing : null;
        const lastStopName = journey.destination || 'Destination inconnue';
        const date = journey.date || vehicle.trip?.startDate;
        const startTime = journey.startTime ?? Transit.timeSeconds(vehicle.trip?.startTime);
        const instance = JSON.stringify([tripId, line, directionId, date, startTime]);
        const observed = Transit.observedStopSequence(journey.stops, position);
        const priorSequence = old?._journeyInstance === instance ? old._minimumSequence : null;
        const minimumSequence = Math.max(priorSequence ?? -Infinity, observed ?? -Infinity);
        if (!old || old._journeyInstance !== instance || old._minimumSequence !== minimumSequence) {
            pass.associationsChanged = true;
        }

        const marker = old || markerPool.acquire(id, initial?.latitude ?? latitude, initial?.longitude ?? longitude);
        if (!old && initial) marker._initialPaint = true;
        if (initial && prediction.metrics) {
            marker._predictionStats = {
                writes: [], source: 'création du marqueur', initialization: initial.mode === 'gps' ? 'GPS' : 'estimation',
                initialDistance: VehiclePrediction.distance(record, initial)
            };
        }
        const iconChanged = marker._lineColor !== backgroundColor;
        const moved = old && marker._positionRecord !== record;
        Object.assign(marker, {
            line, _network: entry.id, _rawId: vehicleId, vehicleData: vehicle, destination: lastStopName, _positionTimestamp: timestamp,
            _positionRecord: record, _stopsAt: now, _observedSequence: observed,
            _resolvedJourney: prior?.journey === journey ? prior : {
                core: passCore, staticJourney: cached?.data, updates: tripUpdates, vehicleId: vehicleIdentifier, timestamp, descriptor, journey
            },
            _journeyInstance: instance, _journeyDate: date, _journeyStartTime: startTime,
            _minimumSequence: minimumSequence,
            _timezone: passCore.timezone, _lineColor: backgroundColor, _bearing: bearing,
            _renderToken: prediction?.renderToken, _renderGeometryToken: geometry?.renderToken, _renderGeometryGeneration: geometry?.generation
        });

        if (initial && !old) recordVehiclePositionTrace(marker, 'création');
        if (prediction && moved) recordVehiclePositionTrace(marker, 'réception GTFS-RT');
        if (iconChanged && marker.getElement()) {
            marker.setIcon(vehicleIcon(backgroundColor));
            recordVehiclePositionTrace(marker, 'setIcon');
        } else if (iconChanged && marker._canvasDrawn) {
            marker.options.icon = vehicleIcon(backgroundColor);
            vehicleCanvas.invalidate();
        }
        if (!prediction || iconChanged) updateVehicleBearing(marker);
        if (!prediction && moved) {
            animateMarker(marker, [latitude, longitude]);
        }
    }

    entry.renderPass = null;
    let vehicleAssociationsChanged = pass.associationsChanged;
    for (const id of entry.markerIds || []) {
        if (!activeVehicleIds.has(id)) {
            vehicleAssociationsChanged = true;
            markerPool.release(id);
        }
    }
    entry.markerIds = activeVehicleIds;
    const previousLines = entry.activeLineIds;
    const linesChanged = previousLines?.size !== activeLineIds.size || [...activeLineIds].some(id => !previousLines.has(id));
    entry.activeLineIds = activeLineIds;
    if (prediction) loadPredictionShapes(entry, geometry, neededShapes);
    return { done: true, associationsChanged: vehicleAssociationsChanged, linesChanged };
}

let isMenuVisible = true;

function createNearbyVehiclesControl() {
    if (window.nearbyVehiclesControlInstance) {
        return window.nearbyVehiclesControlInstance;
    }

    const NearbyVehiclesControl = L.Control.extend({
        options: {
            position: 'topleft'
        },

        initialize: function(map) {
            L.Control.prototype.initialize.call(this, { map: map });
            this._lastUpdateCenter = null;
        },

        onAdd: function(map) {
            if (this._container) {
                return this._container;
            }

            this._container = L.DomUtil.create('div', 'nearby-vehicles-control');
            this._container.style.cssText = `
                position: absolute;
                width: max-content;
                font-family: 'League Spartan', sans-serif;
                margin-left: 12px;
                background-color: rgba(0, 0, 0, 0.3);
                border-radius: 15px;
                box-shadow: 0 4px 20px 4px rgba(0, 0, 0, 0.2);
                z-index: 1000;
                backdrop-filter: blur(20px);
                -webkit-backdrop-filter: blur(20px);
                overflow: hidden;
                transition: all 0.5s cubic-bezier(0.25, 1.2, 0.5, 1);
                max-height: 60px;
                opacity: 0;
                display: none;
            `;

            const header = L.DomUtil.create('div', 'nearby-vehicles-header');
            header.style.cssText = `
                display: flex;
                justify-content: space-between;
                align-items: center;
                padding: 15px;
                cursor: pointer;
            `;

            const title = L.DomUtil.create('h3', '');
            title.textContent = 'Véhicules à proximité';
            title.style.cssText = `
                margin: 0;
                font-size: 20px;
                font-weight: 600;
                color: white;
                text-shadow: 0 1px 2px rgba(0,0,0,0.3);
            `;


            header.appendChild(title);
            this._container.appendChild(header);

            this._listContainer = L.DomUtil.create('div', 'nearby-vehicles-list');
            this._listContainer.style.cssText = `
                max-height: 350px;
                overflow-y: auto;
                padding: 10px 15px;
                opacity: 0;
                transform: translateY(-20px);
                transition: all 0.5s cubic-bezier(0.25, 1.5, 0.5, 1);
            `;
            this._container.appendChild(this._listContainer);

            this._isExpanded = false;
            this._isVisible = false;

            header.addEventListener('click', () => {
                this.toggleExpand();
            });


            map.on('moveend', () => this._updateVehiclesIfNeeded(map));

            return this._container;
        },

        _updateVehiclesIfNeeded: function(map) {
            const currentCenter = map.getCenter();
            const distanceMoved = this._lastUpdateCenter 
                ? currentCenter.distanceTo(this._lastUpdateCenter) 
                : Infinity;

            if (!this._lastUpdateCenter || distanceMoved > 500) {
                this._lastUpdateCenter = currentCenter;
                
                if (this._isExpanded) {
                    this.show();
                }
            }
        },

        show: function() {
            this._container.style.display = 'block';
            
            setTimeout(() => {
                this._container.style.opacity = '1';
            }, 10);

            const userLocation = map.getCenter();

            const closestVehicles = [...markerPool.active.values()]
                .filter(marker => map.hasLayer(marker))
                .map(marker => ({
                    marker: marker,
                    distance: userLocation.distanceTo(vehicleReferenceLatLng(marker))
                }))
                .sort((a, b) => a.distance - b.distance)
                .slice(0, 5);

            this._listContainer.innerHTML = '';

            closestVehicles.forEach((item) => {
                const marker = item.marker;
                const distance = (item.distance / 1000).toFixed(1);
                
                const vehicleId = marker.id;
                const line = marker.line;
                const backgroundColor = lineColors[line] || '#000000';
                const textColor = 'white';

                const vehicleItem = L.DomUtil.create('div', 'nearby-vehicle-item');
                vehicleItem.style.cssText = `
                    display: flex;
                    align-items: center;
                    margin-bottom: 10px;
                    background-color: rgba(255, 255, 255, 0.1);
                    border-radius: 10px;
                    padding: 10px;
                    cursor: pointer;
                    transition: transform 0.3s ease, box-shadow 0.3s ease;
                    position: relative;
                    overflow: hidden;
                    border: 1px solid rgba(255, 255, 255, 0.1);
                    color: white;
                `;

                vehicleItem.innerHTML = `
                    <div style="flex-grow: 1; z-index: 1; position: relative;">
                        <strong>Ligne ${escapeTransitHtml(lineName[line] || 'Inconnue')}</strong>
                        <div style="font-size: 0.8em; opacity: 0.7;">
                            à ${distance} km
                        </div>
                    </div>
                    <div style="
                        background: transparent; 
                        color: white; 
                        padding: 5px 10px; 
                        border-radius: 5px; 
                        z-index: 1; 
                        position: relative;
                        border: 1px solid white;
                    ">
                        ${escapeTransitHtml(vehicleId)}
                    </div>
                `;

                vehicleItem.addEventListener('click', () => {
                    map.setView(marker.getLatLng(), 15);
                    marker.openPopup();
                    this.collapse();
                });

                this._listContainer.appendChild(vehicleItem);
            });

            if (!this._isExpanded) {
                this.expand();
            }

            this._isVisible = true;
            return this;
        },

        hide: function() {
            this._container.style.opacity = '0';
            
            setTimeout(() => {
                this._container.style.display = 'none';
            }, 300);

            this._isVisible = false;
            this._isExpanded = false;
            return this;
        },

        expand: function() {
            const header = this._container.querySelector('.nearby-vehicles-header');
            const listContainer = this._listContainer;

            this._container.style.maxHeight = '500px';
            listContainer.style.opacity = '1';
            listContainer.style.transform = 'translateY(0)';
            

            this._isExpanded = true;
            return this;
        },

        collapse: function() {
            const header = this._container.querySelector('.nearby-vehicles-header');
            const listContainer = this._listContainer;

            this._container.style.maxHeight = '60px';
            listContainer.style.opacity = '0';
            listContainer.style.transform = 'translateY(-20px)';
            

            this._isExpanded = false;
            return this;
        },

        toggleExpand: function() {
            if (this._isExpanded) {
                this.collapse();
            } else {
                this.expand();
            }
            return this;
        }
    });

    const nearbyVehiclesControl = new NearbyVehiclesControl(map);
    map.addControl(nearbyVehiclesControl);

    window.nearbyVehiclesControlInstance = nearbyVehiclesControl;

    window.nearbyVehiclesControl = {
        show: () => nearbyVehiclesControl.show(),
        hide: () => nearbyVehiclesControl.hide(),
        expand: () => nearbyVehiclesControl.expand(),
        collapse: () => nearbyVehiclesControl.collapse(),
        toggleExpand: () => nearbyVehiclesControl.toggleExpand()
    };

    return nearbyVehiclesControl;
}

// Once the vehicles menu has fully faded the map out (#map.hidden ends at opacity 0), the per-frame vehicle animation
// sleeps: nothing it would write is visible. Showing the map again resumes it with a full refresh.
let vehicleMapCovered = false;

function setVehicleMapCovered(covered) {
    if (covered === vehicleMapCovered) return;
    vehicleMapCovered = covered;
    if (!covered && vehiclePrediction) {
        vehiclePrediction.checkViewport = true;
        queuePredictionRender();
    }
}

function watchVehicleMapCover(element) {
    element.addEventListener('animationend', event => {
        if (event.target === element && event.animationName === 'slideInBounceInvM' && element.classList.contains('hidden')) {
            setVehicleMapCovered(true);
        }
    });
    new MutationObserver(() => {
        if (vehicleMapCovered && !element.classList.contains('hidden')) setVehicleMapCovered(false);
    }).observe(element, { attributes: true, attributeFilter: ['class'] });
}

function setupVehicleControls() {
createNearbyVehiclesControl();

        function showMenu() {
            BottomSheet.collapse();
            soundsUX('MBF_SelectedVehicle_DoorOpen');
            window.isMenuShowed = true;
            const mapp = document.getElementById('map');
            mapp.style.opacity = '0.5';
            const menu = document.getElementById('menu');
            menu.classList.remove('hidden');
            if (localStorage.getItem('transparency') === 'true') {
                const map = document.getElementById('map');
                map.classList.add('hiddennotransition');
                map.classList.remove('appearnotransition');
                map.classList.remove('hidden');
                map.classList.remove('appear');
                menu.style.display = 'block'; 
                mapp.style.animationPlayState = 'running';
            } else {
                const map = document.getElementById('map');
                map.classList.add('hidden');
                map.classList.remove('appear');
                map.classList.remove('hiddennotransition');
                map.classList.remove('appearnotransition');

                menu.style.display = 'block'; 
                mapp.style.animationPlayState = 'running';
            }

            isMenuVisible = true;
            if (!MenuManager.isInitialized || MenuManager.needsRefresh) {
                MenuManager.generateInitialStructure(currentVehicleMenuData());
            }
            MenuManager._scheduleVehicleRows();
            MenuManager._handleScrollAnimations();

        }

        document.getElementById('bs-network-lines').onclick = showMenu;

        const vehiclesMenu = document.getElementById('menu');
        vehiclesMenu.onanimationend = hideClosedMenu;
        const closeMap = document.getElementById('map');
        watchVehicleMapCover(closeMap);
        closeMap.onclick = () => {
            const menu = document.getElementById('menu');
            const map = document.getElementById('map');
            map.style.opacity = '1';
            menu.classList.add('hidden');
            if (localStorage.getItem('transparency') === 'true') {
                map.classList.remove('hiddennotransition');
                map.classList.add('appearnotransition');
                map.classList.remove('hidden');
                map.classList.remove('appear');
            } else {
                map.classList.remove('hidden');
                map.classList.add('appear');
                map.classList.remove('hiddennotransition');
                map.classList.remove('appearnotransition');
            }
            window.isMenuShowed = false;
            isMenuVisible = false;
        };
            
}

const FluentSettingsMenu = (function() {
  let menuElement = null;
  let isOpen = false;
  let sections = {};
  let langSwitcher = null;
  
  const DEFAULT_CONFIG = {
    title: "Paramètres",
    accentColor: "#0078d7",
    width: "400px",
    height: "500px",
    zIndex: 10000,
    showCloseButton: true,
    animation: true
  };
  
  let options = { ...DEFAULT_CONFIG };
  

  function createStyles() {
    if (document.getElementById('fluent-settings-styles')) return;
    
    const styleElement = document.createElement('style');
    styleElement.id = 'fluent-settings-styles';
    styleElement.textContent = `
      @keyframes fluentFadeIn {
        from { transform: translate(-50%, -50%) scale(0); }
        to { transform: translate(-50%, -50%) scale(1); }
      }
      
      @keyframes fluentBackdropFadeIn {
        from { opacity: 0; }
        to { opacity: 1; }
      }
      
      .fluent-settings-backdrop {
        position: fixed;
        top: 0;
        left: 0;
        width: 100%;
        height: 100%;
        background-color: rgba(0, 0, 0, 0.4);
        backdrop-filter: blur(5px);
        -webkit-backdrop-filter: blur(5px);
        z-index: ${options.zIndex - 1};
        display: none;
        opacity: 0;
        transition: opacity 0.3s ease;
      }
      
        .fluent-settings-container {
        position: fixed;
        top: 50%;
        left: 50%;
        transform: translate(-50%, -50%);
        width: ${options.width};
        height: ${options.height};
        background-color: rgba(255, 255, 255, 0.85);
        backdrop-filter: blur(15px);
        -webkit-backdrop-filter: blur(15px);
        border-radius: 8px;
        box-shadow: 0 8px 32px rgba(0, 0, 0, 0.2);
        display: none;
        flex-direction: column;
        font-family: 'League Spartan', sans-serif;
        z-index: ${options.zIndex};
        overflow: hidden;
        opacity: 0;
        position: absolute;
        }

      
      .fluent-settings-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 16px 20px;
        border-bottom: 1px solid rgba(0, 0, 0, 0.1);
      }
      
      .fluent-settings-title {
        font-size: 18px;
        font-weight: 600;
        color: #333;
        margin: 0;
      }
      
      .fluent-settings-close {
        width: 32px;
        height: 32px;
        border-radius: 50%;
        background-color: transparent;
        border: none;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 16px;
        color: #666;
        transition: background-color 0.2s;
      }
      
      .fluent-settings-close:hover {
        background-color: rgba(0, 0, 0, 0.05);
      }
      
      .fluent-settings-content {
        flex: 1;
        overflow-y: auto;
        padding: 0;
      }
      
      .fluent-settings-section {
        padding: 0;
        margin: 0;
      }
      
      .fluent-settings-section-title {
        font-size: 14px;
        font-weight: 600;
        color: ${options.accentColor};
        padding: 12px 20px 8px;
        margin: 0;
      }
      
      .fluent-settings-item {
        display: flex;
        align-items: center;
        padding: 12px 20px;
        cursor: pointer;
        transition: background-color 0.2s;
      }
      
      .fluent-settings-item:hover {
        background-color: rgba(0, 0, 0, 0.03);
      }
      
      .fluent-settings-item-icon {
        width: 18px;
        height: 18px;
        margin-right: 15px;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 16px;
        color: #666;
      }
      
      .fluent-settings-item-content {
        flex: 1;
      }
      
      .fluent-settings-item-label {
        font-size: 14px;
        color: #333;
        margin-bottom: 3px;
      }
      
      .fluent-settings-item-description {
        font-size: 12px;
        color: #666;
      }
      
      .fluent-settings-item-control {
        margin-left: 10px;
      }
      
      .fluent-settings-submenu-indicator {
        margin-left: 8px;
        color: #666;
        font-size: 10px;
      }
      
      .fluent-settings-back {
        display: flex;
        align-items: center;
        padding: 12px 20px;
        cursor: pointer;
        background-color: rgba(0, 0, 0, 0.02);
        border-bottom: 1px solid rgba(0, 0, 0, 0.05);
      }
      
      .fluent-settings-back:hover {
        background-color: rgba(0, 0, 0, 0.05);
      }
      
      .fluent-settings-back-icon {
        margin-right: 10px;
        font-size: 12px;
      }
      
      .fluent-settings-back-text {
        font-size: 14px;
        color: #555;
      }
      
    .fluent-settings-submenu {
        position: absolute;
        top: 0;
        left: 0;
        width: 100%;
        height: 100%;
        background-color: rgba(255, 255, 255, 0.95);
        backdrop-filter: blur(15px);
        -webkit-backdrop-filter: blur(15px);
        transition: transform 0.3s ease;
        display: flex;
        flex-direction: column;
        transform: translateX(100%);
        overflow-y: auto;
    }
      
      .fluent-switch {
        position: relative;
        display: inline-block;
        width: 40px;
        height: 20px;
      }
      
      .fluent-switch input {
        opacity: 0;
        width: 0;
        height: 0;
      }
      
      .fluent-switch-slider {
        position: absolute;
        cursor: pointer;
        top: 0;
        left: 0;
        right: 0;
        bottom: 0;
        background-color: #ccc;
        transition: .4s;
        border-radius: 20px;
      }
      
      .fluent-switch-slider:before {
        position: absolute;
        content: "";
        height: 16px;
        width: 16px;
        left: 2px;
        bottom: 2px;
        background-color: white;
        transition: .4s;
        border-radius: 50%;
      }
      
      input:checked + .fluent-switch-slider {
        background-color: ${options.accentColor};
      }
      
      input:checked + .fluent-switch-slider:before {
        transform: translateX(20px);
      }
      
      .fluent-select {
        padding: 5px 10px;
        border-radius: 4px;
        border: 1px solid #ddd;
        background-color: rgba(255, 255, 255, 0.8);
        font-family: 'League Spartan', sans-serif;
        font-size: 14px;
        color: #333;
      }
      
      .fluent-select:focus {
        outline: none;
        border-color: ${options.accentColor};
      }
    `;
    
    document.head.appendChild(styleElement);
  }
  

  function createMenuElement() {
    const backdrop = document.createElement('div');
    backdrop.className = 'fluent-settings-backdrop';
    
    const container = document.createElement('div');
    container.className = 'fluent-settings-container';
    
    const header = document.createElement('div');
    header.className = 'fluent-settings-header';

    // mhhhh les bonnes pizzas à l'ananas
    let naderbousse = 0;
    header.addEventListener('click', () => {
      if (++naderbousse === 5) {
        document.querySelectorAll('#bs-navigation img').forEach(icon => {
          icon.src = 'https://mybusfinder.fr/mamamialapizza.png';
        });
      }
    });

    const title = document.createElement('h2');
    title.className = 'fluent-settings-title';
    title.textContent = options.title;
    
    header.appendChild(title);
    
    if (options.showCloseButton) {
      const closeButton = document.createElement('button');
      closeButton.className = 'fluent-settings-close';
      closeButton.innerHTML = '✕';
      closeButton.addEventListener('click', close);
      header.appendChild(closeButton);
    }
    
    container.appendChild(header);
    
    const content = document.createElement('div');
    content.className = 'fluent-settings-content';
    container.appendChild(content);
    
    document.body.appendChild(backdrop);
    document.body.appendChild(container);
    
    backdrop.addEventListener('click', close);
    
    menuElement = {
      backdrop,
      container,
      content
    };
  }
  

  function open() {
    if (!menuElement) {
      createStyles();
      createMenuElement();
      renderSections();
    }
    
    menuElement.backdrop.style.display = 'block';
    menuElement.container.style.display = 'flex';
    
    menuElement.container.offsetHeight;
    
    menuElement.backdrop.style.opacity = '1';
    menuElement.container.style.opacity = '1';
    
    if (options.animation) {
      menuElement.container.style.animation = 'fluentFadeIn 0.5s cubic-bezier(.99,0,.53,1.28)';
      menuElement.backdrop.style.animation = 'fluentBackdropFadeIn 0.3s forwards';
    }
    
    isOpen = true;
  }
  

  function close(e) {
    if (!menuElement || !isOpen) return;
    
    menuElement.backdrop.style.opacity = '0';
    menuElement.container.style.opacity = '0';
    
    setTimeout(() => {
      menuElement.backdrop.style.display = 'none';
      menuElement.container.style.display = 'none';
      
      const submenus = menuElement.container.querySelectorAll('.fluent-settings-submenu');
      submenus.forEach(submenu => {
        submenu.style.transform = 'translateX(100%)';
      });
    }, 300);
    
    isOpen = false;
    e.stopPropagation();

  }
  

  function createSection(id, title) {
    if (sections[id]) {
      console.warn(`Une section avec l'ID "${id}" existe déjà.`);
      return sections[id];
    }
    
    sections[id] = {
      id,
      title,
      items: []
    };
    
    return sections[id];
  }
  

  function addToggle(sectionId, id, options) {
    const section = sections[sectionId];
    if (!section) {
      console.error(`Section "${sectionId}" non trouvée`);
      return;
    }
    
    section.items.push({
      type: 'toggle',
      id,
      icon: options.icon || '⚙️',
      label: options.label || 'Option',
      description: options.description || '',
      value: options.value || false,
      onChange: options.onChange || function() {}
    });
    
    return this;
  }
  

  function setToggleValue(id, value, disabled = false) {
    for (const section of Object.values(sections)) {
      const item = section.items.find(item => item.id === id && item.type === 'toggle');
      if (item) { item.value = value; item.disabled = disabled; }
    }
    const input = menuElement?.container.querySelector(`[data-item-id="${id}"] input[type="checkbox"]`);
    if (input) { input.checked = value; input.disabled = disabled; }
  }

  function addSelect(sectionId, id, options) {
    const section = sections[sectionId];
    if (!section) {
      console.error(`Section "${sectionId}" non trouvée`);
      return;
    }
    
    section.items.push({
      type: 'select',
      id,
      icon: options.icon || '⚙️',
      label: options.label || 'Option',
      description: options.description || '',
      value: options.value || '',
      options: options.options || [],
      onChange: options.onChange || function() {}
    });
    
    return this;
  }
  
function addSubmenu(sectionId, id, options) {
  const section = sections[sectionId];
  if (!section) {
    console.error(`Section "${sectionId}" non trouvée`);
    return;
  }
  
  const submenuId = `submenu-${id}`;
  
  if (!sections[submenuId]) {
    createSection(submenuId, options.title || 'Sous-menu');
  }
  
  section.items.push({
    type: 'submenu',
    id,
    submenuId,
    icon: options.icon || '⚙️',
    label: options.label || 'Sous-menu',
    description: options.description || '',
    onclick: options.onclick || null 
  });
  
  return this;
}
  

  function addLanguageSwitcher(sectionId, options = {}) {
    const section = sections[sectionId];
    if (!section) {
      console.error(`Section "${sectionId}" non trouvée`);
      return;
    }
    
    const languages = options.languages || [
      { code: 'fr', name: 'Français 🇫🇷' },
      { code: 'en', name: 'English 🇬🇧' }
    ];
    
    section.items.push({
      type: 'language',
      id: 'language-switcher',
      icon: options.icon || '🌐',
      label: options.label || 'Langue',
      description: options.description || 'Changer la langue de l\'interface',
      languages,
      currentLang: options.currentLang || (window.i18n ? window.i18n.currentLang : languages[0].code),
      onChange: options.onChange || function(lang) {
        if (window.i18n) {
          const newLang = lang;
          
          if (newLang !== window.i18n.currentLang) {
            if (langSwitcher && langSwitcher.updateCurrentLanguage) {
              langSwitcher.updateCurrentLanguage(newLang);
            }
            
            const transitionOverlay = document.createElement('div');
            transitionOverlay.style.position = 'fixed';
            transitionOverlay.style.top = '0';
            transitionOverlay.style.left = '0';
            transitionOverlay.style.width = '100%';
            transitionOverlay.style.height = '100%';
            transitionOverlay.style.backgroundColor = 'rgba(0, 0, 0, 0.3)';
            transitionOverlay.style.zIndex = '9999';
            transitionOverlay.style.opacity = '0';
            transitionOverlay.style.transition = 'opacity 0.4s ease';
            document.body.appendChild(transitionOverlay);
            
            setTimeout(() => {
              transitionOverlay.style.opacity = '1';
              
              const urlParams = new URLSearchParams(window.location.search);
              urlParams.set('lang', newLang);
              
              localStorage.setItem('preferredLanguage', newLang);
              
              setTimeout(() => {
                window.location.search = urlParams.toString();
              }, 300);
            }, 50);
          }
        }
      }
    });
    
    if (window.createLanguageSwitcher) {
      langSwitcher = window.createLanguageSwitcher();
    } else if (window.langSwitcher) {
      langSwitcher = window.langSwitcher;
    }
    
    return this;
  }
  

  function renderSections() {
    if (!menuElement) return;
    
    menuElement.content.innerHTML = '';
    
    Object.values(sections).forEach(section => {
      if (section.id.startsWith('submenu-')) return; 
      
      renderSection(section);
    });
  }
  

  function renderSection(section) {
    const sectionElement = document.createElement('div');
    sectionElement.className = 'fluent-settings-section';
    sectionElement.dataset.sectionId = section.id;
    
    const titleElement = document.createElement('h3');
    titleElement.className = 'fluent-settings-section-title';
    titleElement.textContent = section.title;
    sectionElement.appendChild(titleElement);
    
    section.items.forEach(item => {
      const itemElement = renderItem(item, section.id);
      sectionElement.appendChild(itemElement);
    });
    
    menuElement.content.appendChild(sectionElement);
    
    section.items.forEach(item => {
      if (item.type === 'submenu') {
        renderSubmenu(item.submenuId, section.id, item.label);
      }
    });
  }
  

  function renderItem(item, sectionId) {
    const itemElement = document.createElement('div');
    itemElement.className = 'fluent-settings-item';
    itemElement.dataset.itemId = item.id;
    
    const iconElement = document.createElement('div');
    iconElement.className = 'fluent-settings-item-icon';
    iconElement.textContent = item.icon;
    itemElement.appendChild(iconElement);
    
    const contentElement = document.createElement('div');
    contentElement.className = 'fluent-settings-item-content';
    
    const labelElement = document.createElement('div');
    labelElement.className = 'fluent-settings-item-label';
    labelElement.textContent = item.label;
    contentElement.appendChild(labelElement);
    
    if (item.description) {
      const descElement = document.createElement('div');
      descElement.className = 'fluent-settings-item-description';
      descElement.textContent = item.description;
      contentElement.appendChild(descElement);
    }
    
    itemElement.appendChild(contentElement);
    
    const controlElement = document.createElement('div');
    controlElement.className = 'fluent-settings-item-control';
    
    switch (item.type) {
      case 'toggle':
        const toggleLabel = document.createElement('label');
        toggleLabel.className = 'fluent-switch';
        
        const toggleInput = document.createElement('input');
        toggleInput.type = 'checkbox';
        toggleInput.checked = item.value;
        toggleInput.disabled = !!item.disabled;
        toggleInput.addEventListener('change', (e) => {
          item.value = e.target.checked;
          if (item.onChange) item.onChange(item.value);
          safeVibrate([30, 40, 30], true);
        });
        
        const toggleSlider = document.createElement('span');
        toggleSlider.className = 'fluent-switch-slider';
        
        toggleLabel.appendChild(toggleInput);
        toggleLabel.appendChild(toggleSlider);
        controlElement.appendChild(toggleLabel);
        break;
        
      case 'select':
        const select = document.createElement('select');
        select.className = 'fluent-select';
        
        item.options.forEach(option => {
          const optionElement = document.createElement('option');
          optionElement.value = option.value;
          optionElement.textContent = option.label;
          if (option.value === item.value) {
            optionElement.selected = true;
          }
          select.appendChild(optionElement);
        });
        
        select.addEventListener('change', (e) => {
          item.value = e.target.value;
          if (item.onChange) item.onChange(item.value);
        });
        
        controlElement.appendChild(select);
        break;
        
        case 'submenu':
        const indicator = document.createElement('span');
        indicator.className = 'fluent-settings-submenu-indicator';
        indicator.textContent = '❯';
        controlElement.appendChild(indicator);
        
        itemElement.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            
            if (item.onclick && typeof item.onclick === 'function') {
            item.onclick(event);
            safeVibrate([50], true);
            return;
            }
            
            const submenu = menuElement.container.querySelector(`.fluent-settings-submenu[data-submenu-id="${item.submenuId}"]`);
            if (submenu) {
            submenu.style.transform = 'translateX(0)';
            }
        });
        break;
        
      case 'language':
        const langSelect = document.createElement('select');
        langSelect.className = 'fluent-select';
        
        item.languages.forEach(lang => {
          const optionElement = document.createElement('option');
          optionElement.value = lang.code;
          optionElement.textContent = lang.name;
          if (lang.code === item.currentLang) {
            optionElement.selected = true;
          }
          langSelect.appendChild(optionElement);
        });
        
        langSelect.addEventListener('change', (e) => {
          item.currentLang = e.target.value;
          safeVibrate([50, 30, 50], true);
          if (item.onChange) item.onChange(item.currentLang);
        });
        
        controlElement.appendChild(langSelect);
        break;
    }
    
    itemElement.appendChild(controlElement);
    
    return itemElement;
  }
  
  function renderSubmenu(submenuId, parentSectionId, title) {
    const submenuSection = sections[submenuId];
    if (!submenuSection) return;
    
    const submenuElement = document.createElement('div');
    submenuElement.className = 'fluent-settings-submenu';
    submenuElement.dataset.submenuId = submenuId;
    submenuElement.style.transform = 'translateX(100%)';
    
    const backButton = document.createElement('div');
    backButton.className = 'fluent-settings-back';
    
    const backIcon = document.createElement('span');
    backIcon.className = 'fluent-settings-back-icon';
    backIcon.textContent = '❮';
    backButton.appendChild(backIcon);
    
    const backText = document.createElement('span');
    backText.className = 'fluent-settings-back-text';
    backText.textContent = `${t("backto")} ${sections[parentSectionId].title}`;
    backButton.appendChild(backText);
    
    backButton.addEventListener('click', () => {
      submenuElement.style.transform = 'translateX(100%)';
    });
    
    submenuElement.appendChild(backButton);
    
    const headerElement = document.createElement('h3');
    headerElement.className = 'fluent-settings-section-title';
    headerElement.textContent = title || submenuSection.title;
    submenuElement.appendChild(headerElement);
    
    submenuSection.items.forEach(item => {
      const itemElement = renderItem(item, submenuId);
      submenuElement.appendChild(itemElement);
    });
    
    menuElement.container.appendChild(submenuElement);
    
    submenuSection.items.forEach(item => {
      if (item.type === 'submenu') {
        renderSubmenu(item.submenuId, submenuId, item.label);
      }
    });
  }

  function init(customOptions = {}) {
    options = { ...DEFAULT_CONFIG, ...customOptions };
    
    if (menuElement) {
      menuElement.backdrop.remove();
      menuElement.container.remove();
      menuElement = null;
      
      const oldStyles = document.getElementById('fluent-settings-styles');
      if (oldStyles) oldStyles.remove();
      
      createStyles();
    }
    
    return this;
  }
  
  return {
    init,
    open,
    close,
    createSection,
    addToggle,
    setToggleValue,
    addSelect,
    addSubmenu,
    addLanguageSwitcher
  };
})();



const receivedSettings = {};

window.addEventListener('message', function(event) {
    if (event.origin !== location.origin || !event.data || typeof event.data !== 'object') return;

    if (event.data.type === 'schedule') {
        showUpdatePopup('schedule.html?lang=' + (window.i18n ? window.i18n.currentLang : 'fr'));
        safeVibrate([30], true);
    }

    if (event.data.type === 'news') {
        showUpdatePopup('alerts.html');
        safeVibrate([30], true);
    }

    if (event.data.type === 'settings') {
        FluentSettingsMenu.open();
        safeVibrate([30], true);
    }

    if (event.data.type === 'mbh') {
        showUpdatePopup('histovec.html');
        safeVibrate([30], true);
    }

    if (event.data.type === 'boutique') {
        const id = openVehicleMarker?._network || reportNetworkId;
        const boutiqueLink = id ? networkManager?.entries.get(id)?.document?.links?.ticketShop : globalSettings.boutique;
        if (!/^https?:\/\//i.test(boutiqueLink || '')) {
            showFluentPopup({
                title: t('noboutique'),
                message: t('noboutiqueinfo'),
                buttons: {
                    primary: t('understood'),
                    primaryAction: () => {
                        fluentPopupManager.close();
                    }

                }
            });
        } else {
            showUpdatePopup(boutiqueLink); 
        }
        safeVibrate([30], true);
    }

    if (event.data.type === 'openmap') {
        let timespressed = parseInt(localStorage.getItem('threetimespress'), 10);
        if (Number.isNaN(timespressed)) timespressed = 0;
        timespressed++;
        localStorage.setItem('threetimespress', String(timespressed));

        if (timespressed !== 3) {
            safeVibrate([30], true);
            window.isMenuShowed = false;
            if (typeof BottomSheet !== 'undefined') BottomSheet.collapse();
        } else {
            showFluentPopup({
                title: t('threetimestitle'),
                message: t('threetimesinfo'),
                buttons: {
                    primary: t('yes'),
                    primaryAction: () => {
                        localStorage.setItem('nepasafficheraccueil', 'true');
                        safeVibrate([30], true);
                        window.isMenuShowed = false;
                        if (typeof BottomSheet !== 'undefined') BottomSheet.collapse();
                        fluentPopupManager.close();
                    },
                    secondary: t('no'),
                    secondaryAction: () => {
                        timespressed++;
                        localStorage.setItem('threetimespress', timespressed.toString());
                        fluentPopupManager.close();
                    }
                }
            });
        }
    }

    if (event.data.type === 'settingUpdate') {
        const { setting, value } = event.data;
        receivedSettings[setting] = value;
    } else if (event.data.type === 'settingsComplete') {
        for (const [setting, key] of Object.entries({
            language: 'preferredLanguage', theme: 'theme', mapview: 'isStandardView',
            transparency: 'transparency', locateonstart: 'locateonstart', darkmap: 'darkmap'
        })) {
            const value = receivedSettings[setting];
            if (typeof value === 'string' || typeof value === 'boolean') localStorage.setItem(key, String(value));
        }
        localStorage.setItem('OutOfBoxExperienceTerminee', 'true');
        if (typeof receivedSettings.spottingmode === 'boolean') toggleSunOrientation(receivedSettings.spottingmode);
        const url = new URL(location.href);
        if (i18n.supportedLanguages.includes(receivedSettings.language)) url.searchParams.set('lang', receivedSettings.language);
        location.replace(url.href);
    }
});

function afficherMenu() {
    window.isMenuShowed = true;
    if (typeof BottomSheet !== 'undefined') {
        BottomSheet.expand();
    }
}

let removeMapThemeListener;
function modeSombre() {
    removeMapThemeListener?.();
    const pane = map.getPanes().tilePane;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
        pane.style.filter = media.matches ? 'invert(100%) hue-rotate(180deg) brightness(95%) contrast(90%)' : 'none';
    };
    apply();
    if (media.addEventListener) media.addEventListener('change', apply);
    else media.addListener(apply);
    removeMapThemeListener = () => {
        if (media.removeEventListener) media.removeEventListener('change', apply);
        else media.removeListener(apply);
    };
}

class LRUCache {
    constructor(maxSize = 100) {
        this.cache = new Map();
        this.maxSize = maxSize;
    }
    
    set(key, value) {
        if (this.cache.has(key)) {
            this.cache.delete(key);
        }
        
        if (this.cache.size >= this.maxSize) {
            const firstKey = this.cache.keys().next().value;
            this.cache.delete(firstKey);
        }
        
        this.cache.set(key, value);
    }
    
    get(key) {
        if (!this.cache.has(key)) {
            return undefined;
        }
        
        const value = this.cache.get(key);
        this.cache.delete(key);
        this.cache.set(key, value);
        return value;
    }
    
    clear() {
        this.cache.clear();
    }
}

const contentCache = new LRUCache(50);
const colorCache = new LRUCache(100);
const textColorCache = new LRUCache(100);
const vehicleIconCache = new LRUCache(100);

let passagesRefreshQueued = false;
function refreshVisiblePassages() {
    if (passagesRefreshQueued || document.hidden) return;
    passagesRefreshQueued = true;
    const epoch = networkEpoch;
    queueMicrotask(() => {
        if (epoch !== networkEpoch) return;
        passagesRefreshQueued = false;
        if (BottomSheet.expanded) {
            if (document.getElementById('bottom-sheet')?.dataset.stopView === 'true') void _refreshBottomSheetStopView();
            else _refreshBottomSheetFavorites();
        }
        if (locationMarker && !window._nearestStopState.dismissed) {
            void _updateNearestStopWidget(locationMarker.getLatLng(), true);
        }
    });
}

function renewVisibleTransportData() {
    networkManager?.setHidden(document.hidden);
    if (document.hidden) {
        clearInterval(transportClock);
        transportClock = null;
        AnimationManager.pause();
        MinimalPopupAnimationManager.cancel();
        if (transportRenderFrame != null) cancelAnimationFrame(transportRenderFrame);
        transportRenderFrame = null;
        if (vehiclePrediction) pauseVehiclePredictionAnimation(vehiclePrediction);
        return;
    }
    if (!map) return;
    transportClock ??= setInterval(tickTransportClock, 1000);
    AnimationManager.requestFrame();
    if (renderAllNetworks || dirtyVehicleNetworks.size) scheduleTransportRender();
    tickTransportClock();
    refreshVisiblePassages();
}
document.addEventListener('visibilitychange', renewVisibleTransportData);
window.addEventListener('online', () => networkManager?.refresh());
window.addEventListener('pageshow', event => { if (event.persisted) renewVisibleTransportData(); });

let navWindow = null;
let navVehicleId = null;
let navIntervalId = null;

function openVehicleNavigation(vehicleId, marker = markerPool.get(vehicleId)) {
    if (!marker) return;
    const latlng  = vehicleReferenceLatLng(marker);
    const line    = marker.line || '';
    const color   = (lineColors[line] || '#1DB954').replace('#', '');
    const label   = String(marker.vehicleData?.vehicle?.label || marker.vehicleData?.vehicle?.id || vehicleId);
    const lineLbl = lineName[line] || line;

    const params = new URLSearchParams({
        lat:          latlng.lat,
        lon:          latlng.lng,
        lineName:     lineLbl,
        vehicleLabel: label,
        lineColor:    '#' + color
    });

    const navUrl = `../navigate.html?${params.toString()}`;

    if (typeof showUpdatePopupLocalBus === 'function') {
        showUpdatePopupLocalBus(navUrl);
        navVehicleId = vehicleId;
        _startNavPositionBroadcast(vehicleId);
        return;
    }

    navWindow = window.open(navUrl, 'mbf_nav',
        'width=400,height=750,location=no,menubar=no,toolbar=no');
    navVehicleId = vehicleId;
    _startNavPositionBroadcast(vehicleId);
}

function _startNavPositionBroadcast(vehicleId) {
    networkManager?.pin('navigation', networkOf(vehicleId));
    if (navIntervalId) clearInterval(navIntervalId);

    navIntervalId = setInterval(() => {
        const iframe = document.getElementById('webview-frame');
        const embedded = iframe?.hasAttribute('src');
        const external = navWindow && !navWindow.closed;
        if (!embedded && !external) {
            clearInterval(navIntervalId);
            navIntervalId = navVehicleId = navWindow = null;
            networkManager?.pin('navigation', null);
            return;
        }
        if (document.hidden && !external) return;
        const marker = markerPool.get(vehicleId);
        if (!marker) return;
        const latlng = vehicleReferenceLatLng(marker);
        const payload = { type: 'vehicleNavUpdate', lat: latlng.lat, lon: latlng.lng };
        if (embedded) iframe.contentWindow?.postMessage(payload, '*');
        if (external) navWindow.postMessage(payload, '*');
    }, 2000); 
}

window.addEventListener('message', e => {
    if (e.data?.type === 'closeNav') {
        if (navIntervalId) { clearInterval(navIntervalId); navIntervalId = null; }
        navVehicleId = null;
        if (typeof closeUpdatePopup === 'function') closeUpdatePopup();
        if (navWindow && !navWindow.closed) navWindow.close();
        navWindow = null;
    }
});

async function logoutUser() {
    if (!window.MBF_Auth || !window.MBF_Auth.isLoggedIn) {
        toastBottomRight?.info?.(t("notloggedin") || "Vous n'êtes pas connecté.");
        return;
    }

    safeVibrate?.([30], true);

    showFluentPopup({
        title: t("logout_title") || "Déconnexion",
        message: t("logout_confirm") || "Voulez-vous vraiment vous déconnecter ? Vos favoris resteront disponibles sur cet appareil, mais ne se synchroniseront plus tant que vous n'êtes pas reconnecté.",
        buttons: {
            primary: t("logout_confirm_btn") || "Se déconnecter",
            primaryAction: async () => {
                fluentPopupManager.close();
                await _performLogout();
            },
            secondary: t("cancel") || "Annuler",
            secondaryAction: () => {
                fluentPopupManager.close();
            }
        }
    });
}

async function _performLogout() {
    try {
        await firebase.auth().signOut();

        safeVibrate?.([30, 40, 30], true);
        soundsUX?.('MBF_Success');
        toastBottomRight?.success?.(t("logout_success") || "Vous avez été déconnecté.");

        if (typeof FluentSettingsMenu !== 'undefined' && FluentSettingsMenu.close) {
            FluentSettingsMenu.close({ stopPropagation: () => {} });
        }
        if (typeof closeUpdatePopup === 'function') {
            closeUpdatePopup();
        }
    } catch (error) {
        console.error('[Logout] Erreur lors de la déconnexion', error);
        toastBottomRight?.error?.(t("logout_error") || "Une erreur est survenue lors de la déconnexion.");
        soundsUX?.('MBF_NotificationError');
    }
}

window.logoutUser = logoutUser;

// Every network comes from a pack (the official packs shipped with the application, the community packs of the
// account) or is an individual network of the account; the engine treats them alike.
function registerMapNetworks() {
    const { packs, entries } = window.PluginAccount.state;
    networkManager.register([...officialPacksState.entries, ...NetworkPacks.communityEntries(packs), ...NetworkPacks.individualEntries(entries)]);
}

function updateMapNetworkContext() {
    const { lat, lng } = map.getCenter();
    const bounds = map.getBounds();
    networkManager.setView({ lat, lng, zoom: map.getZoom(), south: bounds.getSouth(), west: bounds.getWest(),
        north: bounds.getNorth(), east: bounds.getEast() });
}

function requireEnabledNetwork(id) {
    const entry = networkManager?.entries.get(id);
    if (entry && networkManager.enabled(entry)) return entry;
    toastBottomRight?.error?.(entry ? 'Ce réseau est désactivé dans Mes réseaux.' : 'Ce réseau est indisponible.');
    return null;
}

function updateNetworkContext(context) {
    visibleNetworkIds = new Set(context.networks.map(entry => entry.id));
    const geometryCandidates = context.networks.filter(entry => !entry.plugin && entry.source?.available('vehpos') &&
        (!entry.positions || entry.positions.vehicles.size) && !entry.errors.has('positions') &&
        !entry.geometry && !entry.geometryRequest && entry.geometryPayload == null);
    geometryCandidates.sort((a, b) => (a.location ? distanceToNetwork(a) : Infinity) - (b.location ? distanceToNetwork(b) : Infinity));
    if (geometryCandidates.length) queueMicrotask(() => {
        for (const entry of geometryCandidates) if (visibleNetworkIds.has(entry.id)) loadGeoJsonLines(entry);
    });
    for (const entry of networkManager.entries.values()) {
        if (!entry.live) continue;
        mountNetworkStatic(entry);
        if (entry.id === explicitNetwork && entry.clusters?.length) queueMicrotask(() => centerDiscoveredNetwork(entry));
        if (entry.packSource && entry.positions && !entry.models) void loadVehicleModels(entry);
    }
    window._stopClusters = context.networks.flatMap(entry => entry.clusters || []);
    _refreshBottomSheetGreeting();
    const status = document.getElementById('map-network-status');
    const message = contextMessage();
    if (status.textContent !== message) status.textContent = message;
    status.hidden = !message;
    refreshAlertDemand();
    scheduleNetworkSectors();
    if (networkSettingsView) networkSettingsView();
    updateLinesDisplay();
    updateMenu();
    refreshVisiblePassages();

    const nearbyReports = context.networks.filter(entry => !entry.plugin && entry.location)
        .sort((a, b) => distanceToNetwork(a) - distanceToNetwork(b));
    reportNetworkId = nearbyReports[0]?.id;
    const reportSection = document.getElementById('bs-report-section');
    if (reportSection) reportSection.hidden = !reportNetworkId;
    const reportedNetworks = new Set(nearbyReports.map(entry => entry.id));
    if (reportNetworks.size !== reportedNetworks.size || [...reportedNetworks].some(id => !reportNetworks.has(id))) {
        reportNetworks = reportedNetworks;
        if (reportNetworks.size) startReportsListener();
        else stopReportsListener();
    }
}

// Wide view (zoomed out): no vehicle is drawn; each enabled network on screen is a sector of the map, its coverage
// (the hull of its stops when they are known, its declared extent otherwise), labelled with its name and the number
// of vehicles in service (counted by the network engine for the nearest networks, MultiNetwork summary mode; the
// last count of another network while it is recent). Labels that would overlap give way to the busiest networks.
const SECTOR_COUNT_LIFETIME = 5 * 60000;
let networkSectorLayer = null;
let networkSectorFrame = null;
const networkSectors = new Map();
const sectorHulls = new WeakMap();

function scheduleNetworkSectors() {
    if (networkSectorFrame != null || !map) return;
    networkSectorFrame = requestAnimationFrame(() => {
        networkSectorFrame = null;
        renderNetworkSectors();
    });
}

function convexHull(points) {
    points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const half = list => {
        const out = [];
        for (const point of list) {
            while (out.length >= 2 && cross(out[out.length - 2], out[out.length - 1], point) <= 0) out.pop();
            out.push(point);
        }
        out.pop();
        return out;
    };
    return [...half(points), ...half([...points].reverse())];
}

// Polygons ([[lat, lon], ...] each) of a network's sector: where its label goes, the view a click on it flies to.
function sectorShape(entry) {
    if (entry.cells?.length) {
        let hull = sectorHulls.get(entry.cells);
        if (!hull) {
            const size = 0.05;
            const corners = [];
            for (const id of entry.cells) {
                const lat = Math.round(id / 10000), lon = id - lat * 10000;
                corners.push([lat * size, lon * size], [lat * size + size, lon * size], [lat * size, lon * size + size], [lat * size + size, lon * size + size]);
            }
            hull = [convexHull(corners)];
            sectorHulls.set(entry.cells, hull);
        }
        return hull;
    }
    if (!entry.areas?.length) return [];
    let boxes = sectorHulls.get(entry.areas);
    if (!boxes) {
        boxes = entry.areas.map(([south, west, north, east]) => [[south, west], [north, west], [north, east], [south, east]]);
        sectorHulls.set(entry.areas, boxes);
    }
    return boxes;
}

function renderNetworkSectors() {
    const context = networkManager?.context;
    if (!map || !context?.wide) {
        if (networkSectorLayer) {
            networkSectorLayer.remove();
            networkSectorLayer = null;
            networkSectors.clear();
        }
        return;
    }
    networkSectorLayer ||= L.layerGroup().addTo(map);
    const time = Date.now();
    const zoomTo = id => () => {
        const bounds = networkSectors.get(id)?.bounds;
        if (bounds?.isValid()) map.flyToBounds(bounds, { maxZoom: 13, padding: [24, 24] });
    };
    // Busiest networks first, then the nearest to the centre. A network whose label would overlap one already
    // placed is left out: it appears when the map gets closer, so the map stays readable.
    const size = map.getSize();
    const center = size.divideBy(2);
    const candidates = [];
    for (const entry of context.area) {
        if (!networkManager.enabled(entry)) continue;
        const shape = sectorShape(entry);
        if (!shape.length) continue;
        const count = entry.countedAt && time - entry.countedAt < SECTOR_COUNT_LIFETIME ? entry.vehicleCount : null;
        const anchor = entry.location ? L.latLng(entry.location.latitude, entry.location.longitude) : L.latLngBounds(shape.flat()).getCenter();
        const point = map.latLngToContainerPoint(anchor);
        if (point.x < -100 || point.y < -40 || point.x > size.x + 100 || point.y > size.y + 40) continue;
        candidates.push({ entry, shape, count, anchor, point });
    }
    candidates.sort((a, b) => (b.count ?? -1) - (a.count ?? -1) || a.point.distanceTo(center) - b.point.distanceTo(center));
    const placed = [];
    const kept = new Set();
    for (const { entry, shape, count, anchor, point } of candidates) {
        const countText = count == null ? '' : count + ' ' + networkText(count > 1 ? 'sectorVehicles' : 'sectorVehicle');
        const estimated = entry.positions?.estimated || (entry.feeds?.vehpos === null && !entry.plugin);
        const detail = countText && estimated ? countText + ' · ' + networkText('sectorEstimated') : countText;
        const width = Math.min(240, Math.max(entry.name.length * 7.4, detail.length * 6.2) + 28), height = detail ? 42 : 28;
        const box = { left: point.x - width / 2 - 4, right: point.x + width / 2 + 4, top: point.y - height / 2 - 4, bottom: point.y + height / 2 + 4 };
        if (placed.some(other => box.left < other.right && box.right > other.left && box.top < other.bottom && box.bottom > other.top)) continue;
        placed.push(box);
        kept.add(entry.id);
        let sector = networkSectors.get(entry.id);
        const html = '<div class="network-sector-chip"><span class="network-sector-name">' + escapeTransitHtml(entry.name) +
            '</span>' + (detail ? '<span class="network-sector-count">' + escapeTransitHtml(detail) + '</span>' : '') + '</div>';
        const icon = () => L.divIcon({ className: 'network-sector-label', html, iconSize: [0, 0] });
        if (!sector) {
            const label = L.marker(anchor, { icon: icon(), keyboard: true, title: networkText('sectorZoom') + ' · ' + entry.name, riseOnHover: true });
            label.on('click', zoomTo(entry.id));
            networkSectorLayer.addLayer(label);
            sector = { label, html };
            networkSectors.set(entry.id, sector);
        } else {
            sector.label.setLatLng(anchor);
            if (sector.html !== html) {
                sector.html = html;
                sector.label.setIcon(icon());
            }
        }
        sector.bounds = L.latLngBounds(shape.flat());
    }
    for (const [id, sector] of networkSectors) {
        if (kept.has(id)) continue;
        networkSectorLayer.removeLayer(sector.label);
        networkSectors.delete(id);
    }
}

let reportNetworkId;
let reportNetworks = new Set();
let networkMapTimer;
let mapVisitNetwork;
let lastSavedMapPosition;

function saveVisitedNetworkPosition() {
    const center = map.getCenter().wrap();
    const zoom = map.getZoom();
    const position = JSON.stringify({ center: [center.lat, center.lng], zoom });
    if (lastSavedMapPosition?.position === position && lastSavedMapPosition.id === mapVisitNetwork) return;
    lastSavedMapPosition = { position, id: mapVisitNetwork };
    localStorage.setItem('unifiedMapPosition', position);
    clearTimeout(pluginMapWrite);
    const id = mapVisitNetwork;
    if (!visibleNetworkIds.has(id)) return;
    if (NetworkPlugins.customId(id)) {
        pluginMapWrite = setTimeout(() => {
            if (visibleNetworkIds.has(id) && networkManager.entries.get(id)?.record.enabled) {
                void writeNetworkPreference('mapPosition', position, id);
            }
        }, 1400);
    } else writeNetworkPreference('mapPosition', position, id);
}

function distanceToNetwork(entry) {
    return map.getCenter().distanceTo([entry.location.latitude, entry.location.longitude]);
}

function centerDiscoveredNetwork(entry) {
    if (explicitNetwork !== entry.id || !entry.live || !entry.clusters?.length) return;
    explicitNetwork = null;
    const bounds = L.latLngBounds(entry.clusters.map(stop => [stop.lat, stop.lon]));
    map.fitBounds(bounds, { padding: [24, 24], maxZoom: 14, animate: false });
    updateMapNetworkContext();
    networkManager.pin('networkJump', null);
}

function networkDataChanged(kind, entry) {
    // Wide view: a network counted for its sector only shows its count.
    if (entry.summary && !entry.live && kind !== 'removed' && kind !== 'core') {
        scheduleNetworkSectors();
        return;
    }
    if (kind === 'removed') {
        const id = entry.id;
        unmountNetworkStatic(entry);
        removeRouteGeometry(entry);
        entry.geometryRequest = entry.serviceRequest = entry.journeyRequest = null;
        entry.departureRequests?.clear();
        entry.journeys = entry.models = entry.vehicleTypes = entry.vehicleIndex = null;
        entry.journeyRetryAt = entry.geometryRetryAt = 0;
        entry.predictionGeometry?.request?.abort();
        entry.predictionGeometry = null;
        for (const markerId of entry.markerIds || []) markerPool.release(markerId);
        for (const markerId of entry.renderPass?.activeVehicleIds || []) markerPool.release(markerId);
        entry.renderPass = null;
        entry.markerIds = entry.activeLineIds = null;
        entry.positionExpiry = null;
        entry.nextServiceUpdate = 0;
        vehicleMenuData = null;
        if (!window.isMenuShowed) updateMenu();
        selectedLines = selectedLines.filter(line => networkOf(line) !== id);
        if (networkOf(selectedLine) === id) selectedLine = null;
        for (const dictionary of [window.vehicleServiceSince, window.vehicleServiceEnd, window.vehicleLastRoute, lineName]) {
            for (const key of Object.keys(dictionary)) if (networkOf(key) === id) delete dictionary[key];
        }
        queueMicrotask(() => {
            const current = networkManager.entries.get(id);
            if (current && networkManager.enabled(current)) {
                if (current !== entry && current.source) {
                    const frame = document.getElementById('webview-frame');
                    if (frame.hasAttribute('src') && new URL(frame.src).searchParams.get('network') === id) frame.src = frame.src;
                }
                return;
            }
            const frameNetwork = new URL(document.getElementById('webview-frame').src || location.href).searchParams.get('network');
            if (frameNetwork === id && document.getElementById('webview-frame').hasAttribute('src')) closeUpdatePopup();
            if (networkOf(JSON.parse(document.getElementById('bs-stop-view')?.dataset.stopIds || '[]')[0]) === id) _restoreBottomSheetTitle();
            if (networkOf(navVehicleId) === id) closeUpdatePopup();
            if (networkOf(requestedVehicleId) === id) {
                requestedVehicleId = null;
                networkManager.pin('requestedVehicle', null);
            }
            if (explicitNetwork === id) {
                explicitNetwork = null;
                networkManager.pin('networkJump', null);
            }
        });
        return;
    }
    if (kind === 'serviceAlerts') {
        if (openVehicleMarker?._network === entry.id) updateVehicleAlert(openVehicleMarker);
        return;
    }
    if (kind === 'core') {
        if (entry.mountedCore?.revision !== entry.core.revision) entry.journeys?.clear();
        if (entry.live) {
            mountNetworkStatic(entry);
            centerDiscoveredNetwork(entry);
        }
    } else if (kind === 'positions') {
        const time = Date.now();
        updatePositionExpiry(entry, time / 1000);
        if (entry.positions.vehicles.size) loadGeoJsonLines(entry);
        else if (!selectedLines.some(line => networkOf(line) === entry.id)) entry.geometryPayload = null;
        if (time >= (entry.nextServiceUpdate || 0)) {
            const ids = entry.nextServiceUpdate
                ? [...entry.positions.vehicles.values()].map(({ vehicle }) => vehicle.vehicle?.id).filter(Boolean)
                : undefined;
            void trackVehicleService(entry, ids);
            entry.nextServiceUpdate = time + 30000;
        }
        if (entry.packSource && !entry.models) void loadVehicleModels(entry);
    } else if (kind === 'trips') {
        updateTripExpiry(Date.now() / 1000);
        refreshVisiblePassages();
    }
    if (!entry.live) return;
    if (kind !== 'error' && kind !== 'recovered') {
        scheduleTransportRender(entry.id);
    }
    const status = document.getElementById('map-network-status');
    const message = contextMessage();
    if (status.textContent !== message) status.textContent = message;
    status.hidden = !message;
    MenuManager.container && MenuManager._updateContextMessage();
}

// Data written by earlier versions that the pack architecture no longer uses. Identifiers, favourites, activation
// choices and map positions are unchanged and need no migration. The step is idempotent and only marked as done
// once it has completed, so an interrupted run is simply repeated.
const USER_DATA_VERSION = '2';
function migrateUserData() {
    if (localStorage.getItem('mbfUserDataVersion') === USER_DATA_VERSION) return;
    requestIdleCallback(() => {
        void CacheManager.clear().then(() => {
            try { localStorage.setItem('mbfUserDataVersion', USER_DATA_VERSION); } catch { /* Retried at the next start. */ }
        });
    }, { timeout: 10000 });
}

function main() {
    if (networkManager) { networkManager.refresh(); return; }
    requestedVehicleId = getVehicleFromUrl();
    mapEventHandlers.attach(map);
    window.dispatchEvent(new Event('mbf-map-ready'));
    setupVehicleControls();
    modeSombre();
    apparaitrelelogo();
    networkManager = MultiNetwork.create({
        transport: Transit, storage: localStorage, onData: networkDataChanged, onContext: updateNetworkContext,
        // Estimated positions follow the shapes already loaded for the vehicles on the map (prediction geometry).
        shapeLookup: (entry, id) => entry.predictionGeometry?.shapes.get(id)?.shape || null,
        persistPreferences: value => window.MBF_Auth.saveSetting(MultiNetwork.preferencesKey, value)
    });
    registerMapNetworks();
    _refreshBottomSheetFavorites();
    migrateUserData();
    void Transit.request('networks/coverage.php', { cache: 'default' }, 6000)
        .then(({ data }) => networkManager.applyCoverage(data)).catch(() => {});
    loadFavoriteLines();
    applyVehiclePredictionPreference();
    networkManager.setHidden(document.hidden);
    if (requestedVehicleId) networkManager.pin('requestedVehicle', networkOf(requestedVehicleId));
    mapVisitNetwork = window.ACTIVE_NETWORK;
    const initial = networkManager.entries.get(mapVisitNetwork);
    if (initial?.plugin && !initial.location && map.getZoom() < 6) {
        explicitNetwork = initial.id;
        networkManager.pin('networkJump', initial.id);
    }
    map.on('moveend zoomend resize', () => {
        clearTimeout(networkMapTimer);
        networkMapTimer = setTimeout(() => {
            updateMapNetworkContext();
            saveVisitedNetworkPosition();
        }, 100);
    });
    updateMapNetworkContext();
    if (!document.hidden) transportClock ??= setInterval(tickTransportClock, 1000);
    if (localStorage.getItem('locateonstart') === 'true') locateUser();
}

window.addEventListener('mbf-remote-setting-changed', ({ detail: { key } }) => {
    if (key === MultiNetwork.preferencesKey) networkManager?.updatePreferences();
});
window.addEventListener('storage', ({ key }) => {
    if (key === MultiNetwork.preferencesKey) networkManager?.updatePreferences();
});

// ==================== NETTOYAGE GLOBAL ====================
window.addEventListener('pagehide', event => {
    if (event.persisted) return;
    MinimalPopupAnimationManager.cleanup();
    mapEventHandlers.cleanup();
    MenuManager.cleanup();
    stopReportsListener();
    networkEpoch++;
    networkManager?.dispose();
    clearTimeout(networkMapTimer);
    clearInterval(transportClock);
    clearTimeout(pluginMapWrite);
    removeMapThemeListener?.();
    clearVehiclePrediction();
    if (transportRenderFrame != null) cancelAnimationFrame(transportRenderFrame);
    if (viewportContinuation != null) cancelAnimationFrame(viewportContinuation);
    viewportContinuation = null;
    geometryWorker?.terminate();
    geometryWorker = null;

    resetStopMarkers();
    if (markerPool)     markerPool.clear();
    if (AnimationManager) AnimationManager.cancelAll();

    if (navIntervalId) {
        clearInterval(navIntervalId);
        navIntervalId = null;
    }

    contentCache.clear();
    colorCache.clear();
    textColorCache.clear();
    TextColorUtils.clearCache();
    vehicleIconCache.clear();

    if (window.mapInstance) {
        window.mapInstance._basemapRequest?.abort();
        window.mapInstance.remove();
        window.mapInstance = null;
    }
});


// ==================== FIN NETTOYAGE GLOBAL ====================

let startingNetwork = true;
document.addEventListener('DOMContentLoaded', async () => {
    try {
        const official = await loadOfficialPacks();
        // The official packs usually come from the local copy at once: let the other start-up handlers (bottom sheet,
        // report section…) run first, as they did while the catalogue was downloaded.
        await new Promise(resolve => setTimeout(resolve));
        if (requestedPlugin) {
            await window.PluginAccount.ready;
            const record = window.PluginAccount.find(requestedPlugin);
            if (record?.enabled) {
                runningPlugin = record.plugin;
                requestedPlugin = null;
                _updateNetworkChromeForSwitch(window.ACTIVE_NETWORK);
                loadFavoriteLines();
            }
        }
        if (!runningPlugin && (NetworkPlugins.customId(window.ACTIVE_NETWORK) ||
            (official.entries.length && !officialEntry(window.ACTIVE_NETWORK)))) {
            const fallback = official.defaultNetwork;
            window.ACTIVE_NETWORK = fallback;
            window.NETWORK_BASE = 'networks/' + fallback;
            localStorage.setItem('activeNetwork', fallback);
            const url = new URL(location.href);
            url.searchParams.set('network', fallback);
            history.replaceState({ ...history.state, network: fallback }, '', url);
            _updateNetworkChromeForSwitch(fallback);
            loadFavoriteLines();
        }
        await changeColorBkg();
        map = await initMap();
        main();
        scheduleLoadingScreenDismissal();
    } catch (error) {
        hideLoadingScreen();
        console.error("Erreur critique lors de l'initialisation de l'application :", error);
        toastBottomRight.error("Critical error: unable to start the application.");
        showFluentPopup({
            title: t("crashed"),
            message: `${t("crashedtext")} fatal INIT_LOGIC_ERROR`,
            buttons: {
                primary: t("clearcache"),
                primaryAction: () => {
                    clearGTFSCache();
                    clearVehicleCache()
                    setTimeout(() => {
                        window.location.reload();
                    }, 1000);
                },
                secondary: t("understood"),
                secondaryAction: () => {
                    fluentPopupManager.close();
                }
            }
        });
        soundsUX('MBF_NotificationError');
    } finally {
        startingNetwork = false;
        if (requestedPlugin && window.PluginAccount.find(requestedPlugin)?.enabled) {
            const id = requestedPlugin;
            requestedPlugin = null;
            void softSwitchNetwork(id);
        } else {
            switchToQueuedNetwork();
        }
    }
});

// Official networks: the packs shipped with the application. The start uses the copy validated during the previous
// visit (no request on the start path); the packs are revalidated a few seconds later in the background (single
// low-priority request) and a changed network document replaces its network live. Without a copy (first start),
// the packs are requested at once, through the bundle preloaded by index.html.
const officialNetworks = new Map();
let officialPacksState = { packs: [], entries: [], defaultNetwork: NetworkPlugins.DEFAULT_NETWORK };
function applyOfficialPacks(packs) {
    const entries = NetworkPacks.officialEntries(packs);
    officialNetworks.clear();
    for (const entry of entries) officialNetworks.set(entry.id, entry);
    for (const pack of packs) {
        for (const problem of pack.problems) console.warn('Pack ' + pack.id + ' - ' + problem.path + ' : ' + problem.message);
    }
    const preferred = packs.map(pack => pack.defaultNetwork).find(id => officialNetworks.has(id));
    officialPacksState = { packs, entries, defaultNetwork: preferred || entries[0]?.id || NetworkPlugins.DEFAULT_NETWORK };
    return officialPacksState;
}
const officialPacksRequest = NetworkPacks.loadOfficial({ preferSnapshot: true }).then(async ({ packs, fromSnapshot, refresh }) => {
    if (fromSnapshot && !refresh) console.warn('Réseaux officiels lus depuis la dernière copie valide');
    applyOfficialPacks(packs);
    // A copy older than the start network (written before it joined the pack): revalidated before the start, so the
    // network is not replaced by the default one.
    if (refresh && !officialNetworks.has(window.ACTIVE_NETWORK) && !NetworkPlugins.customId(window.ACTIVE_NETWORK)) {
        try {
            const { packs: fresh, changed } = await refresh();
            if (changed) applyOfficialPacks(fresh);
        } catch (error) { console.warn('Revalidation des réseaux officiels impossible', error); }
        return officialPacksState;
    }
    // The revalidation waits until the first vehicles had time to load: it never competes with them.
    if (refresh) setTimeout(() => requestIdleCallback(() => refresh().then(({ packs: fresh, changed }) => {
        if (!changed) return;
        applyOfficialPacks(fresh);
        if (networkManager) registerMapNetworks();
    }).catch(error => console.warn('Revalidation des réseaux officiels impossible', error)), { timeout: 5000 }), 4000);
    return officialPacksState;
}).catch(error => {
    console.warn('Réseaux officiels indisponibles', error);
    return officialPacksState;
});

function loadOfficialPacks() {
    return officialPacksRequest;
}

function officialEntry(id) {
    return officialNetworks.get(id) || null;
}


// Networks chosen recently on this device, most recent first (identifiers only).
const recentNetworksKey = 'mbfRecentNetworks';
function recentNetworkIds() {
    try {
        const ids = JSON.parse(localStorage.getItem(recentNetworksKey) || '[]');
        return Array.isArray(ids) ? ids.filter(id => NetworkPlugins.networkId(id)).slice(0, 6) : [];
    } catch { return []; }
}
function rememberRecentNetwork(id) {
    try { localStorage.setItem(recentNetworksKey, JSON.stringify([id, ...recentNetworkIds().filter(other => other !== id)].slice(0, 6))); }
    catch { /* Kept for this window only. */ }
}
// Used by the pack installation screen to point out community networks that reuse an official identifier.
window.officialNetworkIds = () => [...officialNetworks.keys()];

function selectNetwork(networkId) {
    requestedPlugin = null;
    closeNetworkSwitcher();
    void softSwitchNetwork(networkId);
}

let queuedNetworkSwitch;
function _updateNetworkChromeForSwitch(newId) {
    // Update favicon / apple-touch-icon to new network's logo
    const apple = document.querySelector('link[rel="apple-touch-icon"]');
    const official = officialEntry(newId);
    const generic = NetworkPlugins.customId(newId) || !!official?.catalog;
    const logo = official?.logo || (generic ? '../src/logo.png' : 'networks/' + newId + '/src/logo.png');
    if (apple) apple.href = logo;
    const favicon = document.querySelector('link[rel="icon"]');
    if (favicon) favicon.href = logo;

    // Refresh the loading-screen logo.
    const logoscr = document.getElementById('logoscr');
    if (logoscr) logoscr.src = official?.logoWhite || (generic ? '../src/logow.png' : 'networks/' + newId + '/src/whitelogo.png');
}

async function softSwitchNetwork(id, fromHistory = false, refresh = false) {
    if (!NetworkPlugins.networkId(id)) return;
    if (!networkManager || startingNetwork) {
        queuedNetworkSwitch = { id, fromHistory, refresh };
        return;
    }
    const entry = requireEnabledNetwork(id);
    if (!entry) return;
    rememberRecentNetwork(id);
    mapVisitNetwork = id;
    if (refresh) networkManager.refresh();
    if (!fromHistory) {
        const url = new URL(location.href);
        url.searchParams.set('network', id);
        url.searchParams.delete('vehicle');
        history.pushState({ network: id }, '', url);
    }
    if (entry.location) {
        const { latitude, longitude, zoom } = entry.location;
        map.setView([latitude, longitude], Math.max(11, zoom));
    } else if (entry.clusters?.length) {
        map.fitBounds(L.latLngBounds(entry.clusters.map(stop => [stop.lat, stop.lon])), { padding: [24, 24], maxZoom: 14 });
    } else {
        explicitNetwork = id;
        networkManager.pin('networkJump', id);
    }
    updateMapNetworkContext();
}

function switchToQueuedNetwork() {
    if (!queuedNetworkSwitch) return;
    const { id, fromHistory, refresh } = queuedNetworkSwitch;
    queuedNetworkSwitch = null;
    void softSwitchNetwork(id, fromHistory, refresh);
}
window.softSwitchNetwork = softSwitchNetwork;
history.replaceState({ ...history.state, network: window.ACTIVE_NETWORK }, '', location.href);
window.addEventListener('popstate', event => {
    const network = event.state?.network || new URLSearchParams(location.search).get('network');
    if (network) void softSwitchNetwork(network, true);
});

function _hexToRgb(hex) {
    if (!hex) return null;
    let m = hex.replace('#', '').trim();
    if (m.length === 3) m = m.split('').map(c => c + c).join('');
    if (m.length === 8) m = m.slice(0, 6); // strip alpha
    if (!/^[0-9a-f]{6}$/i.test(m)) return null;
    return {
        r: parseInt(m.slice(0, 2), 16),
        g: parseInt(m.slice(2, 4), 16),
        b: parseInt(m.slice(4, 6), 16)
    };
}

function _shadeHex(hex, percent) {
    const rgb = _hexToRgb(hex);
    if (!rgb) return hex;
    const adjust = (v) => {
        const t = percent < 0 ? 0 : 255;
        const p = Math.abs(percent) / 100;
        return Math.round((t - v) * p + v);
    };
    const toHex = (v) => v.toString(16).padStart(2, '0');
    return '#' + toHex(adjust(rgb.r)) + toHex(adjust(rgb.g)) + toHex(adjust(rgb.b));
}

function _applyAccentToModal(rootEl, accentHex) {
    if (!rootEl) return;
    const safe = accentHex || window.colorbkg || '#00509b';
    const dark = _shadeHex(safe, -25);
    const rgb  = _hexToRgb(safe) || { r: 0, g: 80, b: 155 };
    rootEl.style.setProperty('--ns-accent',         safe);
    rootEl.style.setProperty('--ns-accent-dark',    dark);
    rootEl.style.setProperty('--ns-accent-soft',    `rgba(${rgb.r},${rgb.g},${rgb.b},0.12)`);
    rootEl.style.setProperty('--ns-accent-softer', `rgba(${rgb.r},${rgb.g},${rgb.b},0.04)`);
}

let networkSettingsView;
const networkLabels = {
    vehiclesInService: 'Véhicules en service', myNetworks: 'Mes réseaux', noEnabled: 'Aucun réseau activé. Gérez vos réseaux pour les afficher.',
    zoomForNetworks: 'Zoomez pour consulter les véhicules et les horaires.', networksDisabled: 'Les réseaux de cette zone sont désactivés.',
    noNetworkHere: 'Aucun réseau ne dessert cette zone.', networkLoading: 'Chargement des données…',
    networkUnavailable: 'Données momentanément indisponibles', noVehiclesHere: 'Aucun véhicule en service dans cette zone.',
    networkSearch: 'Rechercher un réseau, une ville ou un exploitant', recentNetworks: 'Récents', nearbyNetworks: 'À proximité',
    catalogNetworks: 'Catalogue', capabilityGps: 'GPS', capabilityEstimated: 'Position estimée', capabilityRealtime: 'Horaires temps réel',
    capabilityStatic: 'Horaires théoriques',
    estimatedPositionHint: 'Ce réseau ne publie pas la position de ses véhicules : elle est déduite des horaires (et des retards annoncés quand le réseau les publie).',
    sectorVehicle: 'véhicule en service', sectorVehicles: 'véhicules en service',
    sectorEstimated: 'positions estimées', sectorZoom: 'Afficher les véhicules de ce réseau',
    refineNetworkSearch: 'D’autres réseaux correspondent : précisez la recherche.'
};
function networkText(key) {
    return i18n.translations?.[key] || networkLabels[key] || key;
}
const normalizedSearch = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
// Searchable text of a network (name, places, operator), computed once per network description.
const networkSearchTexts = new WeakMap();
function networkSearchText(entry) {
    let text = networkSearchTexts.get(entry);
    if (text === undefined) {
        const network = entry.document?.network || {};
        const catalog = entry.catalog || {};
        text = normalizedSearch([entry.name, entry.region, network.city, network.area, network.region, catalog.city, catalog.town,
            catalog.operator, catalog.regionName, catalog.countryName].filter(Boolean).join(' '));
        networkSearchTexts.set(entry, text);
    }
    return text;
}

function contextMessage(view = 'map') {
    if (!networkManager) return 'Chargement des réseaux…';
    const { wide, area, networks, enabled } = networkManager.context;
    if (!enabled) return networkText('noEnabled');
    if (wide) return networkText('zoomForNetworks');
    if (!networks.length) {
        if (networkManager.context.discovering) return networkText('networkLoading');
        return networkText(area.length ? 'networksDisabled' : 'noNetworkHere');
    }
    if (view !== 'map') {
        const failed = networks.filter(entry => entry.errors.size);
        if (failed.length) return networkText('networkUnavailable') + ' · ' + failed.map(entry => entry.name).join(', ');
    }
    if (networks.some(entry => (!entry.core && !entry.errors.has('core')) ||
        (view === 'vehicles' && entry.source?.available('vehpos') && !entry.positions))) {
        return networkText('networkLoading');
    }
    if (view === 'vehicles' && ![...markerPool.active.values()].some(marker => visibleNetworkIds.has(marker._network))) {
        return networkText('noVehiclesHere');
    }
    return '';
}

function refreshAlertDemand() {
    if (!networkManager) return;
    const entries = new Set();
    if (openVehicleMarker) entries.add(openVehicleMarker._network);
    networkManager.observeAlerts([...entries]);
}

function updateVehicleAlert(marker, now = Date.now() / 1000) {
    const label = marker.getPopup()?.getElement()?.querySelector('.vehicle-service-alert');
    if (!label) return;
    const entry = networkManager.entries.get(marker._network);
    const trip = marker.vehicleData?.trip;
    const stops = new Set(marker._resolvedJourney.journey.stops.map(stop => stop.stopId));
    const alerts = Transit.activeServiceAlerts(entry?.serviceAlerts, now).filter(([, alert]) =>
        alert.informedEntity?.some(target =>
            (!target.routeId || target.routeId === rawId(marker.line)) &&
            (!target.trip?.tripId || target.trip.tripId === rawId(trip?.tripId)) &&
            (!target.trip?.routeId || target.trip.routeId === rawId(marker.line)) &&
            (!target.stopId || stops.has(target.stopId)) &&
            (target.routeId || target.trip || target.stopId)));
    const titles = alerts.map(([, alert]) => Transit.localizedAlertText(alert.headerText, i18n.currentLang)).filter(Boolean);
    const text = titles.join(' · ');
    if (label.textContent !== text) label.textContent = text;
    label.hidden = !titles.length;
}

function contextualDetailNetwork(alerts = false) {
    if (!networkManager) return;
    const preferred = networkManager.entries.get(mapVisitNetwork || window.ACTIVE_NETWORK);
    const nearby = networkManager.context.networks;
    if (!nearby.length && preferred && networkManager.enabled(preferred)) return preferred;

    let candidates = nearby.length ? nearby : [...networkManager.entries.values()].filter(networkManager.enabled);
    if (alerts) {
        const withAlerts = candidates.filter(entry => entry.alerts);
        if (withAlerts.length) candidates = withAlerts;
    }
    if (candidates.includes(preferred)) return preferred;
    let nearest, distance = Infinity;
    for (const entry of candidates) {
        const candidate = entry.location ? distanceToNetwork(entry) : Infinity;
        if (!nearest || candidate < distance) {
            nearest = entry;
            distance = candidate;
        }
    }
    return nearest;
}

async function closeNetworkSwitcher() {
    const dialog = document.getElementById('network-switcher-overlay');
    if (!dialog?.open || dialog.classList.contains('is-closing')) return;
    dialog.classList.replace('is-visible', 'is-closing');
    const transition = dialog.getAnimations?.().find(animation => animation.transitionProperty === 'transform');
    await transition?.finished.catch(() => {});
    if (dialog.open) dialog.close();
}

const changingPlugins = new Set();
async function setNetworkActivation(entries, value) {
    networkManager.setOfficial(entries.filter(entry => !entry.plugin).map(entry => entry.id), value);
    const account = window.PluginAccount;
    const synced = () => account.state.status === 'ready';
    const changes = entries.filter(entry => entry.record && synced(entry) &&
        !changingPlugins.has(entry.id) && networkManager.enabled(entry) !== value);
    for (const entry of changes) {
        changingPlugins.add(entry.id);
        networkManager.setCustom(entry.id, value);
    }
    // The networks of one community pack change in a single account transaction.
    const operations = [];
    const packs = new Map();
    for (const entry of changes) {
        const pack = entry.record.pack;
        if (!pack) operations.push([[entry], () => account.change(entry.record, value)]);
        else if (packs.has(pack)) packs.get(pack).push(entry);
        else packs.set(pack, [entry]);
    }
    for (const [pack, group] of packs) {
        operations.push([group, () => account.setPackNetworks(pack, group.map(entry => entry.plugin.id), value)]);
    }
    await Promise.all(operations.map(async ([group, run]) => {
        try { await run(); }
        catch (error) {
            for (const entry of group) networkManager.setCustom(entry.id, undefined);
            toastBottomRight?.error?.(error.message);
        } finally {
            for (const entry of group) changingPlugins.delete(entry.id);
            networkSettingsView?.();
        }
    }));
}

function openNetworkSwitcher() {
    if (!networkManager || document.getElementById('network-switcher-overlay')) return;
    const dialog = document.createElement('dialog');
    dialog.id = 'network-switcher-overlay';
    dialog.className = 'ns-modal network-settings';
    _applyAccentToModal(dialog, window.colorbkg);
    dialog.setAttribute('aria-labelledby', 'network-settings-title');

    const header = document.createElement('header');
    header.className = 'network-settings-header';
    const titleRow = document.createElement('div');
    titleRow.className = 'network-settings-title-row';
    const heading = document.createElement('h2');
    heading.id = 'network-settings-title';
    heading.textContent = networkText('myNetworks');
    const button = (label, action) => {
        const element = document.createElement('button');
        element.type = 'button';
        element.className = 'network-settings-button ripple-container';
        element.textContent = label;
        element.onclick = action;
        return element;
    };
    const close = button('✕', closeNetworkSwitcher);
    close.classList.add('network-settings-close');
    close.setAttribute('aria-label', 'Fermer');
    titleRow.append(heading, close);

    const search = document.createElement('input');
    search.type = 'search';
    search.placeholder = networkText('networkSearch');
    search.setAttribute('aria-label', search.placeholder);

    const actions = document.createElement('div');
    actions.className = 'network-settings-actions';
    actions.append(button('Tout activer', () => setNetworkActivation([...networkManager.entries.values()], true)),
        button('Tout désactiver', () => setNetworkActivation([...networkManager.entries.values()], false)));
    header.append(titleRow, search, actions);

    const body = document.createElement('div');
    body.className = 'network-settings-body';
    const empty = document.createElement('p');
    empty.className = 'network-settings-empty';
    empty.setAttribute('role', 'status');
    empty.textContent = 'Aucun réseau trouvé.';
    const more = document.createElement('p');
    more.className = 'network-settings-empty';
    more.textContent = networkText('refineNetworkSearch');

    const footer = document.createElement('footer');
    footer.className = 'network-settings-footer';
    footer.append(button('Gérer les packs et réseaux personnalisés', async () => {
        await closeNetworkSwitcher();
        NetworkStudio.open();
    }));
    dialog.append(header, body, footer);

    function createSwitch(label, onChange, tristate = false) {
        const switchControl = document.createElement('label');
        switchControl.className = 'network-settings-switch';
        const toggle = document.createElement('input');
        toggle.type = 'checkbox';
        // A pack can be partly enabled: it keeps the native checkbox role, which exposes the mixed state.
        if (!tristate) toggle.setAttribute('role', 'switch');
        toggle.setAttribute('aria-label', label);
        toggle.onchange = onChange;
        const track = document.createElement('span');
        track.className = 'network-settings-switch-track';
        track.setAttribute('aria-hidden', 'true');
        switchControl.append(toggle, track);
        return { switchControl, toggle };
    }

    function createRow(entry) {
        const row = document.createElement('div');
        row.className = 'network-setting-row';
        const logo = entry.plugin ? NetworkStudio.badge(entry.plugin) : document.createElement('img');
        if (entry.logo) {
            logo.className = 'network-settings-logo';
            logo.alt = '';
            logo.width = logo.height = 34;
            logo.loading = 'lazy';
            logo.src = entry.logo;
            logo.onerror = () => { logo.hidden = true; };
        }
        if (entry.logo || entry.plugin) row.append(logo);

        const identity = document.createElement('div');
        identity.className = 'network-settings-identity';
        const name = document.createElement('strong');
        name.textContent = entry.name;
        identity.append(name);
        if (entry.region) {
            const region = document.createElement('small');
            region.textContent = entry.region;
            identity.append(region);
        }
        if (entry.catalog) {
            // What the network actually provides: GPS positions, estimated positions, real-time or planned timetables.
            const { location, realtime, level } = entry.catalog;
            const capabilities = document.createElement('span');
            capabilities.className = 'network-capabilities';
            const badges = [];
            if (location === 'gps') badges.push(['gps', networkText('capabilityGps')]);
            else if (location === 'estimated') badges.push(['estimated', networkText('capabilityEstimated')]);
            if (realtime) badges.push(['realtime', networkText('capabilityRealtime')]);
            if (level === 'D' && !realtime) badges.push(['static', networkText('capabilityStatic')]);
            for (const [key, label] of badges) {
                const badge = document.createElement('span');
                badge.className = 'network-pack-badge';
                badge.dataset.capability = key;
                badge.textContent = label;
                capabilities.append(badge);
            }
            if (badges.length) identity.append(capabilities);
        }

        const center = button('Centrer', () => selectNetwork(entry.id));
        center.setAttribute('aria-label', 'Centrer sur ' + entry.name);

        const { switchControl, toggle } = createSwitch('Afficher ' + entry.name, () => {
            const current = networkManager.entries.get(entry.id);
            if (current) void setNetworkActivation([current], toggle.checked);
        });
        toggle.dataset.network = entry.id;
        row.append(identity, center, switchControl);
        return { row, center, toggle, text: networkSearchText(entry) };
    }

    // Packs are folded by default; the networks a user unfolds stay unfolded on this device.
    const expandedKey = 'mbfExpandedPacks';
    let expanded;
    try { expanded = new Set(JSON.parse(localStorage.getItem(expandedKey) || '[]')); } catch { expanded = new Set(); }
    const saveExpanded = () => {
        try { localStorage.setItem(expandedKey, JSON.stringify([...expanded])); } catch { /* Kept for this window only. */ }
    };
    function createPack(pack, entries, { lazy = false, label = pack.name } = {}) {
        const section = document.createElement('section');
        section.className = 'network-pack';
        section.dataset.pack = pack.key;
        const headerRow = document.createElement('div');
        headerRow.className = 'network-pack-header';
        const expander = document.createElement('button');
        expander.type = 'button';
        expander.className = 'network-pack-expander ripple-container';
        const list = document.createElement('div');
        list.className = 'network-pack-networks';
        list.id = 'network-pack-' + Math.random().toString(36).slice(2);
        expander.setAttribute('aria-controls', list.id);
        const chevron = document.createElement('span');
        chevron.className = 'network-pack-chevron';
        chevron.setAttribute('aria-hidden', 'true');
        chevron.textContent = '▶';
        const identity = document.createElement('span');
        identity.className = 'network-settings-identity';
        const nameRow = document.createElement('span');
        nameRow.className = 'network-pack-name';
        const name = document.createElement('strong');
        name.textContent = label;
        const badge = document.createElement('span');
        badge.className = 'network-pack-badge';
        badge.dataset.official = String(pack.official);
        badge.textContent = pack.official ? 'Officiel' : 'Communautaire';
        nameRow.append(name, badge);
        const count = document.createElement('small');
        identity.append(nameRow, count);
        expander.append(chevron);
        if (pack.icon) {
            const icon = document.createElement('img');
            icon.className = 'network-settings-logo';
            icon.alt = '';
            icon.width = icon.height = 34;
            icon.loading = 'lazy';
            icon.referrerPolicy = 'no-referrer';
            icon.src = pack.icon;
            icon.onerror = () => { icon.hidden = true; };
            expander.append(icon);
        }
        expander.append(identity);
        expander.onclick = () => {
            if (search.value.trim()) return;
            if (expanded.has(pack.key)) expanded.delete(pack.key); else expanded.add(pack.key);
            saveExpanded();
            networkSettingsView();
        };

        const info = document.createElement('div');
        info.className = 'network-pack-info';
        info.hidden = true;
        info.id = list.id + '-info';
        const details = [
            pack.official ? 'Pack officiel fourni avec My Bus Finder.' : 'Pack communautaire installé sur cet appareil.',
            pack.description, pack.author && 'Auteur déclaré · ' + pack.author, pack.version && 'Version ' + pack.version, entries.length + ' réseau' + (entries.length > 1 ? 'x' : '')
        ].filter(Boolean);
        for (const text of details) {
            const line = document.createElement('p');
            line.textContent = text;
            info.append(line);
        }
        if (pack.homepage) {
            const link = document.createElement('a');
            link.href = pack.homepage;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.referrerPolicy = 'no-referrer';
            link.textContent = 'Site du pack';
            info.append(link);
        }
        const infoButton = button('i', () => {
            info.hidden = !info.hidden;
            infoButton.setAttribute('aria-expanded', String(!info.hidden));
        });
        infoButton.setAttribute('aria-expanded', 'false');
        infoButton.setAttribute('aria-controls', info.id);
        infoButton.setAttribute('aria-label', 'Informations sur ' + pack.name);
        infoButton.title = 'Informations';
        infoButton.classList.add('network-pack-info-button');
        const { switchControl, toggle } = createSwitch('Activer le pack ' + pack.name, () => {
            const current = entries.map(entry => networkManager.entries.get(entry.id)).filter(Boolean);
            // From a partial state the pack switch turns every network on, as the checkbox becomes checked.
            void setNetworkActivation(current, toggle.checked);
        }, true);
        headerRow.append(expander, infoButton, switchControl);
        const rows = lazy ? [] : entries.map(entry => createRow(entry));
        for (const { row } of rows) list.append(row);
        section.append(headerRow, info, list);
        const rowsById = new Map(rows.map(row => [row.toggle.dataset.network, row]));
        // Rows of a lazy pack, created on first display and kept in the members' order.
        const materialize = members => {
            let created = false;
            for (const entry of members) {
                if (rowsById.has(entry.id)) continue;
                const row = createRow(entry);
                rowsById.set(entry.id, row);
                rows.push(row);
                created = true;
            }
            if (created) list.append(...entries.filter(entry => rowsById.has(entry.id)).map(entry => rowsById.get(entry.id).row));
        };
        return { section, pack, rows, rowsById, entries, lazy, materialize, expander, count, toggle,
            text: normalizedSearch(pack.name + ' ' + (pack.region || '')), list };
    }

    // Quick access: the networks chosen recently and the nearest ones (from the position already shown on the map, or
    // the map centre; never a new location request).
    function quickSections(entries) {
        const usable = entries.filter(entry => entry.location);
        const recent = recentNetworkIds().map(id => networkManager.entries.get(id)).filter(Boolean);
        const origin = locationCircle?.getLatLng() || map.getCenter();
        const nearby = usable.filter(entry => !recent.includes(entry))
            .map(entry => [entry, origin.distanceTo([entry.location.latitude, entry.location.longitude])])
            .filter(([, distance]) => distance < 60000).sort((a, b) => a[1] - b[1]).slice(0, 5).map(([entry]) => entry);
        const out = [];
        for (const [label, group] of [[networkText('recentNetworks'), recent], [networkText('nearbyNetworks'), nearby]]) {
            if (!group.length) continue;
            const section = document.createElement('section');
            const title = document.createElement('h3');
            title.textContent = label;
            const rows = group.map(entry => createRow(entry));
            section.append(title, ...rows.map(({ row }) => row));
            out.push({ section, rows });
        }
        return out;
    }

    let catalogue;
    let sections = [];
    let quick = [];
    const catalogLimit = 60;
    networkSettingsView = () => {
        const entries = [...networkManager.entries.values()];
        const signature = JSON.stringify(entries.map(({ id, name, region, logo, plugin, pack, catalog }) => catalog ? [id, name, region] :
            [id, name, region, logo, plugin?.network.logo, plugin?.network.shortName,
                plugin?.network.defaultColor, plugin?.network.defaultTextColor, pack?.key, pack?.name, pack?.version, pack?.description]));
        if (signature !== catalogue) {
            const focused = body.contains(document.activeElement) ? document.activeElement.dataset.network : null;
            catalogue = signature;
            sections = [];
            body.replaceChildren();
            quick = quickSections(entries);
            for (const { section } of quick) body.append(section);
            const groups = [
                ['Packs officiels', entries.filter(entry => entry.pack?.official)],
                ['Packs communautaires', entries.filter(entry => entry.pack && !entry.pack.official)],
                ['Réseaux individuels', entries.filter(entry => !entry.pack)]
            ];
            for (const [label, group] of groups) {
                if (!group.length) continue;
                const section = document.createElement('section');
                const title = document.createElement('h3');
                title.textContent = label;
                section.append(title);
                const packs = [];
                const loose = [];
                const byPack = new Map();
                for (const entry of group) {
                    if (!entry.pack) { loose.push(entry); continue; }
                    if (!byPack.has(entry.pack.key)) byPack.set(entry.pack.key, { pack: entry.pack, entries: [] });
                    byPack.get(entry.pack.key).entries.push(entry);
                }
                for (const { pack, entries: members } of byPack.values()) {
                    // A large pack (the official one, with the generated networks) creates its rows only when shown.
                    const item = createPack(pack, members, { lazy: members.length > catalogLimit });
                    section.append(item.section);
                    packs.push(item);
                }
                const rows = loose.map(entry => createRow(entry));
                for (const { row } of rows) section.append(row);
                body.append(section);
                sections.push({ section, packs, rows });
            }
            body.append(empty, more);
            if (focused) body.querySelector(`[data-network="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
        }

        const query = normalizedSearch(search.value);
        const account = window.PluginAccount.state;
        let hasMatch = false;
        let catalogShown = 0;
        let truncated = false;
        for (const { section, rows } of quick) {
            section.hidden = !!query;
            if (!query) for (const row of rows) updateRow(row, true);
        }
        function updateRow({ row, center, toggle, text }, forced) {
            const entry = networkManager.entries.get(toggle.dataset.network);
            const match = forced || text.includes(query);
            row.hidden = !match;
            toggle.checked = networkManager.enabled(entry);
            const synced = account.status === 'ready';
            toggle.disabled = !!entry.record && (!synced || changingPlugins.has(entry.id));
            center.disabled = !toggle.checked;
            return { match, enabled: toggle.checked, disabled: toggle.disabled };
        }
        const updateLazyPack = item => {
            // Counted over every member; rows only for the members on display (unfolded, or matched within the limit).
            let enabled = 0;
            for (const entry of item.entries) if (networkManager.enabled(networkManager.entries.get(entry.id) || entry)) enabled++;
            let shown = [];
            if (query) {
                const matched = item.text.includes(query) ? item.entries : item.entries.filter(entry => networkSearchText(entry).includes(query));
                shown = matched.slice(0, Math.max(0, catalogLimit - catalogShown));
                truncated ||= shown.length < matched.length;
                catalogShown += shown.length;
            } else if (expanded.has(item.pack.key)) shown = item.entries;
            item.materialize(shown);
            const visible = new Set(shown.map(entry => entry.id));
            for (const [id, row] of item.rowsById) {
                if (visible.has(id)) updateRow(row, true);
                else row.row.hidden = true;
            }
            const total = item.entries.length;
            item.section.hidden = !!query && !shown.length;
            const open = query ? shown.length > 0 : expanded.has(item.pack.key);
            item.expander.setAttribute('aria-expanded', String(open));
            item.list.hidden = !open;
            const label = enabled + ' réseau' + (enabled > 1 ? 'x' : '') + ' activé' + (enabled > 1 ? 's' : '') + ' sur ' + total;
            if (item.count.textContent !== label) item.count.textContent = label;
            item.toggle.checked = enabled === total;
            item.toggle.indeterminate = enabled > 0 && enabled < total;
            return !item.section.hidden;
        };
        for (const { section, packs, rows } of sections) {
            let groupMatches = false;
            for (const item of packs) {
                if (item.lazy) {
                    groupMatches = updateLazyPack(item) || groupMatches;
                    continue;
                }
                const packMatches = !!query && item.text.includes(query);
                let enabled = 0, disabled = false, matches = false;
                for (const row of item.rows) {
                    const state = updateRow(row, packMatches || !query);
                    matches ||= state.match;
                    disabled ||= state.disabled;
                    if (state.enabled) enabled++;
                }
                const total = item.rows.length;
                item.section.hidden = !matches;
                const open = query ? matches : expanded.has(item.pack.key);
                item.expander.setAttribute('aria-expanded', String(open));
                item.list.hidden = !open;
                const label = enabled + ' réseau' + (enabled > 1 ? 'x' : '') + ' activé' + (enabled > 1 ? 's' : '') + ' sur ' + total;
                if (item.count.textContent !== label) item.count.textContent = label;
                item.toggle.checked = enabled === total;
                item.toggle.indeterminate = enabled > 0 && enabled < total;
                item.toggle.disabled = disabled;
                groupMatches ||= matches;
            }
            for (const row of rows) groupMatches = updateRow(row, false).match || groupMatches;
            section.hidden = !groupMatches;
            hasMatch ||= groupMatches;
        }
        empty.hidden = hasMatch;
        more.hidden = !truncated;
    };
    search.oninput = networkSettingsView;
    dialog.addEventListener('close', () => { networkSettingsView = null; dialog.remove(); }, { once: true });
    dialog.addEventListener('cancel', event => {
        event.preventDefault();
        void closeNetworkSwitcher();
    });
    let pressedBackdrop = false;
    dialog.addEventListener('pointerdown', event => { pressedBackdrop = event.target === dialog; });
    dialog.addEventListener('click', event => {
        if (pressedBackdrop && event.target === dialog) void closeNetworkSwitcher();
    });
    document.body.append(dialog);
    networkSettingsView();
    dialog.showModal();
    // Establish the initial styles after the dialog enters the top layer.
    dialog.getBoundingClientRect();
    dialog.classList.add('is-visible');
}

window.openNetworkSwitcher  = openNetworkSwitcher;
window.closeNetworkSwitcher = closeNetworkSwitcher;
window.selectNetwork        = selectNetwork;


const BottomSheet = (() => {
    const COLLAPSE_VEL   = 0.45;
    const DRAG_THRESHOLD = 10; 
    const HINT_SWIPE_ZONE_HEIGHT = 44;

    let sheetEl, contentEl, handleZoneEl, handleBarEl, dragFillEl, dragFillHintEl;
    let fillMotionFrame = null;
    let hintPointerId = null;
    let hintStartX = 0;
    let hintStartY = 0;
    let isExpanded   = false;
    let isFullscreen = false;

    let dragMode = null; 
    let dragStartX = 0, dragStartY = 0;
    let lastY = 0, lastTime = 0;
    let velocity = 0;
    let activePointerId = null;

    function _injectFullscreenStyles() {
        if (document.getElementById('bs-fullscreen-styles')) return;
        const style = document.createElement('style');
        style.id = 'bs-fullscreen-styles';
        style.textContent = `
            #bottom-sheet {
                transition: transform 0.6s cubic-bezier(0.25, 1.5, 0.5, 1),
                            opacity 0.4s ease,
                            filter 0.45s ease,
                            background 0.5s ease,
                            backdrop-filter 0.6s ease,
                            -webkit-backdrop-filter 0.6s ease,
                            max-height 0.6s cubic-bezier(0.25, 1.5, 0.5, 1),
                            width 0.5s cubic-bezier(0.32, 0.72, 0, 1),
                            max-width 0.5s cubic-bezier(0.32, 0.72, 0, 1),
                            height 0.5s cubic-bezier(0.32, 0.72, 0, 1),
                            left 0.5s cubic-bezier(0.32, 0.72, 0, 1),
                            border-radius 0.45s ease;
            }
            #bottom-sheet.bs-fullscreen {
                width: 100%;
                max-width: 100%;
                height: 100%;
                max-height: 100%;
                border-radius: 0;
                background: rgba(37, 37, 37, 0.72);
                backdrop-filter: blur(18px) saturate(160%);
                -webkit-backdrop-filter: blur(18px) saturate(160%);
                bottom: 0px;
                left: 50%;
                transform: translate(-50%, 0);
            }

            #bottom-sheet:not(.bs-fullscreen) #bs-content {
                overflow: hidden !important;
            }
            #bottom-sheet:not(.bs-fullscreen) #bs-nearest-stop-scroll,
            #bottom-sheet:not(.bs-fullscreen) #bs-nearest-served-stop-scroll,
            #bottom-sheet:not(.bs-fullscreen) #bs-favorites-list,
            #bottom-sheet:not(.bs-fullscreen) #bs-search-results,
            #bottom-sheet:not(.bs-fullscreen) #bs-stop-view {
                max-height: 200px;
                overflow: hidden !important;
                position: relative;
            }

            #bottom-sheet:not(.bs-fullscreen) .bs-icon-btn {
                transform: translateX(25px);
                opacity: 0;
                filter: blur(8px);
                pointer-events: none;
                transition: all cubic-bezier(0.25, 1.5, 0.5, 1) 0.45s;
            }

            #bottom-sheet.bs-expanded:not(.bs-fullscreen) #bs-nearest-stop-scroll,
            #bottom-sheet.bs-expanded:not(.bs-fullscreen) #bs-nearest-served-stop-scroll,
            #bottom-sheet.bs-expanded:not(.bs-fullscreen) #bs-favorites-list,
            #bottom-sheet.bs-expanded:not(.bs-fullscreen) #bs-search-results,
            #bottom-sheet.bs-expanded:not(.bs-fullscreen) #bs-stop-view {
                -webkit-mask-image: linear-gradient(to bottom, #000 0%, #000 calc(100% - 34px), transparent 100%);
                mask-image: linear-gradient(to bottom, #000 0%, #000 calc(100% - 34px), transparent 100%);
            }

            #bottom-sheet.bs-fullscreen #bs-content {
                max-height: none;
                flex: 1 1 auto;
                overflow-y: auto;
            }
            #bottom-sheet.bs-fullscreen #bs-nearest-stop-scroll,
            #bottom-sheet.bs-fullscreen #bs-nearest-served-stop-scroll,
            #bottom-sheet.bs-fullscreen #bs-favorites-list,
            #bottom-sheet.bs-fullscreen #bs-search-results,
            #bottom-sheet.bs-fullscreen #bs-stop-view {
                max-height: none !important;
                overflow: visible !important;
            }
            #bottom-sheet.bs-fullscreen #bs-nearest-stop-hint,
            #bottom-sheet.bs-fullscreen #bs-nearest-served-stop-hint {
                display: none !important;
            }
        `;
        document.head.appendChild(style);
    }

    function _updateDragFillHint() {
        const key = 'bottomMenuSwipeHint';
        const translation = window.t?.(key);
        if (dragFillHintEl && translation && translation !== key) {
            dragFillHintEl.textContent = translation;
        }
    }

    function _updateDragFill() {
        const bottom = sheetEl.getBoundingClientRect().bottom;
        const gap = Math.max(0, window.innerHeight - bottom);
        dragFillEl.style.height = `${gap + 2}px`;
        return bottom;
    }

    function _onDragFillPointerDown(e) {
        if (isExpanded || isFullscreen || dragMode ||
            (e.pointerType === 'mouse' && e.button !== 0)) return;

        const sheetRect = sheetEl.getBoundingClientRect();
        const gestureZoneTop = sheetRect.bottom - Math.min(HINT_SWIPE_ZONE_HEIGHT, sheetRect.height);
        if (e.clientX < sheetRect.left || e.clientX > sheetRect.right ||
            e.clientY < gestureZoneTop) return;

        hintPointerId = e.pointerId;
        hintStartX = e.clientX;
        hintStartY = e.clientY;
    }

    function _onDragFillPointerMove(e) {
        if (hintPointerId !== e.pointerId) return;

        const dx = e.clientX - hintStartX;
        const dy = e.clientY - hintStartY;
        if (dy <= -DRAG_THRESHOLD && Math.abs(dy) > Math.abs(dx)) {
            dragFillEl.classList.add('bs-show-hint');
            sheetEl.classList.add('bs-hint-active');
        }
    }

    function _onDragFillPointerEnd(e) {
        if (hintPointerId !== e.pointerId) return;
        hintPointerId = null;
        dragFillEl.classList.remove('bs-show-hint');
        sheetEl.classList.remove('bs-hint-active');
    }

    function _clearDragFillHint() {
        hintPointerId = null;
        dragFillEl.classList.remove('bs-show-hint');
        sheetEl.classList.remove('bs-hint-active');
    }

    function _trackSheetMotion() {
        if (fillMotionFrame !== null) cancelAnimationFrame(fillMotionFrame);
        dragFillEl.classList.add('bs-following');
        let previousBottom = null;
        let stableFrames = 0;

        const update = () => {
            fillMotionFrame = null;
            const bottom = _updateDragFill();
            if (sheetEl.classList.contains('bs-dragging')) {
                dragFillEl.classList.remove('bs-following');
                return;
            }

            stableFrames = previousBottom !== null && Math.abs(bottom - previousBottom) < 0.1
                ? stableFrames + 1
                : 0;
            previousBottom = bottom;
            const transitioning = sheetEl.classList.contains('bs-collapsed') &&
                sheetEl.getAnimations?.().some(animation => animation.playState === 'running');
            dragFillEl.classList.toggle('bs-motion-active', transitioning);
            if (transitioning || stableFrames < 2) fillMotionFrame = requestAnimationFrame(update);
            else dragFillEl.classList.remove('bs-following', 'bs-motion-active');
        };

        fillMotionFrame = requestAnimationFrame(update);
    }

    function _resetDragTransform() {
        sheetEl.style.transform = '';
        _updateDragFill();
        _trackSheetMotion();
    }

    function expand() {
        if (!sheetEl) return;
        _clearDragFillHint();
        _refreshBottomSheetFavorites();
        isExpanded = true;
        isFullscreen = false;
        sheetEl.classList.remove('bs-collapsed', 'bs-fullscreen');
        sheetEl.classList.add('bs-expanded');
        handleBarEl.setAttribute('aria-expanded', 'true');
        _resetDragTransform();
        soundsUX('MBF_Popup');
        safeVibrate?.([20]);
    }

    function collapse() {
        if (!sheetEl) return;
        _clearDragFillHint();
        isExpanded = false;
        isFullscreen = false;
        sheetEl.classList.remove('bs-expanded', 'bs-fullscreen');
        sheetEl.classList.add('bs-collapsed');
        handleBarEl.setAttribute('aria-expanded', 'false');
        _resetDragTransform();
        sheetEl.style.height = '';
        if (sheetEl.dataset.stopView === 'true') _restoreBottomSheetTitle({ refresh: false });
        safeVibrate?.([15]);
    }

    function enterFullscreen() {
        if (!sheetEl) return;
        _clearDragFillHint();
        _refreshBottomSheetFavorites();
        isExpanded = true;
        isFullscreen = true;
        sheetEl.classList.remove('bs-collapsed');
        sheetEl.classList.add('bs-expanded', 'bs-fullscreen');
        handleBarEl.setAttribute('aria-expanded', 'true');
        _resetDragTransform();
        if (contentEl) contentEl.style.overflowY = 'auto';
        soundsUX('MBF_Popup');
        safeVibrate?.([25]);
        setStatusBarColor('#252525');
    }

    function exitFullscreen() {
        if (!sheetEl || !isFullscreen) return;
        _clearDragFillHint();
        isFullscreen = false;
        sheetEl.classList.remove('bs-fullscreen');
        _resetDragTransform();
        safeVibrate?.([15]);
        if (window.matchMedia('(prefers-color-scheme: light)').matches) {
            setStatusBarColor('#ffffff');
        } else {
            setStatusBarColor('#000000');
        }
    }

    function toggle() { isExpanded ? collapse() : expand(); }

    function activateHandle() {
        if (isFullscreen) exitFullscreen();
        else toggle();
    }

    function _isInteractiveTarget(target) {
        return !!target.closest(
            'button, a, input, textarea, select, [contenteditable="true"], ' +
            '.fluent-select, .lang-option'
        );
    }

    function _resolveDragEnd(totalDelta) {
        const distance   = Math.abs(totalDelta);
        const fastSwipe  = Math.abs(velocity) > COLLAPSE_VEL;

        if (isFullscreen) {
            if ((totalDelta > 80) || (fastSwipe && velocity > 0)) {
                exitFullscreen();
            } else {
                _resetDragTransform();
            }
            return;
        }

        if (isExpanded) {
            if ((totalDelta < -80) || (fastSwipe && velocity < 0 && distance > 40)) {
                enterFullscreen();
                return;
            }
            if ((totalDelta > 80 && distance > 0) || (fastSwipe && velocity > 0)) {
                collapse();
            } else {
                expand(); // reset
            }
        } else {
            if ((totalDelta < -60) || (fastSwipe && velocity < 0)) {
                expand();
            } else {
                collapse(); // reset 
            }
        }
    }

    function _applyDragTransform(totalDelta) {
        let translateY;

        if (isFullscreen) {
            translateY = Math.max(0, totalDelta);
            if (totalDelta < 0) translateY = totalDelta / 8;
        } else if (isExpanded) {
            translateY = totalDelta;
        } else {
            translateY = totalDelta / 6;
        }
        sheetEl.style.transform = `translate(-50%, ${translateY}px)`;
        _updateDragFill();
    }

    function _onHandlePointerDown(e) {
        if (e.target !== handleBarEl && e.target.closest('button')) return;
        if (e.pointerType === 'mouse' && e.button !== 0) return;

        dragMode = 'handle';
        activePointerId = e.pointerId;
        dragStartX = e.clientX;
        dragStartY = e.clientY;
        lastY = e.clientY;
        lastTime = performance.now();
        velocity = 0;
        sheetEl.classList.add('bs-dragging');
        dragFillEl.classList.toggle('bs-dragging', sheetEl.classList.contains('bs-collapsed'));
        try { handleZoneEl.setPointerCapture(e.pointerId); } catch (_) {}
    }

    function _onHandlePointerMove(e) {
        if (dragMode !== 'handle') return;
        e.preventDefault?.();
        const now = performance.now();
        const dt  = Math.max(1, now - lastTime);
        velocity  = (e.clientY - lastY) / dt;
        lastY = e.clientY;
        lastTime = now;

        _applyDragTransform(e.clientY - dragStartY);
    }

    function _onHandlePointerUp(e) {
        if (dragMode !== 'handle') return;
        sheetEl.classList.remove('bs-dragging');
        dragFillEl.classList.remove('bs-dragging');
        try { handleZoneEl.releasePointerCapture?.(e.pointerId); } catch (_) {}

        const dx = Math.abs(e.clientX - dragStartX);
        const dy = Math.abs(e.clientY - dragStartY);

        if (dx < 5 && dy < 5) {
            _resetDragTransform();
            activateHandle();
        } else {
            _resolveDragEnd(e.clientY - dragStartY);
        }
        dragMode = null;
        activePointerId = null;
    }

    function _onContentPointerDown(e) {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        if (e.target.closest('#bs-handle-zone')) return; // géré par les handlers dédiés
        if (dragMode) return; // un drag est déjà en cours

        dragMode = 'content-watch';
        activePointerId = e.pointerId;
        dragStartX = e.clientX;
        dragStartY = e.clientY;
        lastY = e.clientY;
        lastTime = performance.now();
        velocity = 0;
    }

    function _onContentPointerMove(e) {
        if (dragMode !== 'content-watch' && dragMode !== 'content-active') return;
        if (activePointerId !== null && e.pointerId !== activePointerId) return;

        if (dragMode === 'content-watch') {
            const dy = e.clientY - dragStartY;
            const dx = e.clientX - dragStartX;

            if (Math.abs(dy) < DRAG_THRESHOLD && Math.abs(dx) < DRAG_THRESHOLD) return;

            if (Math.abs(dx) > Math.abs(dy)) { dragMode = null; return; }

            const canScroll = isExpanded && contentEl?.scrollHeight > contentEl?.clientHeight &&
                getComputedStyle(contentEl).overflowY === 'auto';
            if ((isFullscreen || canScroll) && !(contentEl.scrollTop <= 2 && dy > 0)) return;

            dragMode = 'content-active';
            dragStartY = e.clientY;
            lastY = e.clientY;
            lastTime = performance.now();
            velocity = 0;
            sheetEl.classList.add('bs-dragging');
            dragFillEl.classList.toggle('bs-dragging', sheetEl.classList.contains('bs-collapsed'));
            try { sheetEl.setPointerCapture(e.pointerId); } catch (_) {}

            e.preventDefault?.();
            _applyDragTransform(0);
            return;
        }

        e.preventDefault?.();
        const now = performance.now();
        const dt  = Math.max(1, now - lastTime);
        velocity  = (e.clientY - lastY) / dt;
        lastY = e.clientY;
        lastTime = now;

        _applyDragTransform(e.clientY - dragStartY);
    }

    function _onContentPointerUp(e) {
        if (dragMode === 'content-active') {
            if (activePointerId !== null && e.pointerId !== activePointerId) return;
            sheetEl.classList.remove('bs-dragging');
            dragFillEl.classList.remove('bs-dragging');
            try { sheetEl.releasePointerCapture?.(e.pointerId); } catch (_) {}
            _resolveDragEnd(e.clientY - dragStartY);
        }
        dragMode = null;
        activePointerId = null;
    }

    function init() {
        sheetEl      = document.getElementById('bottom-sheet');
        dragFillEl   = document.getElementById('bs-drag-fill');
        dragFillHintEl = document.getElementById('bs-drag-fill-hint');
        contentEl    = document.getElementById('bs-content');
        handleZoneEl = document.getElementById('bs-handle-zone');
        handleBarEl  = handleZoneEl?.querySelector('.bs-handle-bar');

        if (!sheetEl || !handleBarEl) return;
        if (!dragFillEl) {
            dragFillEl = document.createElement('div');
            dragFillEl.id = 'bs-drag-fill';
            sheetEl.before(dragFillEl);
        }
        if (!dragFillHintEl) {
            dragFillHintEl = document.createElement('span');
            dragFillHintEl.id = 'bs-drag-fill-hint';
            dragFillHintEl.setAttribute('data-i18n', 'bottomMenuSwipeHint');
            dragFillHintEl.setAttribute('dir', 'auto');
            dragFillHintEl.textContent = 'Glisser vers le haut pour afficher Dynamic Sheet';
            dragFillEl.append(dragFillHintEl);
        }
        document.addEventListener('translationsLoaded', _updateDragFillHint);
        _updateDragFillHint();

        _injectFullscreenStyles();
        handleBarEl.addEventListener('click', event => {
            // Pointer activation is handled on pointerup.
            if (event.detail === 0) activateHandle();
        });

        handleZoneEl.addEventListener('pointerdown', _onHandlePointerDown);
        handleZoneEl.addEventListener('pointermove', _onHandlePointerMove);
        handleZoneEl.addEventListener('pointerup', _onHandlePointerUp);
        handleZoneEl.addEventListener('pointercancel', _onHandlePointerUp);

        sheetEl.addEventListener('pointerdown', _onContentPointerDown);
        window.addEventListener('pointermove', _onContentPointerMove, { passive: false });
        window.addEventListener('pointerup', _onContentPointerUp);
        window.addEventListener('pointercancel', _onContentPointerUp);
        window.addEventListener('pointerdown', _onDragFillPointerDown, true);
        window.addEventListener('pointermove', _onDragFillPointerMove, true);
        window.addEventListener('pointerup', _onDragFillPointerEnd, true);
        window.addEventListener('pointercancel', _onDragFillPointerEnd, true);
        window.addEventListener('resize', _trackSheetMotion);
        _updateDragFill();
        _trackSheetMotion();
    }

    return {
        init,
        expand,
        collapse,
        toggle,
        enterFullscreen,
        exitFullscreen,
        get expanded() { return isExpanded; },
        get fullscreen() { return isFullscreen; }
    };
})();

function expandBottomSheet()   { BottomSheet.expand(); }
function collapseBottomSheet() { BottomSheet.collapse(); }
window.expandBottomSheet   = expandBottomSheet;
window.collapseBottomSheet = collapseBottomSheet;

function _wireBottomSheetButtons() {
    document.querySelectorAll('#bs-navigation button').forEach(button => {
        button.addEventListener('touchstart', () => safeVibrate(50), { passive: true });
        button.addEventListener('touchend', () => safeVibrate(50), { passive: true });
    });
    ['bs-settings-icon', 'bs-switch-network'].forEach(id => {
        const btn = document.getElementById(id);
        if (!btn) return;
        btn.addEventListener('pointerdown', e => e.stopPropagation());
        btn.addEventListener('touchstart', e => e.stopPropagation(), { passive: true });
    });
    const bsSettings = document.getElementById('bs-settings-icon');
    if (bsSettings) bsSettings.addEventListener('click', () => {
        safeVibrate?.([30], true);
        FluentSettingsMenu?.open?.();
    });

    const bsSearchInput = document.getElementById('bs-search-input');
    const bsSearchClear = document.getElementById('bs-search-clear');
    const bsSearchResults = document.getElementById('bs-search-results');

    if (bsSearchInput) {
        bsSearchInput.addEventListener('input', (e) => {
            const val = e.target.value.trim();
            bsSearchClear.style.display = val ? 'flex' : 'none';
            _bsPerformSearch(val);
        });

        bsSearchInput.addEventListener('focus', () => {
            if (!BottomSheet.expanded) BottomSheet.expand();
        });
    }

    if (bsSearchClear) {
        bsSearchClear.addEventListener('click', () => {
            bsSearchInput.value = '';
            bsSearchClear.style.display = 'none';
            bsSearchResults.style.display = 'none';
            bsSearchInput.focus();
        });
    }

    function _bsPerformSearch(query) {
        if (!query) {
            bsSearchResults.style.display = 'none';
            return;
        }

        const q = normalizedSearch(query);
        const results = [];

        const busResults = MenuManager.getBusIndex()
            .map(item => ({ ...item, score: MenuManager._calculateScore(item, q), type: 'bus' }))
            .filter(item => item.score > 0)
            .sort((a, b) => b.score - a.score)
            .slice(0, 8);
        results.push(...busResults);

        const stopResults = [];
        if (window._stopClusters?.length) {
            window._stopClusters.forEach(cluster => {
                const nameLower = cluster.searchName;
                let score = 0;
                if (nameLower === q)                score = 100;
                else if (nameLower.startsWith(q))   score = 60;
                else if (nameLower.includes(q))     score = 30;
                else {
                    // fuzzy simple
                    let qi = 0;
                    for (const ch of nameLower) {
                        if (ch === q[qi]) qi++;
                        if (qi === q.length) { score = 10; break; }
                    }
                }
                if (score > 0) stopResults.push({ cluster, score, type: 'stop' });
            });
            stopResults.sort((a, b) => b.score - a.score);
            results.push(...stopResults.slice(0, 5));
        }

        if (networkManager) {
            const lines = Object.entries(transitCore.routes).filter(([id, route]) =>
                visibleNetworkIds.has(networkOf(id)) && [rawId(id), route.s, route.l, networkName(networkOf(id))]
                    .some(value => normalizedSearch(value).includes(normalizedSearch(q)))).slice(0, 5);
            lines.forEach(([id, route]) => results.push({ id, route, type: 'line' }));
        }
        if (networkManager) {
            const query = normalizedSearch(q);
            const matches = [...networkManager.entries.values()].filter(entry =>
                networkManager.enabled(entry) && networkSearchText(entry).includes(query)).slice(0, 5);
            matches.forEach(entry => results.push({ entry, type: 'network' }));
        }
        if (!results.length) {
            bsSearchResults.innerHTML = `
                <div style="color:rgba(255,255,255,0.5);text-align:center;
                            padding:16px;font-size:13px;">
                    ${t("no_results")}
                </div>`;
            bsSearchResults.style.display = 'block';
            return;
        }

        const stopItems  = results.filter(r => r.type === 'stop');
        const busItems   = results.filter(r => r.type === 'bus');

        const byLine = new Map();
        const lineItems = results.filter(result => result.type === 'line');
        busItems.forEach(item => {
            if (!byLine.has(item.line)) byLine.set(item.line, []);
            byLine.get(item.line).push(item);
        });

        bsSearchResults.innerHTML = '';
        for (const { entry } of results.filter(item => item.type === 'network')) {
            const row = document.createElement('button');
            row.type = 'button';
            row.className = 'bs-result-item ns-item';
            row.textContent = [entry.name, entry.region].filter(Boolean).join(' · ');
            row.onclick = () => {
                bsSearchInput.value = '';
                bsSearchClear.style.display = 'none';
                bsSearchResults.style.display = 'none';
                void softSwitchNetwork(entry.id);
            };
            bsSearchResults.append(row);
        }
        for (const { id, route } of lineItems) {
            const row = document.createElement('div');
            row.className = 'mbf-search-line';
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'bs-result-item ns-item';
            button.textContent = [route.s || rawId(id), route.l, networkName(networkOf(id))].filter(Boolean).join(' · ');
            button.onclick = () => showUpdatePopup('schedule.html?' + new URLSearchParams({ network: networkOf(id), route: rawId(id) }));
            const favorite = document.createElement('button');
            favorite.type = 'button';
            favorite.className = 'bs-result-item ns-item';
            const paint = () => {
                const selected = favoriteLines.has(id);
                favorite.textContent = selected ? '🌟' : '☆';
                favorite.setAttribute('aria-label', selected ? 'Retirer la ligne des favoris' : 'Ajouter la ligne aux favoris');
            };
            paint();
            favorite.onclick = () => {
                if (!favoriteLines.delete(id)) favoriteLines.add(id);
                const saved = saveFavoriteLines(id);
                paint();
                void saved?.then(paint);
            };
            row.append(button, favorite);
            bsSearchResults.append(row);
        }
        bsSearchResults.style.display = 'block';

        if (stopItems.length) {
            const stopHeader = document.createElement('div');
            stopHeader.style.cssText = `
                font-size:10px; text-transform:uppercase; letter-spacing:0.1em;
                color:rgba(255,255,255,0.4); padding:4px 4px 6px; font-weight:600;`;
            stopHeader.textContent = t("stops");
            bsSearchResults.appendChild(stopHeader);

            stopItems.forEach(({ cluster }) => {
                const item = document.createElement('div');
                item.className = 'bs-result-item ripple-container';
                item.style.cssText = `
                    display:flex; align-items:center; gap:10px;
                    background:rgba(255,255,255,0.09); border-radius:10px;
                    padding:10px 12px; margin-bottom:6px; cursor:pointer;`;

                item.innerHTML = `
                    <div style="width:32px; height:32px; border-radius:10px;
                                background:rgba(255,255,255,0.15); flex-shrink:0;
                                display:flex; align-items:center; justify-content:center;">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none"
                            stroke="rgba(255,255,255,0.85)" stroke-width="2"
                            stroke-linecap="round" stroke-linejoin="round">
                            <circle cx="12" cy="10" r="3"/>
                            <path d="M12 2a8 8 0 0 1 8 8c0 5.25-8 13-8 13S4 15.25 4 10a8 8 0 0 1 8-8z"/>
                        </svg>
                    </div>
                    <div style="flex:1; min-width:0;">
                        <div style="font-size:14px; font-weight:600; color:white;
                                    overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
                            ${escapeTransitHtml(cluster.name)}
                        </div>
                        <div style="font-size:11px; color:rgba(255,255,255,0.45); margin-top:1px;">
                            ${escapeTransitHtml(networkName(cluster.network))} · ${cluster.stopIds.length} quai${cluster.stopIds.length > 1 ? 's' : ''}
                        </div>
                    </div>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none"
                        stroke="rgba(255,255,255,0.3)" stroke-width="2"
                        stroke-linecap="round" stroke-linejoin="round">
                        <polyline points="9 18 15 12 9 6"/>
                    </svg>`;

                item.addEventListener('click', () => {
                    safeVibrate?.([30], true);
                    soundsUX('MBF_Menu_LineSelect');
                    bsSearchInput.value = '';
                    bsSearchClear.style.display = 'none';
                    bsSearchResults.style.display = 'none';

                    map.setView([cluster.lat, cluster.lon], 17);

                    openStopInBottomSheet(cluster.stopIds, cluster.name);
                });

                bsSearchResults.appendChild(item);
            });
        }

        if (byLine.size) {
            if (stopItems.length) {
                const sep = document.createElement('div');
                sep.style.cssText = `height:1px; background:rgba(255,255,255,0.08);
                                    margin:6px 0 10px;`;
                bsSearchResults.appendChild(sep);
            }

            const busHeader = document.createElement('div');
            busHeader.style.cssText = `
                font-size:10px; text-transform:uppercase; letter-spacing:0.1em;
                color:rgba(255,255,255,0.4); padding:4px 4px 6px; font-weight:600;`;
            busHeader.textContent = t("vehicles");
            bsSearchResults.appendChild(busHeader);

            byLine.forEach((items, line) => {
                const color  = lineColors[line] || '#444';
                const lname  = lineName[line] || line;
                const textC  = getTextColor(color);

                const lineEl = document.createElement('div');
                lineEl.style.cssText = `margin-bottom:6px;`;
                lineEl.innerHTML = `
                    <div style="font-size:11px; opacity:0.55; color:white;
                                margin-bottom:4px; padding:0 4px;">
                        ${t('breadcrumb_lines')} ${escapeTransitHtml(lname)} · ${escapeTransitHtml(networkName(networkOf(line)))}
                    </div>`;

                items.slice(0, 3).forEach(item => {
                    const label = (item.vehicleLabel || '').toString()
                        .replace('TCAR:Vehicle::', '').replace(':LOC', '').padStart(3, '0');

                    const vEl = document.createElement('div');
                    vEl.className = 'bs-result-item ripple-container';
                    vEl.style.cssText = `
                        display:flex; align-items:center; gap:10px;
                        background:rgba(255,255,255,0.09); border-radius:10px;
                        padding:8px 10px; margin-bottom:4px; cursor:pointer;`;
                    vEl.innerHTML = `
                        <span style="background:${color}; color:${textC};
                                    padding:2px 8px; border-radius:6px;
                                    font-size:12px; font-weight:600; white-space:nowrap;">
                            ${escapeTransitHtml(lname)}
                        </span>
                        <span style="font-size:12px; font-weight:600; color:white;
                                    min-width:36px;">${escapeTransitHtml(label)}</span>
                        <span style="font-size:12px; color:rgba(255,255,255,0.7);
                                    flex:1; overflow:hidden; text-overflow:ellipsis;
                                    white-space:nowrap;">➜ ${escapeTransitHtml(item.destination)}</span>`;

                    vEl.addEventListener('click', () => {
                        const marker = markerPool?.active?.get(item.parkNumber);
                        if (!marker) return;
                        safeVibrate?.([50, 30, 50], true);
                        soundsUX('MBF_Menu_VehicleSelect');
                        mountVehicleMarker(marker);
                        map.setView(marker.getLatLng(), 15);
                        marker.openPopup();
                        BottomSheet.collapse();
                        bsSearchInput.value = '';
                        bsSearchClear.style.display = 'none';
                        bsSearchResults.style.display = 'none';
                    });

                    lineEl.appendChild(vEl);
                });

                bsSearchResults.appendChild(lineEl);
            });
        }
    }

    const featBus = document.getElementById('bus');
    if (featBus) {
        featBus.addEventListener('click', () => {
            safeVibrate?.([30], true);
            collapseBottomSheet();
        });
    }
    const linkSettings = document.getElementById('settings');
    if (linkSettings) {
        linkSettings.addEventListener('click', () => {
            safeVibrate?.([30], true);
            FluentSettingsMenu?.open?.();
        });
    }
    const linkMbh = document.getElementById('mbh');
    if (linkMbh) {
        linkMbh.addEventListener('click', () => {
            safeVibrate?.([30], true);
            showUpdatePopup('histovec.html?lang=' + (window.i18n ? window.i18n.currentLang : 'fr'));
        });
    }
    const linkSwitch = document.getElementById('bs-switch-network');
    if (linkSwitch) {
        linkSwitch.addEventListener('click', () => {
            safeVibrate?.([30], true);
            openNetworkSwitcher();
        });
    }
}

function _refreshBottomSheetGreeting() {
    const sub = document.getElementById('bs-network-name');
    if (!sub) return;
    const names = networkManager?.context.networks.map(entry => entry.name) || [];
    sub.hidden = names.length < 1;
    const label = names.join(' · ');
    if (sub.textContent !== label) sub.textContent = label;
}

function getFavoriteSchedules() {
    return favoriteNetworkIds().flatMap(id => readFavoriteList('favoriteSchedules', id)
        .filter(item => item?.routeId && item?.stopId)
        .map(item => ({ ...item, network: id, routeId: networkKey(id, item.routeId), stopId: networkKey(id, item.stopId),
            stopIds: Array.isArray(item.stopIds) ? item.stopIds.map(stop => networkKey(id, stop)) : undefined })));
}

function _animateBsHeight(targetHeight, durationMs = 380) {
    const sheet = document.getElementById('bottom-sheet');
    if (!sheet) return;

    const current = sheet.getBoundingClientRect().height;
    const start   = performance.now();

    const ease = t => t < 0.5
        ? 4 * t * t * t
        : 1 - Math.pow(-2 * t + 2, 2) / 2; 

    function frame(now) {
        if (!BottomSheet.expanded || BottomSheet.fullscreen) {
            sheet.style.height = '';
            return;
        }
        const elapsed  = now - start;
        const progress = Math.min(elapsed / durationMs, 1);
        const eased    = ease(progress);
        const h        = current + (targetHeight - current) * eased;

        sheet.style.height = `${h}px`;

        if (progress < 1) {
            requestAnimationFrame(frame);
        } else {
            sheet.style.height = '';
        }
    }

    requestAnimationFrame(frame);
}

function _replaceBottomSheetContent(container, ...children) {
    const scroll = container.closest('#bs-content');
    const top = scroll?.scrollTop;
    const active = document.activeElement;
    const groupKey = container.contains(active) ? active.dataset?.departureGroup : null;
    container.replaceChildren(...children);
    if (groupKey && !active.isConnected) {
        const replacement = [...container.querySelectorAll('.bs-departure-toggle')].find(button =>
            button.dataset.departureGroup === groupKey && !button.hidden);
        replacement?.focus({ preventScroll: true });
    }
    if (scroll && scroll.scrollTop !== top) scroll.scrollTop = top;
}

function _withBsHeightAnimation(fn, threshold = 12) {
    const sheet   = document.getElementById('bottom-sheet');
    const content = document.getElementById('bs-content');
    if (!sheet || !content || !BottomSheet.expanded || BottomSheet.fullscreen) { fn(); return; }

    const before = sheet.getBoundingClientRect().height;

    fn();

    const natural = content.scrollHeight + sheet.getBoundingClientRect().height - content.getBoundingClientRect().height;
    const after   = Math.min(natural, window.innerHeight * 0.88);

    if (Math.abs(after - before) < threshold) return;

    sheet.style.height   = `${before}px`;
    sheet.style.overflow = 'hidden';

    requestAnimationFrame(() => {
        _animateBsHeight(after);
        setTimeout(() => {
            sheet.style.overflow = '';
        }, 400);
    });
}

/**
 * detecte si un routeid est une ligne de nuit (ex: N10, N20, N21…)
 */
function _isNightLine(routeId) {
    const name = lineName[routeId] || rawId(routeId);
    return /^N\d+/i.test(name.trim());
}

/**
 *pr une ligne de jour (ex : 10), retourne le routeid de la ligne de nuit (ex : N10) si elle existe
 */
function _getNightCounterpart(routeId) {
    const dayName = lineName[routeId] || rawId(routeId);
    // cheche dans toutes les lignes connues une ligne dont le nom = N + dayname
    const nightName = 'N' + dayName.trim();
    const found = Object.entries(lineName).find(([rid, lname]) =>
        networkOf(rid) === networkOf(routeId) && lname.trim().toUpperCase() === nightName.toUpperCase()
    );
    return found ? found[0] : null;
}

/**
 * pr une ligne de nuit (ex : N10), retourne le routeId de la ligne de jour (ex : 10)
 */
function _getDayCounterpart(routeId) {
    const nightName = lineName[routeId] || rawId(routeId);
    const match = nightName.match(/^N(\d+)/i);
    if (!match) return null;
    const dayName = match[1];
    const found = Object.entries(lineName).find(([rid, lname]) =>
        networkOf(rid) === networkOf(routeId) && lname.trim() === dayName
    );
    return found ? found[0] : null;
}

function _ensureNearestStopSection() {
    let section = document.getElementById('bs-nearest-stop-section');
    if (section) return section;

    const favSection = document.getElementById('bs-favorites-section');
    if (!favSection || !favSection.parentNode) return null;

    section = document.createElement('div');
    section.id = 'bs-nearest-stop-section';
    section.style.cssText = 'margin-right: 37px; margin-left: 37px; margin-top: 0px; display:none;';
    section.innerHTML = `
        <div style="display:flex; align-items:center; gap:6px; margin-bottom:0px; padding:0 2px;">
        </div>
        <div id="bs-nearest-stop-wrapper" style="position:relative;">
            <div id="bs-nearest-stop-scroll" style="max-height:200px; overflow:hidden;
                 transition:max-height 0.4s cubic-bezier(0.4,0,0.2,1); border-radius: 0px 0px 15px 15px;">
                <div id="bs-nearest-stop-content"></div>
            </div>
        </div>
    `;

    if (favSection.nextSibling) {
        favSection.parentNode.insertBefore(section, favSection.nextSibling);
    } else {
        favSection.parentNode.appendChild(section);
    }
    return section;
}

async function _renderNearestStopWidget() {
    const state = window._nearestStopState;
    if (!state.nearbyStops || !state.nearbyStops.length) return;

    if (document.getElementById('bottom-sheet')?.dataset.stopView === 'true') {
        return;
    }

    if (state.dismissed) return;

    const section = _ensureNearestStopSection();
    if (!section) return;
    section.style.display = 'block';

    const labelEl = document.getElementById('bs-nearest-stop-label');
    if (labelEl) {
        labelEl.textContent = t('nearest_stops') || 'Arrêts à proximité';
    }

    const content = document.getElementById('bs-nearest-stop-content');
    const hintEl  = document.getElementById('bs-nearest-stop-hint');
    if (!content) return;

    const cards = document.createDocumentFragment();
    state.nearbyStops.forEach((item, idx) => {
        const distText = item.distance < 1000
            ? `${Math.round(item.distance)} m`
            : `${(item.distance / 1000).toFixed(1)} km`;

        const wrapper = document.createElement('div');
        wrapper.style.cssText = `margin-bottom:${idx < state.nearbyStops.length - 1 ? '18px' : '0'};`;

        const label = document.createElement('div');
        label.style.cssText = `
            font-size:17px; color:rgba(255,255,255,0.55);
            margin-bottom:8px; padding:0 2px;`;
        label.textContent = `${item.cluster.name} · ${distText}`;
        wrapper.appendChild(label);

        const cardsContainer = document.createElement('div');
        wrapper.appendChild(cardsContainer);

        cards.appendChild(wrapper);
        _renderStopPassages(cardsContainer, item.cluster.stopIds, item.cluster.name, item.passages, true, 'nearest');
    });

    _replaceBottomSheetContent(content, cards);
    content.dataset.loaded = 'true';

    requestAnimationFrame(() => {
        if (hintEl) hintEl.style.display = content.scrollHeight > 200 ? 'block' : 'none';
    });
}

function _hideNearestStopWidget() {
    const section = document.getElementById('bs-nearest-stop-section');
    if (section) section.style.display = 'none';

    window._nearestStopState.pending = null;
    window._nearestStopState.queuedLocation = null;
    window._nearestStopState.nearbyStops        = [];
    window._nearestStopState.lastComputedLatLng = null;
}

function _bsSkeletonTimesRow(pillCount = 3) {
    let pills = '';
    for (let i = 0; i < pillCount; i++) {
        const w = 46 + Math.round(Math.random() * 24);
        pills += `<div class="bs-skel bs-skel-pill" style="width:${w}px;"></div>`;
    }
    return `<div class="bs-skel-row">${pills}</div>`;
}

function _bsSkeletonDestRows(rows = 2) {
    let html = '';
    for (let i = 0; i < rows; i++) {
        html += `
            <div style="margin-bottom:${i < rows - 1 ? '10px' : '0'};">
                <div class="bs-skel bs-skel-line" style="width:45%; margin-bottom:6px;"></div>
                ${_bsSkeletonTimesRow()}
            </div>`;
    }
    return html;
}

function _bsSkeletonFavCard() {
    return `
        <div class="bs-skel-card">
            <div class="bs-skel-card-header">
                <div class="bs-skel bs-skel-dot"></div>
                <div class="bs-skel bs-skel-line" style="width:96px;"></div>
            </div>
            <div class="bs-skel-card-body">
                <div class="bs-skel bs-skel-line" style="width:60%;"></div>
                ${_bsSkeletonTimesRow()}
            </div>
        </div>`;
}

function _bsSkeletonCards(count = 3) {
    let html = '';
    for (let i = 0; i < count; i++) html += _bsSkeletonFavCard();
    return html;
}

function _showNearestStopSkeleton() {
    const section = _ensureNearestStopSection();
    if (!section) return;
    section.style.display = 'block';
    const content = document.getElementById('bs-nearest-stop-content');
    if (content) {
        content.innerHTML = _bsSkeletonCards(2);
        content.dataset.loaded = '';
    }
}

let favoritesRefresh;

function _refreshBottomSheetFavorites(withAnimation = false) {
    if (!networkManager || document.getElementById('bs-vehicle-options-panel')) return;
    if (document.getElementById('bottom-sheet')?.dataset.stopView === 'true') return;
    if (withAnimation) _withBsHeightAnimation(_renderBottomSheetFavorites);
    else _renderBottomSheetFavorites();
}

function _renderBottomSheetFavorites() {
    const section = document.getElementById('bs-favorites-section');
    const list    = document.getElementById('bs-favorites-list');
    if (!section || !list) return;

    const favorites = getFavoriteSchedules();
    const stopFavs  = _getStopFavorites();

    const refresh = favoritesRefresh = {};
    const displayedCards = [...list.children];
    const previous = new Map(displayedCards.map(card => [card.dataset.favorite, card]));
    const cards = [];

    // Keep displayed departures and their expanded groups while fresh data is requested.
    function favoriteCard(details, create) {
        const key = JSON.stringify(details);
        const card = previous.get(key) || create();
        previous.delete(key);
        card.dataset.favorite = key;
        cards.push(card);
        return card;
    }

    function refreshTimes(container, request, render) {
        void request.then(passages => {
            if (favoritesRefresh === refresh && container.isConnected) render(passages);
        }).catch(error => {
            if (favoritesRefresh !== refresh || !container.isConnected) return;
            console.warn('Horaires du favori indisponibles', error);
            _replaceBottomSheetContent(container, 'Horaires indisponibles');
        });
    }

    section.style.display = 'block';
    if (stopFavs.length) {
        stopFavs.forEach(fav => {
            const card = favoriteCard(['stop', fav.stopIds, fav.stopName, networkName(fav.network)], () => {
                const card = document.createElement('div');
                card.className = 'bs-fav-card ripple-container';
                card.innerHTML = `
                    <div class="bs-fav-card-header" style="background: rgba(255,255,255,0.12);">
                        <div class="bs-fav-beam bs-fav-beam1"></div>
                        <div class="bs-fav-beam bs-fav-beam2"></div>
                        <div class="bs-fav-line-badge" style="color:white;">
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none"
                                 stroke="currentColor" stroke-width="2"
                                 stroke-linecap="round" stroke-linejoin="round">
                                <circle cx="12" cy="10" r="3"/>
                                <path d="M12 2a8 8 0 0 1 8 8c0 5.25-8 13-8 13S4 15.25 4 10a8 8 0 0 1 8-8z"/>
                            </svg>
                            <span>${escapeTransitHtml(fav.stopName)} · ${escapeTransitHtml(networkName(fav.network))}</span>
                        </div>
                    </div>
                    <div class="bs-fav-card-body">
                        <div class="bs-fav-times" id="bs-stopfav-times-${escapeTransitHtml(fav.stopIds[0])}">
                            ${_bsSkeletonTimesRow()}
                        </div>
                    </div>`;

                card.addEventListener('click', () => {
                    safeVibrate?.([30], true);
                    soundsUX?.('MBF_Popup');
                    const cluster = findStopCluster(fav.stopIds);
                    if (cluster) smoothFlyTo([cluster.lat, cluster.lon], 17, { easeLinearity: 0.12 });
                    openStopInBottomSheet(fav.stopIds, fav.stopName, true);
                });
                return card;
            });

            const timesEl = card.querySelector('.bs-fav-times');
            refreshTimes(timesEl, _computeStopPassages(fav.stopIds), passages => {
                const groups = Object.values(passages).filter(group => rawId(group.routeId) !== 'Inconnu');
                if (!groups.length) {
                    _renderNoFavoriteDepartures(timesEl);
                    return;
                }
                const rows = document.createDocumentFragment();
                timesEl.classList.add('bs-departure-groups');
                for (const group of groups) {
                    const color = lineColors[group.routeId] || '#444';
                    const label = document.createElement('div');
                    label.className = 'bs-fav-stop-name';
                    label.textContent = `${lineName[group.routeId] || group.routeId} · ${group.dest}`;
                    rows.appendChild(label);
                    renderDepartureGroup(rows, group, departureGroupKey('favorite-stop', fav.stopIds, group), {
                        color, textColor: getTextColor(color), compact: true
                    });
                }
                _replaceBottomSheetContent(timesEl, rows);
            });
        });
    }

    if (favorites.length) {
        favorites.slice(0, 6).forEach((favorite, idx) => {
        const routeId   = favorite.routeId   || '';
        const stopName  = favorite.stopName  || favorite.stopId  || 'Arrêt';
        const destName  = favorite.destinationName || favorite.destinationId || '';
        const lineName_ = favorite.routeName || lineName[routeId] || routeId;
        const lineColor = lineColors[routeId] || '#444';
        const textColor = getTextColor(lineColor);

        if (favorite.addedFromStop || !favorite.destinationId) {
            const stopIdArr = favorite.stopId ? [favorite.stopId] : [];
            
            let clusterStopIds = favorite.stopIds?.length ? favorite.stopIds : stopIdArr;
            if (!favorite.stopIds && window._stopClusters && stopIdArr.length) {
                const cluster = stopClustersById.get(stopIdArr[0]);
                if (cluster) clusterStopIds = cluster.stopIds;
            }

            const card = favoriteCard(['line', routeId, clusterStopIds, stopName, lineName[routeId], lineColor,
                networkName(favorite.network)], () => {
                const card = document.createElement('div');
                card.style.cssText = `
                    border-radius: 18px;
                    overflow: hidden;
                    background: rgba(255,255,255,0.07);
                    border: 1px solid rgba(255,255,255,0.12);
                    margin-bottom: 10px;
                `;

                const color     = lineColors[routeId] || '#444';
                const textColor = getTextColor(color);
                const lineLbl   = lineName[routeId] || routeId;
                const isFavLine = _isLineFavoriteForStop(routeId, stopIdArr);

                const header = document.createElement('div');
                header.style.cssText = `
                    position: relative;
                    padding: 11px 14px 10px;
                    overflow: hidden;
                    background: ${color};
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                `;
                header.innerHTML = `
                    <div class="bs-fav-beam bs-fav-beam1"></div>
                    <div class="bs-fav-beam bs-fav-beam2"></div>
                    <div style="display:flex; flex-direction:column; gap:3px; position:relative; z-index:1;">
                        <div style="display:flex; align-items:center; gap:8px;">
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none"
                                stroke="${textColor}" stroke-width="2"
                                stroke-linecap="round" stroke-linejoin="round">
                                <path d="M8 14V15M16 14V15M5 11H19M6 18V19.5C6 19.7761 6.22386 20 6.5 20
                                        V20C6.77614 20 7 19.7761 7 19.5V18M17 18V19.5C17 19.7761 17.2239
                                        20 17.5 20V20C17.7761 20 18 19.7761 18 19.5V18M19 6V6C19 4.34315
                                        17.6569 3 16 3H8C6.34315 3 5 4.34315 5 6V6M19 6V16C19 17.1046
                                        18.1046 18 17 18H7C5.89543 18 5 17.1046 5 16V6M19 6H5"/>
                            </svg>
                            <span style="font-size:16px; font-weight:700; color:${textColor};">
                                ${t('line')} ${escapeTransitHtml(lineLbl)} · ${escapeTransitHtml(networkName(favorite.network))}
                            </span>
                        </div>
                        <div style="display:flex; align-items:center; gap:5px; opacity:0.8;">
                            <svg width="10" height="10" viewBox="0 0 24 24" fill="none"
                                stroke="${textColor}" stroke-width="2"
                                stroke-linecap="round" stroke-linejoin="round">
                                <circle cx="12" cy="10" r="3"/>
                                <path d="M12 2a8 8 0 0 1 8 8c0 5.25-8 13-8 13S4 15.25 4 10a8 8 0 0 1 8-8z"/>
                            </svg>
                            <span style="font-size:12px; color:${textColor};">${escapeTransitHtml(favorite.stopName || stopName)}</span>
                        </div>
                    </div>
                    <button class="bs-stop-line-fav-btn"
                        style="
                            visibility: hidden;
                            border: none; border-radius: 10px;
                            width: 32px; height: 32px;
                            display: flex; align-items: center; justify-content: center;
                            cursor: pointer; color: ${textColor};
                            font-size: 18px; flex-shrink: 0;
                            position: relative; z-index: 1;
                            transition: transform 0.2s ease, background 0.2s ease;
                        ">
                        ${isFavLine ? '🌟' : '☆'}
                    </button>`;

                card.appendChild(header);

                const body = document.createElement('div');
                body.style.cssText = 'padding: 12px 14px;';
                body.innerHTML = _bsSkeletonDestRows(2);
                card.appendChild(body);

                setTimeout(() => {
                    const btn = header.querySelector('.bs-stop-line-fav-btn');
                    if (btn) {
                        btn.addEventListener('click', (e) => {
                            e.stopPropagation();
                            _toggleLineFavoriteFromStop(routeId, clusterStopIds, favorite.stopName || stopName, btn, textColor);
                        });
                    }
                }, 0);

                card.addEventListener('click', () => {
                    safeVibrate?.([30], true);
                    soundsUX('MBF_Popup');
                    const cluster = findStopCluster(clusterStopIds);
                    if (cluster) smoothFlyTo([cluster.lat, cluster.lon], 17, { easeLinearity: 0.12 });
                    openStopInBottomSheet(clusterStopIds, favorite.stopName || stopName, true);
                });

                return card;
            });

            const body = card.lastElementChild;
            refreshTimes(body, _computeStopPassages(clusterStopIds, routeId), passages => {
                const destinations = Object.values(passages).filter(group => group.routeId === routeId)
                    .sort((a, b) => a.times[0].time - b.times[0].time);

                if (!destinations.length) {
                    _renderNoFavoriteDepartures(body);
                    return;
                }
                const rows = document.createDocumentFragment();
                destinations.forEach((entry, destIdx) => {
                    const destSection = document.createElement('div');
                    destSection.style.cssText = `
                        padding: ${destIdx > 0 ? '10px' : '0'} 0 ${destIdx < destinations.length - 1 ? '10px' : '0'};
                        ${destIdx > 0 ? 'border-top: 1px solid rgba(255,255,255,0.08);' : ''}
                    `;

                    const destHeader = document.createElement('div');
                    destHeader.style.cssText = `
                        display: flex; align-items: center; gap: 6px; margin-bottom: 7px;`;
                    destHeader.innerHTML = `
                        <svg width="11" height="11" viewBox="0 0 24 24" fill="none"
                            stroke="rgba(255,255,255,0.6)" stroke-width="2.5"
                            stroke-linecap="round" stroke-linejoin="round">
                            <polyline points="9 18 15 12 9 6"/>
                        </svg>
                        <span style="font-size:12px; color:rgba(255,255,255,0.7);
                                    overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
                            ${escapeTransitHtml(entry.dest)}
                        </span>`;
                    destSection.appendChild(destHeader);

                    renderDepartureGroup(destSection, entry, departureGroupKey('favorite-line', clusterStopIds, entry), {
                        color: lineColor, textColor
                    });
                    rows.appendChild(destSection);
                });
                _replaceBottomSheetContent(body, rows);
            });

            return;
        }

        const card = favoriteCard(['destination', routeId, favorite.stopId, favorite.destinationId,
            favorite.directionId, stopName, destName, lineName_, lineColor, idx], () => {
            const card = document.createElement('div');
            card.className     = 'bs-fav-card ripple-container';
            card.style.cssText = `animation-delay:${idx * 55}ms`;

            card.innerHTML = `
                <div class="bs-fav-card-header" style="background:${lineColor};">
                    <div class="bs-fav-beam bs-fav-beam1"></div>
                    <div class="bs-fav-beam bs-fav-beam2"></div>
                    <div class="bs-fav-line-badge" style="color:${textColor};">
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none"
                            stroke="currentColor" stroke-width="2"
                            stroke-linecap="round" stroke-linejoin="round">
                            <path d="M8 14V15M16 14V15M5 11H19M6 18V19.5C6 19.7761 6.22386 20 6.5 20
                                    V20C6.77614 20 7 19.7761 7 19.5V18M17 18V19.5C17 19.7761 17.2239
                                    20 17.5 20V20C17.7761 20 18 19.7761 18 19.5V18M19 6V6C19 4.34315
                                    17.6569 3 16 3H8C6.34315 3 5 4.34315 5 6V6M19 6V16C19 17.1046
                                    18.1046 18 17 18H7C5.89543 18 5 17.1046 5 16V6M19 6H5"/>
                        </svg>
                        <span>${t('line')} ${escapeTransitHtml(lineName_)}</span>
                    </div>
                    <p class="bs-fav-dest" style="color:${textColor};">
                        <svg width="11" height="11" viewBox="0 0 24 24" fill="none"
                            stroke="currentColor" stroke-width="2.5"
                            stroke-linecap="round" stroke-linejoin="round">
                            <polyline points="9 18 15 12 9 6"/>
                        </svg>
                        ${escapeTransitHtml(destName)}
                    </p>
                </div>
                <div class="bs-fav-card-body">
                    <div class="bs-fav-stop-row">
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none"
                            stroke="currentColor" stroke-width="2"
                            stroke-linecap="round" stroke-linejoin="round"
                            style="flex-shrink:0;opacity:.55;">
                            <circle cx="12" cy="10" r="3"/>
                            <path d="M12 2a8 8 0 0 1 8 8c0 5.25-8 13-8 13S4 15.25 4 10a8 8 0 0 1 8-8z"/>
                        </svg>
                        <span class="bs-fav-stop-name">${escapeTransitHtml(stopName)}</span>
                    </div>
                    <div class="bs-fav-times" id="bs-fav-times-${idx}">
                        ${_bsSkeletonTimesRow()}
                    </div>
                </div>`;

            card.addEventListener('click', () => {
                safeVibrate?.([30], true);
                soundsUX('MBF_Menu_LineSelect');
                openFavoriteSchedule(favorite);
            });

            return card;
        });

        const times = card.querySelector('.bs-fav-card-body > .bs-fav-times');
        refreshTimes(times, fetchRealtimeDataForFavorite(favorite), arrivals => _displayFavTimes(times, arrivals, favorite));
    });
    }
    if (cards.length !== displayedCards.length || cards.some((card, index) => card !== displayedCards[index])) {
        _replaceBottomSheetContent(list, ...cards);
    }
}

function _getStopFavorites() {
    return favoriteNetworkIds().flatMap(id => readFavoriteList('favoriteStops', id)
        .filter(item => Array.isArray(item?.stopIds) && item.stopIds.length)
        .map(item => ({ ...item, network: id, stopIds: item.stopIds.map(stop => networkKey(id, stop)) })));
}

function _saveStopFavorites(favs, id) {
    const values = favs.filter(item => networkOf(item.stopIds[0]) === id)
        .map(({ network, ...item }) => ({ ...item, stopIds: item.stopIds.map(rawId) }));
    void writeNetworkPreference('favoriteStops', JSON.stringify(values), id);
}

function _isStopFavorite(stopIdArr) {
    const favs = _getStopFavorites();
    return favs.some(f => f.stopIds.some(id => stopIdArr.includes(id)));
}

function _toggleStopFavorite(stopIdArr, stopName, btn) {
    const favs = _getStopFavorites();
    const idx  = favs.findIndex(f => f.stopIds.some(id => stopIdArr.includes(id)));

    if (idx !== -1) {
        favs.splice(idx, 1);
        btn.textContent = '☆';
        btn.style.background = 'rgba(255,255,255,0.12)';
        if (typeof soundsUX === 'function') soundsUX('MBF_SettingOff');
    } else {
        favs.push({ stopIds: stopIdArr, stopName, addedAt: Date.now() });
        btn.textContent = '🌟';
        btn.style.background = 'rgba(255,255,255,0.12)';
        btn.style.transform = 'scale(1.3)';
        setTimeout(() => { btn.style.transform = 'scale(1)'; }, 200);
        if (typeof soundsUX === 'function') soundsUX('MBF_SettingOn');
    }

    _saveStopFavorites(favs, networkOf(stopIdArr[0]));
    safeVibrate?.([30], true);
    _refreshBottomSheetFavorites(true);
}

let stopViewSelection = 0;

let stopToLocate;
async function openStopInBottomSheet(stopIds, stopName, locate = false) {
    const ids = Array.isArray(stopIds) ? stopIds : [stopIds];
    const id = networkOf(ids[0]);
    if (!requireEnabledNetwork(id)) return;
    stopToLocate = locate && !findStopCluster(ids) ? ids : null;
    networkManager.pin('stop', id);
    safeVibrate?.([30], true);
    soundsUX('MBF_Popup');
    _hideNearestStopWidget();

    document.getElementById('bottom-sheet').dataset.stopView = 'true';

    BottomSheet.expand();

    const toHide = ['bs-search-wrapper', 'bs-favorites-section'];
    toHide.forEach(id => {
        const el = document.getElementById(id);
        if (el) { el.style.display = 'none'; el.dataset.hiddenByStop = 'true'; }
    });
    const btns = document.getElementById('bs-handle-buttons');
    if (btns) btns.style.display = 'none';

    const titleEl = document.getElementById('bs-handle-title');
    if (titleEl && !titleEl.dataset.saved) {
        titleEl.dataset.saved = titleEl.innerHTML;
    }
    if (titleEl) {
        titleEl.innerHTML = `
            <div style="display:flex; align-items:center; gap:10px; width:100%;">
                <button id="bs-stop-back"
                    style="background:rgba(255,255,255,0.15); border:none; border-radius:10px;
                        width:32px; height:32px; display:flex; align-items:center;
                        justify-content:center; cursor:pointer; color:white;
                        font-size:20px; flex-shrink:0; line-height:1;">‹</button>
                <button id="bs-stop-fav-btn"
                    style="background:rgba(255,255,255,0.12); border:none; border-radius:10px;
                        width:32px; height:32px; display:flex; align-items:center;
                        justify-content:center; cursor:pointer; color:white;
                        font-size:18px; flex-shrink:0; transition:transform 0.2s ease,background 0.2s ease;">
                    ${_isStopFavorite(Array.isArray(stopIds) ? stopIds : [stopIds]) ? '🌟' : '☆'}
                </button>
                <div style="overflow:hidden; flex:1;">
                    <div style="font-size:20px; font-weight:600;
                                overflow:hidden; text-overflow:ellipsis;
                                white-space:nowrap; max-width:220px; line-height:1.15;">
                        ${escapeTransitHtml(stopName)}
                    </div>
                    <div style="font-size:11px; opacity:0.55; text-transform:uppercase;
                                letter-spacing:0.06em; margin-top:1px;">
                        ${t("next_departures")}
                    </div>
                </div>
            </div>`;

        document.getElementById('bs-stop-back')?.addEventListener('click', _restoreBottomSheetTitle);
        document.getElementById('bs-stop-fav-btn')?.addEventListener('click', (e) => {
            e.stopPropagation();
            _toggleStopFavorite(Array.isArray(stopIds) ? stopIds : [stopIds], stopName, e.currentTarget);
        });
    }

    const content = document.getElementById('bs-content');
    let stopView = document.getElementById('bs-stop-view');
    if (!stopView) {
        stopView = document.createElement('div');
        stopView.id = 'bs-stop-view';
        stopView.style.cssText = 'padding: 4px 18px 20px;';
        content.appendChild(stopView);
    }
    stopView.style.display = 'block';
    _withBsHeightAnimation(() => {
        stopView.innerHTML = _bsSkeletonCards(3);
    });

    if (content) content.scrollTop = 0;

    const stopContext = JSON.stringify([...ids].sort());
    if (stopView.dataset.context !== stopContext) expandedDepartureGroups.clear();
    stopView.dataset.context = stopContext;
    stopView.dataset.stopIds = JSON.stringify(ids);
    stopView.dataset.stopName = stopName;
    stopViewSelection++;
    await _refreshBottomSheetStopView(true);
}

window.openStopFromPopup = function(stopId, stopName) {
    const cluster = stopClustersById.get(stopId);
    const ids  = cluster ? cluster.stopIds : [stopId];
    const name = cluster ? cluster.name   : stopName;
    mapInstance?.closePopup();
    openStopInBottomSheet(ids, name);
};

function markerMatchesDeparture(marker, departure, now) {
    const trip = marker.vehicleData?.trip;
    const sameVehicle = departure.vehicleId && departure.vehicleId === marker.vehicleData?.vehicle?.id;
    const direction = Transit.direction(trip?.directionId);
    return trip?.tripId === departure.tripId && marker.line === departure.routeId &&
        (direction === 'unknown' || departure.directionId === 'unknown' || direction === departure.directionId) &&
        Transit.isFresh(marker._positionTimestamp, now) &&
        (!departure.vehicleId || sameVehicle) &&
        (marker._journeyDate ? marker._journeyDate === departure.date : sameVehicle) &&
        (marker._journeyStartTime == null || marker._journeyStartTime === departure.startTime);
}

function openDepartureVehicle(departure) {
    const marker = markerPool.get(departure.markerId);
    const now = Date.now() / 1000;
    if (!marker || L.stamp(marker) !== departure.markerStamp || marker._journeyInstance !== departure.markerInstance ||
        !markerMatchesDeparture(marker, departure, now) ||
        (departure.stopSequence != null && departure.stopSequence < marker._minimumSequence) ||
        Transit.minutesUntil(departure.time, now) === null) return;
    mountVehicleMarker(marker);
    map.setView(marker.getLatLng(), 15);
    marker.openPopup();
    BottomSheet.collapse();
}

async function _collectStopDepartures(stopIds, routeId, destinationId, directionId) {
    const byNetwork = new Map();
    for (const stop of stopIds) {
        const [id, raw] = splitNetworkKey(stop);
        if (!id || (routeId && id !== networkOf(routeId))) continue;
        if (!byNetwork.has(id)) byNetwork.set(id, []);
        byNetwork.get(id).push(raw);
    }
    const results = await Promise.allSettled([...byNetwork].map(([id, stops]) =>
        collectNetworkDepartures(id, stops, rawId(routeId), destinationId, directionId)));
    if (results.length === 1 && results[0].status === 'rejected') throw results[0].reason;
    return results.flatMap(result => result.status === 'fulfilled' ? result.value : []).sort((a, b) => a.time - b.time);
}

async function collectNetworkDepartures(id, stopIds, routeId, destinationId, directionId) {
    const entry = networkManager?.entries.get(id);
    if (!entry?.live || !entry.source) return [];
    const feed = entry.trips;
    const requests = entry.departureRequests ||= new Map();
    const key = JSON.stringify([stopIds, routeId, destinationId, directionId]);
    const existing = requests.get(key);
    if (existing?.promise && existing.feed === feed) return existing.promise;
    const pending = { feed };
    pending.promise = resolveNetworkDepartures(entry, feed, stopIds, routeId, destinationId, directionId)
        .finally(() => { if (requests.get(key) === pending) requests.delete(key); });
    requests.set(key, pending);
    return pending.promise;
}

async function resolveNetworkDepartures(entry, feed, stopIds, routeId, destinationId, directionId) {
    const { id, source } = entry;
    const { core, routes } = await source.forStops(stopIds, routeId, feed);
    if (entry.source !== source || !entry.live) return [];
    const markerByTrip = new Map();
    for (const markerId of entry.markerIds || []) {
        const marker = markerPool.get(markerId);
        const trip = marker?.vehicleData?.trip;
        if (!trip?.tripId) continue;
        if (!markerByTrip.has(trip.tripId)) markerByTrip.set(trip.tripId, []);
        markerByTrip.get(trip.tripId).push(marker);
    }
    const now = Date.now() / 1000;
    return Transit.collectDepartures(core, routes, stopIds, { routeId, destinationId, directionId, feed, now })
        .flatMap(data => {
            const departure = { ...data, routeId: networkKey(id, data.routeId), tripId: networkKey(id, data.tripId),
                stopId: networkKey(id, data.stopId) };
            const matches = markerByTrip.get(departure.tripId)?.filter(marker => markerMatchesDeparture(marker, departure, now));
            const match = matches?.length === 1 ? matches[0] : null;
            if (match && departure.stopSequence != null && departure.stopSequence < match._minimumSequence) return [];
            const marker = departure.realtime ? match : null;
            return [{
                ...departure, timezone: core.timezone, markerId: marker?.id,
                markerStamp: marker ? L.stamp(marker) : null, markerInstance: marker?._journeyInstance,
                vehicleLabel: departure.vehicleLabel || marker?.vehicleData?.vehicle?.label || departure.vehicleId
            }];
        });
}

async function _computeStopPassages(stopIds, routeId) {
    const byLine = Object.create(null);
    for (const departure of await _collectStopDepartures(stopIds, routeId)) addStopPassage(byLine, departure);
    return byLine;
}

function addStopPassage(groups, departure) {
    const dest = departure.destination || 'Destination inconnue';
    const key = JSON.stringify([departure.routeId, departure.destinationId, departure.directionId, dest]);
    if (!groups[key]) groups[key] = { key, routeId: departure.routeId, dest, times: [] };
    groups[key].times.push(departure);
}

function departureGroupKey(context, ids, group) {
    return JSON.stringify([context, [...ids].sort(), group.key]);
}

const expandedDepartureGroups = new Set();
const departureGroupRenderers = new WeakMap();
let nextDepartureGroupId = 0;
const departureRssIcon = `<svg width="10" height="10" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M4 4a16 16 0 0 1 16 16"/><path d="M4 11a9 9 0 0 1 9 9"/><circle cx="4" cy="20" r="1"/>
</svg>`;

function createDeparturePill(departure, absolute, now, { color, textColor, compact }) {
    const clickable = departure.markerId && !compact;
    const pill = document.createElement(clickable ? 'button' : 'span');
    pill.className = 'bs-fav-time-pill bs-departure-pill';
    pill.classList.toggle('is-theoretical', !departure.realtime);
    if (departure.realtime) pill.innerHTML = departureRssIcon;
    if (compact || (departure.realtime && departure.time === now)) {
        pill.style.backgroundColor = color;
        pill.style.color = textColor;
    }
    const label = document.createElement('span');
    const time = absolute ? Transit.formatTime(departure.time, departure.timezone) : '';
    setDepartureLabel(label, departure.time, time, now);
    pill.appendChild(label);

    if (!absolute && departure.vehicleLabel && !compact) {
        const number = String(departure.vehicleLabel).replace(/[A-Z]+:/g, '').padStart(3, '0');
        pill.append(' · ' + number);
    }
    if (departure.fromNightLine) pill.append('🌙');
    if (clickable) {
        pill.type = 'button';
        pill.addEventListener('click', event => {
            event.stopPropagation();
            safeVibrate?.([30, 20, 30], true);
            soundsUX('MBF_Menu_VehicleSelect');
            openDepartureVehicle(departure);
        });
    }
    return pill;
}

function renderDepartureGroup(host, group, key, options) {
    const departures = group.times;
    const container = document.createElement('div');
    container.className = 'bs-departure-group';
    const row = document.createElement('div');
    row.className = 'bs-departure-row';
    const primary = document.createElement('div');
    primary.className = 'bs-fav-times';
    const extra = document.createElement('div');
    extra.className = 'bs-fav-times bs-departure-extra';
    extra.id = 'bs-departures-extra-' + ++nextDepartureGroupId;
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'bs-departure-toggle';
    toggle.dataset.departureGroup = key;
    toggle.setAttribute('aria-controls', extra.id);
    let upcoming = [];

    function updateExtra(now) {
        const hasExtra = upcoming.length > 5;
        const expanded = hasExtra && expandedDepartureGroups.has(key);
        toggle.hidden = !hasExtra;
        toggle.textContent = expanded ? '−' : '+';
        const description = t(expanded ? 'hide_more_departures' : 'show_more_departures');
        toggle.setAttribute('aria-label', `${description} — ${lineName[group.routeId] || group.routeId} · ${group.dest}`);
        toggle.setAttribute('aria-expanded', String(expanded));
        extra.hidden = !expanded;
        extra.replaceChildren();
        if (expanded) {
            for (const departure of upcoming.slice(5)) extra.appendChild(createDeparturePill(departure, true, now, options));
        }
    }

    function render(now) {
        upcoming = departures.filter(departure => departure.time >= now);
        const absolute = !upcoming[0]?.realtime;
        primary.replaceChildren(...upcoming.slice(0, 5).map(departure => createDeparturePill(departure, absolute, now, options)));
        if (!upcoming.length) {
            const empty = document.createElement('span');
            empty.className = 'bs-fav-no-data';
            empty.textContent = t('nodepartures');
            primary.appendChild(empty);
        }
        updateExtra(now);
    }

    toggle.addEventListener('click', event => {
        event.stopPropagation();
        if (expandedDepartureGroups.has(key)) expandedDepartureGroups.delete(key);
        else expandedDepartureGroups.add(key);
        // Reconcile against the clock in case the first departure has just expired.
        const now = Date.now() / 1000;
        if (upcoming[0]?.time < now) render(now);
        else updateExtra(now);
    });
    row.append(primary, toggle);
    container.append(row, extra);
    departureGroupRenderers.set(container, render);
    render(Date.now() / 1000);
    host.appendChild(container);
}

function _isLineFavoriteForStop(routeId, stopIds) {
    return getFavoriteSchedules().some(favorite => favorite.routeId === routeId && !favorite.destinationId &&
        (favorite.stopIds || [favorite.stopId]).some(id => stopIds.includes(id)));
}

function _toggleLineFavoriteFromStop(routeId, stopIdArr, stopName, btn, textColor) {
    const favs = getFavoriteSchedules();
    const idx = favs.findIndex(favorite => favorite.routeId === routeId && !favorite.destinationId &&
        (favorite.stopIds || [favorite.stopId]).some(id => stopIdArr.includes(id)));

    if (idx !== -1) {
        favs.splice(idx, 1);
        btn.textContent = '☆';
        btn.style.background = 'rgba(255,255,255,0.18)';
        if (typeof soundsUX === 'function') soundsUX('MBF_SettingOff');
    } else {
        favs.push({
            routeId,
            routeName:       lineName[routeId] || routeId,
            stopId:          stopIdArr[0],
            stopIds:         [...stopIdArr],
            stopName,
            destinationId:   '',
            destinationName: '',
            addedAt:         Date.now(),
            addedFromStop:   true
        });
        btn.textContent = '🌟';
        btn.style.background = 'rgba(255,255,255,0.12)';
        btn.style.transform = 'scale(1.3)';
        setTimeout(() => { btn.style.transform = 'scale(1)'; }, 200);
        if (typeof soundsUX === 'function') soundsUX('MBF_SettingOn');

    }

    const id = networkOf(routeId);
    const values = favs.filter(item => networkOf(item.routeId) === id).map(({ network, ...item }) => ({
        ...item, routeId: rawId(item.routeId), stopId: rawId(item.stopId), stopIds: item.stopIds?.map(rawId)
    }));
    void writeNetworkPreference('favoriteSchedules', JSON.stringify(values), id);
    safeVibrate?.([30], true);
    _refreshBottomSheetFavorites(true);
}



function _renderStopPassages(container, stopIdArr, stopName, byLine, isRefresh = false, context = 'stop') {
    const byRoute = Object.create(null);
    for (const entry of Object.values(byLine)) {
        const rid = entry.routeId;
        if (!byRoute[rid]) byRoute[rid] = [];
        byRoute[rid].push(entry);
    }

    const sortedRoutes = Object.entries(byRoute)
        .filter(([routeId]) => rawId(routeId) !== 'Inconnu')
        .sort(([, a], [, b]) => {
        const aNext = Math.min(...a.map(e => e.times[0]?.time ?? Infinity));
        const bNext = Math.min(...b.map(e => e.times[0]?.time ?? Infinity));
        return aNext - bNext;
    });

    if (!sortedRoutes.length) {
        container.innerHTML = `
            <div style="display:flex;flex-direction:column;align-items:center;
                        gap:10px;padding:30px 0;text-align:center;opacity:0.6;">
                <div style="font-size:36px;">🚌</div>
                <div style="font-size:14px;">${t('nodepartures')}</div>
            </div>`;
        return;
    }

    const cards = document.createDocumentFragment();

    sortedRoutes.forEach(([routeId, destinations], routeIdx) => {
        const color    = lineColors[routeId] || '#444';
        const textColor = getTextColor(color);
        destinations.sort((a, b) => (a.times[0]?.time ?? Infinity) - (b.times[0]?.time ?? Infinity));

        const card = document.createElement('div');
        const animationStyle = isRefresh ? '' : `animation: bsFadeUp 0.45s cubic-bezier(0.25,1.5,0.5,1) ${routeIdx * 55}ms both;`;
        card.style.cssText = `
            border-radius: 18px;
            overflow: hidden;
            background: rgba(255,255,255,0.07);
            border: 1px solid rgba(255,255,255,0.12);
            margin-bottom: 10px;
            ${animationStyle}
        `;

        const isFavLine = _isLineFavoriteForStop(routeId, stopIdArr);
        const lname = lineName[routeId] || routeId;
        const header = document.createElement('div');
        header.style.cssText = `
            position: relative;
            padding: 11px 14px 10px;
            overflow: hidden;
            background: ${color};
            display: flex;
            align-items: center;
            justify-content: space-between;
        `;
        header.innerHTML = `
            <div class="bs-fav-beam bs-fav-beam1"></div>
            <div class="bs-fav-beam bs-fav-beam2"></div>
            <div style="display:flex; align-items:center; gap:8px; position:relative; z-index:1;">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none"
                    stroke="${textColor}" stroke-width="2"
                    stroke-linecap="round" stroke-linejoin="round">
                    <path d="M8 14V15M16 14V15M5 11H19M6 18V19.5C6 19.7761 6.22386 20 6.5 20
                            V20C6.77614 20 7 19.7761 7 19.5V18M17 18V19.5C17 19.7761 17.2239
                            20 17.5 20V20C17.7761 20 18 19.7761 18 19.5V18M19 6V6C19 4.34315
                            17.6569 3 16 3H8C6.34315 3 5 4.34315 5 6V6M19 6V16C19 17.1046
                            18.1046 18 17 18H7C5.89543 18 5 17.1046 5 16V6M19 6H5"/>
                </svg>
                <span style="font-size:16px; font-weight:700; color:${textColor};">
                    ${t('line')} ${escapeTransitHtml(lname)}
                </span>
            </div>
            <button class="bs-stop-line-fav-btn"
                data-route-id="${escapeTransitHtml(routeId)}"
                style="
                    background: ${isFavLine ? 'rgba(255,255,255,0.12)' : 'rgba(255,255,255,0.18)'};
                    border: none;
                    border-radius: 10px;
                    width: 32px; height: 32px;
                    display: flex; align-items: center; justify-content: center;
                    cursor: pointer;
                    color: ${textColor};
                    font-size: 18px;
                    flex-shrink: 0;
                    position: relative; z-index: 1;
                    transition: transform 0.2s ease, background 0.2s ease;
                ">
                ${isFavLine ? '🌟' : '☆'}
            </button>`;
        card.appendChild(header);

        const favoriteButton = header.querySelector('.bs-stop-line-fav-btn');
        favoriteButton.addEventListener('click', event => {
            event.stopPropagation();
            _toggleLineFavoriteFromStop(routeId, stopIdArr, stopName, favoriteButton, textColor);
        });

        destinations.forEach((entry, destIdx) => {
            const destSection = document.createElement('div');
            destSection.style.cssText = `
                padding: 10px 14px 12px;
                ${destIdx < destinations.length - 1
                    ? 'border-bottom: 1px solid rgba(255,255,255,0.08);'
                    : ''}
            `;

            const destHeader = document.createElement('div');
            destHeader.style.cssText = `
                display: flex;
                align-items: center;
                gap: 6px;
                margin-bottom: 8px;
            `;
            destHeader.innerHTML = `
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none"
                    stroke="rgba(255,255,255,0.6)" stroke-width="2.5"
                    stroke-linecap="round" stroke-linejoin="round">
                    <polyline points="9 18 15 12 9 6"/>
                </svg>
                <span style="font-size:13px; color:rgba(255,255,255,0.75);
                             overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
                    ${escapeTransitHtml(entry.dest)}
                </span>`;
            destSection.appendChild(destHeader);

            renderDepartureGroup(destSection, entry, departureGroupKey(context, stopIdArr, entry), { color, textColor });
            card.appendChild(destSection);
        });

        cards.appendChild(card);
    });
    _replaceBottomSheetContent(container, cards);
}

let stopRefresh;
async function _refreshBottomSheetStopView(initial = false) {
    const stopView = document.getElementById('bs-stop-view');
    if (!stopView || stopView.style.display === 'none') return;
    const selection = stopViewSelection;
    if (stopToLocate) {
        const cluster = findStopCluster(stopToLocate);
        if (cluster) {
            stopToLocate = null;
            smoothFlyTo([cluster.lat, cluster.lon], 17);
        }
    }
    if (stopRefresh?.selection === selection) {
        stopRefresh.pending = true;
        return;
    }
    const refresh = stopRefresh = { selection, pending: false };
    try {
        const stopIds = JSON.parse(stopView.dataset.stopIds || '[]');
        const stopName = stopView.dataset.stopName || '';
        if (!stopIds.length) return;
        const passages = await _computeStopPassages(stopIds);
        if (selection !== stopViewSelection || !stopView.isConnected || stopView.style.display === 'none') return;
        if (initial) _withBsHeightAnimation(() => _renderStopPassages(stopView, stopIds, stopName, passages));
        else _renderStopPassages(stopView, stopIds, stopName, passages, true);
    } catch (error) {
        if (selection !== stopViewSelection || error.name === 'AbortError') return;
        console.warn('Horaires à l’arrêt indisponibles', error);
        if (initial) stopView.innerHTML = '<div class="bs-fav-no-data">Horaires indisponibles</div>';
    } finally {
        if (stopRefresh === refresh) stopRefresh = null;
        if (refresh.pending && selection === stopViewSelection) void _refreshBottomSheetStopView();
    }
}

function _restoreBottomSheetTitle({ refresh = true } = {}) {
    ++stopViewSelection;
    stopToLocate = null;
    networkManager?.pin('stop', null);
    expandedDepartureGroups.clear();
    _withBsHeightAnimation(() => {
        document.getElementById('bottom-sheet').dataset.stopView = 'false';

        const titleEl = document.getElementById('bs-handle-title');
        if (titleEl && titleEl.dataset.saved) {
            titleEl.innerHTML = titleEl.dataset.saved;
            delete titleEl.dataset.saved;
        }

        const btns = document.getElementById('bs-handle-buttons');
        if (btns) btns.style.display = 'flex';

        const stopView = document.getElementById('bs-stop-view');
        if (stopView) {
            stopView.style.display = 'none';
            stopView.replaceChildren();
            delete stopView.dataset.stopIds;
        }

        ['bs-search-wrapper', 'bs-favorites-section'].forEach(id => {
            const el = document.getElementById(id);
            if (el) { el.style.display = ''; delete el.dataset.hiddenByStop; }
        });

        _refreshBottomSheetGreeting();
    });

    if (refresh) {
        _refreshBottomSheetFavorites(true);
        if (!BottomSheet.expanded) BottomSheet.expand();
        if (locationMarker) void _updateNearestStopWidget(locationMarker.getLatLng());
    }
}

function _renderNoFavoriteDepartures(container) {
    const message = document.createElement('span');
    message.className = 'bs-fav-no-data';
    message.textContent = t('nodepartures');
    _replaceBottomSheetContent(container, message);
}

function _displayFavTimes(container, departures, favorite) {
    const groups = Object.create(null);
    for (const departure of departures) addStopPassage(groups, departure);
    const entries = Object.values(groups);
    if (!entries.length) {
        _renderNoFavoriteDepartures(container);
        return;
    }
    const rows = document.createDocumentFragment();
    const context = JSON.stringify(['favorite-destination', favorite.routeId, favorite.destinationId, favorite.directionId]);
    for (const group of entries) {
        const color = lineColors[group.routeId] || '#444';
        if (entries.length > 1) {
            const label = document.createElement('div');
            label.className = 'bs-fav-stop-name';
            label.textContent = `${lineName[group.routeId] || group.routeId} · ${group.dest}`;
            rows.appendChild(label);
        }
        renderDepartureGroup(rows, group, departureGroupKey(context, [favorite.stopId], group), {
            color, textColor: getTextColor(color)
        });
    }
    container.classList.add('bs-departure-groups');
    _replaceBottomSheetContent(container, rows);
}

function openFavoriteSchedule(favorite) {
    if (!favorite?.routeId || !favorite.stopId) return;
    const query = new URLSearchParams({ network: favorite.network || networkOf(favorite.routeId) || window.ACTIVE_NETWORK,
        route: rawId(favorite.routeId), stop: rawId(favorite.stopId) });
    if (favorite.destinationId) query.set('destination', favorite.destinationId);
    if (favorite.directionId != null) query.set('direction', favorite.directionId);
    showUpdatePopup('schedule.html?' + query);
}

async function fetchRealtimeDataForFavorite(favorite) {
    const { routeId, stopId, destinationId, directionId } = favorite;
    const arrivals = await _collectStopDepartures([stopId], routeId, destinationId, directionId);
    const nightRouteId = routeId && !_isNightLine(routeId) ? _getNightCounterpart(routeId) : null;
    if (nightRouteId) {
        try {
            const night = await _collectStopDepartures([stopId], nightRouteId, destinationId);
            arrivals.push(...night.map(item => ({ ...item, fromNightLine: true })));
        } catch (error) {
            console.warn('Horaires de la ligne de nuit indisponibles', error);
        }
    }
    return arrivals.sort((a, b) => a.time - b.time);
}

document.addEventListener('DOMContentLoaded', () => {
    try {
        BottomSheet.init();
        _wireBottomSheetButtons();
        _injectReportButton();
        _refreshBottomSheetGreeting();
        _refreshBottomSheetFavorites(true);

        if (localStorage.getItem('nepasafficheraccueil') === 'true') {
            BottomSheet.collapse();
        } else {
            setTimeout(() => BottomSheet.expand(), 350);
        }
    } catch (e) {
        console.error('Bottom sheet init failed:', e);
    }
});

window.addEventListener('message', (event) => {
    if (event.origin === location.origin && event.source === document.getElementById('webview-frame')?.contentWindow &&
        event.data?.action === 'favoriteChanged' && networkManager?.entries.get(event.data.network)?.live &&
        !NetworkPlugins.customId(event.data.network) && Array.isArray(event.data.favorites)) {
        writeNetworkPreference('favoriteSchedules', JSON.stringify(event.data.favorites), event.data.network);
        _refreshBottomSheetFavorites();
    }
});



(function initSnapEdgeZoom() {
    const MIN_ZOOM  = 2;
    const MAX_ZOOM  = 19;
    const SENS      = 0.032;
    const SMOOTH_MS = 180;

    const EMOJIS_BY_ZOOM = [
        { min: 17, e: '🔍' },
        { min: 14, e: '🏙️' },
        { min: 11, e: '🌆' },
        { min:  8, e: '🌍' },
        { min:  0, e: '🛸' },
    ];

    let zone, emojiEl;
    let active    = false;
    let startY    = 0;
    let startZoom = 12;
    let lastClientY = 0;
    let targetZoom  = 12;
    let currentZoom = 12;
    let rafId = null;
    let lastEmojiStr = '';
    let centerLat = null, centerLng = null;

    function getMap() { return window.mapInstance || window.map; }

    function getEmoji(z) {
        for (const row of EMOJIS_BY_ZOOM) if (z >= row.min) return row.e;
        return '🛸';
    }

    function lerp(a, b, t) { return a + (b - a) * t; }

    function smoothLoop() {
        const m = getMap();
        if (!m || !active) { rafId = null; return; }

        const diff = targetZoom - currentZoom;
        if (Math.abs(diff) > 0.004) {
            currentZoom = lerp(currentZoom, targetZoom, 0.13);
            const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, currentZoom));

            if (centerLat !== null) {
                m.setView([centerLat, centerLng], clamped, { animate: false });
            } else {
                m.setZoom(clamped, { animate: false });
            }

            const emoji = getEmoji(clamped);
            if (emoji !== lastEmojiStr) {
                lastEmojiStr = emoji;
                emojiEl.classList.remove('pop');
                void emojiEl.offsetWidth;
                emojiEl.textContent = emoji;
                emojiEl.classList.add('pop');
                if (typeof safeVibrate === 'function') safeVibrate([10]);
            }
        }

        emojiEl.style.top = lastClientY + 'px';
        rafId = requestAnimationFrame(smoothLoop);
    }


    function onDown(e) {
        const m = getMap();
        if (!m) return;

        const pt = e.touches ? e.touches[0] : e;
        startY      = pt.clientY;
        lastClientY = pt.clientY;
        startZoom   = m.getZoom();
        targetZoom  = startZoom;
        currentZoom = startZoom;
        active      = true;
        lastEmojiStr = '';

        const c = m.getCenter();
        centerLat = c.lat;
        centerLng = c.lng;

        emojiEl.style.top = pt.clientY + 'px';
        emojiEl.textContent = getEmoji(startZoom);
        lastEmojiStr = emojiEl.textContent;
        emojiEl.classList.remove('pop');
        void emojiEl.offsetWidth;
        emojiEl.classList.add('visible');

        if (rafId) cancelAnimationFrame(rafId);
        rafId = requestAnimationFrame(smoothLoop);

        e.preventDefault();
        e.stopPropagation();
    }

    function onMove(e) {
        if (!active) return;
        const pt = e.touches ? e.touches[0] : e;
        lastClientY = pt.clientY;

        const dy = startY - pt.clientY;
        targetZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, startZoom + dy * SENS));

        emojiEl.style.top = pt.clientY + 'px';
        e.preventDefault();
        e.stopPropagation();
    }

    function onUp(e) {
        if (!active) return;
        active = false;
        if (rafId) { cancelAnimationFrame(rafId); rafId = null; }

        const m = getMap();
        if (m) {
            const finalZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, targetZoom));
            if (centerLat !== null) {
                m.setView([centerLat, centerLng], finalZoom, {
                    animate: true,
                    duration: 0.4
                });
            } else {
                m.setZoom(finalZoom, { animate: true, duration: 0.4 });
            }
        }

        centerLat = null;
        centerLng = null;

        emojiEl.classList.remove('visible');
        e.stopPropagation();
    }

    function waitReady() {
        zone    = document.getElementById('snap-edge-zone');
        emojiEl = document.getElementById('snap-edge-emoji');
        if (!zone || !emojiEl || !getMap()) return;

        zone.addEventListener('pointerdown',  onDown, { passive: false });
        zone.addEventListener('touchstart',   onDown, { passive: false });
        window.addEventListener('pointermove', onMove, { passive: false });
        window.addEventListener('touchmove',   onMove, { passive: false });
        window.addEventListener('pointerup',   onUp);
        window.addEventListener('pointercancel', onUp);
        window.addEventListener('touchend',    onUp);
        window.addEventListener('touchcancel', onUp);
    }

    window.addEventListener('mbf-map-ready', waitReady, { once: true });
})();

// Vive l'ia qui m'a pondu ce code en 30 secondes lol
// j'espère que ça marche du premier coup j'ai pas envie de tout revoir à la main
// update du lendemain : ça marche mais j'ai quand meme du revoir des trucs

const REPORT_TTL_MS = 2 * 60 * 60 * 1000;
const REPORT_COOLDOWN_MS = 60 * 1000;
const REPORT_DUPLICATE_RADIUS_M = 150;
const REPORT_NOTE_MAX = 200;

const REPORT_TYPES = [
    { id: 'delay',      emoji: '⏱️', color: '#ff9f0a', fr: 'Retard' },
    { id: 'breakdown',  emoji: '🔧', color: '#ff453a', fr: 'Véhicule en panne' },
    { id: 'crowded',    emoji: '👥', color: '#0a84ff', fr: 'Véhicule bondé' },
    { id: 'accident',   emoji: '🚧', color: '#ff453a', fr: 'Accident / blocage' },
    { id: 'detour',     emoji: '↪️', color: '#ff9f0a', fr: 'Déviation' },
    { id: 'cancelled',  emoji: '🚫', color: '#8e8e93', fr: 'Passage supprimé' },
    { id: 'incident',   emoji: '⚠️', color: '#ff375f', fr: 'Incident voyageur' },
    { id: 'other',      emoji: '💬', color: '#636366', fr: 'Autre' }
];

window._reports = window._reports || new Map();
window._reportsLayer = null;
window._reportsUnsub = null;
window._reportsSweepTimer = null;

function _rptT(key, fallback) {
    try {
        const v = t(key);
        return (v && v !== key) ? v : fallback;
    } catch (_) {
        return fallback;
    }
}

function _escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function _reportTypeInfo(id) {
    const info = REPORT_TYPES.find(r => r.id === id) || REPORT_TYPES[REPORT_TYPES.length - 1];
    return { ...info, label: _rptT('report_type_' + info.id, info.fr) };
}

function _reportsDb() {
    if (!window.firebase || !firebase.apps || !firebase.apps.length || !firebase.firestore) return null;
    return firebase.firestore();
}

function _reportTimeAgo(ms) {
    const diffMin = Math.max(0, Math.round((Date.now() - ms) / 60000));
    if (diffMin < 1) return _rptT('report_just_now', 'à l\'instant');
    if (diffMin < 60) return `${_rptT('report_ago', 'il y a')} ${diffMin} min`;
    const h = Math.floor(diffMin / 60);
    const m = diffMin % 60;
    return `${_rptT('report_ago', 'il y a')} ${h} h${m ? ' ' + String(m).padStart(2, '0') : ''}`;
}

function containsForbiddenReportContent(text) {
    if (!text) return false;

    const leet = { '0': 'o', '1': 'l', '3': 'e', '4': 'a', '5': 's', '@': 'a', '$': 's' };

    const compact = text
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[01345@$]/g, ch => leet[ch])
        .replace(/[^a-z]/g, '');

    const forbidden = [
        'control',
        'kontrol',
        'verif',
        'poli',
        'ticke',
        'akh',
        'shmi',
        'flic',
    ];

    return forbidden.some(word => compact.includes(word));
}

function _injectReportWarnStyles() {
    if (document.getElementById('rpt-warn-styles')) return;
    const style = document.createElement('style');
    style.id = 'rpt-warn-styles';
    style.textContent = `
        .rpt-warn {
            display: none; align-items: flex-start; gap: 10px;
            background: rgba(255,69,58,0.18); border: 1px solid rgba(255,69,58,0.55);
            border-radius: 14px; padding: 10px 12px; margin-bottom: 12px;
            font-size: 13px; line-height: 1.35;
            animation: rptPop 0.45s cubic-bezier(0.25,1.5,0.5,1);
        }
        .rpt-warn.visible { display: flex; }
        .rpt-warn-ico { font-size: 18px; flex-shrink: 0; }
        #rpt-note.rpt-note-forbidden { border-color: #ff453a !important; }
        .rpt-btn-primary.rpt-blocked { background: rgba(255,255,255,0.12); color: rgba(255,255,255,0.45); }
    `;
    document.head.appendChild(style);
}

function _requireLoginForReport() {
    safeVibrate?.([30, 40, 30], true);
    showFluentPopup({
        title: _rptT('report_login_title', 'Connexion requise'),
        message: _rptT('report_login_msg', 'Connecte-toi pour signaler un problème ou confirmer un signalement'),
        buttons: {
            primary: _rptT('login_title', 'Se connecter'),
            primaryAction: () => {
                fluentPopupManager.close();
                setTimeout(() => {
                    if (typeof MyBusFinderWelcome !== 'undefined' && MyBusFinderWelcome.open) {
                        MyBusFinderWelcome.open();
                    }
                }, 350);
            },
            secondary: _rptT('cancel', 'Annuler'),
            secondaryAction: () => fluentPopupManager.close()
        }
    });
}

function _getReportPosition() {
    return new Promise((resolve, reject) => {
        if (locationMarker) {
            const ll = locationMarker.getLatLng();
            resolve({
                lat: ll.lat,
                lng: ll.lng,
                accuracy: locationCircle ? locationCircle.getRadius() : 0
            });
            return;
        }
        if (!navigator.geolocation) {
            reject(new Error('geolocation_unsupported'));
            return;
        }
        navigator.geolocation.getCurrentPosition(
            (pos) => resolve({
                lat: pos.coords.latitude,
                lng: pos.coords.longitude,
                accuracy: pos.coords.accuracy || 0
            }),
            (err) => reject(err),
            { enableHighAccuracy: true, maximumAge: 5000, timeout: 10000 }
        );
    });
}

function _findNearestVehicleForReport(latlng, maxMeters = 80) {
    let best = null;
    let bestDist = maxMeters;
    markerPool.active.forEach((m, id) => {
        const d = latlng.distanceTo(vehicleReferenceLatLng(m));
        if (d < bestDist) {
            bestDist = d;
            best = {
                routeId: networkOf(m.line) === reportNetworkId && rawId(m.line) !== 'Inconnu' ? rawId(m.line) : null,
                label: String(m.vehicleData?.vehicle?.label || m.vehicleData?.vehicle?.id || id)
                    .replace('TCAR:Vehicle::', '').replace(':LOC', '')
            };
        }
    });
    return best;
}

function reportOpacity(ratio) {
    return (0.6 + 0.4 * Math.max(0, Math.min(1, ratio))).toFixed(2);
}

function _reportIcon(info, likeCount, remainingRatio) {
    const opacity = reportOpacity(remainingRatio);
    return L.divIcon({
        className: '',
        iconSize: [38, 38],
        iconAnchor: [19, 19],
        popupAnchor: [0, -18],
        html: `
            <div class="rpt-pin" style="--rpt-color:${info.color}; opacity:${opacity};">
                ${info.emoji}
                ${likeCount > 1 ? `<span class="rpt-badge">${likeCount}</span>` : ''}
            </div>`
    });
}

function _reportPopupHtml(id, d) {
    const info = _reportTypeInfo(d.type);
    const uid = window.MBF_Auth?.currentUid;
    const liked = !!uid && (d.likedBy || []).includes(uid);
    const mine = !!uid && d.uid === uid;
    const createdMs = d.createdAt?.toMillis?.() || Date.now();

    let lineBadge = '';
    if (d.routeId) {
        const routeId = networkKey(d.network, d.routeId);
        const color = lineColors[routeId] || '#444';
        lineBadge = `<span class="rpt-line-badge" style="background:${color};color:${getTextColor(color)};">
            ${_escapeHtml(lineName[routeId] || d.routeId)}</span>`;
    }

    let imageHtml = '';
    if (d.hasImage) {
        _injectReportImageStyles();
        const cached = window._reportImageCache.get(id);
        if (cached) {
            imageHtml = `<img class="rpt-popup-img" src="${cached}" alt="" onclick="openReportImage('${id}')">`;
        } else if (cached === undefined) {
            imageHtml = `<div class="rpt-popup-img rpt-popup-img-loading"></div>`;
        }
    }

    const noteHtml = d.note
        ? `<div class="rpt-popup-note">« ${_escapeHtml(d.note)} »</div>`
        : '';

    const authorHtml = d.authorName
        ? `<div style="font-size:12px; opacity:0.7; margin-bottom:8px;">👤 ${_rptT('by', 'Par')}
               <b>${_escapeHtml(d.authorName)}</b>${mine ? ' (' + _rptT('report_you', 'toi') + ')' : ''}</div>`
        : '';

    let abuseHtml = '';
    if (!mine) {
        _injectAbuseStyles();
        const abuseDone = localStorage.getItem('mbf_abuse_' + id) === '1';
        abuseHtml = abuseDone
            ? `<div class="rpt-abuse-done">✓ ${_rptT('report_abuse_done', 'Abus signalé')}</div>`
            : `<button class="rpt-abuse-link" onclick="openAbuseModal('${id}')">🚩 ${_rptT('report_abuse_btn', 'Signaler un abus')}</button>`;
    }

    return `
        <div class="rpt-popup" style="padding-top: 14px; padding-bottom: 14px;">
            <div class="rpt-popup-head">
                <span class="rpt-popup-emoji">${info.emoji}</span>
                <div style="flex:1; min-width:0;">
                    <div class="rpt-popup-title">${_escapeHtml(info.label)} ${lineBadge}</div>
                    <div class="rpt-popup-sub">${_reportTimeAgo(createdMs)}${d.vehicleLabel ? ' - ' + _escapeHtml(d.vehicleLabel) : ''}</div>
                </div>
            </div>
            ${imageHtml}
            ${authorHtml}
            ${noteHtml}
            <div class="rpt-popup-actions">
                <button class="rpt-like-btn ${liked ? 'liked' : ''}" onclick="toggleReportLike('${id}')">
                    ${liked ? '✅ ' + _rptT('report_confirmed', 'Toujours là') : '👍 ' + _rptT('report_still_there', 'Toujours là')}
                    <span class="rpt-like-count">${d.likeCount || 0}</span>
                </button>
                ${mine ? `<button class="rpt-del-btn" onclick="deleteReport('${id}')" title="${_rptT('delete', 'Supprimer')}">🗑️</button>` : ''}
            </div>
            ${abuseHtml}
        </div>`;
}

function _removeReportMarker(id) {
    const entry = window._reports.get(id);
    if (!entry) return;
    try {
        if (entry.marker) {
            entry.marker.closePopup();
            if (window._reportsLayer) window._reportsLayer.removeLayer(entry.marker);
        }
    } catch (_) {}
    window._reports.delete(id);
    window._reportImageCache.delete(id);
    window._reportImageLoading.delete(id);
}

function _upsertReportMarker(id, d) {
    if (!window._reportsLayer || !window.mapInstance) return;
    if (typeof d.lat !== 'number' || typeof d.lng !== 'number') return;

    const info = _reportTypeInfo(d.type);
    const remainingRatio = ((d.expiresAt?.toMillis?.() || 0) - Date.now()) / REPORT_TTL_MS;
    const icon = _reportIcon(info, d.likeCount || 0, remainingRatio);

    const existing = window._reports.get(id);
    if (existing && existing.marker) {
        existing.data = d;
        existing.marker.setIcon(icon);
        existing.marker.setLatLng([d.lat, d.lng]);
        existing.marker.setPopupContent(_reportPopupHtml(id, d));
        return;
    }

    const marker = L.marker([d.lat, d.lng], {
        icon,
        pane: 'reportsPane',
        riseOnHover: true
    });
    marker.bindPopup(_reportPopupHtml(id, d), {
        closeButton: false,
        className: 'rpt-leaflet-popup',
        minWidth: 220,
        maxWidth: 280
    });
    marker.on('popupopen', () => {
        const entry = window._reports.get(id);
        if (entry) {
            marker.setPopupContent(_reportPopupHtml(id, entry.data));
            _ensureReportImage(id);
        }
        safeVibrate?.([30]);
        soundsUX('MBF_VehicleOpen');
    });
    window._reportsLayer.addLayer(marker);
    window._reports.set(id, { data: d, marker });
}

function stopReportsListener() {
    if (window._reportsUnsub) {
        try { window._reportsUnsub(); } catch (_) {}
        window._reportsUnsub = null;
    }
    if (window._reportsSweepTimer) {
        clearInterval(window._reportsSweepTimer);
        window._reportsSweepTimer = null;
    }
    try {
        if (window._reportsLayer) {
            window._reportsLayer.clearLayers();
            if (window.mapInstance && window.mapInstance.hasLayer(window._reportsLayer)) {
                window.mapInstance.removeLayer(window._reportsLayer);
            }
        }
    } catch (_) {}
    window._reportsLayer = null;
    window._reports.clear();
    window._reportImageCache.clear();
    window._reportImageLoading.clear();
}

function startReportsListener(attempt = 0) {
    stopReportsListener();
    const networks = reportNetworks;
    if (!networks.size) return;

    const db = _reportsDb();
    if (!db || !window.mapInstance) {
        if (attempt < 20) {
            const epoch = networkEpoch;
            setTimeout(() => { if (epoch === networkEpoch && networks === reportNetworks) startReportsListener(attempt + 1); }, 500);
        }
        return;
    }

    const m = window.mapInstance;
    if (!m.getPane('reportsPane')) {
        m.createPane('reportsPane');
        m.getPane('reportsPane').style.zIndex = 610;
    }
    window._reportsLayer = L.layerGroup().addTo(m);

    window._reportsUnsub = db.collection('reports')
        .where('expiresAt', '>', firebase.firestore.Timestamp.now())
        .onSnapshot(
            (snap) => {
                if (networks !== reportNetworks) return;
                snap.docChanges().forEach(change => {
                    const id = change.doc.id;
                    const d = change.doc.data();
                    const expired = !d.expiresAt || d.expiresAt.toMillis() <= Date.now();
                    const allowedType = REPORT_TYPES.some(r => r.id === d.type);
                    const forbidden = containsForbiddenReportContent(d.note);
                    const flagged = (d.abuseCount || 0) >= REPORT_ABUSE_HIDE_THRESHOLD;

                    if (change.type === 'removed' || !networks.has(d.network) || expired || !allowedType || forbidden || flagged) {
                        _removeReportMarker(id);
                        return;
                    }
                    _upsertReportMarker(id, d);
                });
            },
            (err) => console.warn('[Reports] onSnapshot échoué', err)
        );

    window._reportsSweepTimer = setInterval(() => {
        if (document.hidden) return;
        const now = Date.now();
        window._reports.forEach((entry, id) => {
            const exp = entry.data.expiresAt?.toMillis?.() || 0;
            if (exp <= now) {
                _removeReportMarker(id);
            } else {
                const pin = entry.marker.getElement()?.querySelector('.rpt-pin');
                if (pin) pin.style.opacity = reportOpacity((exp - now) / REPORT_TTL_MS);
                if (entry.marker.isPopupOpen()) entry.marker.setPopupContent(_reportPopupHtml(id, entry.data));
            }
        });
    }, 30000);
}

async function toggleReportLike(reportId) {
    const uid = window.MBF_Auth?.currentUid;
    if (!uid) { _requireLoginForReport(); return false; }

    const db = _reportsDb();
    if (!db) return false;

    const ref = db.collection('reports').doc(reportId);
    const imgRef = db.collection('reportImages').doc(reportId);
    const FV = firebase.firestore.FieldValue;
    const TS = firebase.firestore.Timestamp;

    try {
        await db.runTransaction(async (tx) => {
            const snap = await tx.get(ref);
            if (!snap.exists) throw new Error('report_gone');
            const d = snap.data();
            const alreadyLiked = (d.likedBy || []).includes(uid);

            // Toutes les lectures avant les écritures
            let imgSnap = null;
            if (!alreadyLiked && d.hasImage) imgSnap = await tx.get(imgRef);

            if (alreadyLiked) {
                tx.update(ref, {
                    likedBy: FV.arrayRemove(uid),
                    likeCount: Math.max(0, (d.likeCount || 1) - 1)
                });
            } else {
                const newExpiry = TS.fromMillis(Date.now() + REPORT_TTL_MS);
                tx.update(ref, {
                    likedBy: FV.arrayUnion(uid),
                    likeCount: (d.likeCount || 0) + 1,
                    lastLikeAt: TS.now(),
                    expiresAt: newExpiry
                });
                if (imgSnap && imgSnap.exists) {
                    tx.update(imgRef, { expiresAt: newExpiry });
                }
            }
        });
        safeVibrate?.([30], true);
        soundsUX('MBF_SettingOn');
        return true;
    } catch (err) {
        console.warn('[Reports] like échoué', err);
        toastBottomRight?.error?.(_rptT('report_like_error', 'Impossible de confirmer ce signalement.'));
        soundsUX('MBF_NotificationError');
        return false;
    }
}
window.toggleReportLike = toggleReportLike;

async function deleteReport(reportId) {
    const uid = window.MBF_Auth?.currentUid;
    const entry = window._reports.get(reportId);
    if (!uid || !entry || entry.data.uid !== uid) return;

    const hadImage = !!entry.data.hasImage;

    try {
        await _reportsDb().collection('reports').doc(reportId).delete();
        _removeReportMarker(reportId);
        safeVibrate?.([30, 40, 30], true);
        toastBottomRight?.success?.(_rptT('report_deleted', 'Signalement supprimé.'));
    } catch (err) {
        console.warn('[Reports] suppression échouée', err);
        toastBottomRight?.error?.(_rptT('report_delete_error', 'Suppression impossible.'));
        return;
    }

    if (hadImage) {
        try {
            await _reportsDb().collection('reportImages').doc(reportId).delete();
        } catch (err) {
            console.warn('[Reports] suppression photo ignorée', err);
        }
    }
}
window.deleteReport = deleteReport;

async function submitReport({ type, note, position, imageB64 = null }) {
    if (!reportNetworkId) return false;
    const uid = window.MBF_Auth?.currentUid;
    if (!uid) { _requireLoginForReport(); return { ok: false }; }

    if (!REPORT_TYPES.some(r => r.id === type)) return { ok: false };

    if (containsForbiddenReportContent(note)) {
        toastBottomRight?.error?.(_rptT('report_forbidden_toast', 'Le signalement de contrôleurs n\'est pas autorisé.'));
        soundsUX('MBF_NotificationError');
        return { ok: false };
    }

    if (imageB64 && (typeof imageB64 !== 'string'
        || imageB64.length > REPORT_IMAGE_MAX_B64
        || !/^[A-Za-z0-9+/]+={0,2}$/.test(imageB64))) {
        toastBottomRight?.error?.(_rptT('report_photo_error', 'Photo invalide.'));
        return { ok: false };
    }

    const db = _reportsDb();
    if (!db) {
        toastBottomRight?.error?.(_rptT('report_unavailable', 'Service de signalement indisponible.'));
        return { ok: false };
    }

    const last = parseInt(localStorage.getItem('mbf_last_report_at') || '0', 10);
    if (Date.now() - last < REPORT_COOLDOWN_MS) {
        const wait = Math.ceil((REPORT_COOLDOWN_MS - (Date.now() - last)) / 1000);
        toastBottomRight?.info?.(`${_rptT('report_wait', 'Patiente encore')} ${wait} s`);
        return { ok: false };
    }

    const cleanNote = String(note || '').trim().slice(0, REPORT_NOTE_MAX);
    const here = L.latLng(position.lat, position.lng);

    if (!imageB64) {
        for (const [id, entry] of window._reports) {
            const d = entry.data;
            if (d.type !== type) continue;
            if ((d.expiresAt?.toMillis?.() || 0) <= Date.now()) continue;
            if (L.latLng(d.lat, d.lng).distanceTo(here) > REPORT_DUPLICATE_RADIUS_M) continue;

            const alreadyLiked = (d.likedBy || []).includes(uid);
            if (!alreadyLiked) await toggleReportLike(id);
            localStorage.setItem('mbf_last_report_at', String(Date.now()));
            toastBottomRight?.info?.(_rptT('report_already_exists', 'Ce signalement existait déjà.'));
            return { ok: true, mode: 'confirmed', id };
        }
    }

    const TS = firebase.firestore.Timestamp;
    const now = TS.now();
    const vehicle = _findNearestVehicleForReport(here, 80);

    const doc = {
        type,
        note: cleanNote,
        lat: position.lat,
        lng: position.lng,
        accuracy: Math.round(position.accuracy || 0),
        network: reportNetworkId,
        uid,
        authorName: _getReportAuthorName(),
        likedBy: [uid],
        likeCount: 1,
        createdAt: now,
        lastLikeAt: now,
        expiresAt: TS.fromMillis(now.toMillis() + REPORT_TTL_MS),
        routeId: vehicle?.routeId || null,
        vehicleLabel: vehicle?.label || null,
        hasImage: !!imageB64,
        appVersion: window.VERSION_NAME || null
    };

    let ref;
    try {
        ref = await db.collection('reports').add(doc);
        localStorage.setItem('mbf_last_report_at', String(Date.now()));
    } catch (err) {
        console.error('[Reports] création échouée', err);
        toastBottomRight?.error?.(_rptT('report_send_error', 'Envoi impossible, réessaie dans un instant.'));
        soundsUX('MBF_NotificationError');
        return { ok: false };
    }

    let imageOk = true;
    if (imageB64) {
        try {
            await db.collection('reportImages').doc(ref.id).set({
                b64: imageB64,
                uid,
                createdAt: now,
                expiresAt: doc.expiresAt
            });
        } catch (imgErr) {
            console.warn('[Reports] envoi photo échoué', imgErr);
            imageOk = false;
            toastBottomRight?.info?.(_rptT('report_photo_failed', 'Signalement envoyé, mais la photo n\'a pas pu l\'être.'));
        }
    }

    return { ok: true, mode: 'created', id: ref.id, imageOk };
}

function closeReportModal() {
    const overlay = document.getElementById('rpt-overlay');
    if (!overlay) return;
    overlay.classList.remove('visible');
    soundsUX('MBF_SelectedVehicle_DoorClose');
    setTimeout(() => overlay.remove(), 320);
}

function openReportModal(presetType = null) {
    if (!reportNetworkId) return;
    if (document.getElementById('rpt-overlay')) return;

    if (!window.MBF_Auth?.isLoggedIn) {
        _requireLoginForReport();
        return;
    }

    _injectReportStyles();
    _injectReportWarnStyles();
    _injectReportImageStyles();
    safeVibrate?.([30], true);
    soundsUX('MBF_Popup');

    const state = {
        type: REPORT_TYPES.some(r => r.id === presetType) ? presetType : null,
        position: null,
        blocked: false,
        submitting: false,
        image: null,
        processingImage: false
    };

    const overlay = document.createElement('div');
    overlay.id = 'rpt-overlay';
    overlay.className = 'rpt-overlay';

    const typesHtml = REPORT_TYPES.map(r => {
        const info = _reportTypeInfo(r.id);
        return `
            <button type="button" class="rpt-type ripple-container" data-type="${r.id}" style="--rpt-color:${r.color};">
                <span class="rpt-type-emoji">${r.emoji}</span>
                <span class="rpt-type-label">${_escapeHtml(info.label)}</span>
            </button>`;
    }).join('');

    overlay.innerHTML = `
        <div class="rpt-modal" role="dialog" aria-modal="true">
            <div class="rpt-grabber"></div>
            <h2 class="rpt-title">${_rptT('report_title', 'Signaler un problème')}</h2>

            <div class="rpt-grid" id="rpt-grid">${typesHtml}</div>

            <div class="rpt-warn" id="rpt-warn" role="alert">
                <span class="rpt-warn-ico">🚫</span>
                <span>${_rptT('report_forbidden_msg', 'Le signalement de contrôleurs est interdit en France et n\'est pas autorisé sur My Bus Finder. Pour rappel, un tel signalement vous fait encourir 3750€ d\'amende et 2 mois de prison.')}</span>
            </div>

            <div class="rpt-note-wrap">
                <textarea id="rpt-note" maxlength="${REPORT_NOTE_MAX}" rows="3"
                    placeholder="${_rptT('report_note_placeholder', 'Ajouter une note (facultatif) : ligne, arrêt, véhicule, détails...')}"></textarea>
                <span class="rpt-count" id="rpt-count">0/${REPORT_NOTE_MAX}</span>
            </div>

            <div class="rpt-photo-row">
                <button type="button" class="rpt-photo-btn" id="rpt-photo-btn"></button>
                <div class="rpt-photo-preview" id="rpt-photo-preview">
                    <img id="rpt-photo-img" alt="">
                    <button type="button" class="rpt-photo-remove" id="rpt-photo-remove" aria-label="${_rptT('delete', 'Supprimer')}">✕</button>
                </div>
                <input type="file" id="rpt-photo-input" accept="image/*" hidden>
            </div>

            <div class="rpt-actions">
                <button type="button" class="rpt-btn rpt-btn-secondary" id="rpt-cancel">${_rptT('cancel', 'Annuler')}</button>
                <button type="button" class="rpt-btn rpt-btn-primary" id="rpt-submit">${_rptT('report_send', 'Envoyer')}</button>
            </div>
        </div>`;

    document.body.appendChild(overlay);

    const grid = overlay.querySelector('#rpt-grid');
    const noteEl = overlay.querySelector('#rpt-note');
    const countEl = overlay.querySelector('#rpt-count');
    const warnEl = overlay.querySelector('#rpt-warn');
    const submitBtn = overlay.querySelector('#rpt-submit');

    const photoBtn = overlay.querySelector('#rpt-photo-btn');
    const photoInput = overlay.querySelector('#rpt-photo-input');
    const photoPreview = overlay.querySelector('#rpt-photo-preview');
    const photoImg = overlay.querySelector('#rpt-photo-img');
    const photoRemove = overlay.querySelector('#rpt-photo-remove');

    function selectType(id) {
        state.type = id;
        grid.querySelectorAll('.rpt-type').forEach(b => {
            b.classList.toggle('selected', b.dataset.type === id);
        });
    }

    function applyBlockState(isBlocked) {
        const wasBlocked = state.blocked;
        state.blocked = isBlocked;
        warnEl.classList.toggle('visible', isBlocked);
        noteEl.classList.toggle('rpt-note-forbidden', isBlocked);
        submitBtn.classList.toggle('rpt-blocked', isBlocked);
        if (isBlocked && !wasBlocked) {
            safeVibrate?.([60, 40, 60], true);
            soundsUX('MBF_NotificationError');
        }
    }

    function refreshPhotoUi() {
        if (state.image) {
            photoImg.src = state.image.dataUrl;
            photoPreview.style.display = 'block';
            photoBtn.textContent = '🔄 ' + _rptT('report_change_photo', 'Changer la photo');
        } else {
            photoImg.removeAttribute('src');
            photoPreview.style.display = 'none';
            photoBtn.textContent = '📷 ' + _rptT('report_add_photo', 'Ajouter une photo');
            photoInput.value = '';
        }
    }

    refreshPhotoUi();

    if (state.type) selectType(state.type);

    grid.addEventListener('click', (e) => {
        const btn = e.target.closest('.rpt-type');
        if (!btn) return;
        safeVibrate?.([20], true);
        soundsUX('MBF_SettingOn');
        selectType(btn.dataset.type);
    });

    noteEl.addEventListener('input', () => {
        countEl.textContent = `${noteEl.value.length}/${REPORT_NOTE_MAX}`;
        applyBlockState(containsForbiddenReportContent(noteEl.value));
    });

    photoBtn.addEventListener('click', () => {
        if (state.processingImage) return;
        photoInput.click();
    });

    photoInput.addEventListener('change', async () => {
        const file = photoInput.files && photoInput.files[0];
        if (!file) return;

        state.processingImage = true;
        photoBtn.disabled = true;
        photoBtn.textContent = '...';

        try {
            state.image = await _compressReportImage(file);
            safeVibrate?.([20], true);
            soundsUX('MBF_SettingOn');
        } catch (err) {
            console.warn('[Reports] image refusée', err);
            state.image = null;
            toastBottomRight?.error?.(_rptT('report_photo_error', 'Impossible de traiter cette photo.'));
            soundsUX('MBF_NotificationError');
        } finally {
            state.processingImage = false;
            photoBtn.disabled = false;
            refreshPhotoUi();
        }
    });

    photoRemove.addEventListener('click', () => {
        state.image = null;
        safeVibrate?.([20], true);
        refreshPhotoUi();
    });

    overlay.querySelector('#rpt-cancel').addEventListener('click', closeReportModal);
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) closeReportModal();
    });

    submitBtn.addEventListener('click', async () => {
        if (state.submitting || state.processingImage) return;

        if (containsForbiddenReportContent(noteEl.value)) {
            applyBlockState(true);
            warnEl.classList.remove('visible');
            void warnEl.offsetWidth;
            warnEl.classList.add('visible');
            return;
        }

        if (!state.type) {
            grid.classList.remove('rpt-shake');
            void grid.offsetWidth;
            grid.classList.add('rpt-shake');
            safeVibrate?.([40, 30, 40], true);
            toastBottomRight?.info?.(_rptT('report_choose_type', 'Choisis d\'abord un type de signalement.'));
            return;
        }
        if (!state.position) {
            toastBottomRight?.info?.(_rptT('report_no_position', 'Position indisponible : active la géolocalisation.'));
            return;
        }

        state.submitting = true;
        submitBtn.disabled = true;
        submitBtn.textContent = '...';

        const res = await submitReport({
            type: state.type,
            note: noteEl.value,
            position: state.position,
            imageB64: state.image ? state.image.b64 : null
        });

        state.submitting = false;
        submitBtn.disabled = false;
        submitBtn.textContent = _rptT('report_send', 'Envoyer');

        if (res.ok) {
            safeVibrate?.([30, 40, 30], true);
            soundsUX('MBF_Success');
            if (res.mode === 'created' && res.imageOk !== false) {
                toastBottomRight?.success?.(_rptT('report_thanks', 'Merci ! Ton signalement est en ligne.'));
            }
            closeReportModal();
            if (typeof BottomSheet !== 'undefined') BottomSheet.collapse();
            smoothFlyTo([state.position.lat, state.position.lng], Math.max(window.mapInstance.getZoom(), 16));
        }
    });

    requestAnimationFrame(() => overlay.classList.add('visible'));

    _getReportPosition()
        .then(pos => {
            state.position = pos;
        })
        .catch(() => {
            toastBottomRight?.info?.(_rptT('report_no_position', 'Position indisponible'));
        });
}

window.openReportModal = openReportModal;
window.closeReportModal = closeReportModal;

function _injectReportButton() {
    if (document.getElementById('bs-report-section')) return;

    const fav = document.getElementById('bs-favorites-section');
    const host = fav ? fav.parentNode : document.getElementById('bs-content');
    if (!host) return;

    _injectReportStyles();

    const section = document.createElement('div');
    section.id = 'bs-report-section';
    section.innerHTML = `
        <button type="button" class="rpt-open-btn ripple-container" id="bs-report-btn">
            <span style="flex:1; text-align:left;">
                ${_rptT('report_open_btn', 'Signaler un problème')}
                <small>${_rptT('report_open_sub', 'Retard, panne...')}</small>
            </span>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="rgba(255,255,255,0.4)"
                 stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
        </button>`;

    host.insertBefore(section, fav || host.firstChild);

    const btn = section.querySelector('#bs-report-btn');
    btn.addEventListener('pointerdown', e => e.stopPropagation());
    btn.addEventListener('click', () => openReportModal());
}

function _injectReportStyles() {
    if (document.getElementById('rpt-styles')) return;
    const style = document.createElement('style');
    style.id = 'rpt-styles';
    style.textContent = `
        #bs-report-section { margin: 0 36px 0px; }

        .rpt-open-btn {
            width: 100%; display: flex; gap: 12px;
            padding: 11px 14px; border: 1px solid rgba(255,255,255,0.16);
            border-radius: 18px; background: rgba(255,255,255,0.1); color: #fff;
            font-family: 'League Spartan', sans-serif; font-size: 16px; font-weight: 600;
            cursor: pointer; backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px);
            transition: transform 0.2s cubic-bezier(0.25,1.5,0.5,1), background 0.2s ease; margin-left: 2px; margin-right: auto;
        }
        .rpt-open-btn:active { transform: scale(0.97); background: rgba(255,255,255,0.18); }
        .rpt-open-btn small { display: block; font-size: 11px; font-weight: 400; opacity: 0.6; margin-top: 1px; }
        .rpt-open-ico {
            width: 38px; height: 38px; border-radius: 12px; flex-shrink: 0;
            background: linear-gradient(135deg, #ff9f0a, #ff453a);
            display: flex; align-items: center; justify-content: center; font-size: 19px;
        }

        .rpt-overlay {
            position: fixed; inset: 0; z-index: 99999999990;
            background: rgba(0,0,0,0.45); backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px);
            display: flex; align-items: flex-end; justify-content: center;
            opacity: 0; transition: opacity 0.3s ease;
        }
        .rpt-overlay.visible { opacity: 1; }
        .rpt-modal {
            width: 100%; max-width: 520px; max-height: 92%; overflow-y: auto;
            background: rgba(30,30,32,0.92); color: #fff;
            border-radius: 26px 26px 0 0; padding: 10px 18px calc(18px + env(safe-area-inset-bottom, 0px));
            font-family: 'League Spartan', sans-serif;
            transform: translateY(100%); transition: transform 0.55s cubic-bezier(0,1,0,1);
            box-shadow: 0 -8px 40px rgba(0,0,0,0.4);
        }
        .rpt-overlay.visible .rpt-modal { transform: translateY(0); }
        .rpt-grabber { width: 40px; height: 4px; border-radius: 2px; background: rgba(255,255,255,0.25); margin: 0 auto 12px; }
        .rpt-title { margin: 0 0 6px; font-size: 22px; font-weight: 700; }

        .rpt-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-bottom: 12px; }
        .rpt-type {
            display: flex; flex-direction: column; align-items: center; gap: 5px;
            padding: 12px 6px; border-radius: 16px; cursor: pointer; color: #fff;
            background: rgba(255,255,255,0.08); border: 2px solid transparent;
            font-family: inherit; transition: transform 0.2s cubic-bezier(0.25,1.5,0.5,1), background 0.2s, border-color 0.2s;
        }
        .rpt-type:active { transform: scale(0.94); }
        .rpt-type.selected { background: color-mix(in srgb, var(--rpt-color) 30%, transparent); border-color: var(--rpt-color); transform: scale(1.03); }
        .rpt-type-emoji { font-size: 24px; line-height: 1; }
        .rpt-type-label { font-size: 12px; text-align: center; line-height: 1.15; }

        .rpt-shake { animation: rptShake 0.4s ease; }
        @keyframes rptShake { 0%,100% { transform: translateX(0); } 20% { transform: translateX(-6px); } 40% { transform: translateX(6px); } 60% { transform: translateX(-4px); } 80% { transform: translateX(4px); } }

        .rpt-hint {
            display: flex; align-items: center; justify-content: space-between; gap: 10px;
            background: rgba(175,82,222,0.2); border: 1px solid rgba(175,82,222,0.5);
            border-radius: 14px; padding: 9px 12px; margin-bottom: 12px; font-size: 13px;
            animation: rptPop 0.45s cubic-bezier(0.25,1.5,0.5,1);
        }
        .rpt-hint button { background: rgba(255,255,255,0.15); border: none; color: #fff; border-radius: 10px; padding: 5px 10px; font-family: inherit; cursor: pointer; flex-shrink: 0; }

        .rpt-note-wrap { position: relative; margin-bottom: 4px; }
        #rpt-note {
            width: 100%; box-sizing: border-box; resize: none; padding: 12px 12px 22px;
            background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.15);
            border-radius: 14px; color: #fff; font-family: inherit; font-size: 15px; outline: none;
        }
        #rpt-note:focus { border-color: rgba(255,255,255,0.4); }
        #rpt-note::placeholder { color: rgba(255,255,255,0.45); }
        .rpt-count { position: absolute; right: 12px; bottom: 8px; font-size: 11px; opacity: 0.45; }

        .rpt-actions { display: flex; gap: 10px; }
        .rpt-btn { flex: 1; padding: 13px; border: none; border-radius: 16px; font-family: inherit; font-size: 16px; font-weight: 600; cursor: pointer; transition: transform 0.2s cubic-bezier(0.25,1.5,0.5,1), opacity 0.2s; }
        .rpt-btn:active { transform: scale(0.96); }
        .rpt-btn:disabled { opacity: 0.5; }
        .rpt-btn-secondary { background: rgba(255,255,255,0.12); color: #fff; }
        .rpt-btn-primary { background: #2c376b; color: #fff; flex: 1.5; }

        .rpt-pin {
            position: relative; width: 36px; height: 36px; border-radius: 50%;
            background: var(--rpt-color); border: 3px solid #fff; font-size: 17px;
            display: flex; align-items: center; justify-content: center;
            box-shadow: 0 3px 10px rgba(0,0,0,0.35); animation: rptPop 0.5s cubic-bezier(0.25,1.5,0.5,1);
        }
        .rpt-badge {
            position: absolute; top: -7px; right: -7px; min-width: 18px; height: 18px; padding: 0 4px;
            box-sizing: border-box; border-radius: 9px; background: #fff; color: #111;
            font-size: 11px; font-weight: 700; display: flex; align-items: center; justify-content: center;
            font-family: 'League Spartan', sans-serif;
        }
        @keyframes rptPop { 0% { transform: scale(0); } 100% { transform: scale(1); } }

        .rpt-leaflet-popup .leaflet-popup-content-wrapper {
            background: rgba(28,28,30,0.7); color: #fff; border-radius: 18px;
            backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px);
            box-shadow: 0 6px 24px rgba(0,0,0,0.4);
        }
        .rpt-leaflet-popup .leaflet-popup-content { margin: 12px 14px; font-family: 'League Spartan', sans-serif; }
        .rpt-leaflet-popup .leaflet-popup-tip { background: rgba(28,28,30,0.9); }
        .rpt-popup-head { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; }
        .rpt-popup-emoji { width: 36px; height: 36px; border-radius: 12px; display: flex; align-items: center; justify-content: center; font-size: 19px; flex-shrink: 0; }
        .rpt-popup-title { font-size: 16px; font-weight: 700; line-height: 1.2; }
        .rpt-popup-sub { font-size: 12px; opacity: 0.6; margin-top: 2px; }
        .rpt-line-badge { display: inline-block; padding: 1px 8px; border-radius: 6px; font-size: 12px; font-weight: 700; margin-left: 4px; vertical-align: middle; }
        .rpt-popup-note { font-size: 13px; opacity: 0.85; background: rgba(255,255,255,0.08); border-radius: 10px; padding: 8px 10px; margin-bottom: 8px; word-break: break-word; }
        .rpt-popup-actions { display: flex; gap: 8px; }
        .rpt-like-btn {
            flex: 1; display: flex; align-items: center; justify-content: center; gap: 8px;
            padding: 9px 12px; border: none; border-radius: 12px; cursor: pointer; color: #fff;
            background: rgba(255,255,255,0.14); font-family: inherit; font-size: 14px; font-weight: 600;
            transition: transform 0.2s cubic-bezier(0.25,1.5,0.5,1), background 0.2s;
        }
        .rpt-like-btn:active { transform: scale(0.95); }
        .rpt-like-btn.liked { background: #1fa855; }
        .rpt-like-count { background: rgba(0,0,0,0.25); border-radius: 8px; padding: 1px 7px; font-size: 12px; }
        .rpt-del-btn { border: none; border-radius: 12px; padding: 0 12px; background: rgba(255,69,58,0.25); cursor: pointer; font-size: 15px; }
        .rpt-popup-expire { font-size: 10.5px; opacity: 0.4; margin-top: 8px; text-align: center; }
    `;
    document.head.appendChild(style);
}

function _getReportAuthorName() {
    const user = window.MBF_Auth?.currentUser;
    const name = (user?.displayName || '').trim();
    return (name || _rptT('report_anonymous', 'Utilisateur MBF')).slice(0, 40);
}


const REPORT_IMAGE_MAX_DIM = 1024;
const REPORT_IMAGE_MAX_B64 = 380000;
const REPORT_IMAGE_PREFIX = 'data:image/jpeg;base64,';

window._reportImageCache = window._reportImageCache || new Map();     // id -> dataUrl | null
window._reportImageLoading = window._reportImageLoading || new Map();

function _compressReportImage(file) {
    return new Promise((resolve, reject) => {
        if (!file || !/^image\//.test(file.type || '')) {
            reject(new Error('not_an_image'));
            return;
        }

        const objectUrl = URL.createObjectURL(file);
        const img = new Image();

        img.onload = () => {
            try {
                const scale = Math.min(1, REPORT_IMAGE_MAX_DIM / Math.max(img.naturalWidth, img.naturalHeight));
                const w = Math.max(1, Math.round(img.naturalWidth * scale));
                const h = Math.max(1, Math.round(img.naturalHeight * scale));

                const canvas = document.createElement('canvas');
                canvas.width = w;
                canvas.height = h;
                const ctx = canvas.getContext('2d');
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(0, 0, w, h);
                ctx.drawImage(img, 0, 0, w, h);

                let quality = 0.75;
                let dataUrl = canvas.toDataURL('image/jpeg', quality);
                while ((dataUrl.length - REPORT_IMAGE_PREFIX.length) > REPORT_IMAGE_MAX_B64 && quality > 0.3) {
                    quality -= 0.1;
                    dataUrl = canvas.toDataURL('image/jpeg', quality);
                }

                if ((dataUrl.length - REPORT_IMAGE_PREFIX.length) > REPORT_IMAGE_MAX_B64) {
                    throw new Error('image_too_large');
                }

                resolve({ dataUrl, b64: dataUrl.slice(REPORT_IMAGE_PREFIX.length) });
            } catch (e) {
                reject(e);
            } finally {
                URL.revokeObjectURL(objectUrl);
            }
        };

        img.onerror = () => {
            URL.revokeObjectURL(objectUrl);
            reject(new Error('image_load_failed'));
        };

        img.src = objectUrl;
    });
}


async function _ensureReportImage(id) {
    const entry = window._reports.get(id);
    if (!entry || !entry.data.hasImage) return;
    if (window._reportImageCache.has(id) || window._reportImageLoading.has(id)) return;

    const db = _reportsDb();
    if (!db) return;

    const request = {};
    window._reportImageLoading.set(id, request);
    const isCurrent = () => window._reportImageLoading.get(id) === request && window._reports.get(id) === entry;
    function cacheImage(value) {
        if (window._reportImageCache.size >= 24) {
            window._reportImageCache.delete(window._reportImageCache.keys().next().value);
        }
        window._reportImageCache.set(id, value);
    }

    try {
        const createdMs = entry.data.createdAt?.toMillis?.() || 0;
        let snap = null;

        for (let attempt = 0; attempt < 3; attempt++) {
            if (!isCurrent()) return;
            snap = await db.collection('reportImages').doc(id).get();
            if (!isCurrent()) return;
            if (snap.exists) break;
            if (Date.now() - createdMs > 120000) break;
            await new Promise(r => setTimeout(r, 2500));
        }

        const b64 = snap && snap.exists ? snap.data().b64 : null;

        const valid = typeof b64 === 'string'
            && b64.length > 0
            && b64.length <= 460000
            && /^[A-Za-z0-9+/]+={0,2}$/.test(b64);

        cacheImage(valid ? REPORT_IMAGE_PREFIX + b64 : null);
    } catch (err) {
        if (!isCurrent()) return;
        console.warn('[Reports] chargement photo échoué', err);
        cacheImage(null);
    } finally {
        if (isCurrent()) window._reportImageLoading.delete(id);
    }

    const current = window._reports.get(id);
    if (current && current.marker && current.marker.isPopupOpen()) {
        current.marker.setPopupContent(_reportPopupHtml(id, current.data));
    }
}

function openReportImage(id) {
    const src = window._reportImageCache.get(id) ||
        window._reports.get(id)?.marker.getPopup()?.getElement()?.querySelector('img.rpt-popup-img')?.src;
    if (!src) return;

    _injectReportImageStyles();
    safeVibrate?.([20], true);

    const overlay = document.createElement('div');
    overlay.className = 'rpt-lightbox';

    const img = document.createElement('img');
    img.src = src;
    img.alt = '';
    overlay.appendChild(img);

    overlay.addEventListener('click', () => {
        overlay.classList.remove('visible');
        setTimeout(() => overlay.remove(), 260);
    });

    document.body.appendChild(overlay);
    requestAnimationFrame(() => overlay.classList.add('visible'));
}
window.openReportImage = openReportImage;

function _injectReportImageStyles() {
    if (document.getElementById('rpt-image-styles')) return;
    const style = document.createElement('style');
    style.id = 'rpt-image-styles';
    style.textContent = `
        .rpt-photo-row { display: flex; align-items: center; gap: 10px; margin-bottom: 6px; }
        .rpt-photo-btn {
            margin-bottom: 18px; align-items: center; gap: 6px; padding: 9px 14px;
            border: 1px solid rgba(255,255,255,0.16); border-radius: 14px;
            background: rgba(255,255,255,0.08); color: #fff; cursor: pointer;
            font-family: 'League Spartan', sans-serif; font-size: 14px; font-weight: 600;
            transition: transform 0.2s cubic-bezier(0.25,1.5,0.5,1), background 0.2s;
        }
        .rpt-photo-btn:active { transform: scale(0.95); background: rgba(255,255,255,0.16); }
        .rpt-photo-btn:disabled { opacity: 0.5; }
        .rpt-photo-preview {
            position: relative; width: 56px; height: 56px; border-radius: 12px;
            overflow: visible; display: none; flex-shrink: 0;
            animation: rptPop 0.4s cubic-bezier(0.25,1.5,0.5,1);
        }
        .rpt-photo-preview img { width: 100%; height: 100%; object-fit: cover; border-radius: 12px; display: block; }
        .rpt-photo-remove {
            position: absolute; top: -6px; right: -6px; width: 22px; height: 22px; padding: 0;
            border: none; border-radius: 50%; background: #ff453a; color: #fff;
            font-size: 11px; line-height: 22px; cursor: pointer;
        }
        .rpt-photo-hint { font-size: 11px; opacity: 0.5; margin-bottom: 14px; line-height: 1.3; }

        .rpt-popup-img {
            display: block; width: 100%; max-height: 170px; object-fit: cover;
            border-radius: 12px; margin-bottom: 8px; cursor: zoom-in;
        }
        .rpt-popup-img-loading {
            height: 110px; cursor: default;
            background: linear-gradient(90deg, rgba(255,255,255,0.06), rgba(255,255,255,0.16), rgba(255,255,255,0.06));
            background-size: 200% 100%; animation: rptShimmer 1.2s linear infinite;
        }
        @keyframes rptShimmer { 0% { background-position: 200% 0; } 100% { background-position: -200% 0; } }

        .rpt-lightbox {
            position: fixed; inset: 0; z-index: 99999999995; padding: 16px; box-sizing: border-box;
            background: rgba(0,0,0,0.9); display: flex; align-items: center; justify-content: center;
            opacity: 0; transition: opacity 0.25s ease; cursor: zoom-out;
        }
        .rpt-lightbox.visible { opacity: 1; }
        .rpt-lightbox img { max-width: 100%; max-height: 100%; object-fit: contain; border-radius: 14px; }
    `;
    document.head.appendChild(style);
}

const REPORT_ABUSE_HIDE_THRESHOLD = 3;
const ABUSE_COMMENT_MAX = 300;

const ABUSE_REASONS = [
    { id: 'controller', emoji: '🎫', fr: 'Signale des contrôleurs ou des agents de sécurité' },
    { id: 'illegal',    emoji: '⛔', fr: 'Contenu illicite, injurieux ou haineux' },
    { id: 'photo',      emoji: '📷', fr: 'Photo inappropriée (visage, plaque...)' },
    { id: 'false',      emoji: '❌', fr: 'Fausse information' },
    { id: 'spam',       emoji: '🗑️', fr: 'Spam ou hors sujet' },
    { id: 'other',      emoji: '💬', fr: 'Autre' }
];

function _injectAbuseStyles() {
    if (document.getElementById('abuse-styles')) return;
    const style = document.createElement('style');
    style.id = 'abuse-styles';
    style.textContent = `
        .rpt-abuse-link {
            display: block; margin: 10px auto 0; padding: 4px 8px;
            background: none; border: none; cursor: pointer;
            color: rgba(255,255,255,0.5); font-family: inherit; font-size: 12px;
            text-decoration: underline;
        }
        .rpt-abuse-link:active { opacity: 0.6; }
        .rpt-abuse-done { margin-top: 10px; text-align: center; font-size: 12px; opacity: 0.5; }

        .abuse-sub { margin: 0 0 12px; font-size: 14px; opacity: 0.7; line-height: 1.3; }
        .abuse-reasons { display: flex; flex-direction: column; gap: 8px; margin-bottom: 12px; }
        .abuse-reason {
            display: flex; align-items: center; gap: 10px; width: 100%; text-align: left;
            padding: 11px 12px; border-radius: 14px; cursor: pointer; color: #fff;
            background: rgba(255,255,255,0.08); border: 2px solid transparent;
            font-family: inherit; font-size: 14px;
            transition: transform 0.2s cubic-bezier(0.25,1.5,0.5,1), background 0.2s, border-color 0.2s;
        }
        .abuse-reason:active { transform: scale(0.97); }
        .abuse-reason.selected { border-color: #ff453a; background: rgba(255,69,58,0.18); }

        #abuse-comment {
            width: 100%; box-sizing: border-box; resize: none; padding: 12px;
            background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.15);
            border-radius: 14px; color: #fff; font-family: inherit; font-size: 14px; outline: none;
        }
        #abuse-comment:focus { border-color: rgba(255,255,255,0.4); }
        #abuse-comment::placeholder { color: rgba(255,255,255,0.45); }

        .abuse-check {
            display: flex; gap: 10px; align-items: flex-start; margin: 12px 0 6px;
            font-size: 12.5px; line-height: 1.35; opacity: 0.85; cursor: pointer;
        }
        .abuse-check input { margin-top: 2px; flex-shrink: 0; }
        .abuse-privacy { font-size: 11px; opacity: 0.45; margin-bottom: 14px; line-height: 1.3; }
        .rpt-btn-primary.abuse-not-ready { background: rgba(255,255,255,0.12); color: rgba(255,255,255,0.45); }
    `;
    document.head.appendChild(style);
}

async function submitAbuseReport(reportId, { reason, comment }) {
    const user = window.MBF_Auth?.currentUser;
    const uid = window.MBF_Auth?.currentUid;
    if (!uid || !user) { _requireLoginForReport(); return { ok: false }; }

    const entry = window._reports.get(reportId);
    if (!entry) return { ok: false };
    if (entry.data.uid === uid) return { ok: false };
    if (!ABUSE_REASONS.some(r => r.id === reason)) return { ok: false };

    const db = _reportsDb();
    if (!db) {
        toastBottomRight?.error?.(_rptT('report_unavailable', 'Service de signalement indisponible'));
        return { ok: false };
    }

    const FV = firebase.firestore.FieldValue;
    const TS = firebase.firestore.Timestamp;

    const weight = reason === 'controller' ? REPORT_ABUSE_HIDE_THRESHOLD : 1;

    const abuseRef = db.collection('abuseReports').doc(`${reportId}_${uid}`);
    const reportRef = db.collection('reports').doc(reportId);

    const batch = db.batch();
    batch.set(abuseRef, {
        reportId,
        reporterUid: uid,
        reporterEmail: String(user.email || '').slice(0, 120),
        reason,
        comment: String(comment || '').trim().slice(0, ABUSE_COMMENT_MAX),
        reportType: entry.data.type || null,
        network: reportNetworkId,
        createdAt: TS.now()
    });
    batch.update(reportRef, { abuseCount: FV.increment(weight) });

    try {
        await batch.commit();
        localStorage.setItem('mbf_abuse_' + reportId, '1');
        return { ok: true };
    } catch (err) {
        console.warn('[Reports] notification d\'abus échouée', err);
        return { ok: false, denied: err && err.code === 'permission-denied' };
    }
}

function closeAbuseModal() {
    const overlay = document.getElementById('abuse-overlay');
    if (!overlay) return;
    overlay.classList.remove('visible');
    soundsUX('MBF_SelectedVehicle_DoorClose');
    setTimeout(() => overlay.remove(), 320);
}

function openAbuseModal(reportId) {
    if (document.getElementById('abuse-overlay')) return;

    if (!window.MBF_Auth?.isLoggedIn) {
        _requireLoginForReport();
        return;
    }

    const entry = window._reports.get(reportId);
    if (!entry) return;
    if (entry.data.uid === window.MBF_Auth.currentUid) return;

    if (localStorage.getItem('mbf_abuse_' + reportId) === '1') {
        toastBottomRight?.info?.(_rptT('report_abuse_already', 'Tu as déjà signalé ce contenu.'));
        return;
    }

    _injectReportStyles();
    _injectAbuseStyles();
    safeVibrate?.([30], true);
    soundsUX('MBF_Popup');

    const state = { reason: null, submitting: false };

    const overlay = document.createElement('div');
    overlay.id = 'abuse-overlay';
    overlay.className = 'rpt-overlay';

    const reasonsHtml = ABUSE_REASONS.map(r => `
        <button type="button" class="abuse-reason" data-reason="${r.id}">
            <span>${r.emoji}</span>
            <span>${_escapeHtml(_rptT('report_abuse_' + r.id, r.fr))}</span>
        </button>`).join('');

    overlay.innerHTML = `
        <div class="rpt-modal" role="dialog" aria-modal="true">
            <div class="rpt-grabber"></div>
            <h2 class="rpt-title">${_rptT('report_abuse_title', 'Signaler un abus')}</h2>
            <p class="abuse-sub">${_rptT('report_abuse_sub', 'Pourquoi ce signalement pose t-il problème ?')}</p>

            <div class="abuse-reasons" id="abuse-reasons">${reasonsHtml}</div>

            <textarea id="abuse-comment" maxlength="${ABUSE_COMMENT_MAX}" rows="2"
                placeholder="${_rptT('report_abuse_comment', 'Précisions (facultatif)')}"></textarea>

            <label class="abuse-check">
                <input type="checkbox" id="abuse-good-faith">
                <span>${_rptT('report_abuse_good_faith', 'Je déclare de bonne foi que les informations fournies sont exactes.')}</span>
            </label>
            <div class="abuse-privacy">${_rptT('report_abuse_privacy', 'Ta notification est transmise à Becab Development avec l\'adresse e-mail de ton compte BecabConnect.')}</div>

            <div class="rpt-actions">
                <button type="button" class="rpt-btn rpt-btn-secondary" id="abuse-cancel">${_rptT('cancel', 'Annuler')}</button>
                <button type="button" class="rpt-btn rpt-btn-primary abuse-not-ready" id="abuse-submit">${_rptT('report_abuse_send', 'Envoyer')}</button>
            </div>
        </div>`;

    document.body.appendChild(overlay);

    const reasonsEl = overlay.querySelector('#abuse-reasons');
    const commentEl = overlay.querySelector('#abuse-comment');
    const goodFaithEl = overlay.querySelector('#abuse-good-faith');
    const submitBtn = overlay.querySelector('#abuse-submit');

    function isReady() {
        return !!state.reason && goodFaithEl.checked;
    }

    function updateSubmit() {
        submitBtn.classList.toggle('abuse-not-ready', !isReady());
    }

    reasonsEl.addEventListener('click', (e) => {
        const btn = e.target.closest('.abuse-reason');
        if (!btn) return;
        state.reason = btn.dataset.reason;
        reasonsEl.querySelectorAll('.abuse-reason').forEach(b => {
            b.classList.toggle('selected', b === btn);
        });
        safeVibrate?.([20], true);
        soundsUX('MBF_SettingOn');
        updateSubmit();
    });

    goodFaithEl.addEventListener('change', updateSubmit);

    overlay.querySelector('#abuse-cancel').addEventListener('click', closeAbuseModal);
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) closeAbuseModal();
    });

    submitBtn.addEventListener('click', async () => {
        if (state.submitting) return;

        if (!state.reason) {
            toastBottomRight?.info?.(_rptT('report_abuse_choose', 'Choisis d\'abord un motif.'));
            return;
        }
        if (!goodFaithEl.checked) {
            toastBottomRight?.info?.(_rptT('report_abuse_check', 'Coche la déclaration de bonne foi pour envoyer.'));
            return;
        }

        state.submitting = true;
        submitBtn.disabled = true;
        submitBtn.textContent = '...';

        const res = await submitAbuseReport(reportId, {
            reason: state.reason,
            comment: commentEl.value
        });

        state.submitting = false;
        submitBtn.disabled = false;
        submitBtn.textContent = _rptT('report_abuse_send', 'Envoyer');

        if (res.ok) {
            safeVibrate?.([30, 40, 30], true);
            soundsUX('MBF_Success');
            toastBottomRight?.success?.(_rptT('report_abuse_thanks', 'Merci, ton signalement a bien été reçu. Nous l\'examinons dans les meilleurs délais.'));
            closeAbuseModal();

            const current = window._reports.get(reportId);
            if (current && current.marker && current.marker.isPopupOpen()) {
                current.marker.setPopupContent(_reportPopupHtml(reportId, current.data));
            }
        } else {
            soundsUX('MBF_NotificationError');
            toastBottomRight?.error?.(res.denied
                ? _rptT('report_abuse_denied', 'Envoi refusé : tu as peut-être déjà signalé ce contenu')
                : _rptT('report_abuse_error', 'Envoi impossible, réessaie dans un instant'));
        }
    });

    requestAnimationFrame(() => overlay.classList.add('visible'));
}

window.openAbuseModal = openAbuseModal;
window.closeAbuseModal = closeAbuseModal;
