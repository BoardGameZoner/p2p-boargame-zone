// webrtc-bridge.js
let dataChannel = null; // Hier wird dein aktiver WebRTC DataChannel zum Host gespeichert
let requestIdCounter = 1;
const pendingRequests = new Map(); // Speichert offene Anfragen: requestId -> { port, chunks, expectedSize, mimeType }

// 1. Service Worker registrieren
if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').then(() => {
        console.log('Virtual-HTTP Service Worker bereit.');
        ensureSwControl();
    });

    // 2. Auf Anfragen vom Service Worker lauschen
    navigator.serviceWorker.addEventListener('message', (event) => {
        if (event.data && event.data.type === 'WEBRTC_HTTP_REQUEST') {
            const replyPort = event.ports[0];
            handleAssetRequest(event.data.path, replyPort);
        }
    });
} else {
    // ACHTUNG: Service Workers gibt es NUR in einem Secure Context
    // (HTTPS oder localhost). Laeuft die Seite als http://<IP/Domain>,
    // wird der SW nie registriert, /game/* liefert 404 vom statischen
    // Server und KEIN Spiel startet - nur sehr unscheinbar. Hier laut
    // machen, damit der Fehler sofort erkennbar ist.
    console.error('[Bridge] KEIN Service Worker moeglich - unsicherer Context! ' +
        'Ohne HTTPS (oder localhost) werden /game/client.js und das GWT-Modul ' +
        'nie geladen. Seite unter https:// ausfuehren.');
}

// 1b. Der SW MUSS die Seite kontrollieren: ohne Controller laufen alle
//     /game/*-Requests am Service Worker vorbei (statischer Server -> 404)
//     und swCertSet() kriegt kein Ack -> "Zertifikat ungueltig".
//     Das passiert, wenn die Navigation waehrend eines SW-Wechsels/Updates
//     startet - claim() uebernimmt dann erst spaeter. Kurz warten; wenn
//     immer noch kein Controller da ist, EINMAL neu laden (Guard gegen
//     eine Endlosschleife ueber den Reload hinweg).
//     Laeuft bei Register-Zusage UND beim load-Event (idempotent), weil
//     der Zustand je nach Timing zu den beiden Zeitpunkten unterschiedlich
//     sein kann.
function ensureSwControl() {
    if (navigator.serviceWorker.controller) return; // Normalfall: kontrolliert
    if (window.__bgzSwGuard) return;                // Timer laeuft bereits
    window.__bgzSwGuard = true;
    const KEY = 'bgz_sw_reload_done';
    const giveUp = () => {
        sessionStorage.removeItem(KEY);
        console.warn('[Bridge] Service Worker kontrolliert die Seite weiterhin nicht - ' +
            '/game/* liefert 404. Seite ggf. einmal manuell neu laden.');
    };
    if (sessionStorage.getItem(KEY)) {         // schon einmal erzwungen
        giveUp();
        return;
    }
    const onChg = () => {
        if (navigator.serviceWorker.controller) { // echter Uebernahme-Start
            clearTimeout(timer);
            console.log('[Bridge] Service Worker uebernimmt die Kontrolle.');
        }
    };
    navigator.serviceWorker.addEventListener('controllerchange', onChg);
    const timer = setTimeout(() => {
        navigator.serviceWorker.removeEventListener('controllerchange', onChg);
        if (navigator.serviceWorker.controller) return; // inzwischen ok
        sessionStorage.setItem(KEY, '1');
        console.warn('[Bridge] Service Worker hat die Seite nicht uebernommen - ' +
            'einmaliger Neustart, damit /game/* und Zertifikats-Check funktionieren.');
        location.reload();
    }, 3000);
}
window.addEventListener('load', ensureSwControl);

function handleAssetRequest(path, replyPort) {
	console.log('[Bridge] Anfrage für:', path, 'Channel-Status:', dataChannel?.readyState); // <--- NEU
	// NEU: Wenn wir selbst der Host sind, direkt aus dem eigenen Speicher lesen!
    if (window.isHost && window.virtualFileSystem) {
        const file = window.virtualFileSystem.get(path);
        if (!file) {
            replyPort.postMessage({ status: 404, error: 'Nicht in Host-ZIP gefunden: ' + path });
            return;
        }
        // Kopie des Buffers an den Service Worker übergeben (damit das Original im Speicher bleibt)
        const bufferCopy = file.buffer.slice(0);
        replyPort.postMessage(
            { status: 200, mimeType: file.mimeType, buffer: bufferCopy },
            [bufferCopy]
        );
        return;
    }

    // Normalfall für Mitspieler: Über WebRTC vom Host anfordern
    if (!dataChannel || dataChannel.readyState !== 'open') {
        replyPort.postMessage({ status: 503, error: 'Keine WebRTC-Verbindung zum Host' });
        return;
    }
	
    if (!dataChannel || dataChannel.readyState !== 'open') {
        replyPort.postMessage({ status: 503, error: 'Keine WebRTC-Verbindung zum Host' });
        return;
    }

    const reqId = requestIdCounter++;
    pendingRequests.set(reqId, {
        port: replyPort,
        chunks: [],
        receivedBytes: 0,
        totalBytes: 0,
        mimeType: 'application/octet-stream'
    });

    // Request als JSON-Steuerbefehl über WebRTC an den Host senden
    dataChannel.send(JSON.stringify({
        type: 'HTTP_GET',
        reqId: reqId,
        path: path
    }));
}

// Diese Funktion wird aufgerufen, wenn Daten vom Host über den WebRTC DataChannel ankommen
function onWebRTCMessage(data) {
    // Fall A: JSON-Steuernachricht (Header oder Fehler)
    if (typeof data === 'string') {
        const msg = JSON.parse(data);
        const req = pendingRequests.get(msg.reqId);
        if (!req) return;

        if (msg.type === 'HTTP_HEADER') {
            req.totalBytes = msg.size;
            req.mimeType = msg.mimeType;
            if (msg.size === 0) finishRequest(msg.reqId); // Leere Datei
        } else if (msg.type === 'HTTP_ERROR') {
            req.port.postMessage({ status: msg.status, error: msg.message });
            pendingRequests.delete(msg.reqId);
        }
        return;
    }

    // Fall B: Binärdaten (ArrayBuffer) - Wir erwarten die ersten 4 Bytes als reqId (Uint32)
    if (data instanceof ArrayBuffer) {
        const view = new DataView(data);
        const reqId = view.getUint32(0); // Erste 4 Bytes = Request-ID
        const chunkPayload = data.slice(4); // Rest = Eigentliche Bild-/Audiodaten

        const req = pendingRequests.get(reqId);
        if (!req) return;

        req.chunks.push(chunkPayload);
        req.receivedBytes += chunkPayload.byteLength;

        // Prüfen, ob alle Bytes der Datei angekommen sind
        if (req.receivedBytes >= req.totalBytes) {
            finishRequest(reqId);
        }
    }
}

function finishRequest(reqId) {
    const req = pendingRequests.get(reqId);
    if (!req) return;

    // Alle Chunks zu einem großen ArrayBuffer zusammenfügen
    const fullBuffer = new Uint8Array(req.totalBytes);
    let offset = 0;
    for (const chunk of req.chunks) {
        fullBuffer.set(new Uint8Array(chunk), offset);
        offset += chunk.byteLength;
    }

    // Zurück an den Service Worker schicken (Transferable für Zero-Copy Performance)
    req.port.postMessage(
        {
            status: 200,
            mimeType: req.mimeType,
            buffer: fullBuffer.buffer
        },
        [fullBuffer.buffer]
    );

    pendingRequests.delete(reqId);
}
