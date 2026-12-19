// ============================================================
// js/shared/chat.js - Chat-Leiste (Discord-Stil, rechts).
//
// 3 Ebenen (Server: signaling_server.py):
//   global - alle Verbindungen an diesem Signaling-Server
//   room   - nur Tischmitglieder (Host + beigetretene Gaeste)
//   dm     - privat, Adressierung ueber die server-vergebene peerId
//            (Praenz-Liste), Verlauf am Namens-Paar
//
// Laeuft auf Gast- UND Host-Seite. Empfang: webrtc-signaling.js
// ruft window.onChat(msg) (CHAT_MSG / CHAT_HISTORY / CHAT_NOTICE /
// PRESENCE); Senden: sendSignaling(...).
//
// Sicherheitsregel: Nutzerinhalte NUR per textContent - niemals
// innerHTML (XSS ausgeschlossen).
//
// Reihenfolge: nach i18n (braucht t), vor der Gast-/Host-Logik.
// ============================================================

const chatState = {
    open: false,
    tab: 'global',          // 'global' | 'room' | 'dm'
    self: null,             // eigene peerId (PRESENCE.self)
    presence: [],           // [{peerId, name}]
    global: [],             // Nachrichtenpuffer global
    rooms: {},              // roomCode -> [Nachrichten]
    dms: {},                // peerId des Gegenuebers -> [Nachrichten]
    unread: { global: 0, rooms: {}, dms: {} },
    dmPeer: null            // geoeffnete DM-Unterhaltung (peerId)
};

function chatEl(id) {
    return document.getElementById(id);
}

// Anzeigename: Gast aus dem Namensfeld, Host aus dem geteilten
// localStorage (gleicher Origin) mit Fallback.
function chatDisplayName() {
    try {
        if (window.isHost) {
            return (localStorage.getItem('p2p_player_name') || '').trim().slice(0, 20) ||
                t('chat.defaultName');
        }
        if (typeof window.getPlayerName === 'function') {
            const n = window.getPlayerName();
            if (n) return n;
        }
        return (localStorage.getItem('p2p_player_name') || '').trim().slice(0, 20) ||
            t('chat.defaultName');
    } catch (e) {
        return t('chat.defaultName');
    }
}

// ============================================================
// Senden
// ============================================================
// Von webrtc-signaling.js bei JEDEM Socket-Open aufgerufen:
// Namen melden -> Praenz-Liste (fuer die DM-Kontaktliste).
window.chatOnConnect = function () {
    sendSignaling({ type: 'CHAT_HELLO', name: chatDisplayName() });
};

// ============================================================
// Empfang (Dispatch aus webrtc-signaling.js)
// ============================================================
window.onChat = function (msg) {
    if (msg.type === 'PRESENCE') {
        if (msg.self) chatState.self = msg.self;
        chatState.presence = Array.isArray(msg.users) ? msg.users : [];
        if (chatState.open) chatRender();
        return;
    }

    if (msg.type === 'CHAT_HISTORY') {
        const list = Array.isArray(msg.messages) ? msg.messages : [];
        if (msg.scope === 'room' && msg.roomCode) chatState.rooms[msg.roomCode] = list;
        else if (msg.scope === 'dm' && msg.peer) chatState.dms[msg.peer] = list;
        else chatState.global = list;
        if (chatState.open) chatRender();
        return;
    }

    if (msg.type === 'CHAT_MSG') {
        if (msg.scope === 'room') {
            const code = msg.roomCode;
            (chatState.rooms[code] = chatState.rooms[code] || []).push(msg);
            const visible = chatState.open && chatState.tab === 'room' &&
                chatRoomCode() === code;
            if (!visible) chatState.unread.rooms[code] =
                (chatState.unread.rooms[code] || 0) + 1;
        } else if (msg.scope === 'dm') {
            // Gegenueber bestimmen: Das eigene Echo (peerId === self) haengt
            // am Empfaenger (to), fremde Nachrichten am Sender (peerId).
            // (Der Server setzt kein mine-Flag - Selbstvergleich ist sicherer.)
            const mine = !!(msg.peerId && msg.peerId === chatState.self);
            const other = mine ? msg.to : msg.peerId;
            if (!other) return;
            (chatState.dms[other] = chatState.dms[other] || []).push(msg);
            const visible = chatState.open && chatState.tab === 'dm' &&
                chatState.dmPeer === other;
            // Eigene Nachrichten erzeugen nie Unread
            if (!mine && !visible) chatState.unread.dms[other] =
                (chatState.unread.dms[other] || 0) + 1;
        } else {
            chatState.global.push(msg);
            const visible = chatState.open && chatState.tab === 'global';
            if (!visible) chatState.unread.global++;
        }
        if (chatState.open) chatRender();
        chatUpdateBadges();
        return;
    }

    if (msg.type === 'CHAT_NOTICE') {
        // Fehler vom Server (Rate-Limit, kein Mitglied, Peer weg) als
        // Systemzeile in die aktuelle Ansicht schreiben.
        const noticeKeys = {
            RATE_LIMITED: 'chat.errRate',
            NOT_IN_ROOM: 'chat.errRoom',
            UNKNOWN_PEER: 'chat.errPeer'
        };
        const key = noticeKeys[msg.code];
        const text = key && i18nHas(key) ? t(key) : String(msg.code || '');
        chatPushNotice(text);
    }
};

