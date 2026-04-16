const BRIDGE_URL = 'http://localhost:3000'; // Đổi thành URL Ngrok nếu chạy từ xa
const TELEGRAM_TOKEN = '8063358037:AAE8c9OqmZL6tUdBqELFjzqyRcjjtI4Lx_s';
const TELEGRAM_CHAT_ID = '8309748763';

// ─── Long-polling: Nhận lệnh từ Bridge, tiêm vào Gemini ──────────────────────
async function startLongPolling() {
    while (true) {
        try {
            const response = await fetch(`${BRIDGE_URL}/wait-command`, {
                headers: { 'ngrok-skip-browser-warning': 'true' }
            });
            const data = await response.json();

            if (data && data.prompt) {
                console.log('[BG] Nhận lệnh, đang tìm tab Gemini...');
                const geminiTabs = await chrome.tabs.query({ url: 'https://gemini.google.com/*' });

                if (geminiTabs.length > 0) {
                    const geminiTab = geminiTabs[0];

                    // Lưu lại tab + window đang active của người dùng
                    const [currentTab] = await chrome.tabs.query({ active: true, currentWindow: true });
                    const currentWindowId = currentTab?.windowId;

                    // Flash-focus: switch sang tab Gemini trong đúng 1 giây
                    await chrome.tabs.update(geminiTab.id, { active: true });
                    await chrome.windows.update(geminiTab.windowId, { focused: true });

                    // Đợi tab render xong rồi mới tiêm (quan trọng!)
                    await sleep(800);

                    chrome.scripting.executeScript({
                        target: { tabId: geminiTab.id },
                        func: injectAndWait,
                        args: [data.prompt]
                    });

                    // Trả focus về tab cũ sau 1.5s (sau khi insertText đã chạy xong)
                    await sleep(1500);
                    if (currentTab) {
                        await chrome.tabs.update(currentTab.id, { active: true });
                        if (currentWindowId) {
                            await chrome.windows.update(currentWindowId, { focused: true });
                        }
                    }
                } else {
                    console.warn('[BG] Không tìm thấy tab Gemini đang mở!');
                }
            }
        } catch (err) {
            console.warn('[BG] Lỗi kết nối Bridge, thử lại sau 5s:', err.message);
            await sleep(5000);
        }
    }
}

// ─── Nhận kết quả từ content script (tránh CSP) ──────────────────────────────
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === 'GEMINI_DONE') {
        console.log(`[BG] Nhận kết quả (${request.data.length} ký tự), đang gửi...`);

        // Chạy song song: gửi Telegram + gửi về Bridge cho n8n
        Promise.all([
            sendToTelegram(request.data),
            sendToBridge(request.data)
        ]).then(() => {
            console.log('[BG] Đã hoàn tất gửi Telegram + Bridge!');
        });

        sendResponse({ ok: true });
    }
    return true;
});

// ─── Gửi file .txt về Telegram ────────────────────────────────────────────────
async function sendToTelegram(textContent) {
    const blob = new Blob([textContent], { type: 'text/plain' });
    const formData = new FormData();
    formData.append('chat_id', TELEGRAM_CHAT_ID);
    formData.append('document', blob, 'Sirius_Output.txt');
    formData.append('caption', `📄 Kết quả Gemini (${textContent.length} ký tự)`);

    try {
        const res = await fetch(
            `https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendDocument`,
            { method: 'POST', body: formData }
        );
        if (res.ok) console.log('[BG] Telegram: gửi thành công!');
        else console.error('[BG] Telegram lỗi:', await res.text());
    } catch (err) {
        console.error('[BG] Lỗi gửi Telegram:', err);
    }
}

// ─── Gửi kết quả về Bridge để Bridge trả cho n8n ─────────────────────────────
async function sendToBridge(textContent) {
    try {
        const res = await fetch(`${BRIDGE_URL}/result`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'ngrok-skip-browser-warning': 'true'
            },
            body: JSON.stringify({ result: textContent, length: textContent.length })
        });
        if (res.ok) console.log('[BG] Bridge /result: OK');
        else console.error('[BG] Bridge lỗi:', await res.text());
    } catch (err) {
        console.error('[BG] Lỗi gửi Bridge:', err);
    }
}

// ─── Helper ───────────────────────────────────────────────────────────────────
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// ─── Khởi động ────────────────────────────────────────────────────────────────
startLongPolling();

// ─── Script tiêm vào tab Gemini ───────────────────────────────────────────────
// (Hàm này chạy trong context của trang Gemini, không dùng được biến ngoài)
function injectAndWait(promptText) {
    console.log('[Inject] Bắt đầu xử lý prompt...');

    const editor = document.querySelector('div[role="textbox"]');
    if (!editor) {
        console.error('[Inject] Không tìm thấy ô nhập liệu!');
        return;
    }

    // Dán nội dung (không dùng clipboard vì cần user focus)
    editor.focus();
    document.execCommand('selectAll', false, null);
    document.execCommand('delete', false, null);
    document.execCommand('insertText', false, promptText);
    editor.dispatchEvent(new Event('input', { bubbles: true }));

    // Bấm gửi sau 1s (để Gemini kích hoạt nút Send)
    setTimeout(() => {
        const sendBtn = document.querySelector('button[jsname="V67oZd"]') ||
                        document.querySelector('button[aria-label*="Send"]');

        if (sendBtn && !sendBtn.disabled) {
            sendBtn.click();
            console.log('[Inject] Đã click nút Send!');
        } else {
            editor.dispatchEvent(new KeyboardEvent('keydown', {
                key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true
            }));
            console.log('[Inject] Đã gửi bằng Enter!');
        }

        // Bắt đầu thuật toán stableCount sau 3s (cho Gemini "suy nghĩ")
        setTimeout(() => {
            let lastLength = 0;
            let stableCount = 0;

            const timer = setInterval(() => {
                // Gemini đang gõ? Nếu có nút Stop → chưa xong
                const isTyping = document.querySelector('button[aria-label*="Stop"]');

                // Lấy response cuối cùng
                const responses = document.querySelectorAll(
                    '.model-response-text, .response-content, [data-message-author-role="model"]'
                );

                if (responses.length === 0) return;

                const content = responses[responses.length - 1].innerText.trim();
                const currentLength = content.length;

                console.log(`[Inject] Độ dài: ${currentLength}, stable: ${stableCount}, isTyping: ${!!isTyping}`);

                if (currentLength > 0) {
                    if (currentLength === lastLength && !isTyping) {
                        stableCount++;
                        if (stableCount >= 3) {
                            clearInterval(timer);
                            console.log('[Inject] Gemini xong! Đang gửi về background...');

                            // Gửi về background.js qua sendMessage (tránh CSP)
                            chrome.runtime.sendMessage({
                                action: 'GEMINI_DONE',
                                data: content
                            });
                        }
                    } else {
                        lastLength = currentLength;
                        stableCount = 0;
                    }
                }
            }, 1500); // Quét mỗi 1.5s
        }, 3000);

    }, 1000);
}