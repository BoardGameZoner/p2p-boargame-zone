#!/usr/bin/env node
// ============================================================
// certify.js - Operator-Werkzeug der boardgame.zone-Instanz (L1).
//
// Zertifiziert Spiel-ZIPs: pro Datei sha256, alles zusammen als
// ECDSA-P256-Signatur. Ergebnis liegt als certs/<zipHash>.json im
// ausgelieferten Wurzelverzeichnis - die GUEST-Seite (bzw. deren
// Service Worker) prueft jede /game/*-Antwort dagegen.
//
// NUR node-interne Module (fs/path/crypto/zlib) - keine Deps.
//
//   node tools/certify.js keygen            Key-Paar erzeugen (einmalig)
//   node tools/certify.js sign <zip>        ZIP zertifizieren -> certs/<hash>.json
//   node tools/certify.js verify <zip>      vorhandenes Zertifikat pruefen
//
// DER PRIVATSCHLUESSEL LIEGT BEWUSST AUSSERHALB des ausgelieferten
// Verzeichnisses (Default: ../peerkeys/), sonst waere er per
// http.server abrufbar. Der oeffentliche Schluessel wird nach
// keygen in js/shared/cert.js eingetragen (dort angepinnt).
// ============================================================
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');              // Projekt-Root (Datei liegt in tools/)
const CERT_DIR = path.join(ROOT, 'certs');            // Public: /certs/<hash>.json
const PIN_FILE = path.join(ROOT, 'js', 'shared', 'cert.js'); // angepinnter Public Key
const DEFAULT_KEY = path.join(path.dirname(ROOT), 'peerkeys', 'bgz-signing.pem');

const PAYLOAD_VERSION = 'bgz-cert-v1';

// ------------------------------------------------------------
// Signatur-Payload: kanonische String-Darstellung des Zertifikats.
// IDENTISCH zu bgzCertPayload() in js/shared/cert.js!
// ------------------------------------------------------------
function certPayload(cert) {
    const paths = Object.keys(cert.files || {}).sort();
    return PAYLOAD_VERSION + '\n' + (cert.zipHash || '') + '\n' +
        paths.map((p) => p + ' ' + cert.files[p]).join('\n');
}

// ------------------------------------------------------------
// Minimaler ZIP-Reader (zentrales Verzeichnis + inflateRaw).
// Reppliziert die Pfad-Normalisierung aus webrtc-host-server.js:
//   'game/client.js'  -> '/game/client.js'
//   'client.js'       -> '/gameclient.js'?? NEIN:
//   cleanPath = '/' + rel; wenn nicht '/game/...' -> '/game' + cleanPath
//   'client.js'  -> '/client.js'  -> '/game/client.js'
//   'foo/bar.js' -> '/foo/bar.js' -> '/gamefoo/bar.js'  (exakt wie VFS!)
// ------------------------------------------------------------
function normalizeVfsPath(relativePath) {
    let cleanPath = relativePath.startsWith('/') ? relativePath : '/' + relativePath;
    if (!cleanPath.startsWith('/game/')) {
        cleanPath = '/game' + cleanPath;
    }
    return cleanPath;
}

