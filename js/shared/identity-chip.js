// ============================================================
// shared/identity-chip.js - Name-Chip in der Topbar
// (index.html + host.html, ersetzt das fruehere Namensfeld).
//
// WAS: Den localStorage-Namen (p2p_player_name) ANZEIGEN und den
// Zugang zur Identitaetsseite liefern. Die EINGABE liegt zentral
// auf login.html - dort gibt es Name + Plattform-Handles + den
// AT-Proto-Login. Ein Klick oeffnet ein Dropdown:
//   - Status: "Angemeldet als <handle>" (Spiegel p2p_atproto
//     vorhanden) oder "Nur lokal (ohne Login)"
//   - "Identitaet aendern"  -> login.html (ohne ?next: man bleibt
//     dort, um zu bearbeiten; der Weiter-/Auto-Redirect greift nur
//     im Login-Flow mit ?next)
//   - "Ausloggen" (nur bei Session): atproto-store.signOut()
//     (Token am Issuer widerrufen + Spiegel leeren). Der NAME
//     bleibt - deshalb kein Redirect, die Lobby laeuft weiter.
//
// SESSION-QUELLE: localStorage-Spiegel p2p_atproto
// ({did, handle, displayName}), den atproto-store.js schreibt.
// sync gelesen (Chip rendert sofort, ohne Netz-Request); die
// echte OAuth-Session lebt in IndexedDB und wird nur fuer
// Schreibvorgaenge gebraucht.
//
// REIHENFOLGE: NACH config.js, i18n.js UND atproto-store.js
// (braucht APP_CONFIG, t() und den Store fuers Ausloggen).
// Die Ausfuehrung (initIdentityChip) steht wie ueblich in main.js
// beider Seiten.
// ============================================================
const IDENTITY_NAME_KEY = 'p2p_player_name';   // wie sessions.js/host/main.js
const IDENTITY_IDS_KEY = 'p2p_platform_ids';   // wie login.html
const IDENTITY_AT_KEY = 'p2p_atproto';         // Spiegel aus atproto-store.js

function identityLocalName() {
    try { return (localStorage.getItem(IDENTITY_NAME_KEY) || '').trim().slice(0, 20); }
    catch (e) { return ''; }
}

// Spiegel-Leser (identisch zu atproto-store.readMirror, dort
// aber erst nach dem Store-Laden erreichbar - hier sync).
function identityMirror() {
    try {
        const s = JSON.parse(localStorage.getItem(IDENTITY_AT_KEY));
        return (s && typeof s.did === 'string' && s.did) ? s : null;
    } catch (e) { return null; }
}

function identityLogout() {
    const store = window.atprotoStore;
    if (store && typeof store.signOut === 'function') {
        // Widerruft den Token und leert den Spiegel - der Name
        // bleibt, deshalb kein Redirect. Fehler sind egal: weg ist weg.
        Promise.resolve().then(() => store.signOut()).catch(() => {});
    } else {
        try { localStorage.removeItem(IDENTITY_AT_KEY); } catch (e) {}
    }
    identityRender();
}

function identityRender() {
    const chip = document.getElementById('identityChip');
    if (!chip) return;
    const nameEl = document.getElementById('identityName');
    const dot = document.getElementById('identityDot');
    const status = document.getElementById('identityStatus');
    const btnEdit = document.getElementById('identityEdit');
    const btnLogout = document.getElementById('identityLogout');

    const name = identityLocalName();
    const mirror = identityMirror();

    if (nameEl) nameEl.textContent = name || t('ident.set');
    if (dot) dot.hidden = !mirror;                  // gruener Punkt = Session
    if (status) {
        status.textContent = mirror
            ? t('ident.loggedIn', { email: mirror.handle || mirror.did || '?' })
            : t('ident.local');
    }
    if (btnEdit) btnEdit.textContent = t('ident.edit');
    if (btnLogout) {
        btnLogout.hidden = !mirror;
        btnLogout.textContent = t('ident.logout');
    }
}

function initIdentityChip() {
    const chip = document.getElementById('identityChip');
    const pop = document.getElementById('identityPop');
    if (!chip || !pop) return;

    // Dropdown auf/zuklappen (Klick auf den Chip)
    chip.addEventListener('click', () => {
        const open = pop.hidden;
        identityRender();                 // immer frischer Stand
        pop.hidden = !open;
        chip.setAttribute('aria-expanded', open ? 'true' : 'false');
    });

    // Klick ausserhalb schliesst
    document.addEventListener('click', (ev) => {
        if (pop.hidden) return;
        if (pop.contains(ev.target) || chip.contains(ev.target)) return;
        pop.hidden = true;
        chip.setAttribute('aria-expanded', 'false');
    });

    const btnEdit = document.getElementById('identityEdit');
    if (btnEdit) {
        btnEdit.addEventListener('click', () => {
            // OHNE ?next: login.html bleibt offen (Identitaet bearbeiten).
            // Der Auto-Redirect dort greift nur im Login-Flow mit ?next.
            location.href = 'login.html';
        });
    }

    const btnLogout = document.getElementById('identityLogout');
    if (btnLogout) {
        btnLogout.addEventListener('click', () => {
            identityLogout();
            pop.hidden = true;
        });
    }

    // Namens-/Login-Aenderung in EINEM anderen Tab (login.html):
    // das storage-Event feuert nur in den uebrigen Tabs - genau hier.
    window.addEventListener('storage', (ev) => {
        if (!ev.key) return;
        if (ev.key === IDENTITY_NAME_KEY || ev.key === IDENTITY_AT_KEY ||
            ev.key === IDENTITY_IDS_KEY) {
            identityRender();
        }
    });

    identityRender();
}
