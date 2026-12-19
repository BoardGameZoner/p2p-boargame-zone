// webrtc-signaling.js

// --- ICE-Server-Konfiguration (wird von Host UND Gast genutzt) ---
// STUN: nur fuer die eigene IP-Adresse hinter NAT/Router noetig (kostenlos, oeffentlich)
// TURN: Fallback, wenn der direkte P2P-Verbindungsaufbau scheitert
const rtcConfig = {
    iceServers: [
        // --- STUN (oeffentlich, sofort nutzbar) ---
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        { urls: 'stun:stun.cloudflare.com:3478' },

        // --- TURN (eigener coturn auf m.brettspielwelt.de, Realm: brettspielwelt.de) ---
        // WICHTIG: username/credential muessen mit den echten Zugangsdaten aus der
        // turnserver.conf (user=user:pass) uebereinstimmen!
        { urls: 'turn:m.brettspielwelt.de:3478',              // UDP
          username: 'bsw',
          credential: 'panther' },
        { urls: 'turn:m.brettspielwelt.de:3478?transport=tcp', // TCP-Fallback
          username: 'bsw',
          credential: 'panther' },
        { urls: 'turns:m.brettspielwelt.de:5349',             // TLS
          username: 'bsw',
          credential: 'panther' },
    ]
};

let signalingSocket;
const peerConnections = new Map(); // Host: guestId -> RTCPeerConnection | Gast: 'HOST' -> RTCPeerConnection

// ============================================================
// Verbindungs-Lebenszyklus: Abbruch SICHTBAR machen und automatisch
// wiederverbinden.
//
// Vorher hatte connectSignaling kein onclose: starb der Server,
// behauptete die UI weiter "verbunden", der Beitritt scheiterte
// still - oder warf eine InvalidStateError-Exception, wenn
// waehrend der Trennung auf "Beitreten" geklickt wurde.
//
// Backoff 1s -> 2s -> 4s -> ... -> max 30s, endlos, mit Jitter.
// Der Jitter ist wichtig: beim Serverneustart pochten sonst alle
// offenen Tabs im selben Millisekunden-Fenster.
// ============================================================
const SIG_BASE_DELAY_MS = 1000;
const SIG_MAX_DELAY_MS = 30000;

let signalingUrlCurrent = null;  // Ziel-URL fuer die Wiederverbindungsversuche
let signalingReadyCb = null;     // onReady - wird bei JEDEM erfolgreichen Open aufgerufen
let reconnectAttempt = 0;        // 0 = verbunden (oder noch nie versucht)
let reconnectTimer = null;

function cancelReconnect() {
    if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
    }
}

function scheduleReconnect(reason) {
    if (!signalingUrlCurrent) return;   // noch nie verbunden -> nichts zu wiederholen
    if (reconnectTimer) return;         // ein Versuch laeuft bereits (onerror UND onclose)

    reconnectAttempt++;
    const exp = Math.min(SIG_BASE_DELAY_MS * Math.pow(2, reconnectAttempt - 1), SIG_MAX_DELAY_MS);
    const delay = Math.round(exp * (0.8 + Math.random() * 0.4));
    const secs = delay < 1000
        ? (delay / 1000).toFixed(1) + ' s'
        : Math.round(delay / 1000) + ' s';

    log(t('net.retryLog', { reason, secs }));
    setStatus(t('net.disconnected', { secs }));

    reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        log(t('net.reconnectTo', { url: signalingUrlCurrent }));
        openSignalingSocket();
    }, delay);
}

