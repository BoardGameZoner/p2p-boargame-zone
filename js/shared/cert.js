// ============================================================
// js/shared/cert.js - L1-Zertifizierung: angepinnter oeffentlicher
// Schluessel der boardgame.zone-Instanz + Verifikations-Helfer.
//
// WIRD AUCH IM SERVICE WORKER GELADEN (importScripts in sw.js):
// worker-sicher, keine DOM-/log-/i18n-Abhaengigkeiten!
//
// Zertifikat (certs/<zipHash>.json, siehe certify.js):
//   { v:1, alg:'ES256', zipHash, files:{ '/game/...': sha256hex },
//     sig, signedAt }
// Signatur = ECDSA P-256/SHA-256 UEBER den kanonischen Payload
// (bgzCertPayload - IDENTISCH zu certify.js).
//
// AENDERUNGEN AM OEFFENTLICHEN SCHLUESSEL: nach `node tools/certify.js keygen`
// diese eine Zeile hier ersetzen - Private Key bleibt auf dem Server.
// ============================================================

const BGZ_CERT_PUB = {"kty":"EC","x":"6SQieuzJrCEPtpLmlo_AZf9bCESFts967KQ5K-q43gQ","y":"Q-7v-twVoyeOofDv50EmNn_WPfqtQOGVUzzCs6Ep3mw","crv":"P-256"};
const BGZ_CERT_VERSION = 'bgz-cert-v1';

// Kanonischer Signatur-Payload (muss zu certify.js passen!)
function bgzCertPayload(cert) {
    const paths = Object.keys(cert.files || {}).sort();
    return BGZ_CERT_VERSION + '\n' + (cert.zipHash || '') + '\n' +
        paths.map((p) => p + ' ' + cert.files[p]).join('\n');
}

// Nur sinnvoll geformte Zertifikate akzeptieren: Pfad beginnt mit '/',
// Hash-Werte sind 64er-hex, Anzahl begrenzt (gegen Speicher-Bomben).
function bgzCertShapeOk(cert) {
    if (!cert || cert.v !== 1 || cert.alg !== 'ES256') return false;
    if (typeof cert.zipHash !== 'string' || !/^[0-9a-f]{64}$/.test(cert.zipHash)) return false;
    if (typeof cert.sig !== 'string' || !cert.files) return false;
    const paths = Object.keys(cert.files);
    if (!paths.length || paths.length > 5000) return false;
    for (const p of paths) {
        if (!p.startsWith('/') || p.includes('..')) return false;
        if (!/^[0-9a-f]{64}$/.test(cert.files[p])) return false;
    }
    return true;
}

function bgzIsZipHash(s) {
    return typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
}

// Signatur gegen den angepinnten Public Key pruefen (Promise<bool>)
let bgzCertKeyPromise = null;
function bgzCertKey() {
    if (!bgzCertKeyPromise) {
        bgzCertKeyPromise = crypto.subtle.importKey(
            'jwk', BGZ_CERT_PUB,
            { name: 'ECDSA', namedCurve: 'P-256' },
            false, ['verify']);
    }
    return bgzCertKeyPromise;
}

async function bgzCertVerify(cert) {
    try {
        if (!bgzCertShapeOk(cert)) return false;
        const key = await bgzCertKey();
        const sig = Uint8Array.from(atob(cert.sig), (c) => c.charCodeAt(0));
        const data = new TextEncoder().encode(bgzCertPayload(cert));
        return await crypto.subtle.verify(
            { name: 'ECDSA', hash: 'SHA-256' }, key, sig, data);
    } catch (e) {
        return false;
    }
}

// sha256 eines ArrayBuffers als lowercase-hex
async function bgzSha256Hex(buf) {
    const digest = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0')).join('');
}
