// ============================================================
// host/cartridge.js - Erkennung der GWT-Cartridge, Spiel-Icon und
// die von der GWT-Spiellogik aufgerufenen Globals (Host-Seite).
// ============================================================

// ============================================================
// GWT-Cartridge (bswweb): Die Spiellogik steckt in einem
// kompilierten GWT-Modul, das EINMAL pro Seite geladen wird.
// Pro Tisch wird dieselbe Instanz ueber
//   serverStartGame / serverReceiveFromSocket / serverSendSocket
// gemultiplext. (Ladung selbst: shared/gwt-loader.js)
// ============================================================
function isGwtCartridge() {
    return virtualFileSystem.has(GWT_ENTRY);
}

// --- Von der GWT-Spiellogik aufgerufene Globals ---
// GameReceiver -> ein einzelner Spieler dieses Tisches
window.serverSendSocket = function (playerId, bytes) {
    for (const table of tables.values()) {
        if (table.channels.has(playerId) ||
            table.seats.has(playerId) ||
            table.members.includes(playerId)) {
            table.api.sendToClient(playerId, Array.from(bytes));
            return;
        }
    }
    log(`⚠️ serverSendSocket: unbekannter Spieler ${playerId}`);
};

// Die Spiellogik meldet das Ende der Runde - optional mit Endergebnis.
//   serverGameEnd(gameId)
//   serverGameEnd(gameId, ergebnis)
// ergebnis (optional): { platz: [...], punkte: [...] }
//   Beide Arrays sind ueber die SITZPLAETZE indexiert (Index = Sitz-
//   nummer, wie players[].seat in serverStartGame):
//     platz[i]  = Platz des Spielers auf Sitz i (1 = Sieger)
//     punkte[i] = erreichte Punkte des Spielers auf Sitz i
//   Fehlt ergebnis oder ist das Format unerwartet, endet die Runde
//   trotzdem - nur ohne Anzeige in der Plattform-Lobby.
window.serverGameEnd = function (gameId, ergebnis) {
    const table = tables.get(gameId);
    if (table) table.api.spielBeenden('Spielende', ergebnis);
};

