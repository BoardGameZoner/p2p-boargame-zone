// ============================================================
// js/guest/lobby.js - Plattform-Lobby (index.html #lobbyArea).
//
// Rendert den Lobby-Stand, den die host.html-Infrastruktur
// (tables.js pushLobby) als LOBBY-Nachricht ueber den Spielkanal
// schickt. Die Cartridge liefert NUR noch ihre Spiel-UI - diese
// Datei ist die eine Lobby-Wahrheit fuer alle Spiele.
//
// Empfang: webrtc-signaling.js dispatcht 'bgz-lobby' (CustomEvent)
//          mit dem geparsten LOBBY-Payload - unabhaengig vom
//          Socket-Zustand, damit nichts in der Warteschlange
//          (pendingGameMessages) haengen bleibt.
// Senden:  LOBBY_READY / LOBBY_UNREADY / LOBBY_LEAVE / LOBBY_OPTION
//          ueber den Virtual-Socket (oder direkt per dataChannel) -
//          dasselbe Protokoll wie frueher in der Cartridge-client.js; der
//          Host faengt LOBBY_* ab (webrtc-signaling.js) und pflegt
//          den Zustand in tables.js.
//
// Sichtbarkeit: beigetreten (guestInRoom) UND nicht gestartet.
// join.js ruft window.lobbySessionChanged() bei Beitritt/Verlassen/
// Raum-Schluss/Sitzungs-Uebernahme.
//
// Sicherheitsregel wie chat.js: Nur textContent fuer Spieler-
// namen und Texte - niemals innerHTML (XSS ausgeschlossen).
// ============================================================

const lobbyState = { data: null };

// Match-Ids, fuer die in DIESEM Tab schon einmal versucht wurde
// zu speichern - verhindert Toast-Spam bei jedem weiteren pushLobby
// derselben Runde (Erfolg merkt sich zusaetzlich atproto-store).
const lobbySaveAttempted = new Set();

function lobbyEl(id) {
    return document.getElementById(id);
}

// Kanal offen? (Virtual-Socket der client.js ODER roher DataChannel)
function lobbyChannelOpen() {
    if (window.activeGameSocket && window.activeGameSocket.readyState === 1) return true;
    return !!(window.dataChannel && window.dataChannel.readyState === 'open');
}

// Sichtbarkeit neu berechnen: nur wenn wir am Tisch sitzen und das
// Spiel noch nicht laeuft. guestInRoom ist ein let aus join.js -
// Aufruf erst NACH dem Skript-Lauf (Events/Callbacks), nie sofort.
function lobbyUpdateVisibility() {
    const box = lobbyEl('lobbyArea');
    if (!box) return;
    let code = null;
    try { const s = loadSession(); code = s && s.code ? s.code : null; } catch (e) {}
    // Stand eines anderen Tischs (Tab-Wechsel) ignorieren
    if (lobbyState.data && lobbyState.data.roomCode && code &&
        lobbyState.data.roomCode !== code) {
        lobbyState.data = null;
    }
    const show = !!guestInRoom && !!lobbyState.data && !lobbyState.data.gestartet;
    box.style.display = show ? 'block' : 'none';
}

// LOBBY_* an den Host senden - identische Huelle wie virtual-websocket.js.
// data (optional) geht als weitere Payload mit (z.B. LOBBY_OPTION).
function lobbySend(type, data) {
    const inner = JSON.stringify(
        data ? Object.assign({ type: type }, data) : { type: type });
    const sock = window.activeGameSocket;
    if (sock && sock.readyState === 1) {
        sock.send(inner);   // VirtualWebSocket.send wickelt in WS_MSG ein
        return true;
    }
    const ch = window.dataChannel;
    if (ch && ch.readyState === 'open') {
        ch.send(JSON.stringify({ type: 'WS_MSG', payload: inner }));
        return true;
    }
    return false;
}

