// ============================================================
// host/auto-tables.js - AUTO-Modus: immer ein freier Tisch.
//
// WAS "FREI" HEISST: derselbe Zustand, den die Gast-Seite im
// Filter "free" zaehlt (js/guest/room-browser.js: !started &&
// players === 0). Genau davon haelt AUTO die eingestellte Anzahl
// (autoFree) vorraetig und raeumt Ueberzaehliges auf.
//
// REGELN (AUTO an):
//   1. NACHLEGEN: fehlt ein freier Tisch, wird einer angelegt.
//      Voraussetzung: ZIP geladen UND Signaling verbunden.
//   2. AUFRAEUMEN: leere Tische UEBER dem Ziel werden nach
//      AUTO_IDLE_MS (60 s) geschlossen - der AELTESTE bleibt,
//      denn dessen Raumcode kennen die Gaeste mit groesster
//      Wahrscheinlichkeit. Hoechstens EIN Tisch pro Durchgang.
//   3. NIE ANFASSEN: Tisch mit Mitgliedern oder laufendem Spiel
//      wird nie automatisch geschlossen.
//   4. SONDERFAELLE:
//      - neue ZIP  -> leere Tische des alten Spiels schliessen und
//        den Pool neu aufbauen. Sonst beitreten Gaeste auf einen
//        Tisch mit altem Spielstand (Name/ZipHash in der Liste).
//      - Signaling-Wiederverbindung -> nur LEERE tote Tische neu
//        aufbauen; belegte/lauende bleiben (deren P2P laeuft
//        weiter, die Warnung in main.js gilt weiterhin fuer sie).
//
// EINGEBAUTER SCHUTZ: Ein Gast, der reloadt oder wegklickt, bleibt
// bis SEAT_TIMEOUT (300 s, signaling_server.py) Mitglied des
// Tischs - der Tisch gilt in dieser Zeit NICHT als leer und wird
// nicht angefasst. Dadurch flackert nichts beim Neuladen.
//
// REIHENFOLGE: nach state/cartridge/tables, vor main.js.
// NUR Deklarationen - Ausfuehrung gehoert in main.js
// (initAutoTables() ruft auf). Wie in webrtc-bridge.js gilt:
// beim Laden dieser Datei laeuft nichts Anderes als Deklaration.
// ============================================================

const AUTO_KEY = 'bgz_auto_tables';     // localStorage: Toggle an/aus
const AUTO_FREE_KEY = 'bgz_auto_free';  // localStorage: Anzahl freier Tische
const AUTO_IDLE_MS = 60000;             // Schonfrist fuer leere Ueberzaehlige
const AUTO_TICK_MS = 5000;              // Pruefintervall
const AUTO_FREE_MIN = 1;
const AUTO_FREE_MAX = 9;

let autoOn = false;            // AUTO aktiv?
let autoFree = 1;              // Soll-Anzahl freier Tische
let autoBusy = false;          // ein CREATE_ROOM laeuft gerade
let autoInitDone = false;
// Raumcode -> Zeitpunkt, seit dem der Tisch leer ist.
// Nur leere Tische stehen drin; wer beitritt, wird wieder
// gestrichen (siehe autoSweep).
const autoIdleSince = new Map();

// ------------------------------------------------------------
// Zustand
// ------------------------------------------------------------
function autoLoadState() {
    try { autoOn = localStorage.getItem(AUTO_KEY) === '1'; } catch (e) { autoOn = false; }
    const raw = parseInt(localStorage.getItem(AUTO_FREE_KEY) || '', 10);
    autoFree = isNaN(raw) ? 1 : Math.min(AUTO_FREE_MAX, Math.max(AUTO_FREE_MIN, raw));
}

function autoSaveState() {
    try {
        localStorage.setItem(AUTO_KEY, autoOn ? '1' : '0');
        localStorage.setItem(AUTO_FREE_KEY, String(autoFree));
    } catch (e) {}
}

function autoLog(text) {
    if (typeof log === 'function') log(text);
}