function readCentralDirectory(buf) {
    // EOCD-Signatur 0x06054b50 von hinten suchen (max. 65535 B Kommentar)
    let eocd = -1;
    const stop = Math.max(0, buf.length - 22 - 65535);
    for (let i = buf.length - 22; i >= stop; i--) {
        if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('Kein ZIP (EOCD nicht gefunden)');

    const count = buf.readUInt16LE(eocd + 10);
    const cdOff = buf.readUInt32LE(eocd + 16);
    if (count === 0xffff || cdOff === 0xffffffff) {
        throw new Error('ZIP64 wird nicht unterstuetzt');
    }

    const entries = [];
    let p = cdOff;
    for (let n = 0; n < count; n++) {
        if (buf.readUInt32LE(p) !== 0x02014b50) {
            throw new Error('Zentrales Verzeichnis korrupt (Signatur fehlt)');
        }
        const method = buf.readUInt16LE(p + 10);
        const compSize = buf.readUInt32LE(p + 20);
        const nameLen = buf.readUInt16LE(p + 28);
        const extraLen = buf.readUInt16LE(p + 30);
        const commentLen = buf.readUInt16LE(p + 32);
        const localOff = buf.readUInt32LE(p + 42);
        const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
        entries.push({ name, method, compSize, localOff });
        p += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
}

function extractEntry(buf, e) {
    if (buf.readUInt32LE(e.localOff) !== 0x04034b50) {
        throw new Error('Local-Header fehlt: ' + e.name);
    }
    const nameLen = buf.readUInt16LE(e.localOff + 26);
    const extraLen = buf.readUInt16LE(e.localOff + 28);
    const start = e.localOff + 30 + nameLen + extraLen;
    const data = buf.subarray(start, start + e.compSize);
    if (e.method === 0) return Buffer.from(data);
    if (e.method === 8) return zlib.inflateRawSync(data);
    throw new Error('Kompression ' + e.method + ' nicht unterstuetzt: ' + e.name);
}

// Alle Dateien der ZIP -> { vfsPath: sha256hex } (Reihenfolge wie JSZip forEach)
function buildFileHashes(buf) {
    const files = {};
    for (const e of readCentralDirectory(buf)) {
        const name = e.name.replace(/\\/g, '/');
        if (name.endsWith('/')) continue;               // Verzeichnisse (VFS skippt sie auch)
        const vfsPath = normalizeVfsPath(name);
        files[vfsPath] = sha256Hex(extractEntry(buf, e));
    }
    return files;
}

function sha256Hex(buf) {
    return crypto.createHash('sha256').update(buf).digest('hex');
}

function isZipHash(s) {
    return typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
}

// ------------------------------------------------------------
// Schlüssel
// ------------------------------------------------------------
function loadPrivateKey() {
    const keyPath = process.env.BGZ_SIGNING_KEY || DEFAULT_KEY;
    if (!fs.existsSync(keyPath)) {
        throw new Error('Privatschluessel fehlt: ' + keyPath + '\n' +
            'Zuerst:  node tools/certify.js keygen');
    }
    return { key: fs.readFileSync(keyPath, 'utf8'), keyPath };
}

// Angepinnten Public Key aus js/shared/cert.js lesen (oder null)
function loadPinnedPub() {
    try {
        const text = fs.readFileSync(PIN_FILE, 'utf8');
        const m = text.match(/BGZ_CERT_PUB\s*=\s*(\{[\s\S]*?\});/);
        if (!m) return null;
        return JSON.parse(m[1]);
    } catch (e) {
        return null;
    }
}

function pubJwkFromPriv(pem) {
    const pub = crypto.createPublicKey(pem);
    return pub.export({ format: 'jwk' });
}

function jwkMatches(a, b) {
    return !!a && !!b && a.kty === b.kty && a.crv === b.crv && a.x === b.x && a.y === b.y;
}

// ------------------------------------------------------------
// keygen
// ------------------------------------------------------------
function cmdKeygen() {
    const keyPath = process.env.BGZ_SIGNING_KEY || DEFAULT_KEY;
    if (fs.existsSync(keyPath)) {
        console.log('Vorhandener Schluessel bleibt erhalten: ' + keyPath);
        console.log('Loeschen, um einen neuen zu erzeugen.');
    } else {
        fs.mkdirSync(path.dirname(keyPath), { recursive: true });
        const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
        fs.writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }),
            { mode: 0o600 });
        console.log('Privatschluessel geschrieben: ' + keyPath);
    }

    const { key } = loadPrivateKey();
    const jwk = pubJwkFromPriv(key);
    console.log('\nOeffentlicher Schluessel - EINTRAGEN in js/shared/cert.js:');
    console.log('const BGZ_CERT_PUB = ' + JSON.stringify(jwk) + ';\n');

    const pinned = loadPinnedPub();
    if (!pinned) {
        console.log('(cert.js noch ohne BGZ_CERT_PUB - Zeile dort ersetzen)');
    } else if (jwkMatches(pinned, jwk)) {
        console.log('Passt bereits zum angepinnten Schluessel. ✔');
    } else {
        console.log('ACHTUNG: cert.js pinnt EINEN ANDEREN Schluessel - Zeile ersetzen!');
    }
}

