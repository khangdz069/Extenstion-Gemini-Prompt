const BRIDGE_URL = 'http://localhost:3000';
const TELEGRAM_TOKEN = '8063358037:AAE8c9OqmZL6tUdBqELFjzqyRcjjtI4Lx_s';
const TELEGRAM_CHAT_ID = '8309748763';

// ── KeepAlive: tránh Chrome kill Service Worker sau 30s idle ──────────────────
chrome.alarms.create('keepAlive', { periodInMinutes: 0.4 });
chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === 'keepAlive' && !globalThis._pollingActive) {
        console.log('[BG] SW hồi sinh, restart polling...');
        startLongPolling();
    }
});

// ── Long-polling: chờ lệnh từ Bridge ─────────────────────────────────────────
async function startLongPolling() {
    if (globalThis._pollingActive) return;
    globalThis._pollingActive = true;
    console.log('[BG] Polling bắt đầu...');

    while (true) {
        try {
            const res = await fetch(`${BRIDGE_URL}/wait-command`, {
                headers: { 'ngrok-skip-browser-warning': 'true' }
            });
            const data = await res.json();
            if (data && data.prompt) {
                console.log('[BG] Nhận lệnh, tiêm vào Gemini...');
                await handlePrompt(data.prompt);
            }
        } catch (err) {
            console.warn('[BG] Lỗi Bridge, thử lại sau 5s:', err.message);
            await sleep(5000);
        }
    }
}

// ── Tiêm script vào tab Gemini ────────────────────────────────────────────────
async function handlePrompt(promptText) {
    const tabs = await chrome.tabs.query({ url: 'https://gemini.google.com/*' });
    if (!tabs.length) { console.error('[BG] Không thấy tab Gemini!'); return; }

    // Tiêm MỘT hàm wrapper duy nhất chứa toàn bộ logic
    // (fillAndSend + startPolling phải cùng scope khi chạy trong tab)
    await chrome.scripting.executeScript({
        target: { tabId: tabs[0].id },
        func: geminiWorker,   // <-- hàm duy nhất, tự chứa mọi thứ bên trong
        args: [promptText]
    });
}

