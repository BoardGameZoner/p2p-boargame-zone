console.log("🎲 [Cartridge-Server] Java/GWT-Serverlogik aus ZIP gestartet!");

// ============================================================
// Cartridge-Konfiguration fuer die Infrastruktur (host.html):
// Mindestanzahl Spieler, die bereit sein muessen, bevor gestartet wird.
// ============================================================
window.VirtualServer.minPlayers = 2;

// --- Spielzustand (nur diese Instanz, nur dieser Tisch) ---
let gestartet = false;
let sitzMap = {}; // token -> sitznummer (von der Infrastruktur vergeben)

// ============================================================
// VON DER INFRASTRUKTUR AUFGERUFEN:
// Alle Spieler am Tisch haben "Start" gedrueckt -> Sitzplaetze
// sind vergeben (sitzungen: {token: 0, token: 1, ...}).
// ============================================================
window.VirtualServer.onSpielStart = (sitzungen) => {
    gestartet = true;
    sitzMap = sitzungen;
    const anzahl = Object.keys(sitzungen).length;
    log(`🎯 [Cartridge-Server] Spiel gestartet mit ${anzahl} Spielern`);
    window.VirtualServer.broadcast(JSON.stringify({
        type: "SPIEL_START",
        anzahl: anzahl
    }));
};

// ============================================================
// VON DER INFRASTRUKTUR AUFGERUFEN:
// Runde ist vorbei (spielBeenden() wurde aufgerufen) -> Zustand
// fuer die naechste Runde zuruecksetzen.
// ============================================================
window.VirtualServer.onSpielEnde = (grund) => {
    gestartet = false;
    sitzMap = {};
    log(`🔁 [Cartridge-Server] Zurück in der Lobby (Grund: ${grund})`);
};

// Verbindet sich mit dem VirtualServer aus virtual-websocket.js
// sitzNr = Sitznummer (0,1,2,...) oder undefined waehrend der Lobby
window.VirtualServer.onClientConnect = (guestId, sitzNr) => {
    log(`🟢 [Cartridge-Server] Spieler im Spiel: ${guestId} (Sitz: ${sitzNr ?? "-"}), ` +
        `Phase: ${gestartet ? "Spiel" : "Lobby"}`);
    // IMMER den vollstaendigen Stand senden - das ist die Wiederanmeldung nach F5!
    window.VirtualServer.sendToClient(guestId, JSON.stringify({
        type: "WELCOME",
        text: "Hallo vom Server aus der ZIP-Cartridge!",
        sitz: sitzNr,
        gestartet: gestartet
    }));
};

window.VirtualServer.onClientMessage = (guestId, rawData) => {
    log(`📩 [Cartridge-Server] Zug von ${guestId}: ${rawData}`);

    // Vor Spielstart laeuft nur die Lobby - die steuert die Infrastruktur,
    // diese Nachricht hier waere ein Fehler.
    if (!gestartet) return;

    const match = /^WUERFEL_ERGEBNIS_(\d)$/.exec(String(rawData));
    const wurf = match ? parseInt(match[1], 10) : null;

    // Spielzug an ALLE Spieler mitten im Spiel broadcasten:
    window.VirtualServer.broadcast(JSON.stringify({
        type: "MOVE_RESULT",
        player: guestId,
        sitz: sitzMap[guestId],
        info: "Spielzug verarbeitet: " + rawData
    }));

    // ============================================================
    // SPIELLENDE-Ereignis: eine 6 beendet die Runde.
    // (Hier entscheidet die Spiellogik - die Infrastruktur erfuht
    // nur daraus, dass spielBeenden() aufgerufen wird.)
    // ============================================================
    if (wurf === 6) {
        log(`🏁 [Cartridge-Server] 6 gewürfelt - Runde beendet!`);
        window.VirtualServer.broadcast(JSON.stringify({
            type: "SPIEL_ENDE",
            grund: "6 gewürfelt",
            von: guestId
        }));
        window.VirtualServer.spielBeenden("6 gewürfelt");
    }
};

// Spieler ist ENDFUELTIG weg: freiwillig verlassen (nur Lobby) oder
// Timeout waehrend des Spiels (mehr als 5 Minuten getrennt).
window.VirtualServer.onClientLeave = (guestId, sitzNr) => {
    log(`👋 [Cartridge-Server] Spieler ist endgültig weg: ${guestId} (Sitz: ${sitzNr ?? "-"}), ` +
        `Phase: ${gestartet ? "Spiel" : "Lobby"}`);
    if (gestartet) {
        // Spiel geht ohne ihn weiter - die Anzeige kann den Sitz als frei markieren
        window.VirtualServer.broadcast(JSON.stringify({
            type: "SPIELER_WEG",
            sitz: sitzNr
        }));
    }
};
