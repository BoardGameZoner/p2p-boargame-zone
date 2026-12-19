// ============================================================
// guest/main.js - Verdrahtung: Kanal-Patch, Join-Button,
// Signaling-Verbindung. DIESE Datei ist die EINZIGE auf der
// Gast-Seite, die beim Laden Code AUSFUEHRT (Ausnahme: die
// Funktions-/Zustands-Deklarationen der Vorgaenger-Dateien).
// connectSignaling steht BEWUSST am Ende: alle window.on*-Callbacks
// (join.js) und Helfer muessen definiert sein, bevor Nachrichten
// eintreffen.
// ============================================================

// Sobald WebRTC steht, automatisch den Spiel-Client aus der Host-ZIP nachladen!
const origSetupGuest = setupGuestChannel;
setupGuestChannel = function (channel) {
    origSetupGuest(channel);
    const origOnOpen = channel.onopen;
    channel.onopen = async (ev) => {
        if (typeof origOnOpen === 'function') origOnOpen(ev);
        log(t('main.p2pReady'));
        // L1: Zertifikats-Check (prepareCert aus onJoined) abwarten -
        // erst DANACH darf der Spielcode geladen werden, denn der SW
        // prueft jede Antwort gegen das Manifest.
        if (window.__certPending) {
            try { await window.__certPending; } catch (e) { /* nichts zu pruefen */ }
        }
        const s = document.createElement('script');
        // ?t= umgeht den Browser-Cache: der Client der Host-ZIP aendert sich,
        // wenn der Host ein anderes Spiel einlegt - ohne Bust wuerde der
        // BROWSER bis zu max-age lang den ALTEN client.js ausliefern
        // (der SW leitet /game/... mit Query korrekt an die WebRTC-Kette weiter).
        s.src = '/game/client.js?t=' + Date.now(); // <--- Service Worker holt JS-Code per WebRTC!
        // Nur wenn ein Zertifikats-Manifest aktiv ist, ist ein Fehlschlag
        // HIER ein Sicherheits-Ereignis (403/404 vom SW) - sonst stumm
        // wie bisher (Netzfehler landen ohnehin in der Konsole).
        s.onerror = () => {
            if (window.__certEnforced) {
                log('❌ ' + t('cert.blocked'));
                setStatus(t('cert.blocked'));
            }
        };
        document.body.appendChild(s);

        // GWT-Cartridge? Dann zusätzlich das kompilierte Spiel-Modul laden.
        // (404 = normale JS-Cartridge -> stiller False-Rueckgabewert)
        loadGwtModuleAsGuest()
            .then((ok) => { if (ok) log(t('main.gwtRecognized')); })
            .catch((err) => log('❌ ' + err.message));
    };
};

// Filter-Chips der Tischliste (Mit Spielern / Frei / Laeuft gerade) -
// setStatusFilter steuert das Rendern in room-browser.js.
const tableFilterBar = document.getElementById('tableFilter');
if (tableFilterBar) {
    tableFilterBar.addEventListener('click', (ev) => {
        const btn = ev.target.closest('button[data-filter]');
        if (btn) setStatusFilter(btn.dataset.filter);
    });
}

// Vollbild-Schalter fuer den Spielbereich (#gameHost-Wrapper):
// Beobachter auf #stage, Klick- und Vollbild-Events.
// (fullscreen.js deklariert nur - Ausfuehrung gehoert nach main.js.)
initFullscreenToggle();

// Name-Chip in der Topbar: rendert den localStorage-Namen und den
// Zugang zu login.html (Identitaet aendern/Ausloggen).
// (js/shared/identity-chip.js deklariert - Ausfuehrung wie ueblich hier.)
initIdentityChip();

// Server-Rail: Eintraege aus localStorage malen und den +-Knopf
// verdrahten (js/shared/servers.js). Der Uebertragungs-Hash wurde
// beim Laden dieser Datei bereits ausgewertet und aus der
// Adressleiste entfernt.
initServerRail('index.html');

// ============================================================
// Signaling verbinden
// ============================================================
// Der onReady-Callback wird bei JEDEM erfolgreichen Open aufgerufen:
//   - Erstverbindung: Raumliste holen, gespeicherte Sitzung pruefen
//     (Auto-Resume nur bei Reload, sonst Hinweis mit Button)
//   - Wiederverbindung nach Abbruch: Raumliste neu holen und den
//     Sitzplatz per RESUME wieder anhaengen, wenn wir wirklich an
//     einem Tisch sitzen. Ohne Resume bleibt guests[token] auf dem
//     Server None -> laufen die ICE-Kandidaten des Hosts ins Leere
//     und faellt der Platz nach SEAT_TIMEOUT trotzdem frei.
// ============================================================
let signalingFirstConnect = true;

connectSignaling(signalingUrl(), () => {
    if (!signalingFirstConnect) {
        log(t('main.signalingReconnected'));
        refreshRoomList();

        if (guestInRoom) {
            const now = loadSession();
            if (now && now.token) {
                log(t('main.reseat'));
                autoResume(now);
            } else {
                log(t('main.noTicket'));
            }
        }
        return;
    }
    signalingFirstConnect = false;

    log(t('main.signalingReady'));
    refreshRoomList(); // erste Liste holen; danach pusht der Server automatisch

    // Gespeicherte Sitzung vorhanden?
    // - F5/Reload: direkt automatisch wieder eintreten (Sitzung gehoert diesem Tab)
    // - neuer Tab: NICHT automatisch (sonst wuerde ein zweiter Tab die Sitzung
    //   des ersten klauen und ihn vom Tisch werfen) -> nur Hinweis mit Button
    const saved = loadSession();
    if (saved && saved.code && saved.token) {
        const navType = (performance.getEntriesByType('navigation')[0] || {}).type;
        if (navType === 'reload') {
            autoResume(saved);
        } else {
            setStatus(t('main.seatSaved', { code: saved.code, btn: t('main.resumeBtn') }));
            const btn = document.getElementById('btnResume');
            if (btn) btn.addEventListener('click', () => autoResume(saved));
        }
    }
});
