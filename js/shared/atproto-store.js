// ============================================================
// shared/atproto-store.js - AT-Proto-Anbindung (Identitaet +
// Ergebnis-Pods), Ablöser von supabase-store.js.
//
// WAS HIER LEBT:
//   - OAuth-Client (js/vendor/atproto.js, lazy nachgeladen):
//     Handle-Aufloesung per DoH, PKCE/DPoP, Session in IndexedDB
//     (pro Origin, von login.html UND den Lobby-Seiten genutzt).
//   - SPIEGEL im localStorage (p2p_atproto): {did, handle,
//     displayName}. Synchrone Lesezugriffe fuer Chip und Lobby;
//     Aenderungen in anderen Tabs laufen ueber das storage-Event.
//   - Identity-Record zone.boardgame.identity (rkey "account"):
//     Anzeigename + BGG/BSW/BGA-Handles - PORTABEL ueber alle
//     Instanzen, im PDS des Nutzers gespeichert (oeffentlich lesbar).
//   - Ergebnis-Records zone.boardgame.gameResult (rkey =
//     matchId): ein Record pro Runde, putRecord ist idempotent
//     (Doppelspeichern kann nicht passieren).
//
// SDK-FREI: die drei XRPC-Aufrufe (getRecord/putRecord) laufen
// direkt ueber session.fetchHandler (signierter DPoP-Request gegen
// die PDS-Audience) - kein @atproto/api, keine CDN-Abhaengigkeit.
//
// NICHT EINGELOGGT: kein Netzwerk-Request, kein Fehler, kein
// sichtbarer Effekt - saveOwnResult() gibt null zurueck, der
// Ablauf bleibt exakt wie ohne Anbindung.
//
// REIHENFOLGE: NACH config.js. Wird VOR lobby.js und vor
// identity-chip.js benoetigt (Chip liest den Spiegel synchron,
// Lobby ruft saveOwnResult zur Laufzeit auf).
// Sicherheitsregel wie chat.js: nur textContent fuer Namen.
// ============================================================
(function initAtprotoStore() {
    const MIRROR_KEY = 'p2p_atproto';        // {did, handle, displayName}
    const PENDING_KEY = 'p2p_atproto_pending'; // {handle, next} vor OAuth-Redirect
    const META_PATH = '/.well-known/oauth-client-metadata.json';
    const BUNDLE_URL = 'js/vendor/atproto.js?v=1';

    // Record-Typen (NSID = umgekehrte Domain boardgame.zone).
    // Derselbe Scope steht in /.well-known/oauth-client-metadata.json
    // - BEIDE muessen identisch sein (PAR: Anfrage ⊆ Metadaten).
    const IDENTITY_COLLECTION = 'zone.boardgame.identity';
    const IDENTITY_RKEY = 'account';
    const RESULT_COLLECTION = 'zone.boardgame.gameResult';
    const SCOPE = 'atproto repo:' + IDENTITY_COLLECTION +
        ' repo:' + RESULT_COLLECTION;

    // Lokale Dedupe-Liste (gekappt) - verhindert Doppel-Toasts,
    // die DB-Seite verhindert der idempotente rkey.
    const LOCAL_IDS_MAX = 50;
    const LOCAL_IDS_KEY = 'bgz_saved_results';

    // ---------------------------------------------------------
    // Konfig + Loopback-Erkennung
    // ---------------------------------------------------------
    function cfg() {
        const a = window.APP_CONFIG && window.APP_CONFIG.atproto;
        return (a && typeof a === 'object') ? a : null;
    }

    // Lokaler Dev auf einer Loopback-Adresse: die Authorization
    // Server koennen client_id-URLs von localhost NICHT holen -
    // dort gilt das eingebaute Metadaten-Modell (Scope und
    // redirect_uri stecken als Parameter in der client_id).
    // ACHTUNG: localhost ist ein ANDERER Origin als 127.0.0.1 -
    // login.html leitet deshalb schon beim Laden auf 127.0.0.1 um
    // (localStorage/IndexedDB sind pro Origin!).
    function isLoopback() {
        const h = location.hostname;
        return h === 'localhost' || h === '127.0.0.1' || h === '[::1]';
    }

    // ---------------------------------------------------------
    // Bundle lazy nachladen (index/host brauchen es nur bei
    // Ergebnis-Speichern oder Ausloggen - login.html laedt es
    // direkt mit).
    // ---------------------------------------------------------
    let bundlePromise = null;
    function loadBundle() {
        if (window.Atproto) return Promise.resolve();
        if (!bundlePromise) {
            bundlePromise = new Promise((resolve, reject) => {
                const s = document.createElement('script');
                s.src = BUNDLE_URL;
                s.onload = () => resolve();
                s.onerror = () => {
                    bundlePromise = null;
                    reject(new Error('atproto-bundle'));
                };
                document.head.appendChild(s);
            });
        }
        return bundlePromise;
    }

    // ---------------------------------------------------------
    // OAuth-Client (einmal pro Seite)
    // ---------------------------------------------------------
    let clientPromise = null;
    async function getClient() {
        const c = cfg();
        if (!c) throw new Error('atproto-no-config');
        await loadBundle();
        if (!clientPromise) {
            const resolver = new window.Atproto.AtprotoDohHandleResolver({
                dohEndpoint: c.dohEndpoint || 'https://cloudflare-dns.com/dns-query'
            });
            let p;
            if (isLoopback()) {
                // Loopback: client_id mit Scope + redirect_uri bauen
                // (die Library-Standard-Meta haette NUR "atproto"
                // angefragt - das gewaehrt nichts und putRecord
                // waere abgelehnt worden). Nur 127.0.0.1/[::1] sind
                // gueltige Loopback-URIs - localhost leitet login.html
                // vorher selbst auf 127.0.0.1 um.
                const redirectUri = (location.hostname === 'localhost'
                    ? 'http://127.0.0.1' + (location.port ? ':' + location.port : '')
                    : location.origin) + location.pathname;
                const clientId = window.Atproto.buildAtprotoLoopbackClientId({
                    scope: SCOPE,
                    redirect_uris: [redirectUri]
                });
                p = Promise.resolve(new window.Atproto.BrowserOAuthClient({
                    clientMetadata: window.Atproto.atprotoLoopbackClientMetadata(clientId),
                    handleResolver: resolver
                }));
            } else {
                // Produktiv: Metadaten vom eigenen Origin holen.
                // Neue Instanz = /.well-known/oauth-client-metadata.json
                // anpassen (client_id + redirect_uris), s. deployment.md.
                p = window.Atproto.BrowserOAuthClient.load({
                    clientId: location.origin + META_PATH,
                    handleResolver: resolver
                });
            }
            clientPromise = p;
            p.catch(() => { if (clientPromise === p) clientPromise = null; });
        }
        return clientPromise;
    }

    // ---------------------------------------------------------
    // Session: init() genau EINMAL pro Seite (verarbeitet den
    // OAuth-Callback), danach restore() fuer Schreibvorgaenge.
    // Rueckgabe: {session, state} | undefined | {error}
    // ---------------------------------------------------------
    let initPromise = null;
    function initAuth() {
        if (!initPromise) {
            initPromise = (async () => {
                try {
                    const client = await getClient();
                    return await client.init();
                } catch (e) {
                    return { error: e };
                }
            })();
        }
        return initPromise;
    }

    async function getSession() {
        const res = await initAuth();
        if (res && res.session) return res.session;
        const m = readMirror();
        if (!m || !m.did) return null;
        try {
            const client = await getClient();
            return await client.restore(m.did);
        } catch (e) {
            return null; // abgelaufen/gesperrt -> still, wie ohne Login
        }
    }

    // ---------------------------------------------------------
    // localStorage-Spiegel + Pending (OAuth-Rundlauf verliert
    // die Query - deshalb ?next= und Handle vorher merken)
    // ---------------------------------------------------------
    function readMirror() {
        try {
            const s = JSON.parse(localStorage.getItem(MIRROR_KEY));
            return (s && typeof s.did === 'string' && s.did) ? s : null;
        } catch (e) { return null; }
    }
    function patchMirror(patch) {
        try {
            const m = Object.assign(readMirror() || {}, patch);
            localStorage.setItem(MIRROR_KEY, JSON.stringify(m));
            return m;
        } catch (e) { return null; }
    }
    function clearMirror() {
        try { localStorage.removeItem(MIRROR_KEY); } catch (e) {}
    }
    function setPending(p) {
        try { localStorage.setItem(PENDING_KEY, JSON.stringify(p)); } catch (e) {}
    }
    function takePending() {
        try {
            const raw = localStorage.getItem(PENDING_KEY);
            localStorage.removeItem(PENDING_KEY);
            return raw ? JSON.parse(raw) : null;
        } catch (e) { return null; }
    }

    function readLocalName() {
        try { return (localStorage.getItem('p2p_player_name') || '').trim().slice(0, 20); }
        catch (e) { return ''; }
    }

    // ---------------------------------------------------------
    // XRPC-Grundgeruest: signierter POST/GET gegen die PDS
    // (fetchHandler loest gegen die Token-Audience auf)
    // ---------------------------------------------------------
    async function xrpc(session, path, body) {
        const init = body === undefined ? undefined : {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body)
        };
        const res = await session.fetchHandler(path, init);
        let data = null;
        try { data = await res.json(); } catch (e) { /* leerer Body */ }
        return { ok: res.ok, status: res.status, data: data };
    }

    // Record-Key: matchId = "<code>-<zeitstempel>", aber abgesichert
    // gegen unerlaubte Zeichen (rkey-Regeln) - der Key IST die
    // Dedupe (gleicher Key = gleiche Runde = Ueberschreiben).
    function safeRkey(id) {
        let k = String(id).replace(/[^A-Za-z0-9._~:-]/g, '_').slice(0, 128);
        if (!k || k === '.' || k === '..' || k.charAt(0) === '.') k = 'm' + k;
        return k;
    }

    // Lexicons kennen nur integer (kein float): runden und nur
    // endliche Werte durchlassen - sonst ist der Record ungueltig
    // und die PDS lehnt putRecord ab. null = Wert nicht speicherbar.
    function asInt(v) {
        const n = Number(v);
        return Number.isFinite(n) ? Math.round(n) : null;
    }

    function cleanIds(o) {
        const out = {};
        if (!o || typeof o !== 'object') return out;
        ['bgg', 'bsw', 'bga'].forEach((k) => {
            const v = (typeof o[k] === 'string') ? o[k].trim().slice(0, 50) : '';
            if (v) out[k] = v;
        });
        return out;
    }

    function localSeen(matchId) {
        try {
            const arr = JSON.parse(localStorage.getItem(LOCAL_IDS_KEY)) || [];
            return arr.indexOf(matchId) !== -1;
        } catch (e) { return false; }
    }
    function localMark(matchId) {
        try {
            const arr = JSON.parse(localStorage.getItem(LOCAL_IDS_KEY)) || [];
            arr.push(matchId);
            while (arr.length > LOCAL_IDS_MAX) arr.shift();
            localStorage.setItem(LOCAL_IDS_KEY, JSON.stringify(arr));
        } catch (e) { /* der rkey verhindert Doppel ohnehin */ }
    }

    // ---------------------------------------------------------
    // Identity-Record: Anzeigename + Plattform-Handles
    // ---------------------------------------------------------
    // Liefert {displayName, platformIds} oder null (kein Record).
    async function loadIdentity(session, did) {
        const r = await xrpc(session, '/xrpc/com.atproto.repo.getRecord?repo=' +
            encodeURIComponent(did) + '&collection=' + IDENTITY_COLLECTION +
            '&rkey=' + IDENTITY_RKEY);
        if (!r.ok || !r.data || typeof r.data.value !== 'object' || !r.data.value) {
            return null;
        }
        const v = r.data.value;
        return {
            displayName: (typeof v.displayName === 'string')
                ? v.displayName.trim().slice(0, 20) : '',
            platformIds: cleanIds(v.platformIds)
        };
    }

    // Identitaet in den Pod schreiben. true = gespeichert.
    async function saveIdentity(session, did, name, ids) {
        const record = {
            $type: IDENTITY_COLLECTION,
            displayName: String(name).slice(0, 20),
            createdAt: new Date().toISOString()
        };
        const clean = cleanIds(ids);
        if (clean.bgg || clean.bsw || clean.bga) record.platformIds = clean;
        const r = await xrpc(session, '/xrpc/com.atproto.repo.putRecord', {
            repo: did,
            collection: IDENTITY_COLLECTION,
            rkey: IDENTITY_RKEY,
            record: record
        });
        return r.ok;
    }

    // ---------------------------------------------------------
    // Oeffentliche API
    // ---------------------------------------------------------
    function isLoggedIn() { return !!readMirror(); }

    // Anzeigename fuer Lobby-Hinweis und Ergebnis-Zeile.
    function getDisplayName() {
        const m = readMirror();
        if (!m) return '';
        return m.displayName || m.handle || m.did || '';
    }

    function loginUrl() { return 'login.html'; }

    // Eigenes Ergebnis in den eigenen Pod speichern.
    //   { matchId, gameName, gameId, certified, roomCode,
    //     place, points, opponents }
    // Rueckgabe: { ok: true } | { ok: false, reason } | null
    //   null = nicht eingeloggt / bereits gespeichert (stiller No-Op)
    async function saveOwnResult(data) {
        if (!cfg()) return null;
        if (!readMirror()) return null;              // nicht eingeloggt -> aus
        if (!data || !data.matchId || data.place == null) return null;
        if (localSeen(data.matchId)) return null;    // lokal schon versucht

        let session = null;
        try { session = await getSession(); } catch (e) { return null; }
        if (!session) return null;

        // Caps wie im Lexicon (s. lexicon/*.json): ungueltige Werte
        // raus, damit die PDS nicht ablehnt. Lexicons kennen nur
        // INTEGER (kein float) - Punkte/Plaetze gerundet speichern.
        const record = { $type: RESULT_COLLECTION, playedAt: new Date().toISOString() };
        const gameName = String(data.gameName || '').trim().slice(0, 200);
        if (gameName) record.gameName = gameName;
        const playerName = readLocalName();
        if (playerName) record.playerName = playerName;
        if (data.gameId) record.gameId = String(data.gameId).slice(0, 128);
        if (data.certified != null) record.certified = !!data.certified;
        const room = String(data.roomCode || '').trim().slice(0, 32);
        if (room) record.roomCode = room;
        const place = asInt(data.place);
        if (place == null || place < 1) return null;      // Lexicon: minimum 1
        record.place = place;
        const points = (data.points != null) ? asInt(data.points) : null;
        if (points != null) record.points = points;
        if (Array.isArray(data.opponents)) {
            const opps = data.opponents.slice(0, 7).map((o) => {
                const x = {
                    name: String((o && o.name) || '').trim().slice(0, 20),
                    place: asInt(o && o.place)
                };
                const p = (o && o.points != null) ? asInt(o.points) : null;
                if (p != null) x.points = p;
                // DID des Gegners ist UNTRUSTED (vom Gast selbst behauptet,
                // wie der Name) - Format wie signaling_server.py clean_did(),
                // sonst landet kein Quatsch im Record (Cap: 100 Zeichen)
                if (typeof o.did === 'string' &&
                    /^did:[a-z0-9]+:[A-Za-z0-9._:%-]{1,90}$/.test(o.did)) {
                    x.did = o.did;
                }
                return x;
            }).filter((o) => o.name && Number.isInteger(o.place) && o.place >= 1);
            if (opps.length) record.opponents = opps;
        }

        try {
            const r = await xrpc(session, '/xrpc/com.atproto.repo.putRecord', {
                repo: session.sub,
                collection: RESULT_COLLECTION,
                rkey: safeRkey(data.matchId),
                record: record
            });
            if (r.ok) { localMark(data.matchId); return { ok: true }; }
            return { ok: false, reason: 'http' + r.status };
        } catch (e) {
            return { ok: false, reason: 'net' };
        }
    }

    // Ausloggen: Token am Issuer widerrufen + Spiegel leeren.
    // Der NAME bleibt (p2p_player_name), deshalb kein Redirect.
    async function signOut() {
        const m = readMirror();
        clearMirror(); // sofort - Chip unabhaengig vom Netz neu
        if (!m) return;
        try {
            const client = await getClient();
            await client.revoke(m.did);
        } catch (e) { /* weg ist weg - Rest laeuft ab */ }
    }

    // Login-Start: Rueckweg + Handle vorher sichern (der OAuth-
    // Rundlauf verliert die Query), dann umleitung zum AS des
    // Providers. Kehrt NIE zurueck - der Callback landet spaeter
    // wieder auf login.html (init() verarbeitet ihn).
    async function signIn(handle, next) {
        setPending({ handle: String(handle || ''), next: String(next || '') });
        try {
            const client = await getClient();
            await client.signIn(String(handle));
        } catch (e) {
            takePending(); // weg - sonst haengt der Wert fest
            throw e;
        }
    }

    window.atprotoStore = {
        isConfigured: () => !!cfg(),
        isLoggedIn,
        getDisplayName,
        loginUrl,
        saveOwnResult,
        // fuer login.html
        initAuth,
        getSession,
        loadIdentity,
        saveIdentity,
        signIn,
        signOut,
        readMirror,
        patchMirror,
        clearMirror,
        setPending,
        takePending,
        // fuer identity-chip.js (Loopback-Normalisierung pruefen)
        isLoopback
    };
})();
