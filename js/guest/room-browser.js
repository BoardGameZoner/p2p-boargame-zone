// ============================================================
// guest/room-browser.js - Cartridge-Galerie + Tischliste.
//   - Galerie: ROOM_LIST nach Spielname dedupliziert (nur
//     Cartridge-Typen, keine konkreten Tische) mit Icon und
//     Tischanzahl; Klick filtert die Tischliste auf das Spiel.
//   - Tischliste: konkrete Tische, filterbar nach Status
//     (Mit Spielern / Frei / Laeuft gerade) - Chips in der index.html.
//     Default: "Mit Spielern" (schneller Beitritt); gibt es nirgends
//     Spieler, zeigt der Default EINEN freien Tisch. Laufende und
//     leere Tische sind nur noch per Klick zugeschaltet.
//   Vertrag unveraendert: window.onRoomList(rooms) wird vom
//   Signaling-Client bei jeder Raumlisten-Aenderung aufgerufen.
// ============================================================

let lastRooms = [];
let selectedCartridge = null;   // Spielname (r.name) oder null
let statusFilter = 'join';      // 'join' (Default, smart) | 'free' | 'running'

// Anzeigename: ZIP-Suffix weg, Fallback-Name falls nichts da ist
function gameLabel(name) {
    return (name || t('gallery.unknownGame')).replace(/\.zip$/i, '');
}

// ------------------------------------------------------------
// Lokalisierung (info.json der ZIP, s. docs/cartridge-api.md):
// Anzeigename/Icon eines Raums in DER Sprache DIESES Gastes.
// Kette: Map[exakt, z.B. "de-CH"] -> Map[Basissprache, "de"] ->
// Original (r.name = ZIP-Dateiname bzw. r.icon = GameIcon.jpg).
// Ohne lokalisierte Maps (alte Hosts/ZIPs) exakt wie bisher.
// ------------------------------------------------------------
function localizedGameName(r) {
    const names = r && r.names;
    if (names && typeof names === 'object') {
        const exact = names[i18nLang];
        if (typeof exact === 'string' && exact) return exact;
        const base = String(i18nLang || '').split('-')[0];
        const v = base ? names[base] : undefined;
        if (typeof v === 'string' && v) return v;
    }
    return (r && r.name) || '';
}

function localizedGameIcon(r) {
    const icons = r && r.icons;
    if (icons && typeof icons === 'object') {
        const exact = icons[i18nLang];
        if (typeof exact === 'string' && exact) return exact;
        const base = String(i18nLang || '').split('-')[0];
        const v = base ? icons[base] : undefined;
        if (typeof v === 'string' && v) return v;
    }
    return (r && r.icon) || '';
}

