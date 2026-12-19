// ============================================================
// guest/sessions.js - Sitzungs-Verwaltung und Spielername.
//
// Sitzung merken: pro Tab EIN Eintrag in einem Dictionary.
// - Tab-Id kommt aus sessionStorage (ueberlebt F5, ist pro Tab eindeutig)
// - die Sitzungen selbst liegen in localStorage (ueberleben Tab-Schliessen)
// So kann jeder Tab an einem ANDEREN Tisch sitzen, ohne die Sitzung
// eines anderen Tabs zu ueberschreiben oder zu loeschen.
// Reihenfolge: vor join.js (dort wird awaitingResume benutzt).
// ============================================================
const SESSIONS_KEY = 'p2p_sessions';
let awaitingResume = false; // interpretiert naechstes JOINED/ERROR als Resume-Ergebnis

function getTabId() {
    let id = null;
    try { id = sessionStorage.getItem('p2p_tab_id'); } catch (e) {}
    if (!id) {
        id = 'tab_' + (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '_' + Math.random());
        try { sessionStorage.setItem('p2p_tab_id', id); } catch (e) {}
    }
    return id;
}
function readSessions() {
    try { return JSON.parse(localStorage.getItem(SESSIONS_KEY)) || {}; }
    catch (e) { return {}; }
}
function saveSession(code, token) {
    // Sitzung speichern.
    // Frueher stand hier zusaetzlich ein "server"-Feld (welcher Clan die
    // Sitzung besass), gebraucht von clans.js fuer den Wechsel OHNE
    // Reload. Das ist entfallen: man wechselt heute per Navigation auf
    // ein anderes System, und Sitzungen liegen ohnehin im localStorage
    // JENES Systems - dort ist das Feld immer gleich und sagt nichts.
    try {
        const all = readSessions();
        all[getTabId()] = { code, token };
        localStorage.setItem(SESSIONS_KEY, JSON.stringify(all));
    } catch (e) {}
}
function loadSession() {
    try { return readSessions()[getTabId()] || null; } catch (e) { return null; }
}
function clearSession() {
    try {
        const all = readSessions();
        delete all[getTabId()];
        localStorage.setItem(SESSIONS_KEY, JSON.stringify(all));
    } catch (e) {}
}

// ============================================================
// Spielername: wird beim Beitritt an den Host geschickt und erscheint
// als Spielernamen im Spiel (checkStart -> playersJson -> GWT setSeat).
// localStorage, damit der Name Reloads ueberlebt. DIE EINGABE liegt
// zentral auf login.html - die Topbar zeigt den Namen nur noch als
// Chip (js/shared/identity-chip.js), das Namensfeld entfiel.
// ============================================================
window.getPlayerName = function () {
    let v = '';
    try { v = (localStorage.getItem('p2p_player_name') || '').trim(); } catch (e) {}
    return v.slice(0, 20);
};

// AT-Proto-DID des Spielers (nur eingeloggt, sonst ''). Sync aus dem
// Spiegel p2p_atproto (atproto-store.js), wie der Name beim Beitritt
// an den Host - dient der Zuordnung Gegner => deren Pod (pushLobby).
window.getPlayerDid = function () {
    try {
        const m = JSON.parse(localStorage.getItem('p2p_atproto') || 'null');
        if (m && typeof m.did === 'string' && m.did.indexOf('did:') === 0) {
            return m.did.slice(0, 100);
        }
    } catch (e) {}
    return '';
};