// ------------------------------------------------------------
// Optionaler AT-Proto-Login (atproto-store.js) + Ergebnis-Speicher
// ------------------------------------------------------------
// Hinweis im Lobby-Kopf: nicht eingeloggt -> Klick oeffnet
// login.html (neuer Tab), eingeloggt -> Name. Ohne Konfig in
// config.js bleibt das Element verborgen - KEINE sichtbare Aenderung gegenueber dem Zustand ohne Anbindung.
function lobbyRenderAuth() {
    const el = lobbyEl('lobbyAuth');
    if (!el) return;
    const store = window.atprotoStore;
    if (!store || !store.isConfigured || !store.isConfigured()) {
        el.hidden = true;
        return;
    }
    el.hidden = false;
    const name = store.isLoggedIn() ? store.getDisplayName() : '';
    el.textContent = name ? t('lobby.authIn', { name: name }) : t('lobby.authNone');
    el.title = name ? '' : store.loginUrl();
}

// Nach Spielende den EIGENEN LOBBY-Eintrag in den eigenen Pod
// speichern (nur eingeloggt, nur mit Ergebnis, nur einmal pro
// Runde). Ohne Login/ohne Konfig: stiller No-Op.
function lobbyMaybeSaveResult(d) {
    const store = window.atprotoStore;
    if (!store || !store.isConfigured || !store.isConfigured()) return;
    if (!d || d.gestartet || !d.ergebnisId) return;      // laeuft gerade / kein Ergebnis
    if (lobbyState.data !== d) return;                   // Stand eines anderen Tischs
    if (lobbySaveAttempted.has(d.ergebnisId)) return;    // in diesem Tab schon versucht

    const spieler = Array.isArray(d.spieler) ? d.spieler : [];
    const mine = spieler.find((s) => s.token === window.myPlayerToken) || null;
    if (!mine || mine.sitz == null || mine.platz == null) return; // nicht dabei / ohne Platz
    if (!store.isLoggedIn()) return;                     // nicht eingeloggt -> nichts tun

    lobbySaveAttempted.add(d.ergebnisId);
    store.saveOwnResult({
        matchId: d.ergebnisId,
        gameName: window.gameName || '',
        // Build-Identitaet der Spiel-Datei (sha256) - Grundlage fuer
        // "welches Spiel war das wirklich"; L1-Status nur, wenn der
        // Build bekannt ist (sonst null = unbekannt, nicht "unzertifiziert")
        gameId: window.gameZipHash || null,
        certified: window.gameZipHash ? !!window.__certVerified : null,
        roomCode: d.roomCode || '',
        place: mine.platz,
        points: mine.punkte,
        // Gegner: alle anderen MIT Ergebnis, ohne mich. did nur bei
        // eingeloggten Gegnern (kommt mit dem LOBBY-Payload, leer sonst)
        opponents: spieler
            .filter((s) => s !== mine && s.platz != null)
            .map((s) => ({
                name: s.name || '',
                place: s.platz,
                points: s.punkte ?? null,
                did: s.did || null
            }))
    }).then((r) => {
        if (!r) return; // Feature aus / schon gespeichert -> kein Toast
        if (r.ok && window.bgzToast) window.bgzToast(t('lobby.saved'));
        else if (window.bgzToast) window.bgzToast(t('lobby.saveFailed'), { type: 'warn' });
    });
}

// ------------------------------------------------------------
// Spieloptionen (schema-gesteuerte Vorkonfiguration)
// ------------------------------------------------------------
// Definitionen + aktuelle Auswahl kommen mit dem LOBBY-Payload
// (tables.js pushLobby: spieloptionen { defs, sel } | null).
// pro Option: Checkbox; bei possibleValues zusaetzlich ein
// Dropdown mit den erlaubten Werten (gesperrt, solange die
// Option aus ist). Nur ANZEIGE - Aenderungen gehen als
// LOBBY_OPTION an den Host, der gegen die Definitionen
// validiert und den neuen Stand an ALLE zurueckschickt.
// Sicherheitsregel wie oben: nur textContent/DOM-Bau, nie HTML.
const lobbyOptValues = {}; // gemerkter Dropdown-Wert je Option -
                           // bleibt erhalten, wenn die Option mal aus ist

