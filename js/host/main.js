// ============================================================
// host/main.js - Verdrahtung: Event-Listener, initiale Aufrufe,
// Signaling-Verbindung. DIESE Datei ist die EINZIGE auf der
// Host-Seite, die beim Laden Code AUSFUEHRT (Ausnahme: die
// Funktions-/Zustands-Deklarationen der Vorgaenger-Dateien).
// connectSignaling steht BEWUSST am Ende: alle window.on*-Callbacks
// und Helfer muessen definiert sein, bevor Nachrichten eintreffen.
// ============================================================

// Tischliste initial anzeigen ("Noch keine Tische offen.")
renderTables();

// AUTO-Modus verdrahten (js/host/auto-tables.js): Toggle + Anzahl
// aus localStorage, Pruef-Intervall starten. Ohne ZIP und ohne
// Signaling-Verbindung ist der Sweep eine stille No-Op und laeuft
// beim naechsten Tick erneut.
initAutoTables();

// ============================================================
// Name-Chip (js/shared/identity-chip.js): rendert den localStorage-
// Namen in die Topbar, Dropdown mit "Identitaet aendern" (login.html)
// und "Ausloggen" (nur bei JWT). Die EINGABE selbst liegt zentral
// auf login.html - das fruehere Namensfeld entfiel.
// ============================================================
initIdentityChip();

// Server-Rail: Eintraege aus localStorage malen und den +-Knopf
// verdrahten (js/shared/servers.js). Der Uebertragungs-Hash wurde
// beim Laden dieser Datei bereits ausgewertet und aus der
// Adressleiste entfernt.
initServerRail('host.html');

// ============================================================
// 1. Spiel-Cartridge (.zip) laden - einmalig, fuer alle Tische
// ============================================================
// ZIP-Name + Zertifikats-Badge neben dem Datei-Eingabefeld
function renderZipStatus() {
    const el = document.getElementById('zipStatus');
    if (!el) return;
    el.textContent = '';
    if (!gameName) return;
    el.append(gameName + ' ');
    const badge = document.createElement('span');
    badge.className = 'zip-cert ' + (gameCertified ? 'yes' : 'no');
    badge.textContent = gameCertified ? '🔏 zertifiziert' : '⚠ ungeprüft';
    badge.title = gameCertified
        ? 'Die Instanz hat diese ZIP signiert – Gäste prüfen den Spielcode dagegen.'
        : 'Kein Zertifikat – der Spielcode wird von Gästen nicht geprüft.';
    el.appendChild(badge);
}

document.getElementById('zipInput').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    if (tables.size > 0) {
        // AUTO: leere Tische selbst schliessen (sie sind nur Pool-
        // vorrat), dann darf die neue ZIP rein. Belegte oder
        // laufende Tische sperren weiterhin - die duerfen nicht
        // waehrend eines Spiels verschwinden.
        const occupied = [...tables.values()].filter(
            (t) => t.started || t.members.length > 0
        );
        if (autoOn && occupied.length === 0) {
            autoCloseAllFree('cartridge');
        } else {
            log('⚠️ Erst alle offenen Tische schließen, dann eine neue ZIP einlegen.');
            e.target.value = '';
            return;
        }
    }

    // Direkt mit JSZip pruefen, was wirklich in der Datei steckt:
    const zip = await JSZip.loadAsync(file);
    log('🔍 Roh-Inhalt der ZIP: ' + JSON.stringify(Object.keys(zip.files)));

    await loadGamePackageFromZip(file);
    log('📦 Im Speicher abgelegt: ' + JSON.stringify(Array.from(virtualFileSystem.keys())));

    // Spielserver-Quelltext lesen. WICHTIG: NICHT global ausfuehren -
    // der Code laeuft spaeter pro Tisch in eigener Instanz (Modell B).
    const serverEntry = virtualFileSystem.get('/game/server.js');
    if (!serverEntry) {
        log('❌ Fehler: /game/server.js fehlt in der ZIP.');
        return;
    }
    cartridgeSource = new TextDecoder().decode(serverEntry.buffer);

    // Spielname (ZIP-Dateiname) + Icon fuer die Lobby-Anzeige in index.html
    gameName = file.name.replace(/\.[^.]+$/, '') || 'Unbekanntes Spiel';
    gameIcon = await buildGameIcon();
    log(`🖼 Spiel „${gameName}“ registriert.`);
    // Optionale info.json: lokalisierte Namen/Icons pro Sprache
    // (s. docs/cartridge-api.md) - ohne Datei bleiben beide Maps null.
    await loadGameInfo(buildGameIcon);

    // L1: sha256 der ZIP + Zertifikat der Instanz pruefen (Badge).
    // Unzertifizierte ZIPs laufen normal weiter - nur ohne Badge.
    gameZipHash = await bgzSha256Hex(await file.arrayBuffer());
    gameCertified = false;
    try {
        const res = await fetch('/certs/' + gameZipHash + '.json', { cache: 'no-store' });
        if (res.ok) gameCertified = await bgzCertVerify(await res.json());
    } catch (e) { /* kein Zertifikat / Netzfehler -> ungeprueft */ }
    if (gameCertified) {
        log('🔏 Zertifikat gültig – diese ZIP ist von der Instanz signiert.');
    } else {
        log('ℹ Kein Zertifikat für diese ZIP – ungeprüfter Spielcode (läuft normal weiter).');
    }
    renderZipStatus();

    // GWT-Cartridge? Modul JETZT vorladen, damit beim Spielstart
    // serverStartGame sofort verfuegbar ist (Fehler wird innen geloggt).
    if (isGwtCartridge()) {
        log('🧩 GWT-Cartridge erkannt – lade bswweb-Modul …');
        loadGwtModule().catch(() => {});
    }

    document.getElementById('btnNewTable').disabled = false;
    log('✅ Spiel geladen. Jetzt Tische eröffnen!');

    // AUTO: leere Tische des VORHERIGEN Spiels tragen noch den
    // alten Namen/ZipHash in der Raumliste -> raus und mit dem
    // neuen Spiel neu aufbauen (nur wenn AUTO an ist).
    autoOnCartridgeChanged();
});

