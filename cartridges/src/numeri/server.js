console.log("🎲 [Cartridge-Server] Numeri - GWT-Cartridge (Logik steckt im kompilierten Modul)");

// ============================================================
// Cartridge-Konfiguration fuer die Infrastruktur (host.html):
// Numeri wird offiziell mit 2-4 Spielern gespielt
// (SpielInformer.getMinMaxPlayer() == (2<<16)|4).
// ============================================================
window.VirtualServer.minPlayers = 2;
window.VirtualServer.maxPlayers = 4;

// ============================================================
// DIE EIGENTLICHE SPIELLOGIK LEBT IM GWT-MODUL (bswweb).
// Die host.html ruft beim Start:
//   window.serverStartGame(game, gameId, playersJson)
// und leitet eingehende Byte-Arrays eines Spielers an:
//   window.serverReceiveFromSocket(gameId, playerId, bytes)
// Ausgehend antwortet die GWT-Logik ueber:
//   window.serverSendSocket(playerId, bytes)
//   window.serverGameEnd(gameId)
// Dieses Skript ist daher nur noch die DUENNE Infrastruktur-Bridge.
// ============================================================

// Spieler ist endgueltig weg (freiwillig oder Timeout) -> nur protokollieren.
// Die Sitze bleiben stabil, damit eine spaetere Rueckkehr moeglich waere.
window.VirtualServer.onClientLeave = (token, sitzNr) => {
    log(`👋 [Numeri] Spieler ${String(token).slice(0, 8)}… ` +
        `${sitzNr != null ? `(Sitz ${sitzNr}) ` : ''}hat den Tisch endgueltig verlassen.`);
};