function lobbySettingsRender(d) {
    const box = lobbyEl('lobbySettings');
    if (!box) return;
    const po = d && !d.gestartet ? d.spieloptionen : null;
    const defs = po && Array.isArray(po.defs) ? po.defs : [];
    const sel = po && po.sel && typeof po.sel === 'object' ? po.sel : null;

    // Kein Spiel / Spiel ohne Optionen -> Slot aus (Zustand wie bisher)
    if (!defs.length || !sel) {
        box.textContent = '';
        box.style.display = 'none';
        return;
    }
    box.style.display = '';

    const live = lobbyChannelOpen(); // ohne Kanal sind tote Klicks sinnlos
    box.textContent = '';
    const head = document.createElement('div');
    head.className = 'lobby-opt-head';
    head.textContent = t('lobby.options');
    box.appendChild(head);

    for (const def of defs) {
        if (!def || typeof def.name !== 'string') continue;
        const on = Object.prototype.hasOwnProperty.call(sel, def.name);

        const row = document.createElement('div');
        row.className = 'lobby-opt-row';

        const lab = document.createElement('label');
        lab.className = 'lobby-opt-label';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = on;
        cb.disabled = !live;
        const txt = document.createElement('span');
        txt.textContent = def.label || def.name;
        lab.append(cb, txt);
        row.appendChild(lab);

        const values = Array.isArray(def.possibleValues) && def.possibleValues.length
            ? def.possibleValues : null;
        let select = null;
        if (values) {
            select = document.createElement('select');
            select.className = 'lobby-opt-select';
            // Angezeigter Wert: aktueller -> gemerkter -> default -> erster
            let cur = on && typeof sel[def.name] === 'string' ? sel[def.name]
                : (typeof lobbyOptValues[def.name] === 'string' ? lobbyOptValues[def.name]
                : (typeof def.default === 'string' ? def.default
                : values[0]));
            if (!values.includes(cur)) cur = values[0];
            for (const v of values) {
                const o = document.createElement('option');
                o.value = v;
                o.textContent = v;
                select.appendChild(o);
            }
            select.value = cur;
            select.disabled = !on || !live;
            row.appendChild(select);

            select.addEventListener('change', () => {
                lobbyOptValues[def.name] = select.value;
                // Wer den Wert dreht, schaltet die Option gleich mit an
                lobbySend('LOBBY_OPTION', { name: def.name, on: true, value: select.value });
            });
        }

        cb.addEventListener('change', () => {
            const msg = { name: def.name, on: cb.checked };
            if (cb.checked && select) msg.value = select.value;
            lobbySend('LOBBY_OPTION', msg);
        });

        box.appendChild(row);
    }
}

// ------------------------------------------------------------
// Rendern (nur textContent fuer Spielerinhalte)
// ------------------------------------------------------------
function lobbyRender() {
    const list = lobbyEl('lobbyPlayers');
    const info = lobbyEl('lobbyInfo');
    const where = lobbyEl('lobbyWhere');
    const btnReady = lobbyEl('lobbyReady');
    const btnLeave = lobbyEl('lobbyLeave');
    if (!list || !info || !btnReady) return;
    const d = lobbyState.data;
    if (!d) return;

    // Kopfzeile: Spielname + Tischcode (Anzeigename in eigener Sprache
    // aus info.json, s. docs/cartridge-api.md; Fallback = Originalname)
    if (where) {
        let code = '';
        try { const s = loadSession(); code = s && s.code ? s.code : ''; } catch (e) {}
        where.textContent = (window.gameDisplayName || window.gameName || '') +
            (code ? ' · ' + code : '');
    }

    lobbyRenderAuth();

    const spieler = Array.isArray(d.spieler) ? d.spieler : [];
    const myToken = window.myPlayerToken;
    const mine = spieler.find((s) => s.token === myToken) || null;

    list.textContent = '';
    if (!spieler.length) {
        const li = document.createElement('li');
        li.className = 'lobby-empty';
        li.textContent = t('lobby.none');
        list.appendChild(li);
    }
    for (const s of spieler) {
        const isMe = s.token === myToken;
        const li = document.createElement('li');
        li.className = 'lobby-player' +
            (isMe ? ' me' : '') +
            (s.bereit ? ' ready' : '') +
            (s.verbunden ? '' : ' away');

        const name = document.createElement('span');
        name.className = 'lobby-name';
        const base = s.name || String(s.token).slice(0, 8) + '…';
        name.textContent = isMe ? base + ' (' + t('lobby.you') + ')' : base;

        const state = document.createElement('span');
        state.className = 'lobby-state';
        state.textContent = s.bereit ? t('lobby.stateReady') : t('lobby.stateWait');

        li.append(name, state);

        // Endergebnis der letzten Runde (platz/punkte kommen mit dem
        // LOBBY-Payload, Index = Sitz) - als Badge am Zeilenende.
        if (s.platz != null) {
            const res = document.createElement('span');
            res.className = 'lobby-result';
            res.textContent = t('lobby.place', { n: s.platz }) +
                (s.punkte != null ? ' · ' + t('lobby.points', { n: s.punkte }) : '');
            li.appendChild(res);
        }
        if (!s.verbunden) {
            const conn = document.createElement('span');
            conn.className = 'lobby-conn';
            conn.textContent = '⚠️ ' + t('lobby.gone');
            li.appendChild(conn);
        }
        list.appendChild(li);
    }

    // Infozeile: Endergebnis (sichtbar, solange ein Ergebnis vorliegt)
    // / fehlende Spieler / alle bereit / warten
    const min = d.minPlayers || 1;
    const missing = min - spieler.length;
    const hasResult = spieler.some((s) => s.platz != null);
    if (hasResult) {
        info.textContent = t('lobby.resultHead');
    } else if (spieler.length && missing > 0) {
        info.textContent = t('lobby.missing', { min: min, n: missing });
    } else if (spieler.length && spieler.every((s) => s.bereit)) {
        info.textContent = t('lobby.allReady');
    } else {
        info.textContent = t('lobby.waiting');
    }

    // Spieloptionen (falls das Spiel welche anbietet) - Slot liegt
    // zwischen Infozeile und Buttons, wie in index.html angeordnet
    lobbySettingsRender(d);

    // Buttons: Bereitschaft umschalten + verlassen (nur mit offenem Kanal)
    const bereit = !!(mine && mine.bereit);
    btnReady.textContent = bereit ? t('lobby.btnUnready') : t('lobby.btnReady');
    btnReady.disabled = !mine || !lobbyChannelOpen();
    if (btnLeave) btnLeave.disabled = !lobbyChannelOpen();
}

