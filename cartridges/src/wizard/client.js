// ============================================================
// Cartridge-CLIENT: nur Anzeige und Bedienung!
// Die komplette Spiellogik lebt in server.js (auf dem Host).
// DIE LOBBY RENDERT DIE PLATTFORM (guest.html #lobbyArea,
// js/guest/lobby.js) - diese Datei zeigt nur noch die
// Spiel-Anzeige (Wuerfeln, Ergebnis, Sitz) auf der Buehne
// #stage ueber die Plattform-API bgzSurface().
// Alles steckt in einer IIFE, damit eine erneute Ausfuehrung
// (z.B. nach Verlassen + Wiederbeitritt) keine Namenskonflikte macht.
// ============================================================
(function () {
console.log("🧩 [Cartridge-Client] Spiel-Client aus ZIP gestartet!");

// Buehne holen: #stage bekommt einen .game-surface-Container,
// Altbestand (z.B. GWT-Canvas eines frueren Spiels) wird entfernt.
const surface = typeof bgzSurface === "function" ? bgzSurface() : null;
if (!surface) return;

// Spiel-Box: vor dem Start (und vor dem ersten Ergebnis) ausgeblendet -
// die Plattform-Lobby ist dann zu sehen.
surface.innerHTML = `
    <div style="border: 2px solid #0066cc; padding: 15px; border-radius: 8px; margin-top: 15px; display:none;">
        <h4>🎲 Geladenes Brettspiel aus der ZIP-Cartridge</h4>
        <img src="/game/bo9.png" style="max-width: 150px; display: block; margin-bottom: 10px;">
        <div id="seatInfo" style="font-size: 0.9em; color: #555; margin-bottom: 6px;"></div>
        <button id="btnRollDice">Würfeln (Zug an Server senden)</button>
        <div id="gameOutput" style="margin-top: 10px; font-weight: bold; color: #28a745;"></div>
    </div>
`;

// Normalen WebSocket zum Spielserver oeffnen (wird ueber WebRTC getunnelt!)
const ws = new WebSocket("ws://spielserver.local/game");

// --- Zustand (kommt vom server.js / der Infrastruktur ueber Nachrichten) ---
let lobbyState = { spieler: [], gestartet: false, minPlayers: 1 };
let gestartet = false;
let meineSitz = null;
let letztesErgebnis = "";

// Sichtbarkeit der Spiel-Box: Spiel laeuft ODER es gibt ein
// Rundenergebnis, das stehen bleiben soll (Lobby rendert die Plattform).
function aktualisiereAnsicht() {
    const box = surface.firstElementChild;
    if (box) box.style.display = (gestartet || letztesErgebnis) ? "block" : "none";

    const eintrag = (lobbyState.spieler || []).find(s => s.token === window.myPlayerToken);
    if (eintrag && eintrag.sitz != null) meineSitz = eintrag.sitz;

    const seat = document.getElementById("seatInfo");
    if (seat) seat.textContent =
        (gestartet && meineSitz != null) ? `🪑 Du bist Sitz ${meineSitz}` : "";

    const dice = document.getElementById("btnRollDice");
    if (dice) dice.disabled = !gestartet;
}

// --- Nachrichten vom server.js / der Infrastruktur ---
ws.onopen = () => {
    log("🟢 [Cartridge-Client] Mit Spielserver verbunden!");
};

ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);

    if (msg.type === "LOBBY") {
        // Lobby-Stand nur noch fuer Sitz-/Start-Logik, das Rendern
        // uebernimmt die Plattform.
        lobbyState = msg;
        gestartet = !!msg.gestartet;
        aktualisiereAnsicht();
    } else if (msg.type === "WELCOME") {
        if (msg.sitz != null) meineSitz = msg.sitz;
        const out = document.getElementById("gameOutput");
        if (out) out.textContent = msg.text || "";
        if (msg.gestartet) {
            gestartet = true;
            aktualisiereAnsicht();
        }
    } else if (msg.type === "SPIEL_START") {
        gestartet = true;
        document.getElementById("gameOutput").textContent = "🎲 Spiel läuft – wirfle eine 6!";
        aktualisiereAnsicht();
    } else if (msg.type === "MOVE_RESULT") {
        document.getElementById("gameOutput").textContent = msg.info || "";
    } else if (msg.type === "SPIEL_ENDE") {
        letztesErgebnis = `🏁 Runde beendet: ${msg.grund} (durch ${String(msg.von).slice(0, 4)}.)`;
        document.getElementById("gameOutput").textContent = letztesErgebnis;
        aktualisiereAnsicht();
    } else if (msg.type === "SPIELER_WEG") {
        // Plattform toasts (webrtc-signaling.js) - hier nur das
        // Spiel-Output-Panel aktualisieren.
        document.getElementById("gameOutput").textContent =
            `⚠️ Spieler auf Sitz ${msg.sitz} hat den Tisch verlassen.`;
    }
};

// --- Bedienung (Bereit/Verlassen ist Sache der Plattform-Lobby) ---
document.getElementById("btnRollDice").addEventListener("click", () => {
    if (ws.readyState !== 1) return;
    const wurf = Math.floor(Math.random() * 6) + 1;
    ws.send("WUERFEL_ERGEBNIS_" + wurf);
});
})();
