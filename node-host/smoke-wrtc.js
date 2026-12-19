// Smoke-Test: @roamhq/wrtc unter Node 22/Windows.
// Prueft die Browser-API, die webrtc-signaling.js benutzt:
//   RTCPeerConnection, createDataChannel, onicecandidate=,
//   createOffer/setLocalDescription/setRemoteDescription/createAnswer,
//   addIceCandidate, onmessage/onopen, binaryType=arraybuffer,
//   RTCSessionDescription/RTCIceCandidate als Globals.
const wrtc = require('@roamhq/wrtc');

const {
    RTCPeerConnection, RTCSessionDescription, RTCIceCandidate,
    RTCDataChannel, nonstandard
} = wrtc;

async function main() {
    const pc1 = new RTCPeerConnection({ iceServers: [] });
    const pc2 = new RTCPeerConnection({ iceServers: [] });

    let candidates = 0;
    pc1.onicecandidate = (e) => {
        if (e.candidate) {
            candidates++;
            pc2.addIceCandidate(new RTCIceCandidate(e.candidate)).catch((err) => {
                console.error('addIceCandidate fehlgeschlagen:', err.message);
                process.exitCode = 1;
            });
        }
    };
    pc2.onicecandidate = (e) => {
        if (e.candidate) {
            pc1.addIceCandidate(new RTCIceCandidate(e.candidate)).catch(() => {});
        }
    };

    // Host-Seite: so wie setupHostChannel in webrtc-signaling.js
    const dc1 = pc1.createDataChannel('game-channel', { ordered: true });
    dc1.binaryType = 'arraybuffer';
    const got = [];
    dc1.onopen = () => console.log('✅ Kanal offen (Host)');
    dc1.onmessage = (ev) => got.push(typeof ev.data + ':' + ev.data);

    // Gast-Seite: so wie setupGuestChannel (ondatachannel)
    pc2.ondatachannel = (ev) => {
        const dc2 = ev.channel;
        dc2.binaryType = 'arraybuffer';
        dc2.onopen = () => {
            dc2.send(JSON.stringify({ type: 'WS_MSG', payload: 'hallo' }));
            const buf = new ArrayBuffer(8);
            new Uint8Array(buf).set([1, 2, 3, 4, 5, 6, 7, 8]);
            dc2.send(buf);
        };
        dc2.onmessage = (ev2) => console.log('Gast empfängt:', typeof ev2.data);
    };

    const offer = await pc1.createOffer();
    await pc1.setLocalDescription(offer);
    await pc2.setRemoteDescription(new RTCSessionDescription(pc1.localDescription));
    const answer = await pc2.createAnswer();
    await pc2.setLocalDescription(answer);
    await pc1.setRemoteDescription(new RTCSessionDescription(pc2.localDescription));

    await new Promise((resolve) => setTimeout(resolve, 3000));

    console.log('ICE-Kandidaten (pc1):', candidates);
    console.log('Host empfängt:', JSON.stringify(got));

    const ok = got.length === 2 && got[0].startsWith('string:') && got[1].startsWith('object:');
    console.log(ok ? '✅ SMOKE-TEST GRÜN' : '❌ SMOKE-TEST ROT');
    pc1.close(); pc2.close();
    process.exit(ok ? 0 : 1);
}

main().catch((err) => { console.error('❌ Fehler:', err); process.exit(1); });
