// ============================================================
// Cartridge-CLIENT (duenn) fuer die GWT-Cartridge "Numeri".
// DIE LOBBY RENDERT DIE PLATTFORM (guest.html #lobbyArea,
// js/guest/lobby.js) - diese Datei oeffnet nur noch den
// virtuellen Spielkanal.
//
// KEIN Rendering hier: die Buehne ist #stage (GWT baut dort
// selbst sein Board ueber clientInit), Sitz-/Start-Infos kommen
// aus der Plattform-Lobby bzw. als Toast (webrtc-signaling.js).
//
// WICHTIG: #stage darf hier NIEMALS angefasst werden - der
// GWT-Baum lebt dort und bleibt ueber Wiederbeitritte erhalten.
// ============================================================
(function () {
console.log("🧩 [Cartridge-Client] Numeri (GWT) - Kanal-Client gestartet");

// Normalen WebSocket zum Spielserver oeffnen (wird ueber WebRTC getunnelt!)
// OHNE diesen Kanal sammeln sich JSON-Nachrichten (LOBBY, SPIELER_WEG)
// unzugaenglich in window.pendingGameMessages.
const ws = new WebSocket("ws://spielserver.local/game");

ws.onopen = () => {
    log("🟢 [Cartridge-Client] Mit Spielserver verbunden!");
};

ws.onmessage = (event) => {
    // Empfangene Nachrichten verarbeitet die Plattform (LOBBY ->
    // bgz-lobby-Event, SPIELER_WEG -> Toast). Die Cartridge selbst
    // braucht nichts davon - der Handler bleibt als Auffangnetz.
    try { JSON.parse(event.data); } catch (e) { /* Spielmsg, egal */ }
};
})();
