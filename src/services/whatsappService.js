// src/services/whatsappService.js
const sendWhatsApp = async (phone, message) => {
  // ⚠️ REAL WORLD: You would use Twilio or Meta API here.
  // Example Twilio: client.messages.create({ from: 'whatsapp:+14155238886', to: `whatsapp:${phone}`, body: message })
  
  console.log("==========================================");
  console.log("📱 WHATSAPP NOTIFICATION SENT");
  console.log(`TO: ${phone}`);
  console.log(`MSG: ${message}`);
  console.log("==========================================");
  return true;
};

module.exports = { sendWhatsApp };