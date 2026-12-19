// ============================================================
// host/state.js - Globaler Zustand des Hosts
// Reihenfolge: muss VOR allen anderen host/-Dateien geladen werden,
// denn sie greifen per let/const auf diese Bindungen zu.
// ============================================================
window.isHost = true; // Host-Modus sofort aktivieren

// --- Tisch-Verwaltung ---
const tables = new Map();  // Raum-Code -> { code, channels, api }
window.tables = tables;
let cartridgeSource = null;  // server.js-Quelltext aus der ZIP (wird pro Tisch frisch ausgefuehrt)
let pendingTableCode = null; // Resolve-Callback fuer den naechsten CREATE_ROOM
let gameName = '';           // Spielname (Dateiname der ZIP, ohne Endung)
let gameIcon = '';           // Icon als JPEG-DataURL (verkleinert) - fuer die Lobby in index.html
let gameZipHash = '';        // sha256 der ganzen ZIP (L1) - an den Server gemeldet
let gameCertified = false;   // TRUE, wenn ein gueltiges Zertifikat dazu existiert
// info.json der ZIP (optional, s. docs/cartridge-api.md): lokalisierte
// Namen/Icons pro Sprache-/Laendercode. null = keine/ungueltige
// info.json -> Verhalten wie bisher (ZIP-Dateiname + GameIcon.jpg).
// Beide Maps gehen ueber ROOM_INFO an die Gaeste (Galerie/Lobby waehlt
// die eigene Sprache aus); Caps pruefen main.js/cartridge.js.
let gameInfoNames = null;    // {code: Anzeigename} max. 8 Eintraege, je <=100 Zeichen
let gameInfoIcons = null;    // {code: JPEG/PNG-DataURL} max. 4 Eintraege, je <=50000 Zeichen

// Nachricht an den Signaling-Server (nur wenn verbunden)
function sendHostMessage(msg) {
    if (signalingSocket && signalingSocket.readyState === 1) {
        signalingSocket.send(JSON.stringify(msg));
    }
}