// Systemzeile in den sichtbaren Puffer (verschwindet beim naechsten
// History-Laden) - nur sinnvoll, wenn die Leiste offen ist.
function chatPushNotice(text) {
    const target = chatActiveList();
    if (target) {
        target.push({ system: true, text: text, ts: Math.floor(Date.now() / 1000) });
        if (chatState.open) chatRender();
        return;
    }
    // Kein Puffer vorhanden (z.B. Tisch-Tab ohne Tisch): transient direkt
    // ins Body einhaengen - der naechste chatRender() raeumt es auf.
    if (!chatState.open) return;
    const body = chatEl('chatBody');
    if (!body) return;
    const row = document.createElement('div');
    row.className = 'chat-msg system';
    row.textContent = text;
    body.appendChild(row);
    body.scrollTop = body.scrollHeight;
}

// ============================================================
// Ansicht-Zustand
// ============================================================
// Offene Raeume dieser Seite: Host = eigene Tische, Gast = aktueller
// Tisch (nur wenn wirklich beigetreten).
function chatOwnRooms() {
    if (window.isHost) {
        return window.tables ? [...window.tables.keys()] : [];
    }
    if (typeof guestInRoom !== 'undefined' && guestInRoom &&
        typeof loadSession === 'function') {
        const s = loadSession();
        if (s && s.code) return [s.code];
    }
    return [];
}

// Aktiver Tisch fuer die Tisch-Tab-Anzeige (Select, sonst erster)
function chatRoomCode() {
    const rooms = chatOwnRooms();
    if (!rooms.length) return null;
    const sel = chatEl('chatRoomSelect');
    if (sel && sel.value && rooms.indexOf(sel.value) !== -1) return sel.value;
    return rooms[0];
}

// Puffer der aktuell sichtbaren Ansicht (fuer Notices/Leerhinweise)
function chatActiveList() {
    if (chatState.tab === 'global') return chatState.global;
    if (chatState.tab === 'room') {
        const code = chatRoomCode();
        return code ? (chatState.rooms[code] = chatState.rooms[code] || []) : null;
    }
    if (chatState.tab === 'dm' && chatState.dmPeer) {
        return (chatState.dms[chatState.dmPeer] =
            chatState.dms[chatState.dmPeer] || []);
    }
    return null;
}

function chatRequestHistory() {
    if (chatState.tab === 'room') {
        const code = chatRoomCode();
        if (code) sendSignaling({ type: 'CHAT_HISTORY_REQ', scope: 'room', roomCode: code });
    } else if (chatState.tab === 'dm' && chatState.dmPeer) {
        sendSignaling({ type: 'CHAT_HISTORY_REQ', scope: 'dm', peer: chatState.dmPeer });
    } else if (chatState.tab === 'global') {
        sendSignaling({ type: 'CHAT_HISTORY_REQ', scope: 'global' });
    }
}

function chatClearUnread() {
    if (chatState.tab === 'global') chatState.unread.global = 0;
    else if (chatState.tab === 'room') {
        const code = chatRoomCode();
        if (code) delete chatState.unread.rooms[code];
    } else if (chatState.tab === 'dm' && chatState.dmPeer) {
        delete chatState.unread.dms[chatState.dmPeer];
    }
}

