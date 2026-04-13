const TELEGRAM_TOKEN = 'YOUR_BOT_TOKEN';
const CHAT_ID = 'YOUR_CHAT_ID';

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