// ── WORKER: chạy trong context tab Gemini ────────────────────────────────────
// Tất cả logic nằm trong 1 hàm duy nhất vì executeScript chỉ serialize hàm này,
// các hàm khác trong background.js KHÔNG tồn tại trong scope của tab.
function geminiWorker(promptText) {

    // ── Bước 1: Tìm textbox ────────────────────────────────────────────────────
    const editor = document.querySelector('div[role="textbox"]');
    if (!editor) {
        console.error('[Worker] Không tìm thấy textbox!');
        return;
    }
    console.log('[Worker] Tìm thấy textbox, bắt đầu fill...');

    // ── Bước 2: Xóa nội dung cũ + ghi text mới ────────────────────────────────
    // KHÔNG dùng execCommand (cần OS focus → fail khi tab minimize)
    // Dùng innerHTML + InputEvent → chỉ cần DOM focus, tab có thể ẩn hoàn toàn
    editor.focus();
    editor.innerHTML = '';

    const p = document.createElement('p');
    p.textContent = promptText;
    editor.appendChild(p);

    // Fire InputEvent để Angular/framework của Gemini nhận biết có text mới
    editor.dispatchEvent(new InputEvent('input', {
        inputType: 'insertText',
        data: promptText,
        bubbles: true,
        cancelable: true,
        composed: true
    }));

    console.log('[Worker] Đã điền text, chờ 1.5s rồi bấm Send...');

    // ── Bước 3: Bấm Send ───────────────────────────────────────────────────────
    setTimeout(() => {
        function tryClickSend(attempt) {
            const btn = document.querySelector('button[jsname="V67oZd"]') ||
                        document.querySelector('button[aria-label*="Send"]') ||
                        document.querySelector('button[aria-label*="send"]');

            if (btn && !btn.disabled) {
                btn.click();
                console.log(`[Worker] Click Send thành công (lần ${attempt})!`);
            } else if (attempt < 5) {
                // Retry mỗi 500ms tối đa 5 lần (Angular cần vài tick để enable nút)
                console.log(`[Worker] Nút chưa active, thử lại... (${attempt}/5)`);
                setTimeout(() => tryClickSend(attempt + 1), 500);
            } else {
                // Fallback cuối cùng: Enter key
                editor.dispatchEvent(new KeyboardEvent('keydown', {
                    key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true
                }));
                console.log('[Worker] Fallback: gửi bằng Enter!');
            }
        }
        tryClickSend(1);

        // ── Bước 4: Polling kết quả ─────────────────────────────────────────────
        // Chạy ngầm trong tab — đọc DOM, không cần focus
        console.log('[Worker] Chờ 5s cho Gemini bắt đầu trả lời...');
        setTimeout(() => {
            let lastLength = 0;
            let stableCount = 0;
            let alreadySent = false;

            const timer = setInterval(() => {
                if (alreadySent) { clearInterval(timer); return; }

                const isTyping = !!document.querySelector('button[aria-label*="Stop"]');

                // Thử nhiều selector khác nhau của Gemini (UI thay đổi theo version)
                const candidates = [
                    ...document.querySelectorAll('model-response'),
                    ...document.querySelectorAll('.model-response-text'),
                    ...document.querySelectorAll('message-content'),
                    ...document.querySelectorAll('[data-message-author-role="model"]'),
                    ...document.querySelectorAll('.response-content')
                ];

                if (candidates.length === 0) {
                    console.log('[Poll] Chưa thấy response element...');
                    return;
                }

                const lastEl = candidates[candidates.length - 1];
                const content = lastEl.innerText.trim();
                const currentLength = content.length;

                console.log(`[Poll] len=${currentLength} stable=${stableCount} typing=${isTyping}`);

                if (currentLength > 50) { // Bỏ qua nếu quá ngắn (chưa thực sự có nội dung)
                    if (currentLength === lastLength && !isTyping) {
                        stableCount++;
                        if (stableCount >= 4) { // 4 nhịp × 1.5s = 6s ổn định → xác nhận xong
                            alreadySent = true;
                            clearInterval(timer);
                            console.log('[Poll] Gemini đã xong! Gửi về background...');
                            chrome.runtime.sendMessage({ action: 'GEMINI_DONE', data: content });
                        }
                    } else {
                        lastLength = currentLength;
                        stableCount = 0;
                    }
                }
            }, 1500);

        }, 5000); // 5s cho Gemini bắt đầu sinh text

    }, 1500);
}

// ── Nhận kết quả từ tab → gửi Telegram + n8n ────────────────────────────────
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === 'GEMINI_DONE') {
        console.log(`[BG] Kết quả nhận được: ${request.data.length} ký tự`);
        Promise.all([
            sendToTelegram(request.data),
            sendToBridge(request.data)
        ]).then(() => console.log('[BG] Đã gửi Telegram + Bridge!'));
        sendResponse({ ok: true });
    }
    return true;
});

async function sendToTelegram(text) {
    const blob = new Blob([text], { type: 'text/plain' });
    const form = new FormData();
    form.append('chat_id', TELEGRAM_CHAT_ID);
    form.append('document', blob, 'Sirius_Output.txt');
    form.append('caption', `📄 Kết quả Gemini — ${text.length} ký tự`);
    try {
        const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendDocument`,
            { method: 'POST', body: form });
        console.log(res.ok ? '[BG] Telegram OK' : '[BG] Telegram lỗi: ' + await res.text());
    } catch (e) { console.error('[BG] Lỗi Telegram:', e); }
}

async function sendToBridge(text) {
    try {
        const res = await fetch(`${BRIDGE_URL}/result`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'ngrok-skip-browser-warning': 'true' },
            body: JSON.stringify({ result: text, length: text.length })
        });
        console.log(res.ok ? '[BG] Bridge OK' : '[BG] Bridge lỗi: ' + await res.text());
    } catch (e) { console.error('[BG] Lỗi Bridge:', e); }
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

startLongPolling();