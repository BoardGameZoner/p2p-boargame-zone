// ============================================================
// guest/join.js - Beitritts-Lebenszyklus: die window.on*-Callbacks,
// die webrtc-signaling.js bei Signaling-Ereignissen aufruft.
// Reihenfolge: nach sessions/gwt-game/room-browser, vor main
// (main's connectSignaling kann diese Callbacks dadurch schon
// erreichen, wenn Nachrichten eintreffen).
// ============================================================

// TRUE, wenn dieser Tab gerade WIRKLICH an einem Tisch sitzt.
// Steuert nach einem Signaling-Reconnect, ob automatisch RESUME
// geschickt wird - nur dann: ohne Resume bleibt guests[token] auf
// dem Server None, laufen die ICE-Kandidaten des Hosts ins Leere
// und faellt der Sitzplatz nach SEAT_TIMEOUT trotzdem frei.
let guestInRoom = false;

// ============================================================
// L1-Zertifizierung: Zertifikat der angebotenen ZIP holen, gegen
// den angepinnten Schlüssel prüfen und dem Service Worker als
// Manifest anvertrauen. Der SW prüft DANACH jede /game/*-Antwort
// auf sha256 (geaenderter Code => 403, fehlender Pfad => 404).
// Unzertifizierte Tische: kein/gueltiges-kein-Zertifikat-Problem ->
// Manifest wird geloescht, alles laeuft wie bisher.
// ============================================================
window.__certPending = null;   // Promise des laufenden Beitritts-Checks
window.__certEnforced = false; // TRUE, wenn das SW-Manifest aktiv ist
// TRUE, sobald die Signatur GEGEN den angepinnten Schluessel geprueft
// ist - unabhaengig davon, ob der Service Worker es durchsetzen
// konnte. Grundlage fuer certified in zone.boardgame.gameResult.
window.__certVerified = false;
// sha256 der SPIELDATEI dieses Tischs (JOINED.zipHash vom Server) -
// die game_id beim Ergebnis-Speichern. Leer = unbekannt (alter Server).
window.gameZipHash = '';

// Manifest an den SW senden und auf die Bestaetigung warten
// (die Signaturpruefung laeuft ASYNCHRON im SW - ohne Ack koennte
// der erste Asset-Request vor der Pruefung eintreffen).
// Ohne Controller (SW hat die Seite noch nicht uebernommen) NICHT sofort
// aufgeben: das waere der "Zertifikat ungueltig"-Fehler. Kurz warten,
// bis die Kontrolle da ist (ensureSwControl laedt ggf. neu).
function swCertSet(cert) {
    return new Promise(async (resolve) => {
        let sw = navigator.serviceWorker && navigator.serviceWorker.controller;
        if (!sw) sw = await waitForSwController(3500);
        if (!sw) { resolve(!cert); return; } // kein SW -> nichts zu pruefen (laeuft eh nicht)
        const ch = new MessageChannel();
        const timer = setTimeout(() => resolve(false), 3000);
        ch.port1.onmessage = (ev) => {
            clearTimeout(timer);
            resolve(!!(ev.data && ev.data.ok));
        };
        sw.postMessage({ type: 'CERT_SET', cert: cert || null }, [ch.port2]);
    });
}

// Wartet bis zu timeoutMs darauf, dass der Service Worker die Seite
// uebernimmt (controllerchange) - oder bis ein Controller da ist.
function waitForSwController(timeoutMs) {
    return new Promise((resolve) => {
        if (navigator.serviceWorker.controller) { resolve(navigator.serviceWorker.controller); return; }
        const done = (c) => { clearTimeout(t); resolve(c); };
        const t = setTimeout(() => {
            navigator.serviceWorker.removeEventListener('controllerchange', onChg);
            resolve(null);
        }, timeoutMs);
        const onChg = () => done(navigator.serviceWorker.controller);
        navigator.serviceWorker.addEventListener('controllerchange', onChg, { once: true });
    });
}

