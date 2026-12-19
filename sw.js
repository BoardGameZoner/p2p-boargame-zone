// sw.js
const ASSET_PREFIX = '/game/'; // Nur Pfade mit diesem Präfix über WebRTC laden

// L1-Zertifizierung: angepinnter Public Key + sha256/Verifikations-Helfer
// (worker-sicher, eigene Datei - wird auch von guest/host geladen).
importScripts('/js/shared/cert.js');

// Zertifikats-Manifest je Client (page id -> {zipHash, files}).
// Nur signierte, korrekt geformte Manifests werden angenommen - die
// Seite kann hier also NICHT selbst entscheiden, was "gilt".
const certByClient = new Map();

self.addEventListener('message', (event) => {
    const data = event.data || {};
    const port = event.ports && event.ports[0];
    const clientId = event.source && event.source.id;
    const ack = (ok) => { if (port) port.postMessage({ ok: !!ok }); };

    if (data.type === 'CERT_SET') {
        if (!data.cert) {
            // Manifest loeschen (naechster Tisch evtl. ohne Zertifikat) -
            // loesen ist sicher: es wird nur ENTFERNT, nichts geglaubt.
            if (clientId) certByClient.delete(clientId);
            ack(true);
            return;
        }
        // Erst die Signatur hier im SW pruefen, dann zuordnen.
        bgzCertVerify(data.cert).then((ok) => {
            if (ok && clientId) certByClient.set(clientId, data.cert);
            ack(ok);
        });
        return;
    }
    if (data.type === 'CERT_CLEAR') {
        if (clientId) certByClient.delete(clientId);
        ack(true);
    }
});

self.addEventListener('install', (event) => {
    // Sofort aktivieren, ohne auf das Schließen alter Tabs zu warten
    self.skipWaiting();
});

self.addEventListener('activate', (event) => {
    // Sofort die Kontrolle über alle offenen Clients übernehmen
    event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
    const url = new URL(event.request.url);
	console.log('[SW] Request gesehen:', url.pathname); // <--- NEU
    // Normale Requests (z. B. GWT-Bootstrap, Signaling-API) normal durchlassen
    if (!url.pathname.startsWith(ASSET_PREFIX)) {
        return;
    }

    // Asset-Request abfangen und über WebRTC anfordern
    event.respondWith(fetchFromWebRTC(event.request, url.pathname, event));
});

// =========================================================================
// /game/*-Antworten: NUR noch die anfragende Seite fragen
// =========================================================================
// Frueher wurden ALLE offenen Tabs angesprochen und die erste Antwort
// gewonnen. Bei mehreren Hosts mit verschiedenen ZIPs antwortete aber ein
// FREMDER Host zuerst - dessen client.js oder ein 404 auf
// bswweb.nocache.js landete beim falschen Tisch ("das Laden der Spiele
// geriet durcheinander"; der erste Tisch funktionierte oft noch, weil er
// entstand, bevor der zweite Host seine ZIP geladen hatte).
//
// Die richtige Zuordnung kann der SW nicht sehen - sie steckt bereits in
// der Bridge der anfragenden Seite:
//   Host-Seite -> antwortet aus eigenem virtualFileSystem
//   Gast-Seite -> leitet ueber SEINEN DataChannel an SEINEN Host weiter
// Dem SW reicht es daher, FetchEvent.clientId zu fragen: genau die Seite,
// die die Anfrage gestartet hat.
const RETRY_DELAY_MS = 250;       // Pause zwischen 503-Runden (Kanal evtl. noch zu)
const ATTEMPT_TIMEOUT_MS = 15000; // eine Antwortrunde (so lange wie frueher gesamt)
const OVERALL_TIMEOUT_MS = 30000; // dann ehrlich 504 an die Seite