// ------------------------------------------------------------
// Events
// ------------------------------------------------------------
// Frischer Lobby-Stand vom Kanal (auch vor dem Socket-Aufbau der
// client.js - der Event kommt direkt bei Ankunft)
window.addEventListener('bgz-lobby', (e) => {
    lobbyState.data = e.detail || null;
    lobbyUpdateVisibility();
    lobbyRender();
    lobbyMaybeSaveResult(e.detail || null);
});

// Von join.js: Beitritt, Verlassen, Raum zu, Sitzungs-Uebernahme.
// Der frische Stand kommt kurz danach mit pushLobby (Kanal offen).
window.lobbySessionChanged = function () {
    lobbyUpdateVisibility();
    if (lobbyState.data) lobbyRender();
};

// Verdrahtung (DOM steht: Script am Ende von body)
(function initLobby() {
    const btnReady = lobbyEl('lobbyReady');
    const btnLeave = lobbyEl('lobbyLeave');
    const btnAuth = lobbyEl('lobbyAuth');
    if (btnReady) {
        btnReady.addEventListener('click', () => {
            const d = lobbyState.data;
            if (!d) return;
            const mine = (d.spieler || []).find((s) => s.token === window.myPlayerToken);
            lobbySend(mine && mine.bereit ? 'LOBBY_UNREADY' : 'LOBBY_READY');
        });
    }
    if (btnLeave) {
        btnLeave.addEventListener('click', () => {
            // Die Infrastruktur fragt danach beim Signaling-Server an
            // (LEFT_OK folgt -> join.js raeumt auf)
            lobbySend('LOBBY_LEAVE');
        });
    }
    // Login-Hinweis: login.html in neuem Tab (Session liegt danach
    // im selben localStorage -> naechster Lobby-Stand zeigt den Namen)
    if (btnAuth) {
        btnAuth.addEventListener('click', () => {
            const store = window.atprotoStore;
            if (store && store.isLoggedIn && store.isLoggedIn()) return; // schon eingeloggt
            if (store && store.loginUrl) window.open(store.loginUrl(), '_blank');
        });
    }
    // Zurueck vom Login-Tab (oder Discord-Ruecksprung): Hinweis neu
    // zeichnen, auch wenn gerade kein LOBBY-Stand ankommt.
    window.addEventListener('focus', () => {
        if (lobbyState.data) lobbyRenderAuth();
    });
})();