function openSignalingSocket() {
    const url = signalingUrlCurrent;
    const onReady = signalingReadyCb;

    try {
        signalingSocket = new WebSocket(url);
    } catch (e) {
        log(t('net.badUrlLog', { url, err: e.message }));
        setStatus(t('net.badUrl', { url }));
        return;   // bei kaputter URL bringt Wiederholen nichts
    }

    signalingSocket.onopen = () => {
        const recovered = reconnectAttempt > 0;
        reconnectAttempt = 0;
        cancelReconnect();
        if (recovered) {
            log(t('net.restoredLog'));
            setStatus('');   // "getrennt"-Meldung raus; der Ready-Callback setzt danach seinen Text
        }
        // Chat: Anzeigename melden (-> Praenz-Liste); chat.js laedt vor main.js
        if (typeof window.chatOnConnect === 'function') window.chatOnConnect();
        if (typeof onReady === 'function') onReady();
    };

    // Fehler und Close kommen laut Spez immer zusammen - beide rufen
    // scheduleReconnect, der reconnectTimer-Gard verhindert, dass
    // derselbe Abbruch doppelt geplant wird. onerror faengt den Fall,
    // dass ein Browser kein close liefert.
    signalingSocket.onerror = () => scheduleReconnect(t('net.reasonSigError'));
    signalingSocket.onclose = () => scheduleReconnect(t('net.reasonSigClosed'));

    signalingSocket.onmessage = async (event) => {
        const msg = JSON.parse(event.data);

        if (msg.type === 'ROOM_CREATED') {
            console.log('Neuer Tisch-Code:', msg.roomCode);
            // Aufgeloest wird das in host.html (pendingTableCode)
        }
        else if (msg.type === 'JOINED') {
            // GAST: Beitritt bestaetigt (enthaelt das playerToken fuer spaeteres RESUME)
            console.log('Beitritt bestaetigt - Tisch', msg.roomCode, 'Token:', msg.playerToken);
            if (typeof window.onJoined === 'function') window.onJoined(msg);
        }
        else if (msg.type === 'GUEST_JOINED') {
            // HOST: Ein Mitspieler tritt einem Tisch bei (erstmalig ODER nach Reload)
            const table = window.tables && window.tables.get(msg.roomCode);
            if (table && table.started && !msg.resumed) {
                // Race: ERSTBEITRITT kam durch, bevor START_GAME ankam -> rauswerfen.
                // resumed=true nie: ein Wiedereinstieg (F5) waehrend des Spiels ist erlaubt!
                sendSignaling({
                    type: 'GUEST_REMOVE', roomCode: msg.roomCode, guestId: msg.guestId
                });
                return;
            }
            if (table && typeof table.onGuestJoined === 'function') table.onGuestJoined(msg.guestId, msg.name, msg.did);
            await createOfferForGuest(msg.guestId, msg.roomCode);
        }
        else if (msg.type === 'LEFT_OK') {
            // GAST: freiwilliges Verlassen wurde bestaetigt
            if (typeof window.onLeftOk === 'function') window.onLeftOk(msg);
        }
        else if (msg.type === 'GUEST_LEFT') {
            // HOST: Sitzplatz-Timeout abgelaufen -> Spieler ist endgueltig weg
            handleGuestLeft(msg);
        }
        else if (msg.type === 'SIGNAL') {
            await handleWebRTCSignal(msg);
        }
        else if (msg.type === 'REPLACED') {
            // GAST: ein anderer Tab hat diese Sitzung uebernommen
            console.warn('Sitzung wurde von einer anderen Seite uebernommen.');
            if (typeof window.onSessionReplaced === 'function') window.onSessionReplaced();
        }
        else if (msg.type === 'ROOM_CLOSED') {
            handleRoomClosed(msg);
        }
        else if (msg.type === 'ROOM_LIST') {
            // Uebersicht aller offenen Tische (fuer die Karten-Lobby in index.html)
            if (typeof window.onRoomList === 'function') window.onRoomList(msg.rooms || []);
        }
        else if (msg.type === 'CHAT_MSG' || msg.type === 'CHAT_HISTORY' ||
                 msg.type === 'CHAT_NOTICE' || msg.type === 'PRESENCE') {
            // Chat-Nachrichten (global / Tisch / privat) an js/shared/chat.js
            if (typeof window.onChat === 'function') window.onChat(msg);
        }
        else if (msg.type === 'ERROR') {
            console.warn('Signaling-Fehler:', msg.message);
            if (typeof window.onSignalingError === 'function') window.onSignalingError(msg.code || null, msg.message);
        }
    };
}

// Signaling-Nachricht senden. Liefert false, wenn keine Verbindung
// steht (z.B. mitten im Wiederverbindungsaufbau) - ohne das waere
// .send() eine InvalidStateError-Exception.
function sendSignaling(msg) {
    if (!signalingSocket || signalingSocket.readyState !== 1) return false;
    signalingSocket.send(JSON.stringify(msg));
    return true;
}

// Oeffnet die Verbindung (zum ersten Mal oder nach einem Abbruch).
// Der onReady-Callback wird bei JEDEM erfolgreichen Open aufgerufen -
// Aufrufende unterscheiden selbst zwischen Erstverbindung und
// Wiederverbindung.
function connectSignaling(wsUrl, onReadyCallback) {
    signalingUrlCurrent = wsUrl;
    signalingReadyCb = onReadyCallback;
    reconnectAttempt = 0;
    cancelReconnect();
    openSignalingSocket();
}

