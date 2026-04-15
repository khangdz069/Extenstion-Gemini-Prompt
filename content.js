const TELEGRAM_TOKEN = '8063358037:AAE8c9OqmZL6tUdBqELFjzqyRcjjtI4Lx_s';
const CHAT_ID = '8309748763';

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "START_PROCESS") {
    console.log("Tiến hành gửi prompt...");
    automateGemini(request.text);
  }
  return true;
});

async function automateGemini(promptText) {
  const editor = document.querySelector('div[role="textbox"]');
  if (!editor) return alert("Không tìm thấy ô nhập liệu!");

  editor.focus();
  
  // Xóa nội dung cũ và nhập văn bản mới một cách sạch sẽ
  document.execCommand('selectAll', false, null);
  document.execCommand('delete', false, null);
  document.execCommand('insertText', false, promptText);

  // Kích hoạt sự kiện input để hệ thống nhận diện có thay đổi
  editor.dispatchEvent(new Event('input', { bubbles: true }));

  // Đợi một chút để UI cập nhật trạng thái
  setTimeout(() => {
    // Tìm nút gửi
    const sendButton = document.querySelector('button[jsname="V67oZd"]') || 
                       document.querySelector('button[aria-label*="Send"]');

    if (sendButton && !sendButton.disabled) {
      sendButton.click();
      console.log("Đã click nút gửi!");
    } else {
      // Nếu nút bị disable, giả lập nhấn phím Enter (phương án mạnh nhất)
      const enterEvent = new KeyboardEvent('keydown', {
        key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true
      });
      editor.dispatchEvent(enterEvent);
      console.log("Đã gửi bằng phím Enter!");
    }
    
    // Bắt đầu quét kết quả để gửi sang Telegram
    waitForResponse();
  }, 600);
}

function waitForResponse() {
  const checkInterval = setInterval(() => {
    // Kiểm tra xem Gemini đã ngừng trả lời chưa (nút 'Stop' biến mất)
    const isTyping = document.querySelector('button[aria-label*="Stop"]');
    if (!isTyping) {
      clearInterval(checkInterval);
      
      // Lấy câu trả lời cuối cùng
      const responses = document.querySelectorAll('.model-response-text');
      if (responses.length > 0) {
        const lastResponse = responses[responses.length - 1].innerText;
        sendToTelegram(lastResponse);
      }
    }
  }, 2000);
}

function sendToTelegram(text) {
  fetch(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: CHAT_ID, text: text })
  }).then(() => console.log("Đã bắn tin nhắn về Telegram!"));
}

// Hàm này tự động chạy để canh khi nào Gemini trả lời xong
function watchGemini() {
    setInterval(() => {
        const isTyping = document.querySelector('button[aria-label*="Stop"]');
        const responses = document.querySelectorAll('.model-response-text');
        
        // Nếu không còn đang gõ và có câu trả lời
        if (!isTyping && responses.length > 0) {
            const lastResponse = responses[responses.length - 1].innerText;
            
            // Tránh gửi lặp lại cùng một câu trả lời
            if (window.lastSentResponse !== lastResponse) {
                window.lastSentResponse = lastResponse;
                
                fetch(`https://api.telegram.org/bot8063358037:AAE8c9OqmZL6tUdBqELFjzqyRcjjtI4Lx_s/sendMessage`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ 
                        chat_id: '8309748763', 
                        text: lastResponse 
                    })
                });
            }
        }
    }, 3000);
}

watchGemini();

// content.js
function watchGeminiAndSendFile() {
    const checkInterval = setInterval(() => {
        // 1. Kiểm tra xem Gemini còn đang gõ không
        const isTyping = document.querySelector('button[aria-label*="Stop"]');
        const responses = document.querySelectorAll('.model-response-text');

        if (!isTyping && responses.length > 0) {
            const lastResponse = responses[responses.length - 1].innerText.trim();

            // Tránh gửi lại nội dung cũ
            if (lastResponse && window.lastSentContent !== lastResponse) {
                window.lastSentContent = lastResponse;
                console.log("Đang đóng gói file .txt để gửi Telegram...");
                
                sendDocumentToTelegram(lastResponse);
            }
        }
    }, 3000);
}

async function sendDocumentToTelegram(textContent) {
    const BOT_TOKEN = '8063358037:AAE8c9OqmZL6tUdBqELFjzqyRcjjtI4Lx_s';
    const CHAT_ID = '8309748763';
    
    // Tạo file ảo (Blob) trực tiếp trong trình duyệt
    const blob = new Blob([textContent], { type: 'text/plain' });
    const formData = new FormData();
    formData.append('chat_id', CHAT_ID);
    formData.append('document', blob, 'Sirius_Horror_Script.txt');
    formData.append('caption', '🎬 Kịch bản kinh dị đã được đóng gói thành công!');

    try {
        const response = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendDocument`, {
            method: 'POST',
            body: formData
        });

        if (response.ok) {
            console.log("✅ Đã gửi file .txt về Telegram!");
        } else {
            console.error("❌ Lỗi Telegram API:", await response.text());
        }
    } catch (err) {
        console.error("❌ Lỗi kết nối gửi file:", err);
    }
}

// Chạy hàm quét ngay khi trang được load
watchGeminiAndSendFile();