// ============================================================
// Rendering (ausschliesslich textContent fuer Nutzerinhalte)
// ============================================================
function chatFormatTs(ts) {
    try {
        return new Date(ts * 1000)
            .toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch (e) {
        return '';
    }
}

function chatRenderMessages(list, box) {
    for (const m of list) {
        const row = document.createElement('div');
        const mine = !!(m.mine || (m.peerId && m.peerId === chatState.self));
        row.className = 'chat-msg' +
            (m.system ? ' system' : '') +
            (!m.system && mine ? ' mine' : '');

        if (m.system) {
            row.textContent = m.text;
        } else {
            const meta = document.createElement('div');
            meta.className = 'chat-meta';
            const who = document.createElement('span');
            who.className = 'chat-who';
            who.textContent = String(m.from || '?');
            const when = document.createElement('span');
            when.className = 'chat-when';
            when.textContent = chatFormatTs(m.ts || 0);
            meta.append(who, when);

            const txt = document.createElement('div');
            txt.className = 'chat-text';
            txt.textContent = String(m.text || '');

            row.append(meta, txt);
        }
        box.appendChild(row);
    }
}

function chatRenderContacts(box) {
    const head = document.createElement('div');
    head.className = 'chat-contacts-head';
    head.textContent = t('chat.online') + ' (' + chatState.presence.length + ')';
    box.appendChild(head);

    const others = chatState.presence.filter((u) => u.peerId !== chatState.self);
    if (!others.length) {
        const empty = document.createElement('div');
        empty.className = 'chat-empty';
        empty.textContent = t('chat.noOneOnline');
        box.appendChild(empty);
        return;
    }
    for (const u of others) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'chat-contact';
        const dot = document.createElement('span');
        dot.className = 'chat-dot';
        const name = document.createElement('span');
        name.className = 'chat-contact-name';
        name.textContent = u.name;
        btn.append(dot, name);

        const n = chatState.unread.dms[u.peerId] || 0;
        if (n) {
            const c = document.createElement('span');
            c.className = 'chat-count';
            c.textContent = n > 99 ? '99+' : String(n);
            btn.appendChild(c);
        }
        btn.addEventListener('click', () => {
            chatState.dmPeer = u.peerId;
            chatRequestHistory();
            chatClearUnread();
            chatRender();
            chatUpdateBadges();
        });
        box.appendChild(btn);
    }
}

function chatRenderRoomBar() {
    const bar = chatEl('chatRoomBar');
    const sel = chatEl('chatRoomSelect');
    if (!bar || !sel) return;
    const rooms = chatOwnRooms();
    bar.style.display = chatState.tab === 'room' ? 'flex' : 'none';

    // Select nur neu bauen, sich die Tischmenge geaendert hat
    const want = rooms.join(',');
    if (sel.dataset.rooms !== want) {
        const keep = sel.value;
        sel.dataset.rooms = want;
        sel.textContent = '';
        for (const code of rooms) {
            const opt = document.createElement('option');
            opt.value = code;
            opt.textContent = code;
            sel.appendChild(opt);
        }
        if (rooms.indexOf(keep) !== -1) sel.value = keep;
    }
}

function chatRender() {
    const body = chatEl('chatBody');
    const contacts = chatEl('chatContacts');
    const form = chatEl('chatForm');
    if (!body || !contacts || !form) return;

    chatRenderRoomBar();

    const showContacts = chatState.tab === 'dm' && !chatState.dmPeer;
    contacts.style.display = showContacts ? 'block' : 'none';
    body.style.display = showContacts ? 'none' : 'flex';
    form.style.display = showContacts ? 'none' : 'flex';

    // Tab-Markierung
    document.querySelectorAll('#chatPanel [data-chat-tab]').forEach((b) => {
        b.classList.toggle('active', b.dataset.chatTab === chatState.tab);
    });

    if (showContacts) {
        contacts.textContent = '';
        chatRenderContacts(contacts);
        return;
    }

    body.textContent = '';

    // DM-Kopfzeile: Gegenueber + Zurueck
    if (chatState.tab === 'dm' && chatState.dmPeer) {
        const head = document.createElement('div');
        head.className = 'chat-dmhead';
        const back = document.createElement('button');
        back.type = 'button';
        back.className = 'chat-back';
        back.textContent = '←';
        back.title = t('chat.backTitle');
        back.addEventListener('click', () => {
            chatState.dmPeer = null;
            chatRender();
            chatUpdateBadges();
        });
        const who = document.createElement('span');
        who.className = 'chat-dmwho';
        const u = chatState.presence.find((p) => p.peerId === chatState.dmPeer);
        who.textContent = u ? u.name : chatState.dmPeer;
        head.append(back, who);
        body.appendChild(head);
    }

    let list = null;
    let emptyKey = 'chat.emptyGlobal';
    if (chatState.tab === 'global') {
        list = chatState.global;
    } else if (chatState.tab === 'room') {
        const code = chatRoomCode();
        if (!code) {
            const hint = document.createElement('div');
            hint.className = 'chat-empty';
            hint.textContent = t('chat.notInRoom');
            body.appendChild(hint);
            return;
        }
        list = chatState.rooms[code] || [];
        emptyKey = 'chat.emptyRoom';
    } else {
        list = chatState.dms[chatState.dmPeer] || [];
        emptyKey = 'chat.emptyDm';
    }

    if (!list.length) {
        const empty = document.createElement('div');
        empty.className = 'chat-empty';
        empty.textContent = t(emptyKey);
        body.appendChild(empty);
    } else {
        chatRenderMessages(list, body);
    }
    body.scrollTop = body.scrollHeight;
}