// --- Aufrufe fuer die UI (Host vs. Mitspieler) ---
// Der Host kann das beliebig oft aufrufen - jeder Aufruf oeffnet einen weiteren Tisch
function createGameRoom() {
    if (!sendSignaling({ type: 'CREATE_ROOM' })) {
        log(t('net.noSigCreate'));
    }
}

function joinGameRoom(roomCode) {
    const ok = sendSignaling({ type: 'JOIN_ROOM', roomCode: roomCode,
        name: window.getPlayerName ? window.getPlayerName() : '',
        did: window.getPlayerDid ? window.getPlayerDid() : '' });
    if (!ok) {
        log(t('net.noSigJoin'));
        setStatus(t('net.noSigJoinStatus'));
    }
}

// Wiedereinstieg nach einem Reload mit dem gespeicherten playerToken
function resumeGameRoom(playerToken) {
    const ok = sendSignaling({ type: 'RESUME', playerToken: playerToken,
        name: window.getPlayerName ? window.getPlayerName() : '',
        did: window.getPlayerDid ? window.getPlayerDid() : '' });
    if (!ok) {
        // Kommt fast nur nach einem Reconnect: der naechste Verbindungs-
        // wiederherstellungs-Versuch schickt den Resume erneut.
        log(t('net.noSigResume'));
        setStatus(t('net.resumeLost'));
    }
}

// Uebersicht aller offenen Tische anfordern (Antwort: ROOM_LIST)
function requestRoomList() {
    sendSignaling({ type: 'LIST_ROOMS' });
}