// "frei" = nicht gestartet und keine Mitglieder - identisch zum
// Gast-Filter "free". Reihenfolge der Map ist Einfuege-Reihenfolge,
// also Alter: der erste Eintrag ist der aelteste Tisch.
function autoIsFree(table) {
    return !!table && !table.started && table.members.length === 0;
}

function autoFreeTables() {
    return [...tables.values()].filter(autoIsFree);
}

function autoUpdateUi() {
    const count = document.getElementById('autoCount');
    if (count) count.disabled = !autoOn;
    const status = document.getElementById('autoStatus');
    if (!status) return;
    status.textContent = autoOn
        ? t('auto.status', { free: autoFreeTables().length, total: tables.size })
        : '';
}

// ------------------------------------------------------------
// Ein Tisch anlegen (sequenziell, nie parallel zum manuellen
// Knopf: pendingTableCode ist pro Socket-Erwartung EINMALig)
// ------------------------------------------------------------
async function autoCreateOne() {
    if (autoBusy || pendingTableCode) return false;
    if (!cartridgeSource) return false;
    if (!signalingSocket || signalingSocket.readyState !== 1) return false;

    autoBusy = true;
    try {
        createGameRoom();

        // Warten auf ROOM_CREATED (Timeout wie im manuellen Pfad)
        const code = await Promise.race([
            new Promise((resolve) => { pendingTableCode = resolve; }),
            new Promise((resolve) => setTimeout(() => resolve(null), 8000))
        ]);

        if (!code) {
            pendingTableCode = null;
            autoLog('⚠ AUTO: keine Antwort vom Signaling-Server (Timeout).');
            return false;
        }

        createTableInstance(code);
        // Name + Icon + ZIP-Hash an den Server -> Tisch erscheint
        // in der Karten-Lobby (zipHash speist das certified-Badge).
        // names/icons (optional, info.json): lokalisierte Anzeige bei
        // den Gaestaen - dieser Pfad deckt Browser-AUTO UND Node-Host ab.
        sendHostMessage({
            type: 'ROOM_INFO', roomCode: code, name: gameName,
            icon: gameIcon, zipHash: gameZipHash,
            names: gameInfoNames || undefined,
            icons: gameInfoIcons || undefined
        });
        renderTables();
        if (typeof window.chatSessionChanged === 'function') window.chatSessionChanged();
        autoLog(t('auto.created', { code: code, free: autoFreeTables().length }));
        return true;
    } finally {
        autoBusy = false;
    }
}

// ------------------------------------------------------------
// Der Sweep: aufraeumen, nachlegen, UI aktualisieren
// ------------------------------------------------------------
async function autoSweep() {
    if (!autoOn || autoBusy) return;

    const now = Date.now();

    // Idle-Zeiten pflegen: wer nicht mehr leer ist, fliegt raus
    for (const code of [...autoIdleSince.keys()]) {
        const t = tables.get(code);
        if (!t || !autoIsFree(t)) autoIdleSince.delete(code);
    }

    // Freie Tische zaehlen (aelteste zuerst = so lange wie moeglich
    // den bekannten Raumcode behalten), den Rest als Ueberzaehlig
    // markieren und seine Schonfrist starten.
    let free = 0;
    const surplus = [];
    for (const table of tables.values()) {
        if (!autoIsFree(table)) continue;
        if (free < autoFree) {
            free++;
            // Nicht mehr ueberzaehlig -> Schonfrist zuruecksetzen.
            // Sonst bliebe der alte Zeitpunkt stehen und der Tisch
            // muesste beim naechsten Ueberzaehlig-Werden NICHT mehr
            // 60 s warten, obwohl er bis eben noch gebraucht wurde.
            autoIdleSince.delete(table.code);
            continue;
        }
        if (!autoIdleSince.has(table.code)) autoIdleSince.set(table.code, now);
        surplus.push(table);
    }

    // Aufraeumen: hoechstens EINEN pro Durchgang, erst wenn die
    // Schonfrist abgelaufen ist. Die 60 s laufen ab, ab dem ein
    // Tisch Ueberzaehlig WIRD - nicht ab dem er leer wird. Sonst
    // verschwinde ein Tisch sofort nach dem Zielwechsel (3 -> 1),
    // obwohl er bis eben noch gebraucht wurde.
    for (const table of surplus) {
        if (now - autoIdleSince.get(table.code) >= AUTO_IDLE_MS) {
            autoLog(t('auto.closed', { code: table.code }));
            autoIdleSince.delete(table.code);
            closeTable(table.code);
            break;
        }
    }

    // Nachlegen: EINEN pro Durchgang (sequenziell, kein Race)
    if (free < autoFree) {
        await autoCreateOne();
    }

    autoUpdateUi();
}

