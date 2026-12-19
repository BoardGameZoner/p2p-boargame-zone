// webrtc-host-server.js
const CHUNK_SIZE = 16 * 1024; // 16 KB pro WebRTC-Nachricht (sicher für alle Browser)
const virtualFileSystem = new Map(); // Speichert: "/game-assets/bild.png" -> { buffer: ArrayBuffer, mimeType: string }
window.virtualFileSystem = virtualFileSystem;

async function loadGamePackageFromZip(zipFile) {
    virtualFileSystem.clear();
    const zip = await JSZip.loadAsync(zipFile);
    const loadPromises = [];

    zip.forEach((relativePath, zipEntry) => {
        if (zipEntry.dir) return;

        let cleanPath = relativePath.startsWith('/') ? relativePath : '/' + relativePath;
        if (!cleanPath.startsWith('/game/')) {
            cleanPath = '/game' + cleanPath;
        }

        const promise = zipEntry.async('arraybuffer').then((buffer) => {
            virtualFileSystem.set(cleanPath, {
                buffer: buffer,
                mimeType: getMimeType(cleanPath)
            });
        });
        loadPromises.push(promise);
    });

    await Promise.all(loadPromises);
    console.log('Entpackte Dateien:', Array.from(virtualFileSystem.keys()));
}
/**
 * 2. Eingehende Nachrichten von einem Mitspieler-DataChannel verarbeiten
 * Diesen Handler hängst du beim Host an jeden neuen RTCDataChannel (channel.onmessage)
 */
async function onHostDataChannelMessage(dataChannel, event) {
    // Wir erwarten vom Client hier nur JSON-Befehle
    if (typeof event.data !== 'string') return;

    const msg = JSON.parse(event.data);
    if (msg.type === 'HTTP_GET') {
        await serveAssetOverWebRTC(dataChannel, msg.reqId, msg.path);
    }
}

/**
 * 3. Datei aus dem Speicher lesen, Header senden und in 16-KB-Chunks streamen
 */
async function serveAssetOverWebRTC(dataChannel, reqId, path) {
    const file = virtualFileSystem.get(path);

    // 404 Fehler, falls Datei im ZIP nicht existiert
    if (!file) {
        dataChannel.send(JSON.stringify({
            type: 'HTTP_ERROR',
            reqId: reqId,
            status: 404,
            message: 'Asset nicht im Spielpaket gefunden: ' + path
        }));
        return;
    }

    const totalBytes = file.buffer.byteLength;

    // Schritt A: HTTP-Header als JSON senden (damit der Client weiß, wie viele Bytes kommen)
    dataChannel.send(JSON.stringify({
        type: 'HTTP_HEADER',
        reqId: reqId,
        size: totalBytes,
        mimeType: file.mimeType
    }));

    // Schritt B: Datei in 16-KB-Häppchen zerlegen und mit 4-Byte reqId senden
    let offset = 0;
    while (offset < totalBytes) {
        // Backpressure-Schutz: Warten, falls der WebRTC-Sendepuffer vollläuft (> 1 MB)
        if (dataChannel.bufferedAmount > 1024 * 1024) {
            await waitForBufferDrain(dataChannel);
        }

        const end = Math.min(offset + CHUNK_SIZE, totalBytes);
        const slice = file.buffer.slice(offset, end);

        // Neues Paket bauen: [4 Bytes reqId] + [N Bytes Nutzdaten]
        const packet = new ArrayBuffer(4 + slice.byteLength);
        const view = new DataView(packet);
        view.setUint32(0, reqId); // Big-Endian Request-ID (passend zu view.getUint32(0) beim Client)
        new Uint8Array(packet, 4).set(new Uint8Array(slice));

        dataChannel.send(packet);
        offset = end;
    }
}

/**
 * Hilfsfunktion: Pausiert das Senden kurz, wenn die Leitung des Hosts glüht
 */
function waitForBufferDrain(dataChannel) {
    return new Promise((resolve) => {
        dataChannel.bufferedAmountLowThreshold = 256 * 1024; // Weitermachen bei < 256 KB
        const listener = () => {
            dataChannel.removeEventListener('bufferedamountlow', listener);
            resolve();
        };
        dataChannel.addEventListener('bufferedamountlow', listener);
    });
}

/**
 * Hilfsfunktion: Dateiendung in HTTP Content-Type übersetzen
 */
function getMimeType(filename) {
    const ext = filename.split('.').pop().toLowerCase();
    const types = {
        'png': 'image/png',
        'jpg': 'image/jpeg',
        'jpeg': 'image/jpeg',
        'gif': 'image/gif',
        'svg': 'image/svg+xml',
        'webp': 'image/webp',
        'mp3': 'audio/mpeg',
        'wav': 'audio/wav',
        'snd': 'audio/wav',
        'ogg': 'audio/ogg',
        'json': 'application/json',
        'xml': 'application/xml',
        'txt': 'text/plain',
        'css': 'text/css',
		'js': 'application/javascript',
		'html': 'text/html'
    };
    return types[ext] || 'application/octet-stream';
}
