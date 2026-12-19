// ============================================================
// shared/toast.js - Plattform-Toast (index.html #toastHost).
//
// Kurze, automatisch verschwindende Meldungen oberhalb des
// Inhalts - z.B. "Spieler auf Sitz N hat den Tisch verlassen".
// AUFRUF: window.bgzToast(text, { type, timeout })
//   type    'info' (Standard) | 'warn' | 'error'
//   timeout Millisekunden bis zum Ausblenden (Default 4500)
//
// STECKT IM #gameHost-WRAPPER (index.html): nur dort ist der
// Toast auch im nativen Vollbild (Top-Layer) sichtbar.
//
// Sicherheitsregel wie chat.js: NUR textContent - niemals
// innerHTML (XSS ausgeschlossen).
//
// DEKLARATIONEN NUR: Init laeuft beim Skript-Lauf, braucht aber
// nur das DOM-Element (Script steht am Ende von body).
// ============================================================

function bgzToastHost() {
    return document.getElementById('toastHost');
}

function bgzToast(text, opts) {
    const host = bgzToastHost();
    if (!host || !text) return;
    opts = opts || {};

    const el = document.createElement('div');
    el.className = 'bgz-toast ' + (opts.type || 'info');
    el.textContent = String(text); // nur textContent (XSS)
    host.appendChild(el);

    // Stapel begrenzen: aeltestes zuerst ausblenden
    while (host.children.length > 4) host.removeChild(host.firstElementChild);

    // Einblenden (Transition braucht einen Frame Abstand)
    requestAnimationFrame(() => el.classList.add('show'));

    const timeout = typeof opts.timeout === 'number' ? opts.timeout : 4500;
    setTimeout(() => {
        // Nur entfernen, wenn nicht inzwischen der Stapel aufgeraeumt hat
        if (el.parentNode === host) {
            el.classList.remove('show');
            setTimeout(() => { if (el.parentNode === host) host.removeChild(el); }, 300);
        }
    }, timeout);
}

window.bgzToast = bgzToast;