// ------------------------------------------------------------
// sign <zip>
// ------------------------------------------------------------
function cmdSign(zipPath) {
    if (!zipPath) throw new Error('Aufruf: node tools/certify.js sign <spiel.zip>');
    const { key, keyPath } = loadPrivateKey();
    const pinned = loadPinnedPub();
    const ownPub = pubJwkFromPriv(key);
    if (pinned && !jwkMatches(pinned, ownPub)) {
        throw new Error('Der Schluessel ' + keyPath +
            ' passt NICHT zum angepinnten Public Key in cert.js - erst keygen-Befehl auswerten.');
    }

    const zipBuf = fs.readFileSync(zipPath);
    const zipHash = sha256Hex(zipBuf);
    const files = buildFileHashes(zipBuf);

    const cert = {
        v: 1,
        alg: 'ES256',
        zipHash,
        files,
        signedAt: new Date().toISOString(),
    };
    // Signatur UEBER den kanonischen Payload (ohne sig-Feld)
    cert.sig = crypto.sign('sha256', Buffer.from(certPayload(cert), 'utf8'), {
        key,
        dsaEncoding: 'ieee-p1363',   // raw r||s - genau so erwartet WebCrypto
    }).toString('base64');

    fs.mkdirSync(CERT_DIR, { recursive: true });
    const out = path.join(CERT_DIR, zipHash + '.json');
    fs.writeFileSync(out, JSON.stringify(cert, null, 2));

    console.log('Zertifiziert: ' + zipPath);
    console.log('  zipHash : ' + zipHash);
    console.log('  Dateien  : ' + Object.keys(files).length);
    console.log('  Signatur : ES256 (' + cert.sig.length + ' Zeichen base64)');
    console.log('  Zertifikat: ' + out);
    console.log('Gast-Seite holt /certs/' + zipHash + '.json und prueft die');
    console.log('jede /game/*-Antwort gegen files{} - Aenderung an einer Datei => 403.');
}

// ------------------------------------------------------------
// verify <zip>
// ------------------------------------------------------------
function cmdVerify(zipPath) {
    if (!zipPath) throw new Error('Aufruf: node tools/certify.js verify <spiel.zip>');
    const { key } = loadPrivateKey();
    const zipBuf = fs.readFileSync(zipPath);
    const zipHash = sha256Hex(zipBuf);
    const certFile = path.join(CERT_DIR, zipHash + '.json');
    if (!fs.existsSync(certFile)) {
        throw new Error('Kein Zertifikat fuer diese ZIP: ' + certFile);
    }
    const cert = JSON.parse(fs.readFileSync(certFile, 'utf8'));

    const okSig = crypto.verify('sha256', Buffer.from(certPayload(cert), 'utf8'),
        { key: crypto.createPublicKey(key), dsaEncoding: 'ieee-p1363' },
        Buffer.from(cert.sig, 'base64'));
    const actual = buildFileHashes(zipBuf);
    const missing = Object.keys(actual).filter((p) => !(p in cert.files));
    const extra = Object.keys(cert.files).filter((p) => !(p in actual));
    const changed = Object.keys(actual).filter((p) =>
        p in cert.files && cert.files[p] !== actual[p]);

    console.log('zipHash stimmt     : ' + (cert.zipHash === zipHash ? '✔' : '✖'));
    console.log('Signatur gueltig    : ' + (okSig ? '✔' : '✖'));
    console.log('Dateien identisch   : ' +
        (!missing.length && !extra.length && !changed.length ? '✔' :
            '✖ fehlt:' + missing.length + ' extra:' + extra.length + ' geaendert:' + changed.length));
    if (changed.length) console.log('  geaendert: ' + changed.join(', '));
    if (!okSig || cert.zipHash !== zipHash || missing.length || extra.length || changed.length) {
        process.exitCode = 1;
    }
}

// ------------------------------------------------------------
try {
    const [cmd, arg] = process.argv.slice(2);
    if (cmd === 'keygen') cmdKeygen();
    else if (cmd === 'sign') cmdSign(arg);
    else if (cmd === 'verify') cmdVerify(arg);
    else {
        console.log('Zertifizierungs-Werkzeug der boardgame.zone-Instanz\n' +
            '  node tools/certify.js keygen           Key-Paar erzeugen / Public Key anzeigen\n' +
            '  node tools/certify.js sign <zip>       ZIP zertifizieren\n' +
            '  node tools/certify.js verify <zip>     Zertifikat gegen ZIP pruefen\n' +
            'Schluessel: ' + DEFAULT_KEY + ' (ausserhalb des Web-Roots!)');
    }
} catch (e) {
    console.error('Fehler: ' + e.message);
    process.exitCode = 1;
}