// Alle leeren Tische schliessen (Grund: 'cartridge' = neue ZIP
// wird geladen, 'reconnect' = Signaling kam neu hoch). Belegte
// oder laufende Tische bleiben IMMER stehen.
function autoCloseAllFree(reason) {
    let closed = 0;
    for (const table of [...tables.values()]) {
        if (!autoIsFree(table)) continue;
        autoIdleSince.delete(table.code);
        closeTable(table.code);
        closed++;
    }
    if (closed) {
        if (reason === 'cartridge') autoLog(t('auto.newGame', { n: closed }));
        else autoLog(t('auto.reconnect', { n: closed }));
    }
    return closed;
}

// ------------------------------------------------------------
// Sonderfall 1: neue ZIP geladen (Spielerwechsel)
// Leere Tische tragen noch den alten Namen/ZipHash in der
// Raumliste - Gaeste muessten auf einem alten Spiel landen.
// Belegte Tische bleiben (laufen mit ihrer alten Instanz weiter,
// genau wie bisher ohne AUTO).
// ------------------------------------------------------------
function autoOnCartridgeChanged() {
    if (!autoOn) return;
    autoCloseAllFree('cartridge');
    autoSweep();   // Pool mit dem neuen Spiel neu aufbauen
}

// ------------------------------------------------------------
// Sonderfall 2: Signaling-Wiederverbindung. Der Server hat beim
// Trennen ALLE Raeume dieses Hosts geschlossen -> leere Tische
// sind tot. Belegte/lauende bleiben unberuehrt: deren P2P laeuft
// weiter, nur der Raumcode ist beim Server nicht mehr bekannt
// (Warnung dazu steht in main.js).
// ------------------------------------------------------------
function autoOnReconnect() {
    if (!autoOn) return;
    autoCloseAllFree('reconnect');
    autoSweep();
}

// ------------------------------------------------------------
// Einmalige Verdrahtung - von main.js aufgerufen.
// ------------------------------------------------------------
function initAutoTables() {
    if (autoInitDone) return;
    autoInitDone = true;

    autoLoadState();

    const toggle = document.getElementById('autoTables');
    if (toggle) {
        toggle.checked = autoOn;
        toggle.addEventListener('change', function () {
            autoOn = toggle.checked;
            autoSaveState();
            autoUpdateUi();
            if (autoOn) {
                autoLog(t('auto.on', { n: autoFree }));
                autoSweep();
            } else {
                autoLog(t('auto.off'));
                // Offen gebliebene Idle-Zeitmesser verwerfen, sonst
                // wuerden sie beim naechsten Einschalten weiterlaufen.
                autoIdleSince.clear();
            }
        });
    }

    const count = document.getElementById('autoCount');
    if (count) {
        count.value = String(autoFree);
        count.addEventListener('change', function () {
            const v = parseInt(count.value, 10);
            autoFree = isNaN(v) ? AUTO_FREE_MIN
                : Math.min(AUTO_FREE_MAX, Math.max(AUTO_FREE_MIN, v));
            count.value = String(autoFree);      // Eingabe korrigieren
            autoSaveState();
            autoUpdateUi();
            if (autoOn) autoSweep();
        });
    }

    autoUpdateUi();

    // Dauerhafte Pruefung: Nachlegen, Schonfrist, Bestand.
    setInterval(function () { autoSweep(); }, AUTO_TICK_MS);

    // Beim Start direkt loslegen, wenn AUTO gemerkt an war
    // (ohne ZIP/Verbindung ist der Sweep eine Stille-No-Op und
    // laeuft beim naechsten Tick erneut).
    if (autoOn) autoSweep();
}