async function fetchFromWebRTC(request, path, event) {
    // Die Seite, die diese Anfrage gestartet hat - NUR diese fragen.
    const client = event.clientId ? await self.clients.get(event.clientId) : null;
    // Fallback (z.B. Navigation ohne clientId): wie frueher alle Tabs.
    const targets = client
        ? [client]
        : await self.clients.matchAll({ type: 'window' });

    if (targets.length === 0) {
        return new Response('Kein aktiver Spiel-Client gefunden', { status: 503 });
    }

    // L1: Falls DIESE Seite ein zertifiziertes Paket erwartet, muss jede
    // Antwort zum signierten Manifest passen (Unzertifizierte laufen wie
    // bisher - kein Manifest, keine Pruefung).
    const cert = resolveClientCert(event.clientId, targets);

    const deadline = Date.now() + OVERALL_TIMEOUT_MS;
    while (Date.now() < deadline) {
        const budget = Math.min(ATTEMPT_TIMEOUT_MS, deadline - Date.now());
        const data = await askTargets(targets, request, path, budget);
        if (data) {
            if (cert) {
                const reject = await checkAgainstCert(cert, path, data);
                if (reject) return reject;
            }
            return buildAssetResponse(path, data);
        }
        // 503 = "Kanal noch nicht offen / nicht bereit" -> kurz warten und
        // erneut fragen (die Bridge lehnt solange konsequent ab).
        await sleep(RETRY_DELAY_MS);
    }
    return new Response('WebRTC Timeout beim Laden von ' + path, { status: 504 });
}

// Manifest der anfragenden Seite (ohne clientId: nur bei genau einem Ziel)
function resolveClientCert(clientId, targets) {
    if (clientId) return certByClient.get(clientId) || null;
    if (targets.length === 1) return certByClient.get(targets[0].id) || null;
    return null;
}

// Antwort gegen das signierte Manifest pruefen.
//   Pfad nicht im Manifest -> 404 (gehoert nicht zu diesem Paket;
//     deckt sich mit dem bisherigen "fehlt in der ZIP"-Verhalten,
//     z.B. bswweb.nocache.js bei reinen JS-Cartridges)
//   sha256 weicht ab      -> 403 (Inhalt wurde getauscht/geaendert)
//   404/503 vom Host      -> normal durchreichen (kein Inhalt zum Pruefen)
async function checkAgainstCert(cert, path, data) {
    if (data.error || data.status !== 200) return null;
    const expected = cert.files[path];
    if (!expected) {
        return new Response('Nicht im zertifizierten Paket: ' + path, { status: 404 });
    }
    const hex = await bgzSha256Hex(data.buffer);
    if (hex !== expected) {
        console.log('[SW] ZERTIFIZIERUNG VERLETZT:', path,
            'erwartet', expected, 'bekommen', hex);
        return new Response('Zertifikat-Hash nicht erfuellt: ' + path, { status: 403 });
    }
    return null;
}

// Fragt die Ziel-Tabs ueber eigene MessagePorts an und liefert die erste
// Nicht-503-Antwort (oder null, wenn alle 503 sagen oder niemand antwortet).
function askTargets(targets, request, path, timeoutMs) {
    return new Promise((resolve) => {
        let remaining = targets.length;
        let settled = false;

        function finish(data) {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(data);
        }

        // Timeout, falls kein Tab antwortet (z. B. Verbindungsabbruch)
        const timer = setTimeout(() => finish(null), timeoutMs);

        for (const target of targets) {
            const messageChannel = new MessageChannel();
            messageChannel.port1.onmessage = (event) => {
                const data = event.data || {};
                // 503 = dieser Tab kann gerade nicht bedienen -> naechster
                // Tab bzw. naechste Runde
                if (data.status === 503) {
                    if (--remaining <= 0) finish(null);
                    return;
                }
                finish(data);
            };
            try {
                target.postMessage(
                    {
                        type: 'WEBRTC_HTTP_REQUEST',
                        method: request.method,
                        path: path
                    },
                    [messageChannel.port2]
                );
            } catch (e) {
                if (--remaining <= 0) finish(null);
            }
        }
    });
}

function buildAssetResponse(path, data) {
    const { status, mimeType, buffer, error } = data;

    if (error || status !== 200) {
        return new Response(error || 'Nicht gefunden', { status: status || 404 });
    }

    // Aus dem empfangenen ArrayBuffer eine echte HTTP-Response bauen
    return new Response(buffer, {
        status: 200,
        headers: {
            'Content-Type': mimeType || 'application/octet-stream',
            // Stale-Falle: client.js UND das GWT-Modul duerfen nie aus dem
            // HTTP-Cache kommen - sonst laeuft nach einem ZIP-Wechsel bis zu
            // eine Stunde lang die VORHERIGE Spielversion (Query-Busting in
            // guest/main.js dazu).
            'Cache-Control': (path === '/game/client.js' || path.startsWith('/game/bswweb/'))
                ? 'no-store'
                : 'public, max-age=3600'
        }
    });
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
