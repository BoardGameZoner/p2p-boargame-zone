#!/usr/bin/env node
// ============================================================
// node-host/hostd.js - Supervisor: ein Kind-Prozess pro ZIP.
//
//   ZIPS_DIR (Default: ../cartridges) alle 5 s scannen:
//   - neue ZIP        -> game-host.js starten
//   - ZIP entfernt    -> Kind stoppen (-> Raum schliesset sich
//                        beim Server, Gaeste bekommen ROOM_CLOSED)
//   - ZIP geaendert   -> Kind neu starten (mtime-Vergleich)
//   - Absturz         -> Neustart mit Backoff 1s..30s; nach 60 s
//                        gesunder Laufzeit wieder 1 s
//   - Exit-Code 3     -> dauerhaft uebersprungen (Struktur, z.B. keine server.js),
//                        bis die ZIP entfernt oder geaendert wird
//
// Log-Zeilen der Kinder bekommen ein [Spielname]-Praefix.
//
// Env (geht an game-host.js weiter):
//   ZIPS_DIR, AUTO (0 = AUTO aus), AUTO_FREE (1..9),
//   BGZ_LANG (de/en/fr/es), SIGNALING_URL (z.B. ws://signaling:8080)
//
// Parameter:
//   node hostd.js --signaling ws://meinserver:8080
//   Setzt SIGNALING_URL fuer sich und alle Kinder (hoehere Prioritaet
//   als die Env-Variable). ws:// oder wss:// OHNE /signaling-Pfad -
//   den haengt config.js beim Verbinden automatisch an.
// ============================================================
const { spawn } = require('child_process');
const { StringDecoder } = require('string_decoder');
const fs = require('fs');
const path = require('path');

// --signaling <url> | --signaling=<url> auswerten und als SIGNALING_URL
// durchreichen. Ohne Parameter gilt die Env-Variable wie bisher.
function applyCliArgs(argv) {
    const usage = 'Usage: node hostd.js [--signaling ws://host:8080]';
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        let url = null;
        if (a === '--signaling') {
            url = argv[++i];
        } else if (a.startsWith('--signaling=')) {
            url = a.slice('--signaling='.length);
        } else if (a === '--help' || a === '-h') {
            console.log(usage);
            console.log('  --signaling <url>  Signaling-Server (ws://host[:port] oder wss://…),');
            console.log('                     ohne /signaling-Pfad (wird automatisch angehaengt).');
            console.log('                     Equivalent zur Env-Variable SIGNALING_URL.');
            process.exit(0);
        } else {
            console.error(`[hostd] Unbekanntes Argument: ${a}`);
            console.error(usage);
            process.exit(1);
        }
        if (!url || !/^wss?:\/\/[^/\s]+/.test(url.trim())) {
            console.error(`[hostd] Ungueltige --signaling-URL: "${url || ''}"`);
            console.error('[hostd] Erwartet ws://host[:port] oder wss://host[:port] (ohne /signaling).');
            process.exit(1);
        }
        // Trailing-Slash und mitgeliebener /signaling-Pfad raus - der
        // Pfad haengt config.js (signalingPath) selbst an.
        const clean = url.trim().replace(/\/+$/, '').replace(/\/signaling$/i, '');
        if (clean !== url.trim()) {
            console.log(`[hostd] --signaling bereinigt: ${clean} (/signaling haengt config.js automatisch an)`);
        }
        process.env.SIGNALING_URL = clean;
    }
}
applyCliArgs(process.argv.slice(2));

const ZIPS_DIR = path.resolve(process.env.ZIPS_DIR || path.join(__dirname, '..', 'cartridges'));
const GAME_HOST = path.join(__dirname, 'game-host.js');
const POLL_MS = 5000;
const BACKOFF_MIN = 1000;
const BACKOFF_MAX = 30000;
const HEALTHY_MS = 60000;

let shuttingDown = false;
const running = new Map();    // zipName -> { proc, startedAt, mtime, label, stopped }
const restarting = new Map(); // zipName -> timeout
const backoff = new Map();    // zipName -> ms
const skipped = new Map();    // zipName -> mtime (Exit 3)

function labelOf(name) {
    return name.replace(/\.zip$/i, '');
}

// Alle *.zip im Verzeichnis mit mtime (fuer Neu-/Änderungs-Erkennung)
function listZipStates() {
    const out = new Map();
    let names = [];
    try {
        names = fs.readdirSync(ZIPS_DIR);
    } catch (e) {
        console.log(`[hostd] Verzeichnis nicht lesbar: ${ZIPS_DIR} (${e.message})`);
        return out;
    }
    for (const n of names) {
        if (!n.toLowerCase().endsWith('.zip')) continue;
        try {
            out.set(n, fs.statSync(path.join(ZIPS_DIR, n)).mtimeMs);
        } catch (e) {
            // Datei gerade weg - naechster Durchgang
        }
    }
    return out;
}

// Kinder-Konsole zeilenweise mit Praefix ausgeben (UTF-8-sicher:
// Emoji koennen mitten im Chunk liegen -> StringDecoder).
function prefixStream(stream, label) {
    const dec = new StringDecoder('utf8');
    let buf = '';
    stream.on('data', (chunk) => {
        buf += dec.write(chunk);
        const lines = buf.split(/\r?\n/);
        buf = lines.pop();
        for (const l of lines) {
            if (l.trim()) console.log(`[${label}] ${l}`);
        }
    });
    stream.on('end', () => {
        const rest = dec.end() + buf;
        if (rest.trim()) console.log(`[${label}] ${rest}`);
    });
}