// ------------------------------------------------------------
// Cartridge-Galerie: eine Karte pro Spieltyp (Icon + Name +
// Tischanzahl). Mehrere Tische desselben Spiels werden zu
// einer Karte zusammengefasst.
// ------------------------------------------------------------
function renderCartridgeGallery() {
    const box = document.getElementById('cartridgeGallery');
    const empty = document.getElementById('noGames');
    if (!box) return;

    const byName = new Map();
    for (const r of lastRooms) {
        // Gruppierung nach ORIGINALNAME (stabiler Schluessel - die
        // Anzeige waehlt pro Gast seine Sprache, s.u.)
        const key = r.name || t('gallery.unknownGame');
        let g = byName.get(key);
        if (!g) {
            g = { name: key, displayName: '', icon: null, tables: 0, running: 0, certified: true };
            byName.set(key, g);
        }
        g.tables++;
        if (r.started) g.running++;
        // Anzeigename/Icon in der Sprache DES GASTES. Raeume desselben
        // Spiels tragen dieselbe info.json (gleiche ZIP) - ein spaeterer
        // Raum darf einen rohen Erstnamen noch veredeln.
        const disp = localizedGameName(r);
        if (!g.displayName || g.displayName === g.name) g.displayName = disp;
        const ic = localizedGameIcon(r);
        if (!g.icon && ic) g.icon = ic;
        // Zertifiziert = ALLE Tische dieses Spiels tragen das Badge
        // (ein uncertified Tisch daneben macht die Karte ungetarnt)
        g.certified = g.certified && !!r.certified;
    }

    // Carousel-Position (mobil, css/mobile.css) ueber den Re-Render
    // retten: die Raumliste pusht haeufig - ohne das Waere der
    // Swipe-Slider bei jedem Push zurueck auf Position 0.
    const scrollLeft = box.scrollLeft;
    box.innerHTML = '';
    if (empty) empty.style.display = byName.size ? 'none' : 'block';

    for (const g of byName.values()) {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'cart-card' + (selectedCartridge === g.name ? ' selected' : '');
        card.title = `${gameLabel(g.displayName)}: ${t(g.tables === 1 ? 'table.one' : 'table.other', { n: g.tables })}` +
            (g.running ? t('gallery.runningCount', { n: g.running }) : '') +
            ' · ' + t(g.certified ? 'cert.badgeYes' : 'cert.badgeNo') +
            t('gallery.clickHint');

        if (g.icon) {
            const img = document.createElement('img');
            img.src = g.icon;
            img.alt = '';
            card.appendChild(img);
        } else {
            const ph = document.createElement('span');
            ph.className = 'cart-noicon';
            ph.textContent = '🎲';
            card.appendChild(ph);
        }

        const name = document.createElement('span');
        name.className = 'cart-name';
        name.textContent = gameLabel(g.displayName);
        card.appendChild(name);

        const meta = document.createElement('span');
        meta.className = 'cart-meta';
        meta.innerHTML = t(g.tables === 1 ? 'table.one' : 'table.other', { n: g.tables }) +
            (g.running ? ` · <span class="run">${t('gallery.runMeta', { n: g.running })}</span>` : '') +
            ` · <span class="cart-cert ${g.certified ? 'yes' : 'no'}">` +
            `${g.certified ? '✔' : '⚠'} ${t(g.certified ? 'cert.metaYes' : 'cert.metaNo')}</span>`;
        card.appendChild(meta);

        // Klick = Filter umschalten (nochmal Klick = aufheben)
        card.addEventListener('click', () => {
            selectedCartridge = (selectedCartridge === g.name) ? null : g.name;
            renderCartridgeGallery();
            updateFilterChips();
            renderRoomList();
        });

        box.appendChild(card);
    }

    box.scrollLeft = scrollLeft;   // Carousel-Position wiederherstellen
}

// ------------------------------------------------------------
// Cartridge-Basis: letzte Raumliste, ggf. auf das in der
// Galerie gewaehlte Spiel eingeschraenkt.
// ------------------------------------------------------------
function cartridgeRooms() {
    if (!selectedCartridge) return lastRooms;
    return lastRooms.filter((r) => (r.name || t('gallery.unknownGame')) === selectedCartridge);
}

// ------------------------------------------------------------
// Angezeigte Tische je Modus:
//   join    - Default: wartende Tische MIT Spielern (schneller
//             Beitritt); gibt es keine, genau EINEN freien.
//   free    - alle wartenden Tische ohne Spieler (zugeschaltet)
//   running - nur laufende Tische (zugeschaltet)
// ------------------------------------------------------------
function filteredRooms() {
    const base = cartridgeRooms();
    if (statusFilter === 'running') return base.filter((r) => r.started);
    if (statusFilter === 'free') return base.filter((r) => !r.started && r.players === 0);

    const withPlayers = base.filter((r) => !r.started && r.players > 0);
    if (withPlayers.length) return withPlayers;
    return base.filter((r) => !r.started && r.players === 0).slice(0, 1);
}