async function prepareCert(zipHash) {
    window.__certEnforced = false;
    window.__certVerified = false;
    await swCertSet(null); // altes Manifest IMMER zuerst loeschen
    if (!bgzIsZipHash(zipHash)) {
        log(t('cert.noneLog'));
        return;
    }
    try {
        const res = await fetch('/certs/' + zipHash + '.json', { cache: 'no-store' });
        if (!res.ok) { log(t('cert.noneLog')); return; }
        const cert = await res.json();
        if (!(await bgzCertVerify(cert))) { log('❌ ' + t('cert.badLog')); return; }
        // Signatur ist gueltig - auch wenn der SW es nicht durchsetzen
        // kann (z.B. ohne Controller), ist das Spiel zertifiziert.
        window.__certVerified = true;
        if (await swCertSet(cert)) {
            window.__certEnforced = true;
            log(t('cert.okLog'));
        } else {
            log('❌ ' + t('cert.badLog'));
        }
    } catch (e) {
        log('❌ ' + t('cert.badLog') + ' (' + e.message + ')');
    }
}

function clearCert() {
    window.__certPending = null;
    window.__certEnforced = false;
    window.__certVerified = false;
    swCertSet(null);
}

function autoResume(saved) {
    awaitingResume = true;
    setStatus(t('join.resuming', { code: saved.code }));
    log(t('join.tryResumeLog', { code: saved.code }));
    resumeGameRoom(saved.token);
}

// ============================================================
// JOINED: Beitritt bestaetigt -> Token fuer spaeteres RESUME speichern
// ============================================================
window.onJoined = (msg) => {
    awaitingResume = false;
    guestInRoom = true;
    saveSession(msg.roomCode, msg.playerToken);
    window.myPlayerToken = msg.playerToken; // fuer die client.js (eigener Sitz in der Lobby)
    if (msg.name) window.gameName = msg.name; // Spielname -> clientInit(gameName)
    // Anzeigename in DER Sprache dieses Gastes (lokalisierte Maps aus
    // der info.json der ZIP, s. docs/cartridge-api.md). Der Original-
    // name oben bleibt unberuehrt - clientInit/Statistik behalten ihn.
    window.gameDisplayName = localizedGameName({ name: msg.name, names: msg.names });
    // Build-Identitaet des Tischs: sha256 der ZIP (vom Signaling-Server
    // aus ROOM_INFO weitergereicht) -> game_id beim Ergebnis-Speichern
    window.gameZipHash = bgzIsZipHash(msg.zipHash) ? msg.zipHash : '';
    // L1: Zertifikat der ZIP holen/pruefen/beim SW hinterlegen - laeuft
    // PALLEL zum WebRTC-Handshake, main.js wartet beim Laden von
    // /game/client.js auf __certPending.
    window.__certPending = prepareCert(msg.zipHash);
    // "gestartet" kam vor dem Namen (Race) -> jetzt neu anstossen
    if (gwtStartWanted && window.gameName) tryStartGwtGame(0);
    setStatus(t('join.connected', { code: msg.roomCode }) +
        (msg.resumed ? t('join.resumedSuffix') : ''));
    if (msg.resumed) log(t('join.resumedLog'));
    if (typeof window.chatSessionChanged === 'function') window.chatSessionChanged();
    if (typeof window.lobbySessionChanged === 'function') window.lobbySessionChanged();
    // Karten-Lobby ausblenden: wir sitzen jetzt an einem Tisch
    document.getElementById('gameBrowser').style.display = 'none';
};

// Fehler vom Signaling-Server (z.B. falscher Code, "Spiel laeuft").
// code: Fehlercode aus signaling_server.py (ROOM_NOT_FOUND, ...);
// ohne oder unbekannt -> Rohtext message (alter Server/Fallback).
window.onSignalingError = (code, message) => {
    const text = (code && i18nHas('err.' + code)) ? t('err.' + code) : message;
    log('❌ ' + text);
    if (awaitingResume) {
        // Sitzung/Tisch nicht mehr aktiv -> normalen Beitritt ermoeglichen
        // (z.B. Server neugestartet, Session-Dict leer).
        awaitingResume = false;
        clearSession();
        if (guestInRoom) {
            // Wir sitzen NOCH am Tisch und spielen per P2P weiter - nur die
            // Sitzung beim Signaling-Server ist weg. guestInRoom bleibt true
            // (wir gehoeren weiterhin an den Tisch); ohne token wird ein
            // naechster Reconnect nicht erneut resumeen, also keine Schleife.
            setStatus('⚠️ ' + t('err.resumeP2p', { msg: text }));
        } else {
            setStatus('⚠️ ' + t('err.enterCode', { msg: text }));
        }
    } else {
        setStatus('⚠️ ' + text);
    }
};

