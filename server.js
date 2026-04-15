const http = require('http');

let pendingResponse = null;

const server = http.createServer((req, res) => {
    // Cấp quyền cho Extension và n8n truy cập
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') { res.end(); return; }

    if (req.url === '/wait-command') {
        pendingResponse = res;
        console.log("-> Extension đang đợi lệnh...");
    } 
    else if (req.url === '/send-from-n8n') {
        let body = '';
        req.on('data', chunk => { body += chunk.toString(); });
        req.on('end', () => {
            if (pendingResponse) {
                // 1. Đẩy lệnh sang cho Extension
                pendingResponse.writeHead(200, { 'Content-Type': 'application/json' });
                pendingResponse.end(body); 
                pendingResponse = null;

                // 2. QUAN TRỌNG: Trả lời ngay cho n8n để nó dừng xoay
                res.writeHead(200, { 'Content-Type': 'text/plain' });
                res.end("Success: Command sent to Extension"); 
                console.log("=> Đã đẩy lệnh sang Gemini!");
            } else {
                // Nếu không có Extension nào đang đợi (chưa mở tab Gemini)
                res.writeHead(404);
                res.end("Error: No Extension connected");
            }
        });
    }
});

server.listen(3000, () => console.log("Bridge running at http://localhost:3000"));