// ------------------------------------------------------------
// Tischliste: konkrete Tische, gefiltert nach ausgewaehlter
// Cartridge UND Statusfilter.
// ------------------------------------------------------------
function renderRoomList() {
    const list = document.getElementById('roomList');
    if (!list) return;

    const rooms = filteredRooms();

    list.innerHTML = '';
    if (!rooms.length) {
        const li = document.createElement('li');
        li.className = 'room-empty';
        if (selectedCartridge) {
            li.textContent = t('table.emptySelection');
        } else if (!lastRooms.length) {
            li.textContent = t('table.emptyNone');
        } else if (statusFilter === 'running') {
            li.textContent = t('table.emptyRunning');
        } else if (statusFilter === 'free') {
            li.textContent = t('table.emptyFree');
        } else {
            li.textContent = t('table.emptyJoin');
        }
        list.appendChild(li);
        return;
    }

    for (const r of rooms) {
        const li = document.createElement('li');
        li.className = 'room-row' + (r.started ? ' running' : '');

        const code = document.createElement('span');
        code.className = 'r-code';
        code.textContent = r.roomCode;
        li.appendChild(code);

        const name = document.createElement('span');
        name.className = 'r-name';
        name.textContent = gameLabel(localizedGameName(r));
        li.appendChild(name);

        // L1-Badge: zertifizierte ZIP (Instanz-Signatur) vs. ungeprueft
        const cert = document.createElement('span');
        cert.className = 'r-cert ' + (r.certified ? 'yes' : 'no');
        cert.textContent = r.certified ? '✔' : '⚠';
        cert.title = t(r.certified ? 'cert.badgeYes' : 'cert.badgeNo');
        li.appendChild(cert);

        const meta = document.createElement('span');
        meta.className = 'r-meta';
        meta.textContent = t(r.players === 1 ? 'players.one' : 'players.other', { n: r.players });
        li.appendChild(meta);

        if (r.started) {
            const badge = document.createElement('span');
            badge.className = 'badge';
            badge.textContent = t('table.runningBadge');
            li.appendChild(badge);
            li.title = t('table.runningTitle');
        } else {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'btn-join';
            btn.textContent = t('table.joinBtn');
            btn.title = t('table.joinTitle', { code: r.roomCode });
            btn.addEventListener('click', () => {
                setStatus(t('table.connecting', { code: r.roomCode }));
                joinGameRoom(r.roomCode); // JOINED speichert danach den Token automatisch
            });
            li.appendChild(btn);
        }
        list.appendChild(li);
    }
}

// ------------------------------------------------------------
// Filter-UI: Chips mit Tischzahl beschriften und aktiven markieren;
// aktive Cartridge-Auswahl als loesbaren Tag zeigen. (Wird von
// main.js und den Klick-Handlern dieser Datei aufgerufen.)
// ------------------------------------------------------------
function updateFilterChips() {
    const bar = document.getElementById('tableFilter');
    if (bar) {
        const base = cartridgeRooms();
        const withPlayers = base.filter((r) => !r.started && r.players > 0).length;
        const free = base.filter((r) => !r.started && r.players === 0).length;
        const running = base.filter((r) => r.started).length;
        // Zaehler = angezeigte Zeilen: Default zeigt die Mit-Spieler-
        // Tische, im Fallback genau EINEN freien (siehe filteredRooms).
        const counts = {
            join: withPlayers || (free ? 1 : 0),
            free: free,
            running: running
        };
        for (const b of bar.querySelectorAll('button[data-filter]')) {
            b.classList.toggle('active', b.dataset.filter === statusFilter);
            b.textContent = `${t('chip.' + b.dataset.filter)} (${counts[b.dataset.filter] ?? 0})`;
        }
    }

    const tag = document.getElementById('activeCartridge');
    if (tag) {
        if (selectedCartridge) {
            // Anzeige in der eigenen Sprache (selectedCartridge bleibt
            // der Originalname - er ist der Filterschluessel)
            const selRoom = lastRooms.find((x) => x.name === selectedCartridge);
            tag.style.display = '';
            tag.innerHTML = '';
            tag.append(`🎮 ${gameLabel(selRoom ? localizedGameName(selRoom) : selectedCartridge)} `);
            const x = document.createElement('span');
            x.className = 'x';
            x.textContent = '✕';
            x.title = t('tag.clearTitle');
            x.addEventListener('click', () => {
                selectedCartridge = null;
                renderCartridgeGallery();
                updateFilterChips();
                renderRoomList();
            });
            tag.appendChild(x);
        } else {
            tag.style.display = 'none';
        }
    }
}

// Statusfilter setzen ('join' | 'free' | 'running') - Aufruf aus main.js
function setStatusFilter(f) {
    statusFilter = f;
    updateFilterChips();
    renderRoomList();
}

// Vom Signaling-Server: (erneut) die Uebersicht aller Tische anfordern
function refreshRoomList() {
    requestRoomList();
}

// Push vom Server: Raumliste hat sich geaendert (offen/gestartet/geschlossen)
window.onRoomList = (rooms) => {
    lastRooms = Array.isArray(rooms) ? rooms : [];
    // Gewaehlte Cartridge ggf. zuruecksetzen, wenn es dazu keine Tische mehr gibt
    if (selectedCartridge &&
        !lastRooms.some((r) => (r.name || t('gallery.unknownGame')) === selectedCartridge)) {
        selectedCartridge = null;
    }
    renderCartridgeGallery();
    updateFilterChips();
    renderRoomList();
};
