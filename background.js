async function startLongPolling() {
    while (true) {
        try {
            // Đợi lệnh từ Bridge
            const response = await fetch('http://localhost:3000/wait-command');
            const data = await response.json();

            if (data && data.prompt) {
                const tabs = await chrome.tabs.query({ url: "https://gemini.google.com/*" });
                if (tabs.length > 0) {
                    chrome.scripting.executeScript({
                        target: { tabId: tabs[0].id },
                        func: autoFillAndSend,
                        args: [data.prompt]
                    });
                }
            }
        } catch (err) {
            // Nếu server chưa bật hoặc lỗi, đợi 5s rồi thử lại
            await new Promise(r => setTimeout(r, 5000));
        }
    }
}

function autoFillAndSend(text) {
    const editor = document.querySelector('div[role="textbox"]');
    if (editor) {
        editor.focus();
        // Xóa nội dung cũ một cách sạch sẽ
        document.execCommand('selectAll', false, null);
        document.execCommand('delete', false, null);
        
        // Dán nội dung mới
        document.execCommand('insertText', false, text);
        
        // Kích hoạt sự kiện input để Gemini biết có chữ mới
        editor.dispatchEvent(new Event('input', { bubbles: true }));

        setTimeout(() => {
            // Cách 1: Tìm và click nút gửi
            const sendBtn = document.querySelector('button[jsname="V67oZd"]') || 
                            document.querySelector('button[aria-label*="Send"]');
            
            if (sendBtn && !sendBtn.disabled) {
                sendBtn.click();
            } else {
                // Cách 2: Nếu nút bị disable, ép nhấn Enter bằng KeyboardEvent
                const enterEvent = new KeyboardEvent('keydown', {
                    key: 'Enter',
                    code: 'Enter',
                    keyCode: 13,
                    which: 13,
                    bubbles: true,
                    cancelable: true
                });
                editor.dispatchEvent(enterEvent);
            }
        }, 1000); // Đợi 1s cho UI cập nhật trạng thái nút
    }
}

startLongPolling();

