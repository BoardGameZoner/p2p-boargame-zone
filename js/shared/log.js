// ============================================================
// shared/log.js - System-Log und Status-Anzeige (Host + Gast)
// Beide Seiten haben ein #log-Element, nur der Gast hat #joinStatus.
// ============================================================
const logDiv = document.getElementById('log');
const statusDiv = document.getElementById('joinStatus'); // auf dem Host null

function log(text) {
    logDiv.innerHTML += `<div>[${new Date().toLocaleTimeString()}] ${text}</div>`;
    logDiv.scrollTop = logDiv.scrollHeight;
}

// Statuszeile unter dem Beitritts-Block (nur index.html; auf dem Host
// existiert kein #joinStatus -> stiller No-Op).
function setStatus(html) {
    if (!statusDiv) return;
    statusDiv.style.display = html ? 'block' : 'none';
    statusDiv.innerHTML = html || '';
}
