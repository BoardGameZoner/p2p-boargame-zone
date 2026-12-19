#!/usr/bin/env node
// ============================================================
// node-host/game-host.js - Ein Prozess = Eine Cartridge-ZIP.
//
// Baut die Browser-Welt (shim.js), haengt JSZip + WebRTC als
// Globals ein und laedt die Skripte in host.html-Reihenfolge -
// ohne reine UI-Dateien (webrtc-bridge, servers, chat) und ohne
// js/host/main.js (durch host-main.js ersetzt).
//
// vm.runInThisContext teilt sich das lexikalische Scope wie
// aufeinanderfolgende <script>-Tags: let/const aus state.js
// bleiben fuer alle folgenden Dateien (und host-main.js) sichtbar.
//
// Exit-Codes (hostd.js wertet sie aus):
//   3 = ZIP wird dauerhaft uebersprungen (keine server.js)
//   2 = Startfehler (ZIP fehlt/unlesbar, Skriptfehler) -> Retry
//   0 = sauberer Stop (SIGTERM durch den Supervisor)
// ============================================================
const path = require('path');
const fs = require('fs');
const vm = require('vm');

// Ueberlebensregel fuer den Dauerbetrieb: ein Fehler in einem
// Timer-/Event-Callback (z.B. GWT-UI-Code, der DOM erwartet) darf
// den Spielhost nicht beenden - sonst faellt mit ihm jede laufende
// P2P-Runde. Fehler werden lautstark geloggt, das Spiel faehrt fort.
process.on('uncaughtException', (err) => {
    console.error('[uncaughtException]', err && err.stack ? err.stack : err);
});
process.on('unhandledRejection', (err) => {
    console.error('[unhandledRejection]', err && err.stack ? err.stack : err);
});

// Argumente: [--signaling ws://host:8080] <pfad/zu/spiel.zip>
// --signaling setzt SIGNALING_URL (Env-Alternative, wird von host-main.js
// in APP_CONFIG.signaling uebernommen). OHNE /signaling-Pfad - den haengt
// config.js beim Verbinden automatisch an.
const USAGE = 'Usage: node game-host.js [--signaling ws://host:8080] <pfad/zu/spiel.zip>';
let zipPath = null;
{
    const args = process.argv.slice(2);
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === '--signaling' || a.startsWith('--signaling=')) {
            const url = a === '--signaling' ? args[++i] : a.slice('--signaling='.length);
            if (!url || !/^wss?:\/\/[^/\s]+/.test(url.trim())) {
                console.error(`Ungueltige --signaling-URL: "${url || ''}" (ws://host[:port] oder wss://host[:port] erwartet)`);
                console.error(USAGE);
                process.exit(2);
            }
            // Trailing-Slash und mitgeliebener /signaling-Pfad raus
            const clean = url.trim().replace(/\/+$/, '').replace(/\/signaling$/i, '');
            if (clean !== url.trim()) {
                console.log(`[signaling] /signaling haengt config.js automatisch an – nutze: ${clean}`);
            }
            process.env.SIGNALING_URL = clean;
        } else if (a.startsWith('-') && a !== '-') {
            console.error(`Unbekanntes Argument: ${a}`);
            console.error(USAGE);
            process.exit(2);
        } else if (!zipPath) {
            zipPath = a;
        } else {
            console.error('Zu viele Argumente.');
            console.error(USAGE);
            process.exit(2);
        }
    }
}
if (!zipPath) {
    console.error(USAGE);
    process.exit(2);
}
const absZip = path.resolve(zipPath);
if (!fs.existsSync(absZip)) {
    console.error('ZIP nicht gefunden:', absZip);
    process.exit(2);
}

const ROOT = path.resolve(__dirname, '..');

// ---- 1) Browser-Miniaturen - VOR allen Skripten ----
require('./shim.js')();

// Sprache + AUTO-Defaults VOR dem Skript-Laden: i18n loest die
// Sprache beim Laden aus localStorage auf, auto-tables beim
// initAutoTables()-Aufruf (spaeter, in host-main).
if (process.env.BGZ_LANG) localStorage.setItem('bgz_lang', process.env.BGZ_LANG);
localStorage.setItem('bgz_auto_tables', process.env.AUTO === '0' ? '0' : '1');
if (process.env.AUTO_FREE) localStorage.setItem('bgz_auto_free', process.env.AUTO_FREE);

// ---- 2) JSZip + WebRTC als Globals ----
// Die Browser-Dateien referenzieren beides als freie Namen
// (JSZip.loadAsync, new RTCPeerConnection) - wie im <script>-Kontext.
globalThis.JSZip = require(path.join(ROOT, 'js', 'vendor', 'jszip.min.js'));
const wrtc = require('@roamhq/wrtc');
globalThis.RTCPeerConnection = wrtc.RTCPeerConnection;
globalThis.RTCSessionDescription = wrtc.RTCSessionDescription;
globalThis.RTCIceCandidate = wrtc.RTCIceCandidate;

// ---- 3) Helfer fuer host-main.js (im vm-Kontext kein require) ----
globalThis.__BGZ = {
    zipPath: absZip,
    label: path.basename(absZip).replace(/\.zip$/i, ''),
    fs,
    jpeg: require('jpeg-js'), // Icon-Verkleinerung (Pflicht-GameIcon.jpg)
};

// ---- 4) Skripte in host.html-Reihenfolge ----
// Gelassen: webrtc-bridge.js (Service Worker, nur Gast/GWT),
// servers.js (Server-Rail), chat.js (Chat-UI) - alle Aufrufe
// darauf sind typeof-geprueft - und jszip.min.js (kommt per
// require oben) sowie js/host/main.js (durch host-main ersetzt).
const SCRIPTS = [
    'js/virtual-websocket.js',
    'js/webrtc-host-server.js',
    'js/webrtc-signaling.js',
    'js/shared/config.js',
    'js/shared/log.js',
    'js/shared/i18n.js',
    'js/shared/cert.js',
    'js/shared/gwt-loader.js',
    'js/host/state.js',
    'js/host/cartridge.js',
    'js/host/tables.js',
    'js/host/auto-tables.js',
    'node-host/host-main.js',
];

for (const rel of SCRIPTS) {
    const file = path.join(ROOT, rel);
    let src;
    try {
        src = fs.readFileSync(file, 'utf8');
    } catch (e) {
        console.error(`[FATAL] ${rel} nicht lesbar: ${e.message}`);
        process.exit(2);
    }
    try {
        vm.runInThisContext(src + `\n//# sourceURL=${rel}`, { filename: rel });
    } catch (err) {
        console.error(`[FATAL] ${rel}: ${err && err.stack ? err.stack : err}`);
        process.exit(2);
    }
}
