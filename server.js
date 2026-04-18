const http = require('http');

// ═══════════════════════════════════════════════════════════════════════════
// CONFIG
// ═══════════════════════════════════════════════════════════════════════════
const BRIDGE_PORT = 3000;
const TTS_URL = 'http://localhost:8001';
const TTS_DEFAULT_VOICE = 'NgocHuyen';

// State cho Gemini flow
let pendingCommandResponse = null;
let pendingResultResponse = null;

// ═══════════════════════════════════════════════════════════════════════════
// TTS QUEUE
//
// VieNeu-TTS không thread-safe: gọi parallel gây race condition,
// trả về 44 bytes header rỗng hoặc kẹt 3+ phút.
//
// Giải pháp: tất cả request /tts xếp hàng, chỉ 1 request gọi VieNeu tại
// 1 thời điểm. Request sau chờ request trước xong mới gọi.
// ═══════════════════════════════════════════════════════════════════════════
let ttsQueue = Promise.resolve();
let ttsQueueLength = 0;

function enqueueTTS(taskFn) {
    ttsQueueLength++;
    const current = ttsQueue.then(taskFn).finally(() => { ttsQueueLength--; });
    ttsQueue = current.catch(() => {});  // đừng để lỗi phá queue chain
    return current;
}

const server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') { res.end(); return; }

    // ① Extension long-poll
    if (req.url === '/wait-command') {
        pendingCommandResponse = res;
        console.log('[Bridge] Extension đang đợi lệnh...');
    }

    // ② n8n gửi prompt Gemini
    else if (req.url === '/send-from-n8n' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => { body += chunk.toString(); });
        req.on('end', () => {
            if (pendingCommandResponse) {
                pendingCommandResponse.writeHead(200, { 'Content-Type': 'application/json' });
                pendingCommandResponse.end(body);
                pendingCommandResponse = null;
                console.log('[Bridge] Đã đẩy lệnh sang Extension!');

                pendingResultResponse = res;
                console.log('[Bridge] Đang giữ kết nối n8n, chờ Gemini xong...');

                setTimeout(() => {
                    if (pendingResultResponse) {
                        pendingResultResponse.writeHead(504, { 'Content-Type': 'application/json' });
                        pendingResultResponse.end(JSON.stringify({ error: 'Timeout sau 5 phút' }));
                        pendingResultResponse = null;
                    }
                }, 300_000);
            } else {
                res.writeHead(404, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'Không có Extension nào đang kết nối' }));
            }
        });
    }

    // ③ Extension trả kết quả Gemini
    else if (req.url === '/result' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => { body += chunk.toString(); });
        req.on('end', () => {
            console.log(`[Bridge] Nhận kết quả từ Extension (${body.length} bytes)`);
            res.writeHead(200, { 'Content-Type': 'text/plain' });
            res.end('OK');

            if (pendingResultResponse) {
                pendingResultResponse.writeHead(200, { 'Content-Type': 'application/json' });
                pendingResultResponse.end(body);
                pendingResultResponse = null;
                console.log('[Bridge] Đã trả kết quả về n8n!');
            }
        });
    }

    // ═══════════════════════════════════════════════════════════════════════
    // ④ TTS: xếp hàng gọi VieNeu tuần tự, fix WAV header
    // ═══════════════════════════════════════════════════════════════════════
    else if (req.url === '/tts' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => { body += chunk.toString(); });
        req.on('end', () => {
            let parsed;
            try {
                parsed = JSON.parse(body);
            } catch (e) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'Invalid JSON body' }));
                return;
            }

            const text = parsed.text;
            const voiceId = parsed.voice_id || TTS_DEFAULT_VOICE;

            if (!text || text.trim().length === 0) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'Missing or empty "text"' }));
                return;
            }

            const queuePos = ttsQueueLength;
            console.log(`[TTS] Queued (pos=${queuePos}): voice=${voiceId}, text=${text.length} ký tự`);

            // Xếp hàng, chờ các request trước xong mới tới lượt mình
            enqueueTTS(async () => {
                const startTime = Date.now();
                console.log(`[TTS] ▶ Bắt đầu xử lý: text="${text.substring(0, 40)}..."`);

                try {
                    const ttsResponse = await fetch(`${TTS_URL}/stream`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json; charset=utf-8' },
                        body: JSON.stringify({ text, voice_id: voiceId })
                    });

                    if (!ttsResponse.ok) {
                        const errText = await ttsResponse.text();
                        console.error(`[TTS] VieNeu error (${ttsResponse.status}):`, errText);
                        res.writeHead(ttsResponse.status, { 'Content-Type': 'application/json' });
                        res.end(JSON.stringify({ error: `TTS server error: ${errText}` }));
                        return;
                    }

                    // Buffer toàn bộ stream
                    const chunks = [];
                    const reader = ttsResponse.body.getReader();
                    while (true) {
                        const { done, value } = await reader.read();
                        if (done) break;
                        chunks.push(Buffer.from(value));
                    }
                    const fullBuffer = Buffer.concat(chunks);

                    if (fullBuffer.length <= 44) {
                        // VieNeu trả chỉ header, 0 byte PCM → lỗi inference
                        console.error(`[TTS] VieNeu trả file rỗng (${fullBuffer.length} bytes)`);
                        res.writeHead(500, { 'Content-Type': 'application/json' });
                        res.end(JSON.stringify({
                            error: 'VieNeu returned empty audio (header only)',
                            bufferSize: fullBuffer.length
                        }));
                        return;
                    }

                    // Tách PCM, rewrite header đúng
                    const pcmData = fullBuffer.subarray(44);
                    const pcmSize = pcmData.length;

                    const sampleRate = 24000;
                    const numChannels = 1;
                    const bitsPerSample = 16;
                    const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
                    const blockAlign = numChannels * (bitsPerSample / 8);

                    const header = Buffer.alloc(44);
                    header.write('RIFF', 0);
                    header.writeUInt32LE(36 + pcmSize, 4);
                    header.write('WAVE', 8);
                    header.write('fmt ', 12);
                    header.writeUInt32LE(16, 16);
                    header.writeUInt16LE(1, 20);
                    header.writeUInt16LE(numChannels, 22);
                    header.writeUInt32LE(sampleRate, 24);
                    header.writeUInt32LE(byteRate, 28);
                    header.writeUInt16LE(blockAlign, 32);
                    header.writeUInt16LE(bitsPerSample, 34);
                    header.write('data', 36);
                    header.writeUInt32LE(pcmSize, 40);

                    const finalBuffer = Buffer.concat([header, pcmData]);
                    const durationSec = (pcmSize / byteRate).toFixed(2);

                    res.writeHead(200, {
                        'Content-Type': 'audio/wav',
                        'Content-Length': finalBuffer.length,
                        'Content-Disposition': 'attachment; filename="tts_output.wav"'
                    });
                    res.end(finalBuffer);

                    const elapsed = ((Date.now() - startTime) / 1000).toFixed(2);
                    console.log(`[TTS] ✓ OK: ${finalBuffer.length} bytes, ${durationSec}s audio, xử lý ${elapsed}s`);

                } catch (err) {
                    console.error('[TTS] Exception:', err.message);
                    if (!res.headersSent) {
                        res.writeHead(500, { 'Content-Type': 'application/json' });
                        res.end(JSON.stringify({ error: err.message }));
                    } else {
                        res.end();
                    }
                }
            });
        });
    }

    // ⑤ Health check
    else if (req.url === '/health' && req.method === 'GET') {
        (async () => {
            let ttsStatus = 'unknown';
            try {
                const r = await fetch(`${TTS_URL}/voices`);
                ttsStatus = r.ok ? 'online' : `http_${r.status}`;
            } catch (e) {
                ttsStatus = 'offline';
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
                bridge: 'online',
                tts: ttsStatus,
                tts_queue_length: ttsQueueLength,
                gemini_extension: pendingCommandResponse ? 'connected' : 'disconnected',
                timestamp: new Date().toISOString()
            }));
        })();
    }

    else {
        res.writeHead(404);
        res.end('Not found');
    }
});

server.listen(BRIDGE_PORT, () => {
    console.log('═══════════════════════════════════════════════');
    console.log(`[Bridge v2] http://localhost:${BRIDGE_PORT}`);
    console.log('Endpoints:');
    console.log('  GET  /wait-command');
    console.log('  POST /send-from-n8n');
    console.log('  POST /result');
    console.log('  POST /tts               ← CÓ QUEUE, fix WAV header');
    console.log('  GET  /health');
    console.log('═══════════════════════════════════════════════');
});