// --- Host erstellt die Verbindung zu einem Gast an einem bestimmten Tisch ---
async function createOfferForGuest(guestId, tableCode) {
    // Takeover: falls zu diesem Spieler schon eine alte Verbindung existiert
    // (z.B. nach einem Reload), diese zuerst schliessen
    const oldPc = peerConnections.get(guestId);
    if (oldPc) {
        try { oldPc.close(); } catch (e) {}
        peerConnections.delete(guestId);
    }

    const pc = new RTCPeerConnection(rtcConfig);
    peerConnections.set(guestId, pc);

    // Host oeffnet den DataChannel (ordered: true garantiert richtige Paketreihenfolge)
    const channel = pc.createDataChannel('game-channel', { ordered: true });
    setupHostChannel(channel, guestId, tableCode);

    pc.onicecandidate = (e) => {
        if (e.candidate) {
            // stille Verzicht: es kommen ohnehin mehrere Kandidaten
            sendSignaling({ type: 'SIGNAL', targetId: guestId, candidate: e.candidate });
        }
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    if (!sendSignaling({ type: 'SIGNAL', targetId: guestId, sdp: pc.localDescription })) {
        log(t('net.sdpOfferLog', { id: guestId }));
    }
}

// --- Handshake-Nachrichten verarbeiten (Host & Gast) ---
async function handleWebRTCSignal(msg) {
    const peerId = msg.senderId || 'HOST'; // Host nutzt senderId, Gast nutzt 'HOST'
    let pc = peerConnections.get(peerId);

    // GAST: ein NEUES Offer kommt rein -> alte Verbindung (z.B. Wiederbeitritt) erst schliessen
    if (pc && msg.sdp && msg.sdp.type === 'offer') {
        pc.close();
        peerConnections.delete(peerId);
        pc = null;
    }

    // GAST-LOGIK: Empfängt Offer vom Host und erstellt PeerConnection
    if (!pc && msg.sdp && msg.sdp.type === 'offer') {
        pc = new RTCPeerConnection(rtcConfig);
        peerConnections.set('HOST', pc);

        // Gast wartet auf den vom Host geoeffneten DataChannel
        pc.ondatachannel = (event) => {
            setupGuestChannel(event.channel);
        };

        pc.onicecandidate = (e) => {
            if (e.candidate) {
                // stille Verzicht: es kommen ohnehin mehrere Kandidaten
                sendSignaling({ type: 'SIGNAL', candidate: e.candidate });
            }
        };
    }

    if (!pc) return; // z.B. Candidate fuer eine schon geschlossene Verbindung

    if (msg.sdp) {
        await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
        if (msg.sdp.type === 'offer') {
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            if (!sendSignaling({ type: 'SIGNAL', sdp: pc.localDescription })) {
                log(t('net.sdpAnswerLog'));
            }
        }
    } else if (msg.candidate) {
        await pc.addIceCandidate(new RTCIceCandidate(msg.candidate));
    }
}

// --- Host: DataChannel einer Tisch-Instanz zuordnen ---
// Jeder Tisch hat in host.html ein eigenes { channels, api } - hier wird nur geroutet.
function setupHostChannel(channel, guestId, tableCode) {
    channel.binaryType = 'arraybuffer';
    window.isHost = true;

    const table = window.tables && window.tables.get(tableCode);
    if (!table) {
        console.warn('Tisch', tableCode, 'nicht (mehr) vorhanden - Kanal wird verworfen.');
        try { channel.close(); } catch (e) {}
        return;
    }
    // Takeover: alter Kanal desselben Spielers (z.B. vor Reload) -> zuerst schliessen.
    // WICHTIG: Die alte onclose darf den NEUEN Kanal nicht aus der Map loeschen.
    const oldChannel = table.channels.get(guestId);
    if (oldChannel && oldChannel !== channel) {
        table.channels.delete(guestId);
        try { oldChannel.close(); } catch (e) {}
    }
    table.channels.set(guestId, channel);

    channel.onopen = () => {
        console.log(`Spieler ${guestId} ist am Tisch ${tableCode} per P2P verbunden!`);
        // Sitznummer (falls Spiel laeuft) an die Cartridge mitgeben
        table.api.onClientConnect(guestId, table.seats.get(guestId));
        // Lobby-Stand direkt an diesen frisch verbundenen Gast senden
        if (typeof table.onChannelOpen === 'function') table.onChannelOpen(guestId);
        window.dispatchEvent(new CustomEvent('p2p-state-changed'));
    };

    channel.onmessage = (event) => {
        if (typeof event.data === 'string') {
            const msg = JSON.parse(event.data);
            // 1. Virtual-WebSocket Nachricht (Spielzug / Chat) an DIESE Tisch-Instanz:
            if (msg.type === 'WS_MSG') {
                // Lobby-Steuerung (LOBBY_*) abfangen: gehoert der Infrastruktur,
                // nicht der Spiellogik in der Cartridge
                if (typeof msg.payload === 'string') {
                    try {
                        const p = JSON.parse(msg.payload);
                        if (p && typeof p.type === 'string' && p.type.indexOf('LOBBY_') === 0) {
                            if (typeof table.onLobbyMessage === 'function') {
                                // p als3. Argument: LOBBY_OPTION traegt die
                                // Payload der Option mit (LOBBY_* ohne Inhalt
                                // nutzen nur type - unveraendert).
                                table.onLobbyMessage(guestId, p.type, p);
                            }
                            return;
                        }
                    } catch (e) { /* keine JSON-Nachricht -> normale Spielnachricht */ }
                }
                table.api.onClientMessage(guestId, msg.payload);
                return;
            }
        }
        // 2. Asset-Anfragen (HTTP_GET fuer Bilder/Sounds) - ZIP-Inhalt ist fuer alle Tische gleich
        onHostDataChannelMessage(channel, event);
    };

    channel.onclose = () => {
        // Nur loeschen, wenn dieser Kanal noch der aktuelle ist (Takeover-Schutz)
        if (table.channels.get(guestId) === channel) {
            table.channels.delete(guestId);
        }
        // Nur melden, wenn der Tisch noch existiert (nicht beim Schliessen durch den Host),
        // kein Takeover laeuft (neuer Kanal mit derselben guestId ist schon drin) und
        // der Spieler NOCH Mitglied ist (bei Verlassen/Timeout kam vorher onClientLeave)
        if (window.tables && window.tables.get(tableCode) === table &&
            !table.channels.has(guestId) &&
            (!Array.isArray(table.members) || table.members.includes(guestId))) {
            table.api.onClientClose(guestId);
            // Lobby-Stand neu broadcasten: "verbunden/Getrennt"-Flag aktualisieren
            if (typeof table.pushLobby === 'function') table.pushLobby();
        }
        window.dispatchEvent(new CustomEvent('p2p-state-changed'));
    };
}

// --- Gast: Verknuepfung mit dem Virtual-WebSocket & Asset-Loading ---
function setupGuestChannel(channel) {
    channel.binaryType = 'arraybuffer';
    dataChannel = channel;
    window.dataChannel = channel;

    channel.onopen = () => {
        console.log('P2P-Verbindung zum Host steht! Lade Assets...');
        if (window.activeGameSocket) {
            window.activeGameSocket._triggerOpen();
        }
    };

    channel.onclose = () => {
        console.log('P2P-Kanal zum Host geschlossen.');
        window.dispatchEvent(new CustomEvent('game-channel-closed'));
    };

    channel.onmessage = (event) => {
        if (typeof event.data === 'string') {
            const msg = JSON.parse(event.data);
            if (msg.type === 'WS_MSG') {
                // GWT-Cartridge: Byte-Arrays gehoeren in die GWT-Spiellogik
                // (clientReceiveFromSocket), nicht in die VirtualWebSocket.
                if (Array.isArray(msg.payload)) {
                    if (typeof window.clientReceiveFromSocket === 'function') {
                        try { window.clientReceiveFromSocket(msg.payload); }
                        catch (e) { console.error('[GWT] Empfang fehlgeschlagen:', e); }
                    } else {
                        // GWT-Modul (noch) nicht geladen -> eigene Warteschlange
                        (window.pendingGwtMessages = window.pendingGwtMessages || []).push(msg.payload);
                    }
                    return;
                }
                const ags = window.activeGameSocket;
                // JSON-Nachrichten einmalig parsen: der LOBBY-Stand geht als
                // Event an die Plattform-Lobby (js/guest/lobby.js) und stoet
                // ggf. den GWT-Start an - fruehestmoeglich und unabhaengig
                // davon, ob die duenne client.js ihren Virtual-WebSocket
                // schon aufgebaut hat.
                if (typeof msg.payload === 'string') {
                    try {
                        const p = JSON.parse(msg.payload);
                        if (p && p.type === 'LOBBY') {
                            window.dispatchEvent(new CustomEvent('bgz-lobby', { detail: p }));
                            if (p.gestartet && typeof window.maybeStartGwtGame === 'function') {
                                window.maybeStartGwtGame();
                            }
                        } else if (p && p.type === 'SPIELER_WEG' &&
                                   typeof window.bgzToast === 'function') {
                            // Plattform-Toast: unabhaengig von der Cartridge-
                            // client.js (die den Hinweis frueher in #gameArea
                            // gemalt hat - die gibt es nicht mehr).
                            window.bgzToast(t('toast.playerLeft', { seat: p.sitz }),
                                            { type: 'warn' });
                        }
                    } catch (e) { /* keine JSON-Nachricht -> normale Spielmsg */ }
                }
                if (ags && ags.readyState === 1) {
                    ags._triggerMessage(msg.payload);
                } else {
                    // client.js (noch) nicht bereit -> FIFO einreihen, damit keine
                    // Lobby-/Spielstand-Nachricht verloren geht
                    (window.pendingGameMessages = window.pendingGameMessages || []).push(msg.payload);
                }
                return;
            }
        }
        onWebRTCMessage(event.data);
    };
}

// --- HOST: Spieler ist endgueltig weg (Timeout ODER freiwilliges Verlassen) ---
function handleGuestLeft(msg) {
    const table = window.tables && window.tables.get(msg.roomCode);
    if (!table) return;

    // Sitznummer VOR dem Entfernen merken (fuer die Cartridge-Meldung)
    const sitz = table.seats.get(msg.guestId);

    // Falls noch ein Kanal offen war (z.B. beim freiwilligen Verlassen): schliessen
    const ch = table.channels.get(msg.guestId);
    if (ch) {
        table.channels.delete(msg.guestId);
        try { ch.close(); } catch (e) {}
    }

    // Lobby-Buchung aktualisieren (members/ready/seats + Lobby-Broadcast)
    if (typeof table.onGuestLeft === 'function') table.onGuestLeft(msg.guestId);

    console.log(`Spieler ${msg.guestId} hat Tisch ${msg.roomCode} verlassen.`);
    if (typeof table.api.onClientLeave === 'function') {
        table.api.onClientLeave(msg.guestId, sitz);
    }
    window.dispatchEvent(new CustomEvent('p2p-state-changed'));
}

// --- Der Tisch wurde geschlossen (Gast-Seite aufgerufen) ---
function handleRoomClosed(msg) {
    console.log('Tisch wurde geschlossen:', msg.roomCode);

    peerConnections.forEach((pc) => { try { pc.close(); } catch (e) {} });
    peerConnections.clear();

    if (window.dataChannel) { try { window.dataChannel.close(); } catch (e) {} }
    window.dataChannel = null;
    if (typeof dataChannel !== 'undefined') { dataChannel = null; }

    if (window.activeGameSocket) {
        try { window.activeGameSocket.close(); } catch (e) {}
        window.activeGameSocket = null;
    }
    window.pendingGameMessages = []; // Warteschlange fuer den naechsten Beitritt leeren
    window.pendingGwtMessages = [];  // ... dasselbe fuer die GWT-Byte-Arrays

    if (typeof window.onRoomClosed === 'function') window.onRoomClosed(msg.roomCode);
}
