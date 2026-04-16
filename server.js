const http = require('http');

let pendingCommandResponse = null; // Extension đang đợi lệnh
let pendingResultResponse = null;  // n8n đang đợi kết quả (Webhook node)

const server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') { res.end(); return; }

    // ① Extension long-poll: đợi lệnh từ n8n
    if (req.url === '/wait-command') {
        pendingCommandResponse = res;
        console.log('[Bridge] Extension đang đợi lệnh...');
    }

    // ② n8n gửi prompt vào (qua Ngrok)
    else if (req.url === '/send-from-n8n' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => { body += chunk.toString(); });
        req.on('end', () => {
            if (pendingCommandResponse) {
                // Đẩy lệnh sang Extension
                pendingCommandResponse.writeHead(200, { 'Content-Type': 'application/json' });
                pendingCommandResponse.end(body);
                pendingCommandResponse = null;
                console.log('[Bridge] Đã đẩy lệnh sang Extension!');

                // Giữ kết nối n8n lại để chờ kết quả Gemini
                // n8n dùng Webhook node (hoặc Wait node) nên không cần trả lời ngay
                pendingResultResponse = res;
                console.log('[Bridge] Đang giữ kết nối n8n, chờ Gemini xong...');

                // Timeout 5 phút phòng trường hợp Extension crash
                setTimeout(() => {
                    if (pendingResultResponse) {
                        pendingResultResponse.writeHead(504, { 'Content-Type': 'application/json' });
                        pendingResultResponse.end(JSON.stringify({ error: 'Timeout: Gemini không phản hồi sau 5 phút' }));
                        pendingResultResponse = null;
                    }
                }, 300_000);
            } else {
                res.writeHead(404, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'Không có Extension nào đang kết nối' }));
            }
        });
    }

    // ③ Extension gửi kết quả Gemini về (sau khi stableCount xong)
    else if (req.url === '/result' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => { body += chunk.toString(); });
        req.on('end', () => {
            console.log(`[Bridge] Nhận kết quả từ Extension (${body.length} bytes)`);

            // Trả kết quả cho Extension (xác nhận đã nhận)
            res.writeHead(200, { 'Content-Type': 'text/plain' });
            res.end('OK');

            // Đẩy kết quả về n8n (đang chờ ở pendingResultResponse)
            if (pendingResultResponse) {
                pendingResultResponse.writeHead(200, { 'Content-Type': 'application/json' });
                pendingResultResponse.end(body);
                pendingResultResponse = null;
                console.log('[Bridge] Đã trả kết quả về n8n!');
            } else {
                console.warn('[Bridge] Không có n8n nào đang chờ kết quả');
            }
        });
    }

    else {
        res.writeHead(404);
        res.end('Not found');
    }
});

server.listen(3000, () => console.log('[Bridge] Đang chạy tại http://localhost:3000'));