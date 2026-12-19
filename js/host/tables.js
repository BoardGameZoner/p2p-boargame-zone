// ============================================================
// host/tables.js - Tisch-Lebenszyklus: Anlegen, Schliessen, Rendern.
// Reihenfolge: nach state/cartridge, vor main.
// ============================================================

// ============================================================
// Spieloptionen: Definitionen vom Cartridge validieren und
// normalisieren. Liefert ein Array brauchbarer Definitionen
//   { name, label?, possibleValues: string[]|null, default? }
// oder null (keine/unbrauchbare Rueckgabe - das Spiel gilt dann
// als "ohne Optionen", die Lobby zeigt nichts).
// Caps: max. 50 Optionen, je max. 50 Werte - die Liste geht an
// alle Gaeste (LOBBY-Payload), der Speicher ist also begrenzt.
// ============================================================
function normalizeOptionDefs(raw) {
    if (!Array.isArray(raw) || !raw.length) return null;
    const out = [];
    for (const e of raw) {
        if (out.length >= 50) break;
        if (!e || typeof e !== 'object') continue;
        const name = typeof e.name === 'string' ? e.name : '';
        if (!/^[A-Za-z0-9_]{1,64}$/.test(name)) continue;
        if (out.some((d) => d.name === name)) continue; // doppelt -> erstes gewinnt

        let label;
        if (typeof e.label === 'string' && e.label.trim()) {
            label = e.label.trim().slice(0, 100);
        }

        let values = null;
        if (e.possibleValues != null) {
            // Wert-Option: Dropdown mit den erlaubten Werten
            if (!Array.isArray(e.possibleValues)) continue;
            values = [];
            for (const v of e.possibleValues) {
                if (values.length >= 50) break;
                if (v == null || typeof v === 'object') continue;
                const s = String(v);
                if (s && !values.includes(s)) values.push(s);
            }
            if (!values.length) continue; // unbrauchbare Liste -> Option raus
        }

        const def = { name: name };
        if (label) def.label = label;
        def.possibleValues = values; // null = reine Checkbox (an/aus)
        if (values) {
            // default nur uebernehmen, wenn er in der Liste steht
            if (e.default != null) {
                const s = String(e.default);
                if (values.includes(s)) def.default = s;
            }
        } else if (e.default === true) {
            def.default = true; // Checkbox-Option: default an
        }
        out.push(def);
    }
    return out.length ? out : null;
}

