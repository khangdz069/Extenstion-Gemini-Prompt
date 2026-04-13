document.getElementById('sendBtn').addEventListener('click', async () => {
    const text = document.getElementById('promptInput').value;
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

    if (tab && tab.url.includes("gemini.google.com")) {
        
        // --- 1. Lắng nghe và Đóng gói File gửi Telegram ---
        const messageListener = async (request) => {
            if (request.action === "DONE_GEMINI") {
                const BOT_TOKEN = '8063358037:AAE8c9OqmZL6tUdBqELFjzqyRcjjtI4Lx_s';
                const CHAT_ID = '8309748763';
                const fullText = request.data;
                
                try {
                    console.log(`Đang đóng gói ${fullText.length} ký tự thành file .txt...`);
                    
                    // Tạo file ảo trong RAM (Blob)
                    const blob = new Blob([fullText], { type: 'text/plain' });
                    
                    // Dùng FormData để đính kèm file
                    const formData = new FormData();
                    formData.append('chat_id', CHAT_ID);
                    formData.append('document', blob, 'Sirius_Content.txt'); // Tên file hiển thị trên Telegram
                    formData.append('caption', '🚀 Bài viết siêu dài từ Gemini đã được đóng gói an toàn!');

                    // Gọi API sendDocument thay vì sendMessage
                    const response = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendDocument`, {
                        method: 'POST',
                        body: formData
                    });

                    if (response.ok) {
                        alert("🎉 HOÀN HẢO! Đã đóng gói thành File .txt và gửi Telegram thành công!");
                    } else {
                        const errorText = await response.text();
                        alert("Lỗi Telegram API: " + errorText);
                    }
                } catch (err) {
                    alert("Lỗi khi kết nối gửi Telegram: " + err);
                }

                chrome.runtime.onMessage.removeListener(messageListener);
            }
        };
        chrome.runtime.onMessage.addListener(messageListener);

        // --- 2. Tiêm code vào trang Web (Thuật toán Length Check) ---
        chrome.scripting.executeScript({
            target: { tabId: tab.id },
            func: (msg) => {
                console.log("=== HỆ THỐNG BẮT ĐẦU CHẠY ===");

                const editor = document.querySelector('div[role="textbox"]') || 
                               document.querySelector('.rich-textarea') || 
                               document.querySelector('text-area');
                
                if (!editor) return alert("❌ Lỗi: Không tìm thấy ô nhập liệu của Gemini!");

                // Dán chữ
                editor.focus();
                editor.innerHTML = ''; 
                const p = document.createElement('p');
                p.innerText = msg;
                editor.appendChild(p);
                editor.dispatchEvent(new Event('input', { bubbles: true, composed: true }));

                setTimeout(() => {
                    // Bấm gửi
                    const btn = document.querySelector('button[jsname="V67oZd"]') || 
                                document.querySelector('button[aria-label*="Send"]');
                    if (btn && !btn.disabled) btn.click();
                    else editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

                    // Quét độ dài văn bản
                    let lastLength = 0;
                    let stableCount = 0;
                    
                    setTimeout(() => {
                        const timer = setInterval(() => {
                            const res = document.querySelectorAll('.message-content, div[data-message-author-role="assistant"], model-response');
                            
                            if (res.length > 0) {
                                const content = res[res.length - 1].innerText.trim();
                                const currentLength = content.length;
                                
                                console.log(`Đang lấy dữ liệu... Độ dài: ${currentLength} ký tự.`);

                                if (currentLength > 0) {
                                    if (currentLength === lastLength) {
                                        stableCount++;
                                        if (stableCount >= 3) {
                                            clearInterval(timer);
                                            console.log("✅ AI đã gõ xong 100%. Đang gửi cục data về Extension...");
                                            
                                            // Tự động Copy vào máy tính (dành cho Khang muốn dán nhanh)
                                            navigator.clipboard.writeText(content);
                                            
                                            // Bắn nguyên cục Text về Extension để đóng gói
                                            chrome.runtime.sendMessage({ action: "DONE_GEMINI", data: content });
                                        }
                                    } else {
                                        lastLength = currentLength;
                                        stableCount = 0; 
                                    }
                                }
                            }
                        }, 1000); // Mỗi giây quét 1 lần
                    }, 3000); // Cho AI 3 giây đầu để suy nghĩ
                }, 1000);
            },
            args: [text]
        });
    } else {
        alert("Vui lòng mở tab Gemini trước khi chạy!");
    }
});