// ============================================================
// GameIcon.jpg aus der ZIP holen und auf 128px verkleinern.
// Ergebnis: kompakter Data-URL (wenige KB) statt der vollen Datei.
// GameIcon.jpg ist eine Pflichtdatei jedes Cartridges.
// path (optional): anderer Bildpfad aus der info.json (Icons pro
// Sprache) - fehlt DIESE Datei, wird still '' zurueckgegeben
// (ein lokalisierter Eintrag darf das Basis-Icon nicht kaputtmachen).
// ============================================================
async function buildGameIcon(path) {
    const vfsPath = path || '/game/GameIcon.jpg';
    const entry = virtualFileSystem.get(vfsPath);
    if (!entry || !entry.buffer) {
        if (vfsPath !== '/game/GameIcon.jpg') return '';
        log('⚠️ ' + vfsPath + ' fehlt in der ZIP.');
        return '';
    }
    try {
        const blob = new Blob([entry.buffer], { type: entry.mimeType });
        const bitmap = await createImageBitmap(blob);
        const max = 128;
        const scale = Math.min(max / bitmap.width, max / bitmap.height, 1);
        const w = Math.max(1, Math.round(bitmap.width * scale));
        const h = Math.max(1, Math.round(bitmap.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        canvas.getContext('2d').drawImage(bitmap, 0, 0, w, h);
        return canvas.toDataURL('image/jpeg', 0.8);
    } catch (err) {
        log('⚠️ Icon konnte nicht verkleinert werden: ' + err.message);
        return '';
    }
}

// ============================================================
// /game/info.json (optional): Name und Cover pro Sprache-/
// Laendercode - Vertrag und Beispiel in docs/cartridge-api.md.
// Liest die Datei aus dem VFS, validiert sie gegen harte Caps und
// fuellt gameInfoNames/gameInfoIcons (state.js). Beide Maps gehen
// ueber ROOM_INFO an die Gaeste; die Galerie/Lobby waehlt dort die
// eigene Sprache aus.
// Die ICON-Verkleinerung ist umgebungsabhaengig (Browser:
// buildGameIcon, Node: buildNodeGameIcon) und wird als
// buildIcon('/game/...')-Funktion uebergeben.
// Fehlt/kaputt die info.json, bleiben beide Maps null -> exakt das
// Verhalten ohne info.json (ZIP-Dateiname + GameIcon.jpg).
// ============================================================
async function loadGameInfo(buildIcon) {
    gameInfoNames = null;
    gameInfoIcons = null;
    const entry = virtualFileSystem.get('/game/info.json');
    if (!entry || !entry.buffer) return;

    let info;
    try {
        info = JSON.parse(new TextDecoder().decode(entry.buffer));
    } catch (err) {
        log('⚠️ info.json unlesbar (' + err.message + ') – es gilt der ZIP-Dateiname.');
        return;
    }
    if (!info || typeof info !== 'object' || Array.isArray(info)) return;

    const CODE = /^[a-z]{2}(-[A-Za-z]{2})?$/;      // "de", "en", "de-CH", "fr-FR"
    const FILE = /^[A-Za-z0-9._-]{1,64}$/;         // flacher Dateiname, kein "../"
    // doppelt zu I18N_LANGS in i18n.js - i18n.js laeuft im Node-Host nicht
    const PLATFORM = ['de', 'en', 'fr', 'es'];
    const MAX_NAMES = 8;        // Gaeste-Liste: ROOM_LIST wachsend mitdenken
    const MAX_ICONS = 4;        // je ~3-10KB nach 128px-Verkleinerung
    const MAX_ICON_LEN = 16000; // Zeichen der Data-URL (Signaling-Cap)

    // --- Namen: explizite Eintraege zuerst (gewinnen immer) ---
    const names = {};
    if (info.names && typeof info.names === 'object' && !Array.isArray(info.names)) {
        for (const code of Object.keys(info.names)) {
            if (Object.keys(names).length >= MAX_NAMES) break;
            if (!CODE.test(code)) continue;
            const v = info.names[code];
            if (typeof v !== 'string' || !v.trim()) continue;
            names[code] = v.trim().slice(0, 100);
        }
    }
    // Basisname ("name") unter den Plattform-Sprachen streuen, wo keine
    // explizite Uebersetzung steht: der Gast waehlt seine Sprache selbst
    // und soll nicht unnoetig auf den ZIP-Dateinamen zurueckfallen.
    const base = (typeof info.name === 'string' && info.name.trim())
        ? info.name.trim().slice(0, 100) : '';
    if (base) {
        for (const code of PLATFORM) {
            if (names[code] === undefined && Object.keys(names).length < MAX_NAMES) {
                names[code] = base;
            }
        }
    }
    gameInfoNames = Object.keys(names).length ? names : null;

    // --- Optionales Basis-Cover ("icon"): ersetzt das GameIcon.jpg in
    // Galerie/Tischliste, solange die Datei existiert und lesbar ist.
    // Fehlt sie, bleibt das Pflicht-GameIcon.jpg unberuehrt. ---
    let iconReplaced = false;
    if (typeof info.icon === 'string' && FILE.test(info.icon) &&
        /\.(jpe?g|png)$/i.test(info.icon) && typeof buildIcon === 'function') {
        try {
            const url = (await buildIcon('/game/' + info.icon)) || '';
            if (url) { gameIcon = url; iconReplaced = true; }
        } catch (e) { /* fehlt/unkodierbar -> GameIcon.jpg bleibt */ }
    }

    // --- Icons: nur explizite Eintraege, jedes einzeln fehlertolerant ---
    if (typeof buildIcon === 'function' &&
        info.icons && typeof info.icons === 'object' && !Array.isArray(info.icons)) {
        const icons = {};
        for (const code of Object.keys(info.icons)) {
            if (Object.keys(icons).length >= MAX_ICONS) break;
            if (!CODE.test(code)) continue;
            const file = info.icons[code];
            if (typeof file !== 'string' || !FILE.test(file)) continue;
            if (!/\.(jpe?g|png)$/i.test(file)) continue;
            let url = '';
            try { url = (await buildIcon('/game/' + file)) || ''; } catch (e) { url = ''; }
            if (!url) continue; // Datei fehlt/unkodierbar -> Eintrag verwerfen
            if (url.length > MAX_ICON_LEN) {
                log(`⚠️ info.json: Icon für „${code}“ zu groß (${url.length} Zeichen) – verworfen.`);
                continue;
            }
            icons[code] = url;
        }
        gameInfoIcons = Object.keys(icons).length ? icons : null;
    }

    if (gameInfoNames || gameInfoIcons || iconReplaced) {
        log(`ℹ info.json: ${gameInfoNames ? Object.keys(gameInfoNames).length : 0} Name(n), ` +
            `${gameInfoIcons ? Object.keys(gameInfoIcons).length : 0} lokalisertes Icon(s)` +
            `${iconReplaced ? ', Basis-Cover ersetzt' : ''}.`);
    } else {
        log('⚠️ info.json ohne verwertbare Einträge – es gilt der ZIP-Dateiname.');
    }
}