// ============================================================
// 3. Eine frische Spiellogik-Instanz pro Tisch (Modell B)
// ============================================================
function createTableInstance(code) {
    const channels = new Map(); // guestId -> RTCDataChannel (nur VERBUNDENE Spieler)
    const tlog = (text) => log(`[Tisch ${code}] ${text}`);

    // --- Lobby-Zustand (gehoert der Infrastruktur, NICHT der Cartridge) ---
    const table = {
        code,
        channels,
        members: [],      // Token in Lobby-Beitreihenfolge -> Grundlage der Sitzvergabe
        names: new Map(), // Token -> Spielername (kommt mit JOIN/RESUME ueber GUEST_JOINED)
        dids: new Map(),  // Token -> AT-Proto-DID ('' wenn nicht eingeloggt);
                          // nur eingeloggte Gaeste -> Zuordnung Gegner => Pod
        ready: new Set(), // Token -> "Start" gedrueckt (ueberlebt F5, ist token-gesteuert)
        seats: new Map(), // Token -> Sitznummer (ab Spielstart gesetzt, bleibt stabil)
        started: false,
        ergebnis: null,   // Endergebnis der letzten Runde: {platz:[], punkte:[]}
                          // ueber die Sitze - bis zum naechsten Spielstart
        ergebnisId: null, // Dedupe-Schluessel fuer dieses Ergebnis
                          // (Tischcode + Zeitstempel) - geht mit in die
                          // LOBBY-Payload und wird von guest/lobby.js als
                          // match_id als rkey im eigenen Pod gespeichert
        spielDefs: null,  // Spieloptionen-Definitionen vom Cartridge
                          // (normalisiert, s. normalizeOptionDefs) -
                          // null = das Spiel bietet keine Optionen
        spielSel: {},     // aktive Auswahl {name: value|true} - geht mit
                          // in die LOBBY-Payload und VOR dem Start als
                          // serverSetOptions an die Spiellogik
        api: null
    };

    // Endergebnis der letzten Runde uebernehmen (Format-Pruefung).
    // Index beider Arrays = Sitznummer; ein unerwartetes Format wird
    // verworfen (die Runde endet dann eben ohne Anzeige).
    table.setErgebnis = (erg) => {
        if (erg == null) { table.ergebnis = null; table.ergebnisId = null; return; }
        if (!Array.isArray(erg.platz) || !Array.isArray(erg.punkte)) {
            tlog('⚠️ serverGameEnd: unerwartetes Ergebnis-Format – ignoriert');
            table.ergebnis = null;
            table.ergebnisId = null;
            return;
        }
        table.ergebnis = { platz: erg.platz.slice(), punkte: erg.punkte.slice() };
        // Frischer Zeitstempel pro Ergebnis: jedes pushLobby dieser Runde
        // schickt dieselbe Id (Dedupe), der naechste Durchlauf eine neue.
        table.ergebnisId = code + '-' + Date.now();
    };

    // API, die NUR diesen Tisch sieht:
    // sendToClient/broadcast erreichen ausschliesslich die Spieler dieses Tisches.
    // Die Cartridge erkennt dieselbe API wie frueher unter window.VirtualServer.
    const api = {
        // --- Callbacks, die die Cartridge ueberschreiben darf ---
        onClientConnect: (guestId, sitzNr) =>
            tlog(`🟢 Spieler ${guestId} verbunden${sitzNr != null ? ` (Sitz ${sitzNr})` : ''}`),
        onClientMessage: (guestId, data) => tlog(`📩 Nachricht von ${guestId}: ${data}`),
        onClientClose: (guestId) => tlog(`🔴 Spieler ${guestId} getrennt (wartet auf Wiedereinstieg)`),
        // Spieler ist ENDFUELTIG weg (freiwillig oder Timeout) -> Sitznr mitgeben
        onClientLeave: (guestId, sitzNr) =>
            tlog(`👋 Spieler ${guestId}${sitzNr != null ? ` (Sitz ${sitzNr})` : ''} hat den Tisch verlassen`),
        // Vom server.js definiert: wird vom Infra-Modell beim Start aufgerufen
        onSpielStart: null, // (sitzungen: {token: sitzNr, ...})
        // Vom server.js definiert: wird NACH spielBeenden() aufgerufen
        onSpielEnde: null,  // (grund, ergebnis|null)

        // --- Methode, die die Cartridge AUFRUFT, wenn die Runde vorbei ist ---
        // ergebnis (optional): {platz:[], punkte:[]} ueber die Sitze
        spielBeenden: (grund, ergebnis) => {
            if (!table.started) return;
            table.setErgebnis(ergebnis); // VOR pushLobby: Ergebnis geht mit raus
            table.started = false;
            sendHostMessage({ type: 'END_GAME', roomCode: code });
            table.ready.clear(); // naechste Runde: alle muessen sich neu ready melden
            tlog(`🏁 Spiel beendet (${grund || 'ohne Angabe'}) – zurück in der Lobby`);
            table.pushLobby();
            renderTables();
            if (typeof api.onSpielEnde === 'function') {
                try { api.onSpielEnde(grund, table.ergebnis); }
                catch (err) { tlog('❌ Fehler in onSpielEnde: ' + err.message); }
            }
        },

        // --- Spielverkehr (unveraendert) ---
        sendToClient: (guestId, data) => {
            const ch = channels.get(guestId);
            if (ch && ch.readyState === 'open') {
                ch.send(JSON.stringify({ type: 'WS_MSG', payload: data }));
            }
        },
        broadcast: (data) => {
            for (const guestId of [...channels.keys()]) {
                api.sendToClient(guestId, data);
            }
        }
    };
    table.api = api;

    // --------------------------------------------------------
    // Lobby-Verwaltung (Infrastruktur)
    // --------------------------------------------------------
    // aktuellen Lobby-Stand an alle (oder nur an einen) Gast senden
    table.pushLobby = (onlyGuestId) => {
        const erg = table.ergebnis;
        const payload = JSON.stringify({
            type: 'LOBBY',
            roomCode: code,   // fuer die Plattform-Lobby: erkennt Standaende
                              // eines VORHERIGEN Tischs beim Wechsel
            spieler: table.members.map(t => {
                const sitz = table.seats.has(t) ? table.seats.get(t) : null;
                return {
                    token: t,
                    name: table.names.get(t) || '',
                    // AT-Proto-DID des Spielers ('' ohne Login) - Grundlage
                    // der Zuordnung in den Ergebnis-Records der anderen
                    did: table.dids.get(t) || '',
                    bereit: table.ready.has(t),
                    sitz,
                    verbunden: table.channels.has(t),
                    // Endergebnis der letzten Runde (Index = Sitz) -
                    // null, solange kein Ergebnis vorliegt
                    platz: (erg && sitz != null) ? (erg.platz[sitz] ?? null) : null,
                    punkte: (erg && sitz != null) ? (erg.punkte[sitz] ?? null) : null
                };
            }),
            // Dedupe-Schluessel des Endergebnisses (null ohne Ergebnis)
            ergebnisId: erg ? table.ergebnisId : null,
            gestartet: table.started,
            minPlayers: api.minPlayers || 1,
            // Spieloptionen (null, solange keine geladen sind - die
            // Gaeste blenden den Slot dann aus, alter Spielstand)
            spieloptionen: table.spielDefs
                ? { defs: table.spielDefs, sel: table.spielSel }
                : null
        });
        if (onlyGuestId) api.sendToClient(onlyGuestId, payload);
        else api.broadcast(payload);
        renderTables();
    };

    // Spieler ist der Lobby beigetreten (erstmalig oder per Resume nach Reload)
    table.onGuestJoined = (guestId, name, did) => {
        if (!table.members.includes(guestId)) table.members.push(guestId);
        if (name) table.names.set(guestId, name);
        // DID IMMER setzen (auch '' beim Resume ohne Login) - ein
        // spaeterer Login erscheint erst mit dem naechsten Join/Resume
        table.dids.set(guestId, typeof did === 'string' ? did : '');
        tlog(`💬 ${name || guestId} ist in der Lobby (${table.members.length} Spieler)`);
        table.pushLobby();
    };

    // Spieler ist endgueltig weg (freiwilliges Verlassen oder Timeout)
    table.onGuestLeft = (guestId) => {
        const i = table.members.indexOf(guestId);
        if (i >= 0) table.members.splice(i, 1);
        table.ready.delete(guestId);
        table.seats.delete(guestId);
        table.names.delete(guestId);
        table.dids.delete(guestId);
        tlog(`💬 ${guestId} hat die Lobby verlassen (${table.members.length} Spieler)`);
        table.pushLobby();
        table.checkStart(); // moeglicherweise sind jetzt ALLE Verbleibenden bereit
    };

    // Kanal steht -> frisch verbundener Gast braucht den Lobby-Stand,
    // und ALLE anderen sollen den aktualisierten "verbunden"-Status sehen
    table.onChannelOpen = (guestId) => {
        table.pushLobby();
    };

    // Lobby-Steuerung vom client.js (kommt als LOBBY_* ueber den Spielkanal)
    // msg (3. Arg) traegt bei LOBBY_OPTION die Payload mit - die anderen
    // Typen nutzen nur type (unveraendert).
    table.onLobbyMessage = (guestId, type, msg) => {
        if (type === 'LOBBY_READY' || type === 'LOBBY_UNREADY') {
            if (table.started) return; // nach Start keine Wechsel mehr
            if (!table.members.includes(guestId)) return;
            if (type === 'LOBBY_READY') table.ready.add(guestId);
            else table.ready.delete(guestId);
            tlog(`${type === 'LOBBY_READY' ? '✅' : '⬜'} ` +
                 `${table.names.get(guestId) || guestId} ist ` +
                 `${type === 'LOBBY_READY' ? 'bereit' : 'nicht bereit'} ` +
                 `(${table.ready.size}/${table.members.length})`);
            table.pushLobby();
            table.checkStart();
        } else if (type === 'LOBBY_OPTION') {
            table.onOptionMessage(guestId, msg || {});
        } else if (type === 'LOBBY_LEAVE') {
            if (table.started) return;
            // Freiwilliges Verlassen: Signaling raeumt auf und bestaetigt dem Gast
            tlog(`🚪 ${guestId} verlässt den Tisch`);
            sendHostMessage({ type: 'GUEST_REMOVE', roomCode: code, guestId: guestId });
        }
    };

    // Eine Option umschalten (LOBBY_OPTION vom Gast). Gaeste sind
    // UNTRUSTED: strikt gegen die Definitionen pruefen, sonst
    // landet beliebiger Kram in serverSetOptions. Jeder Spieler
    // der Lobby darf aendern (letzte Meldung gewinnt).
    table.onOptionMessage = (guestId, msg) => {
        if (table.started) return;                  // laeuft -> Einfrieren
        if (!table.spielDefs) return;               // Spiel ohne Optionen
        if (!table.members.includes(guestId)) return;
        const name = typeof msg.name === 'string' ? msg.name : '';
        const def = table.spielDefs.find((d) => d.name === name);
        if (!def) {
            tlog(`⚠️ Unbekannte Spieloption "${name.slice(0, 64)}" – ignoriert`);
            return;
        }
        const on = msg.on === true;
        let shown = 'aus';
        if (def.possibleValues) {
            if (on) {
                const v = typeof msg.value === 'string' ? msg.value : '';
                if (!def.possibleValues.includes(v)) {
                    tlog(`⚠️ Ungueltiger Wert "${v.slice(0, 32)}" fuer ${name} – ignoriert`);
                    return;
                }
                table.spielSel[name] = v;
                shown = v;
            } else {
                delete table.spielSel[name];
            }
        } else {
            if (on) { table.spielSel[name] = true; shown = 'an'; }
            else delete table.spielSel[name];
        }
        tlog(`⚙ ${table.names.get(guestId) || guestId}: ${name} = ${shown}`);
        table.pushLobby();
    };

    // Spieloptionen-Definitionen vom Cartridge holen (einmalig pro
    // Tisch, direkt nach dem Factory-Lauf). Tisch-Stil (gebunden)
    // zuerst; Global-Stil braucht bei GWT-Cartridges das Modul -
    // das wird hier VORGELADEN, damit die Definitionen schon in der
    // Lobby stehen (Ladung einmalig pro Seite gecacht).
    // Async und fehlertolerant: ohne serverGetOptions bleibt alles
    // wie gehabt (spielDefs = null, kein Feld in der Lobby).
    table.loadOptions = async () => {
        try {
            let defs = null;
            if (typeof optionFns.serverGetOptions === 'function') {
                defs = await optionFns.serverGetOptions();
            } else {
                if (isGwtCartridge()) {
                    // Fehlschlag ist ok: loadGwtModule loggt selbst und
                    // setzt den Cache zurueck - checkStart versucht es erneut
                    await loadGwtModule().catch(() => {});
                }
                if (typeof window.serverGetOptions === 'function') {
                    defs = await window.serverGetOptions(code);
                }
            }
            if (!tables.has(code)) return; // Tisch inzwischen geschlossen
            const norm = normalizeOptionDefs(defs);
            table.spielDefs = norm;
            table.spielSel = {};
            if (norm) {
                // Erstzustand = defaults (nur gesetzte defaults sind "an")
                for (const d of norm) {
                    if (d.default !== undefined) {
                        table.spielSel[d.name] = d.possibleValues ? d.default : true;
                    }
                }
                tlog(`⚙ ${norm.length} Spieloption(en): ` +
                     norm.map((d) => d.name).join(', '));
            }
            table.pushLobby(); // Gaeste bekommen die (neue) Liste
        } catch (err) {
            tlog('⚠️ Spieloptionen konnten nicht geladen werden: ' + err.message);
        }
    };

    // Start-Bedingung: alle vorhandenen Spieler bereit (ggf. minPlayers der Cartridge)
    table.checkStart = async () => {
        if (table.started) return;
        const min = api.minPlayers || 1;
        if (table.members.length === 0 || table.members.length < min) return;
        if (!table.members.every(t => table.ready.has(t))) return;

        // ================= START =================
        table.started = true;
        table.ergebnis = null; // Ergebnisse der Vorrunde sind jetzt Makulatur
        table.ergebnisId = null;
        table.seats.clear();
        table.members.forEach((t, i) => table.seats.set(t, i)); // Sitz 0,1,2,... nach Lobby-Reihenfolge
        sendHostMessage({ type: 'START_GAME', roomCode: code });
        tlog(`🎯 Spiel gestartet! ` +
             table.members.map((t, i) =>
                 `Sitz ${i}=${table.names.get(t) || t.slice(0, 8) + '…'}`).join(', '));

        // ---- GWT-Modul JETZT laden: die Exporte (serverSetOptions/
        // serverStartGame) muessen existieren, bevor die Spiellogik
        // startet. Die Ladung ist einmalig pro Seite gecacht. ----
        let gwtReady = false;
        if (isGwtCartridge()) {
            try {
                gwtReady = await loadGwtModule();
            } catch (err) {
                tlog('❌ GWT-Start fehlgeschlagen: ' + err.message);
            }
        }

        // ---- Spieloptionen uebergeben: BEVOR serverStartGame bzw.
        // onSpielStart, damit das Setup den richtigen Stand sieht.
        // Tisch-Stil (vom Cartridge pro Tisch gebunden) hat Vorrang,
        // Global-Stil (GWT-Export mit gameId) ist der Fallback.
        // Ohne Hook (altes Spiel) bleibt es ein stiller No-Op. ----
        if (typeof optionFns.serverSetOptions === 'function') {
            try { optionFns.serverSetOptions({ ...table.spielSel }); }
            catch (err) { tlog('❌ serverSetOptions: ' + err.message); }
        } else if (typeof window.serverSetOptions === 'function') {
            try { window.serverSetOptions(code, { ...table.spielSel }); }
            catch (err) { tlog('❌ serverSetOptions: ' + err.message); }
        }

        // ---- GWT-Cartridge: Spiel-Logik starten, BEVOR die
        // Gaeste den Start sehen. Sonst koennte deren typ-33-Handshake
        // eintreffen, bevor es den Tisch ueberhaupt gibt. ----
        if (gwtReady) {
            try {
                const players = {
                    minPlayers: min,
                    maxPlayers: api.maxPlayers || table.members.length,
                    players: table.members.map((t, i) => ({
                        seat: table.seats.get(t),
                        playerId: t,
                        name: table.names.get(t) || 'Spieler ' + (i + 1)
                    }))
                };
                const gwtGame = api.gwtGame || gameName;
                const ok = window.serverStartGame(gwtGame, code, JSON.stringify(players));
                if (ok) {
                    tlog(`🧩 GWT-Spiel „${gwtGame}“ gestartet ` +
                         `(${players.players.length} Spieler, min ${players.minPlayers}).`);
                } else {
                    tlog(`❌ serverStartGame("${gwtGame}") fehlgeschlagen – ` +
                         `kennt die GWT-Logik diesen Spielnamen? (createInformer)`);
                }
            } catch (err) {
                tlog('❌ GWT-Start fehlgeschlagen: ' + err.message);
            }
        }

        table.pushLobby();
        if (typeof api.onSpielStart === 'function') {
            try { api.onSpielStart(Object.fromEntries(table.seats)); }
            catch (err) { tlog('❌ Fehler in onSpielStart: ' + err.message); }
        }
    };

    // Vom Cartridge definierte Spieloptionen-Hooks (Tisch-Stil):
    // werden hier pro Tisch gebunden, statt global zu liegen -
    // sonst wuerde der zweite Tisch dieselben ZIP den ersten
    // ueberschreiben. Global-Stil (GWT-Export mit gameId) lebt
    // auf dem echten window und wird daneben als Fallback genutzt.
    const optionFns = {};

    // window-Proxy: window.VirtualServer zeigt auf DIESE Instanz, alle anderen
    // window-Zugriffe (document, setTimeout, ...) funktionieren wie bisher.
    const windowShim = new Proxy(window, {
        get(target, prop) {
            if (prop === 'VirtualServer') return api;
            if ((prop === 'serverGetOptions' || prop === 'serverSetOptions') &&
                Object.prototype.hasOwnProperty.call(optionFns, prop)) {
                return optionFns[prop];
            }
            return target[prop];
        },
        set(target, prop, value) {
            // VirtualServer bleibt pro Tisch isoliert und wird NICHT global gesetzt
            if (prop === 'VirtualServer') return true;
            // serverGetOptions/serverSetOptions gehoeren DIESEM Tisch
            if ((prop === 'serverGetOptions' || prop === 'serverSetOptions') &&
                typeof value === 'function') {
                optionFns[prop] = value;
                return true;
            }
            target[prop] = value;
            return true;
        },
        has(target, prop) {
            if (prop === 'VirtualServer') return true;
            if ((prop === 'serverGetOptions' || prop === 'serverSetOptions') &&
                Object.prototype.hasOwnProperty.call(optionFns, prop)) return true;
            return prop in target;
        }
    });

    tables.set(code, table);

    try {
        // Cartridge-Code in eigenem Scope ausfuehren: eigene VirtualServer- + log-Welt
        const factory = new Function(
            'VirtualServer', 'log', 'window',
            cartridgeSource + '\n//# sourceURL=cartridge-server-' + code + '.js'
        );
        factory(api, tlog, windowShim);
        tlog('🛠 Spielserver-Instanz gestartet.');

        // GWT-Bruecke: Eingehende Byte-Arrays gehoeren immer in die
        // GWT-Spiellogik (server.js ist bei GWT-Cartridges nur noch ein
        // duennes Bridge-Skript). Alles andere sieht die Cartridge.
        const cartridgeOnClientMessage = api.onClientMessage;
        api.onClientMessage = (guestId, data) => {
            if (Array.isArray(data) && typeof window.serverReceiveFromSocket === 'function') {
                try { window.serverReceiveFromSocket(code, guestId, data); }
                catch (err) { tlog('❌ serverReceiveFromSocket: ' + err.message); }
                return;
            }
            if (typeof cartridgeOnClientMessage === 'function') {
                cartridgeOnClientMessage(guestId, data);
            }
        };
    } catch (err) {
        tlog('❌ Fehler im Spielcode: ' + err.message);
    }

    // Spieloptionen holen (async, fehlertolerant). Bei Erfolg kommt
    // ein frisches pushLobby mit der Definitions-Liste - laeuft die
    // Gaeste-Beitritts-Meldung davor, wird sie danach ergaenzt.
    table.loadOptions();
}

