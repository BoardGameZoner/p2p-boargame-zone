// ============================================================
// node-host/host-main.js - Ersatz fuer js/host/main.js im Node-Host.
//
// Wie im Browser: DIESE Datei ist die einzige, die beim Laden
// Code AUSFUEHRT, und connectSignaling steht bewusst am Ende,
// damit alle window.on*-Callbacks definiert sind, bevor
// Nachrichten eintreffen.
//
// Unterschiede zum Browser:
//   - ZIP kommt vom Disk (__BGZ.zipPath), nicht aus dem Datei-Dialog
//   - kein UI: Buttons/Rail/Chat entfaellen, log() geht ueber den
//     #log-Stub in die Konsole (shim.js)
//   - kein Zertifikats-Badge-Fetch: das L1-Badge der Gaeste
//     berechnet der Server aus gameZipHash in ROOM_INFO
// ============================================================

(async () => {
    const { fs, zipPath, label } = __BGZ;

    // ============================================================
    // Spiel-Icon (Pflichtdatei /game/GameIcon.jpg) als 128px-Data-URL
    // fuer die Gaeste-Lobby. Baugleich zu buildGameIcon() in
    // js/host/cartridge.js, aber mit jpeg-js statt
    // createImageBitmap/canvas (existiert in Node nicht).
    // vfsPath (optional): anderer Bildpfad aus der info.json (Icons
    // pro Sprache) - fehlt die Datei, liefert das '' (stiller Fallback
    // auf das Basis-Icon), genau wie im Browser.
    // ============================================================
    function buildNodeGameIcon(vfsPath) {
        const path = vfsPath || '/game/GameIcon.jpg';
        const entry = virtualFileSystem.get(path);
        if (!entry || !entry.buffer) return '';
        const raw = Buffer.from(entry.buffer);
        try {
            const img = __BGZ.jpeg.decode(raw, { useTArray: true });
            const max = 128;
            const scale = Math.min(max / img.width, max / img.height, 1);
            const w = Math.max(1, Math.round(img.width * scale));
            const h = Math.max(1, Math.round(img.height * scale));
            const out = new Uint8ClampedArray(w * h * 4);
            const d = img.data;
            for (let y = 0; y < h; y++) {
                const sy0 = Math.floor(y * img.height / h);
                const sy1 = Math.max(sy0 + 1, Math.floor((y + 1) * img.height / h));
                for (let x = 0; x < w; x++) {
                    const sx0 = Math.floor(x * img.width / w);
                    const sx1 = Math.max(sx0 + 1, Math.floor((x + 1) * img.width / w));
                    let r = 0, g = 0, b = 0, a = 0, n = 0;
                    for (let sy = sy0; sy < sy1; sy++) {
                        for (let sx = sx0; sx < sx1; sx++) {
                            const i = (sy * img.width + sx) * 4;
                            r += d[i]; g += d[i + 1]; b += d[i + 2]; a += d[i + 3]; n++;
                        }
                    }
                    const o = (y * w + x) * 4;
                    out[o] = r / n; out[o + 1] = g / n;
                    out[o + 2] = b / n; out[o + 3] = a / n;
                }
            }
            // jpeg-js braucht {width, height, data} und Quality 1-100
            // (0.8 waere Canvas-Syntax - das ergaebe H=0/W=0 und ein
            // Bild, das Chrome nicht dekodiert).
            const enc = __BGZ.jpeg.encode({ width: w, height: h, data: out }, 80);
            return 'data:image/jpeg;base64,' + Buffer.from(enc.data).toString('base64');
        } catch (err) {
            // Verkleinern schlaegt fehl: Original als Data-URL - das
            // Icon bleibt auf jeden Fall sichtbar (kein ohne-Icon-Pfad).
            // MIME aus der Dateiendung: jpeg-js kann nur JPG dekodieren,
            // ein PNG landet hier mit korrektem Typ im Rohzustand.
            log('⚠️ Icon nicht verkleinert (' + err.message + ') – Originalgröße.');
            const mime = /\.png$/i.test(path) ? 'image/png' : 'image/jpeg';
            return 'data:' + mime + ';base64,' + raw.toString('base64');
        }
    }

    // ============================================================
    // 1. Spiel-Cartridge laden
    // ============================================================
    log(`📦 Lade ${label} …`);
    let buf;
    try {
        buf = fs.readFileSync(zipPath);
        await loadGamePackageFromZip(buf);
    } catch (err) {
        // Lesefehler/defekte ZIP -> Exit 2 = Supervisor versucht es
        // spaeter erneut (z.B. ZIP wird gerade erst kopiert).
        log(`❌ ZIP nicht lesbar: ${err.message}`);
        process.exit(2);
    }
    log('📦 Im Speicher abgelegt: ' + JSON.stringify(Array.from(virtualFileSystem.keys())));

    const serverEntry = virtualFileSystem.get('/game/server.js');
    if (!serverEntry) {
        // Struktur-Eigenschaft der Datei -> Exit 3 = dauerhaft skip.
        log('❌ /game/server.js fehlt in der ZIP – wird übersprungen.');
        process.exit(3);
    }
    cartridgeSource = new TextDecoder().decode(serverEntry.buffer);
    gameName = label;
    gameCertified = false; // Badge kommt serverseitig aus dem Hash

    // Icon fuer die Gaeste-Lobby: Jedes Cartridge MUSS ein
    // GameIcon.jpg besitzen - fehlt es, ist das ein Strukturfehler
    // (Exit 3, dauerhaft skip wie bei fehlender server.js).
    gameIcon = buildNodeGameIcon();
    if (!gameIcon) {
        log('❌ /game/GameIcon.jpg fehlt – wird übersprungen.');
        process.exit(3);
    }

    // Optionale info.json: lokalisierte Namen/Icons pro Sprache
    // (s. docs/cartridge-api.md) - ohne Datei bleiben beide Maps
    // null und ROOM_INFO sieht exakt wie früher aus.
    await loadGameInfo(buildNodeGameIcon);

    // GWT-Cartridges: Die eigentliche Spiellogik steckt im
    // kompilierten Modul (/game/bswweb/bswweb.nocache.js - hier ein
    // Single-File-Build, keine nachzuladende Permutation). Es wird
    // beim ersten Spielstart ueber loadGwtModule() aus der VFS
    // ausgefuehrt (shim.js -> runInjectedScript), genau wie im
    // Browser - nur ohne Service Worker. Fehler beim Laden meldet
    // tables.js beim Start des Tisches.
    if (isGwtCartridge()) {
        log('🧩 GWT-Cartridge erkannt – Modul wird beim Spielstart geladen.');
    }

    // L1: sha256 der ZIP fuer ROOM_INFO. Der certified-Badge der
    // Gaeste wird vom Signaling-Server aus diesem Hash berechnet
    // (is_certified), unabhaengig von unserem lokalen UI.
    gameZipHash = await bgzSha256Hex(
        buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
    );
    const iconKb = Math.round((gameIcon.length - 23) * 3 / 4 / 1024);
    log(`🖼 Spiel „${gameName}“ registriert (Icon ${iconKb} KB, ZIP-Hash ${gameZipHash.slice(0, 12)}…).`);

    // ============================================================
    // 2. Tischliste + AUTO-Modus (wie main.js, nur ohne Buttons)
    // ============================================================
    renderTables();
    // AUTO liest bgz_auto_tables/bgz_auto_free aus dem localStorage-
    // Stub (in game-host.js aus AUTO/AUTO_FREE-Env vorbelegt).
    initAutoTables();

    // ============================================================
    // 3. Signaling verbinden (Ablauf 1:1 aus js/host/main.js)
    // ============================================================
    // Der ROOM_CREATED-Wrapper muss an JEDEM Socket haengen, weil
    // connectSignaling bei jeder (Wieder-)Verbindung onmessage neu
    // setzt - deshalb eine Funktion, die bei jedem Open laeuft.
    function wrapRoomCreatedHandler() {
        const origOnMessage = signalingSocket.onmessage;
        signalingSocket.onmessage = async (event) => {
            const msg = JSON.parse(event.data);
            if (msg.type === 'ROOM_CREATED' && pendingTableCode) {
                const resolve = pendingTableCode;
                pendingTableCode = null;
                resolve(msg.roomCode);
            }
            await origOnMessage(event);
        };
    }

    // Remote-Betrieb: SIGNALKING_URL (ohne /signaling-Pfad) erzwingt
    // das Ziel, sonst leitet config.js aus location.hostname ab
    // (localhost -> ws://localhost:8080/signaling).
    if (process.env.SIGNALING_URL) {
        window.APP_CONFIG.signaling = process.env.SIGNALING_URL;
    }

    let signalingFirstConnect = true;

    connectSignaling(signalingUrl(), () => {
        if (!signalingFirstConnect) {
            log('✅ Signaling wieder verbunden.');
            // Beim Trennen hat der Server ALLE Tische dieses Hosts
            // geschlossen - Warnung wie im Browser, dann AUTO baut
            // die leeren Tische neu auf (belegte laufen weiter).
            if (tables.size > 0) {
                log('⚠️ Die offenen Tische sind beim Server nicht mehr bekannt. ' +
                    'Bestehende P2P-Verbindungen laufen weiter, neue Spieler können ' +
                    'mit diesen Codes nicht beitreten – AUTO baut die leeren neu auf.');
            }
            wrapRoomCreatedHandler();
            autoOnReconnect();
            return;
        }
        signalingFirstConnect = false;
        log('Mit Signaling-Server verbunden.');
        wrapRoomCreatedHandler();
    });

    // Spielerzahl/AUTO-Status aktualisieren, sobald sich ein Kanal
    // oeffnet/schliesst (wie main.js).
    window.addEventListener('p2p-state-changed', renderTables);

    log(`✅ ${label} bereit – AUTO ${autoOn ? `an (${autoFree} freie Tische)` : 'aus'} · Signaling: ${signalingUrl()}`);
})().catch((err) => {
    console.error('[FATAL] host-main:', err && err.stack ? err.stack : err);
    process.exit(2);
});