function chatUpdateBadges() {
    let roomSum = 0;
    for (const k in chatState.unread.rooms) roomSum += chatState.unread.rooms[k];
    let dmSum = 0;
    for (const k in chatState.unread.dms) dmSum += chatState.unread.dms[k];
    const counts = {
        global: chatState.unread.global,
        room: roomSum,
        dm: dmSum
    };

    document.querySelectorAll('#chatPanel [data-chat-tab]').forEach((b) => {
        const c = b.querySelector('.chat-count');
        if (!c) return;
        const n = counts[b.dataset.chatTab] || 0;
        c.textContent = n > 99 ? '99+' : String(n);
        c.style.display = n ? 'inline-flex' : 'none';
    });

    const total = chatState.unread.global + roomSum + dmSum;
    const badge = chatEl('chatBadge');
    if (badge) {
        badge.textContent = total > 99 ? '99+' : String(total);
        badge.style.display = total ? 'inline-flex' : 'none';
    }
}

// ============================================================
// Oeffnen/Schliessen, Tabs, Senden
// ============================================================
function chatSetOpen(open) {
    chatState.open = open;
    const panel = chatEl('chatPanel');
    if (panel) panel.style.display = open ? 'flex' : 'none';
    const tog = chatEl('chatToggle');
    if (tog) tog.classList.toggle('active', open);
    if (open) {
        chatRequestHistory();   // frische Historie beim Oeffnen
        chatClearUnread();
        chatRender();
        chatUpdateBadges();
        const inp = chatEl('chatInput');
        if (inp) inp.focus();
    } else {
        chatUpdateBadges();
    }
}

// Von join.js (Gast) und host/main.js (Host) aufgerufen, wenn sich
// die Tisch-Situation geaendert hat (Beitritt/Verlassen/Tisch auf).
window.chatSessionChanged = function () {
    chatRenderRoomBar();
    if (chatState.tab === 'room') {
        chatRequestHistory();
        chatClearUnread();
    }
    if (chatState.open) chatRender();
    chatUpdateBadges();
};

// Verdrahtung (DOM steht: Script am Ende von body)
(function initChat() {
    const toggle = chatEl('chatToggle');
    if (toggle) {
        toggle.addEventListener('click', () => chatSetOpen(!chatState.open));
    }
    const close = chatEl('chatClose');
    if (close) {
        close.addEventListener('click', () => chatSetOpen(false));
    }

    document.querySelectorAll('#chatPanel [data-chat-tab]').forEach((b) => {
        b.addEventListener('click', () => {
            chatState.tab = b.dataset.chatTab;
            chatRequestHistory();
            chatClearUnread();
            chatRender();
            chatUpdateBadges();
        });
    });

    const sel = chatEl('chatRoomSelect');
    if (sel) {
        sel.addEventListener('change', () => {
            chatRequestHistory();
            chatClearUnread();
            chatRender();
            chatUpdateBadges();
        });
    }

    const form = chatEl('chatForm');
    const input = chatEl('chatInput');
    if (form && input) {
        form.addEventListener('submit', (e) => {
            e.preventDefault();
            const text = input.value.trim();
            if (!text) return;
            let attempted = false;  // wurde ueberhaupt ein Send versucht?
            let ok = false;
            if (chatState.tab === 'global') {
                attempted = true;
                ok = sendSignaling({ type: 'CHAT_GLOBAL', text: text });
            } else if (chatState.tab === 'room') {
                const code = chatRoomCode();
                if (code) {
                    attempted = true;
                    ok = sendSignaling({ type: 'CHAT_ROOM', roomCode: code, text: text });
                } else {
                    chatPushNotice(t('chat.notInRoom'));   // kein Send -> kein errOffline
                }
            } else if (chatState.tab === 'dm') {
                if (chatState.dmPeer) {
                    attempted = true;
                    ok = sendSignaling({ type: 'CHAT_DM', to: chatState.dmPeer, text: text });
                }
            }
            if (ok) input.value = '';
            else if (attempted) chatPushNotice(t('chat.errOffline'));
            // nicht versucht: Eingabe drinlassen, Hinweis kam schon oben
        });
    }

    // Name auf login.html geaendert (anderer Tab): das storage-Event
    // feuert NUR in den uebrigen Tabs - genau hier. Praenz-Liste mit
    // dem neuen Namen neu anmelden (sendSignaling liefert ohne offene
    // Verbindung einen stillen false). Das fruehere Namensfeld in der
    // Topbar entfiel - die Eingabe liegt zentral auf login.html.
    window.addEventListener('storage', (ev) => {
        if (ev.key !== 'p2p_player_name') return;
        sendSignaling({ type: 'CHAT_HELLO', name: chatDisplayName() });
    });

    chatUpdateBadges();
})();
