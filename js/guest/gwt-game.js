// ============================================================
// guest/gwt-game.js - Spielstart der GWT-Cartridge am GAST.
//
// Die Lobby meldet "gestartet" -> jetzt die GWT-Spiellogik anstossen
// (clientInit(gameName) baut das Board nach #stage). Nur EINMAL pro
// Spiel: pushLobby kommt mehrfach. Der Name kommt aus dem JOINED der
// Signaling-Nachricht (name).
//
// ACHTUNG: #stage darf NICHT per innerHTML geleert werden (siehe
// onLeftOk/onRoomClosed in join.js) - der GWT-Widgetbaum lebt dort.
// ============================================================
window.pendingGwtMessages = []; // Byte-Arrays, die vor dem Modul-Eingang ankamen

let gwtGameStarted = false;   // clientInit wurde bereits ausgefuehrt
let gwtStartWanted = false;   // Lobby hat "gestartet" gemeldet
let gwtStartTimer = null;

// Laden mit GAST-Semantik: 404 heisst "keine GWT-Cartridge" (resolve(false)),
// und vorgepuffte Byte-Arrays werden nach dem Laden zugestellt.
function loadGwtModuleAsGuest() {
    return loadGwtModule({
        nonGwtIsOk: true,
        afterLoaded: () => {
            const queued = window.pendingGwtMessages || [];
            window.pendingGwtMessages = [];
            for (const payload of queued) {
                try { window.clientReceiveFromSocket(payload); }
                catch (e) { console.error('[GWT] Empfang fehlgeschlagen:', e); }
            }
        }
    });
}

function tryStartGwtGame(attempt) {
    if (gwtGameStarted || !gwtStartWanted) return;
    const name = window.gameName;
    // JOINED (mit name) kam noch nicht -> onJoined ruft uns erneut auf
    if (!name) return;

    loadGwtModuleAsGuest().then((ok) => {
        // Bei Verlassen/Tisch zu ist #stage ausgeblendet – jetzt
        // wieder einblenden, das Alt-Canvas wird von clientInit
        // (p.clear) sauber abgehaengt.
        if (gwtGameStarted || !gwtStartWanted) return; // anderer Versuch war schneller / Zimmer verlassen
        if (ok && typeof window.clientInit === 'function') {
            const st = document.getElementById('stage');
            if (st) {
                // Alt-Canvas eines FRUEHEREN Spiels entfernen: nach einem
                // Abbruch durch den Host (anderer Tisch) laedt das GWT-Modul
                // NEU (resetGwtGameState loescht clientInit) und kennt das
                // alte Canvas nicht mehr - das hing sonst dauerhaft als
                // zweites, sichtbares Spielfeld in #stage. Der frische
                // Widgetbaum hat vor clientInit noch nichts gebaut, daher
                // ist alles Gefundene Altbestand.
                // .game-surface = Rest einer JS-Cartridge (Wizard & Co.,
                // js/guest/surface.js) - sonst haengt deren Box dauerhaft
                // als zweites Spielfeld neben dem GWT-Canvas in #stage.
                for (const old of Array.from(st.querySelectorAll('canvas'))) old.remove();
                for (const old of Array.from(st.querySelectorAll('.game-surface'))) old.remove();
                st.style.display = '';
            }
            log(t('gwt.starting', { name }));
            window.clientInit(name);
            // Erst NACH erfolgreichem clientInit: schlaegt er fehl,
            // erlaubt der Retry (unten) einen weiteren Versuch.
            gwtGameStarted = true;
        }
        // false = normale JS-Cartridge (bswweb fehlt in der ZIP) ->
        // hier ist alles ok, die Spiellogik steckt in client.js.
    }).catch((err) => {
        // Z.B. Service Worker noch nicht bereit -> spaeter neu anlaufen
        log('⚠️ ' + err.message +
            (err.stack ? ' <small>' + err.stack.split('\n').slice(1, 3).join(' ⏎ ') + '</small>' : ''));
        if (attempt < 6) {
            gwtStartTimer = setTimeout(() => tryStartGwtGame(attempt + 1), 2000);
        }
    });
}

window.maybeStartGwtGame = function () {
    gwtStartWanted = true;
    tryStartGwtGame(0);
};

// Beim Verlassen/Beenden zuruecksetzen, damit ein naechster Beitritt
// (anderes Spiel) clientInit erneut ausloesen darf.
window.resetGwtGameState = function () {
    gwtStartWanted = false;
    gwtGameStarted = false;
    window.gameName = null;
    gwtLoadPromise = null; // naechste ZIP darf das Modul neu laden
    // Shortcut-Trap: solange eine der Export-Schnittstellen noch existiert,
    // meldet loadGwtModule "bereits geladen" (true) - und zwar fuer das
    // VORHERIGE Spiel; der naechste Tisch bekam sonst clientInit der alten
    // Logik (z.B. Numeri-Board an einem Wizard-Tisch). Loeschen erzwingt das
    // echte Neuladen (Experiment: 101 ms, 0 Fehler); WS_MSG puffert
    // inzwischen in pendingGwtMessages (webrtc-signaling.js).
    for (const k of ['clientInit', 'clientReceiveFromSocket', 'clientConfigure',
                     'serverStartGame', 'serverReceiveFromSocket', 'serverSendSocket', 'serverGameEnd']) {
        window[k] = null;
    }
    if (gwtStartTimer) { clearTimeout(gwtStartTimer); gwtStartTimer = null; }
};

// Ausgehende GWT-Daten: Byte-Array -> WS_MSG an den Host
window.sendSocket = function (bytes) {
    const ch = window.dataChannel;
    if (ch && ch.readyState === 'open') {
        ch.send(JSON.stringify({ type: 'WS_MSG', payload: Array.from(bytes) }));
    } else {
        console.warn('[GWT] sendSocket: kein offener Kanal zum Host');
    }
};
