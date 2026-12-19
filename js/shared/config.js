// ============================================================
// shared/config.js - Deploy-Konfiguration.
//
// DIESE Datei ist die einzige Stelle, die beim Umzug auf einen
// Server relevant ist. Reihenfolge: muss VOR js/host/main.js
// und js/guest/main.js geladen werden (dort wird signalingUrl()
// aufgerufen).
//
// REGEL (signaling leer lassen = automatisch):
//   - Seite auf localhost/127.0.0.1  -> ws://localhost:8080/signaling
//     (lokaler Dev: statisch auf :8000, Signaling auf eigenem Port,
//      python -m http.server spricht KEIN WebSocket)
//   - alles andere (Domain hinter nginx, LAN-IP, ...) ->
//     gleicher Origin, also wss://<host>/signaling bei https
//     bzw.  ws://<host>/signaling bei http
//
// Ausnahme erzwingen mit:
//   signaling: 'ws://localhost:8080'
// noetig z.B. beim lokalen Test UEBER EINE LAN-IP
// (http://192.168.x.x:8000) - dort greift sonst die Ableitung
// und der Client suchte das Signaling auf SEINEM eigenen Geraet.
//
// Die Liste der erreichbaren Server liegt NICHT hier und nicht in einer
// mitgelieferten Datei, sondern im Browser des Nutzers (localStorage,
// s. js/shared/servers.js). Diese Datei bleibt bewusst leer, was das
// betrifft - pro System ist nur die Signaling-Ableitung zu pflegen.
// ============================================================
window.APP_CONFIG = {
    signaling: '',
    signalingPath: '/signaling',

    // --------------------------------------------------------
    // AT Proto (dezentrale Identitaet, kein Vendor).
    //
    // login.html baut die OAuth-Session (Bibliothek wird lazy aus
    // js/vendor/atproto.js geladen); Name/Handles landen als
    // zone.boardgame.identity-Record und Ergebnisse als
    // zone.boardgame.gameResult-Records im PDS DES NUTZERS.
    // Nicht eingeloggt = kein Netzwerk-Request, Ablauf wie ohne
    // Anbindung (Name in localStorage reicht).
    //
    //   dohEndpoint  DNS-over-HTTPS fuer die Handle-Aufloesung
    //                (der Browser kann selbst kein TXT abfragen).
    //                Jeder DoH-Dienst mit application/dns-json geht;
    //                wer mag, betreibt eigenen (siehe deployment.md).
    // --------------------------------------------------------
    atproto: {
        dohEndpoint: 'https://cloudflare-dns.com/dns-query'
    },

    // --------------------------------------------------------
    // stats: getrackte Spieler fuer games.html (Runden-Uebersicht
    // als Startpunkt einer Statistik-Seite). JEDE Quelle ist eine
    // DID; der PDS-Endpunkt wird zur Laufzeit ueber plc.directory
    // aufgeloest (Provider-wechsel braucht hier KEINE Aenderung).
    // Weitere DIDs/Handles kann der Nutzer auf games.html ueber
    // das Eingabefeld hinzufuegen (localStorage, temporär).
    // --------------------------------------------------------
    stats: {
        players: [
            { did: 'did:plc:ynw63vc67lnlfxak6xmpc6pj', label: 'BrettspielWelt' },
            { did: 'did:plc:z4zfoahm74cox5dxbhheyif2', label: 'ARMistice' }
        ]
    }
};

// Vollstaendige Signaling-WebSocket-URL fuer connectSignaling().
window.signalingUrl = function () {
    const cfg = window.APP_CONFIG;

    // 1) Ausdruecklich erzwungen
    if (cfg.signaling) {
        return cfg.signaling.replace(/\/+$/, '') + cfg.signalingPath;
    }

    const host = location.hostname;
    const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';

    // 2) Lokaler Dev-Betrieb: Signaling laeuft auf eigenem Port
    if (isLocal && location.protocol !== 'https:') {
        return 'ws://localhost:8080' + cfg.signalingPath;
    }

    // 3) Produktiv: gleicher Origin. ws:/wss: muss zum Seitenprotokoll
    //    passen - ein ws://-Aufruf von einer https-Seite waere Mixed
    //    Content und wuerde vom Browser geblockt.
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return proto + '//' + location.host + cfg.signalingPath;
};