// ============================================================
// 4. Tisch schliessen
// ============================================================
function closeTable(code) {
    const table = tables.get(code);
    if (!table) return;

    tables.delete(code); // zuerst entfernen -> onclose meldet sich nicht mehr am leeren Rest

    if (signalingSocket && signalingSocket.readyState === 1) {
        signalingSocket.send(JSON.stringify({ type: 'CLOSE_ROOM', roomCode: code }));
    }
    for (const ch of table.channels.values()) {
        try { ch.close(); } catch (e) {}
    }

    log(`🗑 Tisch ${code} geschlossen.`);
    renderTables();
    // Chat-Raum-Auswaelter neu aufbauen: ohne das haengt er auf dem
    // gerade geschlossenen Raumcode (gilt auch fuer den manuellen
    // Knopf "schlieesen").
    if (typeof window.chatSessionChanged === 'function') window.chatSessionChanged();
}

// ============================================================
// 5. Tischliste rendern
// ============================================================
function renderTables() {
    const list = document.getElementById('tableList');
    if (tables.size === 0) {
        list.innerHTML = '<em>Noch keine Tische offen.</em>';
        if (typeof autoUpdateUi === 'function') autoUpdateUi();
        return;
    }
    list.innerHTML = '';
    for (const table of tables.values()) {
        const row = document.createElement('div');
        row.className = 'tableRow';

        // Miniatur des Spiel-Icons (GameIcon.jpg ist Pflichtdatei)
        const icon = document.createElement('img');
        icon.src = gameIcon;
        icon.alt = '';
        icon.style.cssText = 'width:32px;height:32px;object-fit:contain;border-radius:4px;background:#1e1f22;';
        row.appendChild(icon);

        const codeSpan = document.createElement('span');
        codeSpan.className = 'code';
        codeSpan.textContent = table.code;

        const players = document.createElement('span');
        players.className = 'players';
        players.textContent = `👥 ${table.channels.size}/${table.members.length}`; // verbunden / Mitglieder

        const status = document.createElement('span');
        status.className = 'players';
        if (table.started) {
            status.textContent = '🎯 Spiel läuft';
        } else if (table.ergebnis) {
            status.textContent = '🏁 Spiel beendet'; // Endergebnis liegt vor
        } else if (table.members.length === 0) {
            status.textContent = '💬 Lobby (leer)';
        } else {
            const bereit = table.members.filter(t => table.ready.has(t)).length;
            status.textContent = `💬 Lobby: ${bereit}/${table.members.length} bereit`;
        }

        const btn = document.createElement('button');
        btn.textContent = 'schließen';
        btn.addEventListener('click', () => closeTable(table.code));

        row.append(codeSpan, players, status, btn);
        list.appendChild(row);
    }
    if (typeof autoUpdateUi === 'function') autoUpdateUi();
}