// Freiwilliges Verlassen wurde vom Server bestaetigt (LEFT_OK)
window.onLeftOk = () => {
    log(t('join.leftLog'));
    setStatus(t('join.leftStatus'));
    guestInRoom = false;
    clearSession();
    clearCert();
    window.myPlayerToken = null;
    window.resetGwtGameState();
    window.pendingGameMessages = [];
    window.pendingGwtMessages = [];
    // Spielbuehne aufraeumen: JS-Cartridge-Rest (.game-surface)
    // ENTFERnen; den GWT-Baum nur ausblenden (Regel s. unten).
    document.querySelectorAll('#stage .game-surface').forEach(el => el.remove());
    // #stage NICHT per innerHTML leeren: der GWT-Widgetbaum
    // (RootPanel("stage")) kennt das Canvas noch – beim naechsten
    // clientInit crasht p.clear() dann in removeChild(null).
    // Stattdessen ausblenden; clientInit haengt das Alt-Canvas beim
    // naechsten Start sauber ab (siehe tryStartGwtGame).
    const st1 = document.getElementById('stage');
    if (st1) st1.style.display = 'none';
    document.getElementById('gameBrowser').style.display = 'block'; // Karten-Lobby wieder zeigen
    if (typeof window.chatSessionChanged === 'function') window.chatSessionChanged();
    if (typeof window.lobbySessionChanged === 'function') window.lobbySessionChanged();
    refreshRoomList();
    if (window.activeGameSocket) {
        try { window.activeGameSocket.close(); } catch (e) {}
        window.activeGameSocket = null;
    }
};

// Ein anderer Tab hat die Sitzung uebernommen
window.onSessionReplaced = () => {
    setStatus(t('join.replaced', { btn: t('join.takeoverBtn') }));
    log(t('join.replacedLog'));
    // Dieser Tab gehoert NICHT mehr an den Tisch. Ohne das Flag wuerde
    // ein naechster Reconnect automatisch resumeen, der Server wrde den
    // anderen Tab dafuer schliessen - die beiden Tabs nähmen sich die
    // Sitzung gegenseitig weg (Ping-Pong).
    guestInRoom = false;
    awaitingResume = false;
    // Plattform-Lobby ausblenden (dieser Tab sitzt nicht mehr am Tisch)
    if (typeof window.lobbySessionChanged === 'function') window.lobbySessionChanged();
    const btn = document.getElementById('btnTakeover');
    if (btn) btn.addEventListener('click', () => {
        const saved = loadSession();
        if (saved && saved.token) {
            awaitingResume = true;
            setStatus(t('join.takeoverPending'));
            resumeGameRoom(saved.token);
        } else {
            clearSession();
            setStatus(t('join.noSession'));
        }
    });
};

// Tisch wurde vom Host geschlossen (oder Host hat sich getrennt)
window.onRoomClosed = () => {
    log(t('join.closedLog'));
    guestInRoom = false;
    clearSession();
    clearCert();
    window.myPlayerToken = null;
    window.gameZipHash = ''; // gehoert zu diesem Tisch, nicht global
    window.resetGwtGameState();
    setStatus(t('join.closedStatus'));
    window.pendingGwtMessages = [];
    // Wie in onLeftOk: .game-surface entfernen, GWT-Baum drinlassen
    // (sonst removeChild-Crash beim naechsten clientInit).
    document.querySelectorAll('#stage .game-surface').forEach(el => el.remove());
    const st2 = document.getElementById('stage');
    if (st2) st2.style.display = 'none';
    document.getElementById('gameBrowser').style.display = 'block'; // Karten-Lobby wieder zeigen
    if (typeof window.chatSessionChanged === 'function') window.chatSessionChanged();
    if (typeof window.lobbySessionChanged === 'function') window.lobbySessionChanged();
    refreshRoomList();
};