function start(name, mtime) {
    const zipPath = path.join(ZIPS_DIR, name);
    const label = labelOf(name);
    let proc;
    try {
        // --no-deprecation: jszip.min.js nutzt den alten Buffer()-Konstruktor,
        // die Warnung pro Kind wuerde nur das Betriebslog zusetten.
        proc = spawn(process.execPath, ['--no-deprecation', GAME_HOST, zipPath], {
            stdio: ['ignore', 'pipe', 'pipe'],
            env: process.env,
        });
    } catch (e) {
        console.log(`[${label}] Start fehlgeschlagen: ${e.message}`);
        scheduleRestart(name, mtime);
        return;
    }

    const entry = { proc, startedAt: Date.now(), mtime, label, stopped: false };
    running.set(name, entry);
    prefixStream(proc.stdout, label);
    prefixStream(proc.stderr, label);

    proc.on('error', (err) => {
        // spawn-versagt (z.B. ENOENT): 'exit' kommt dann NICHT
        console.log(`[${label}] Prozessfehler: ${err.message}`);
        if (running.get(name) === entry) running.delete(name);
        scheduleRestart(name, mtime);
    });

    proc.on('exit', (code, signal) => {
        if (running.get(name) === entry) running.delete(name);
        if (shuttingDown || entry.stopped) return; // beabsichtigt
        if (code === 3) {
            console.log(`[${label}] übersprungen (Exit 3) – bleibt übersprungen, solange die ZIP gleich bleibt.`);
            skipped.set(name, mtime);
            return;
        }
        const uptime = Date.now() - entry.startedAt;
        if (uptime >= HEALTHY_MS) backoff.delete(name); // gesund gelaufen -> wieder kurz
        console.log(`[${label}] beendet (Code ${code !== null ? code : signal}, lief ${Math.round(uptime / 1000)} s)`);
        scheduleRestart(name, mtime);
    });
}

function scheduleRestart(name, mtime) {
    if (shuttingDown || restarting.has(name)) return;
    const delay = backoff.get(name) || BACKOFF_MIN;
    backoff.set(name, Math.min(delay * 2, BACKOFF_MAX));
    console.log(`[${labelOf(name)}] Neustart in ${delay} ms …`);
    restarting.set(name, setTimeout(() => {
        restarting.delete(name);
        if (shuttingDown) return;
        // ZIP inzwischen weg? Dann gar nicht erst starten.
        if (!listZipStates().has(name)) return;
        start(name, mtime);
    }, delay));
}

function stop(name) {
    const entry = running.get(name);
    if (!entry) return;
    entry.stopped = true; // kein Restart im exit-Handler
    try {
        entry.proc.kill();
    } catch (e) {}
    // Nach 3 s hart, falls das Kind nicht reagiert
    const t = setTimeout(() => {
        if (running.get(name) === entry) {
            try {
                entry.proc.kill('SIGKILL');
            } catch (e) {}
        }
    }, 3000);
    if (typeof t.unref === 'function') t.unref();
}

function poll() {
    if (shuttingDown) return;
    const zips = listZipStates();

    // Weggefallene ZIPs: Kinder stoppen, Restart-Timer/Skip vergessen
    for (const name of [...running.keys()]) {
        if (!zips.has(name)) {
            console.log(`[${running.get(name).label}] ZIP entfernt – stoppe Kind.`);
            stop(name);
        }
    }
    for (const name of [...restarting.keys()]) {
        if (!zips.has(name)) {
            clearTimeout(restarting.get(name));
            restarting.delete(name);
            backoff.delete(name);
        }
    }
    for (const name of [...skipped.keys()]) {
        if (!zips.has(name)) skipped.delete(name);
    }

    // Geaenderte ZIPs: laufende Kinder neu starten, Skip aufheben
    for (const [name, mtime] of zips) {
        const sk = skipped.get(name);
        if (sk !== undefined && sk !== mtime) {
            skipped.delete(name);
            console.log(`[${labelOf(name)}] ZIP geändert – wird erneut versucht.`);
        }
        const entry = running.get(name);
        if (entry && entry.mtime !== mtime) {
            console.log(`[${entry.label}] ZIP geändert – Neustart.`);
            stop(name); // naechster Durchgang startet neu
        }
    }

    // Fehlende starten
    for (const [name, mtime] of zips) {
        if (running.has(name) || restarting.has(name) || skipped.has(name)) continue;
        start(name, mtime);
    }
}

function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log('[hostd] Beende – stoppe alle Kindprozesse …');
    for (const name of [...restarting.keys()]) clearTimeout(restarting.get(name));
    restarting.clear();
    for (const entry of running.values()) {
        try {
            entry.proc.kill();
        } catch (e) {}
    }
    const wait = setInterval(() => {
        if (running.size === 0) {
            clearInterval(wait);
            console.log('[hostd] Alle Kinder beendet – Tschüss.');
            process.exit(0);
        }
    }, 100);
    const t = setTimeout(() => process.exit(0), 3000); // Notbremse
    if (typeof t.unref === 'function') t.unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

console.log(`[hostd] ZIP-Verzeichnis: ${ZIPS_DIR}`);
console.log(`[hostd] Auto=${process.env.AUTO !== '0' ? 'an' : 'aus'} · freie Tische=${process.env.AUTO_FREE || 1} · Sprache=${process.env.BGZ_LANG || 'de'} · Signaling=${process.env.SIGNALING_URL || 'ws://localhost:8080 (Default)'}`);
poll();
setInterval(poll, POLL_MS);
