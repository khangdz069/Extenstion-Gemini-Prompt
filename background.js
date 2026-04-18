const BRIDGE_URL = 'http://localhost:3000';
const TELEGRAM_TOKEN = '8063358037:AAE8c9OqmZL6tUdBqELFjzqyRcjjtI4Lx_s';
const TELEGRAM_CHAT_ID = '8309748763';

// ── KeepAlive ─────────────────────────────────────────────────────────────────
chrome.alarms.create('keepAlive', { periodInMinutes: 0.4 });
chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === 'keepAlive' && !globalThis._pollingActive) {
        console.log('[BG] SW hồi sinh, restart polling...');
        startLongPolling();
    }
});

// ── Long-polling ──────────────────────────────────────────────────────────────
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
                console.log('[BG] Nhận lệnh!');
                await handlePrompt(data.prompt);
            }
        } catch (err) {
            console.warn('[BG] Lỗi Bridge, thử lại sau 5s:', err.message);
            await sleep(5000);
        }
    }
}

// ── Xử lý prompt ──────────────────────────────────────────────────────────────
async function handlePrompt(promptText) {
    const tabs = await chrome.tabs.query({ url: 'https://gemini.google.com/*' });
    if (!tabs.length) { console.error('[BG] Không thấy tab Gemini!'); return; }
    const tabId = tabs[0].id;

    console.log('[BG] Attach debugger vào tab Gemini...');
    await attachDebugger(tabId);

    try {
        // ═══════════════════════════════════════════════════════════════════════
        // FIX TRIỆT ĐỂ CHẠY NGẦM 100% - KHÔNG CẦN CLICK TAB
        //
        // Nguyên nhân tại sao code cũ cần phải click tab:
        //   Gemini check document.visibilityState === 'hidden' để PAUSE
        //   streaming renderer → response bị buffer trong memory, không
        //   flush ra DOM → poll của SW đọc DOM thấy trống.
        //   Khi user click tab → visibilitychange fire → Gemini flush.
        //
        // Giải pháp: 3 layer lừa Gemini
        //   Layer 1: CDP Emulation.setFocusEmulationEnabled → page nghĩ đang focused
        //   Layer 2: CDP Page.setWebLifecycleState 'active' → không bị freeze
        //   Layer 3: Override document.hidden + visibilityState trong MAIN world
        //            (isolated world KHÔNG reach tới code Gemini)
        // ═══════════════════════════════════════════════════════════════════════

        // Layer 1: Focus emulation
        await dbSend(tabId, 'Emulation.setFocusEmulationEnabled', { enabled: true });

        // Layer 2: Lifecycle active
        await dbSend(tabId, 'Page.enable');
        try {
            await dbSend(tabId, 'Page.setWebLifecycleState', { state: 'active' });
        } catch (e) {
            console.warn('[BG] setWebLifecycleState không khả dụng:', e.message);
        }

        // Layer 3: Patch Page Visibility API trong MAIN world
        await chrome.scripting.executeScript({
            target: { tabId },
            world: 'MAIN',
            func: () => {
                if (window.__visibilityPatched) return;
                window.__visibilityPatched = true;

                // Override getter để luôn trả về visible
                const defineHidden = (obj, propHidden, propState) => {
                    try {
                        Object.defineProperty(obj, propHidden, {
                            configurable: true, get: () => false
                        });
                        Object.defineProperty(obj, propState, {
                            configurable: true, get: () => 'visible'
                        });
                    } catch (_) {}
                };
                defineHidden(document, 'hidden', 'visibilityState');
                defineHidden(document, 'webkitHidden', 'webkitVisibilityState');

                // Chặn Gemini đăng ký listener 'visibilitychange'
                // (backup phòng khi Gemini vẫn bám vào event thật)
                const origAdd = EventTarget.prototype.addEventListener;
                EventTarget.prototype.addEventListener = function (type, fn, opts) {
                    if (type === 'visibilitychange' || type === 'webkitvisibilitychange') {
                        // Bọc fn lại: chỉ gọi khi document.visibilityState === 'visible'
                        // Vì getter đã trả 'visible' → fn sẽ luôn thấy tab đang visible
                        return origAdd.call(this, type, function (e) {
                            try { fn.call(this, e); } catch (_) {}
                        }, opts);
                    }
                    return origAdd.call(this, type, fn, opts);
                };

                // Chặn window blur/focus events (Gemini có thể cũng pause theo focus)
                const blockBlur = e => e.stopImmediatePropagation();
                window.addEventListener('blur', blockBlur, true);

                // Fire 1 event visibilitychange GIẢ để Gemini reset state nội bộ
                // → nếu Gemini đang buffer response, nó sẽ flush ngay
                document.dispatchEvent(new Event('visibilitychange'));

                // Force requestAnimationFrame chạy ngay cả khi tab hidden
                // (normally rAF sẽ bị throttle về 1Hz, nhưng với debugger attach thì OK)
                console.log('[PATCH] Visibility API đã override → tab coi như luôn visible');
            }
        });

        // Bước 1: Focus textbox + xóa nội dung cũ
        await scriptExec(tabId, () => {
            const ed = document.querySelector('div[role="textbox"]');
            if (ed) { ed.focus(); ed.innerHTML = ''; }
        });
        await sleep(300);

        // Bước 2: Insert text qua CDP (không cần OS focus)
        await dbSend(tabId, 'Input.insertText', { text: promptText });
        await sleep(300);

        // Bước 3: Trigger input event để Gemini enable nút Send
        await scriptExec(tabId, () => {
            const ed = document.querySelector('div[role="textbox"]');
            if (ed) ed.dispatchEvent(new InputEvent('input', {
                inputType: 'insertText', bubbles: true, composed: true
            }));
        });
        await sleep(1000);

        // Bước 4: Click Send
        await scriptExec(tabId, () => {
            const btn = document.querySelector('button[jsname="V67oZd"]') ||
                        document.querySelector('button[aria-label*="Send"]') ||
                        document.querySelector('button[aria-label*="send"]');
            if (btn && !btn.disabled) {
                btn.click();
                console.log('[Fill] Click Send OK');
            } else {
                const ed = document.querySelector('div[role="textbox"]');
                if (ed) ed.dispatchEvent(new KeyboardEvent('keydown', {
                    key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true
                }));
                console.log('[Fill] Fallback Enter');
            }
        });

        // Bước 5: Poll DOM từ SW
        console.log('[BG] Chờ Gemini bắt đầu sinh text...');
        await sleep(5000);

        let lastLen = 0, stableCount = 0, waited = 0;
        const MAX_WAIT = 600000; // 10 phút

        while (waited < MAX_WAIT) {
            await sleep(2000);
            waited += 2000;

            // Mỗi vòng poll, fire lại visibilitychange để Gemini flush buffer
            // (phòng khi Gemini có logic internal pause riêng)
            try {
                await chrome.scripting.executeScript({
                    target: { tabId },
                    world: 'MAIN',
                    func: () => {
                        document.dispatchEvent(new Event('visibilitychange'));
                    }
                });
            } catch (_) {}

            let result;
            try {
                const inj = await scriptExec(tabId, () => {
                    const isTyping = !!document.querySelector('button[aria-label*="Stop"]');
                    const sels = [
                        'model-response', '.model-response-text',
                        'message-content', '[data-message-author-role="model"]',
                        '.response-content'
                    ];
                    let last = null;
                    for (const s of sels) {
                        const els = document.querySelectorAll(s);
                        if (els.length) last = els[els.length - 1];
                    }
                    return { text: last ? last.innerText.trim() : '', isTyping };
                });
                result = inj[0]?.result;
            } catch (e) {
                console.warn('[Poll] executeScript lỗi:', e.message);
                continue;
            }

            const len = result?.text?.length || 0;
            console.log(`[Poll] len=${len} stable=${stableCount} typing=${result?.isTyping}`);

            if (len > 50) {
                if (len === lastLen && !result.isTyping) {
                    stableCount++;
                    if (stableCount >= 4) {
                        console.log('[Poll] Gemini xong! Gửi kết quả...');
                        await Promise.all([
                            sendToTelegram(result.text),
                            sendToBridge(result.text)
                        ]);
                        console.log('[BG] Hoàn tất!');
                        break;
                    }
                } else {
                    lastLen = len;
                    stableCount = 0;
                }
            }
        }

    } finally {
        // Tắt focus emulation + detach
        try { await dbSend(tabId, 'Emulation.setFocusEmulationEnabled', { enabled: false }); } catch (_) {}
        await detachDebugger(tabId).catch(() => {});
        console.log('[BG] Debugger detached.');
    }
}

// ── Telegram ──────────────────────────────────────────────────────────────────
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

// ── Bridge → n8n ──────────────────────────────────────────────────────────────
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

// ── Debugger helpers ──────────────────────────────────────────────────────────
function attachDebugger(tabId) {
    return new Promise((resolve, reject) => {
        chrome.debugger.attach({ tabId }, '1.3', () => {
            if (chrome.runtime.lastError) {
                const msg = chrome.runtime.lastError.message || '';
                msg.includes('already attached') ? resolve() : reject(new Error(msg));
            } else resolve();
        });
    });
}

function detachDebugger(tabId) {
    return new Promise(resolve => chrome.debugger.detach({ tabId }, resolve));
}

function dbSend(tabId, method, params = {}) {
    return new Promise((resolve, reject) => {
        chrome.debugger.sendCommand({ tabId }, method, params, result => {
            chrome.runtime.lastError
                ? reject(new Error(chrome.runtime.lastError.message))
                : resolve(result);
        });
    });
}

function scriptExec(tabId, func, args = []) {
    return chrome.scripting.executeScript({ target: { tabId }, func, args });
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

startLongPolling();