// ============================================================
// 2. Tisch eroeffnen = CREATE_ROOM + frische Spiellogik-Instanz
// ============================================================
document.getElementById('btnNewTable').addEventListener('click', async () => {
    if (!cartridgeSource) return;
    if (!signalingSocket || signalingSocket.readyState !== 1) {
        log('❌ Noch keine Verbindung zum Signaling-Server.');
        return;
    }

    const btn = document.getElementById('btnNewTable');
    btn.disabled = true;
    createGameRoom();

    // Warten auf ROOM_CREATED (mit Timeout, falls der Server nicht antwortet)
    const code = await Promise.race([
        new Promise((resolve) => { pendingTableCode = resolve; }),
        new Promise((resolve) => setTimeout(() => resolve(null), 8000))
    ]);

    if (!code) {
        pendingTableCode = null;
        log('❌ Keine Antwort vom Signaling-Server (Timeout).');
        btn.disabled = false;
        return;
    }

    createTableInstance(code);
    // Name + Icon + ZIP-Hash an den Signaling-Server -> erscheint in der
    // Karten-Lobby (zipHash speist das certified-Badge der Gaeste).
    // names/icons (optional, info.json): lokalisierte Anzeige in der
    // Galerie/Lobby der Gaeste - alte Server/Felder ignorieren sie.
    sendHostMessage({
        type: 'ROOM_INFO', roomCode: code, name: gameName,
        icon: gameIcon, zipHash: gameZipHash,
        names: gameInfoNames || undefined,
        icons: gameInfoIcons || undefined
    });
    renderTables();
    if (typeof window.chatSessionChanged === 'function') window.chatSessionChanged();
    btn.disabled = false;
});

// Spielerzahl aktualisieren, sobald sich ein Kanal oeffnet/schliesst
window.addEventListener('p2p-state-changed', renderTables);

// ============================================================
// Signaling verbinden
// ============================================================
// Der ROOM_CREATED-Wrapper muss an JEDEM Socket haengen, weil
// connectSignaling bei jeder (Wieder-)Verbindung onmessage neu
// setzt - deshalb eine Funktion, die bei jedem Open laeuft.
function wrapRoomCreatedHandler() {
    const origOnMessage = signalingSocket.onmessage;
    signalingSocket.onmessage = async (event) => {
        const msg = JSON.parse(event.data);
        if (msg.type === 'ROOM_CREATED' && pendingTableCode) {
            const resolve = pendingTableCode;
            pendingTableCode = null;
            resolve(msg.roomCode);
        }
        await origOnMessage(event);
    };
}

let signalingFirstConnect = true;

connectSignaling(signalingUrl(), () => {
    if (!signalingFirstConnect) {
        log('✅ Signaling wieder verbunden.');
        // Beim Trennen hat der Server ALLE Tische dieses Hosts geschlossen
        // (close_room) - oder ist neu gestartet und kennt sie nicht mehr.
        // Die P2P-Kanaele stehen weiterhin, aber die Raum-Codes sind tot.
        if (tables.size > 0) {
            log('⚠️ Die offenen Tische sind beim Server nicht mehr bekannt. ' +
                'Bestehende P2P-Verbindungen laufen weiter, neue Spieler können ' +
                'mit diesen Codes nicht beitreten – Tische schließen und neu eröffnen.');
        }
        wrapRoomCreatedHandler();
        // AUTO: leere, vom Server vergessene Tische neu aufbauen.
        // Erst NACH dem Wrap, sonst faengt auto-Create das
        // ROOM_CREATED nicht ab. Belegte/lauende Tische bleiben
        // (deren P2P laeuft weiter) - Warnung oben gilt fuer sie.
        autoOnReconnect();
        return;
    }
    signalingFirstConnect = false;

    log('Mit Signaling-Server verbunden.');
    wrapRoomCreatedHandler();
});
