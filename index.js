import http from 'http';
import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion
} from '@whiskeysockets/baileys';
import { GoogleGenAI } from '@google/genai';
import pino from 'pino';
import qrcode from 'qrcode-terminal';

// 1. Mini servidor HTTP para que Render no cierre el servicio
const PORT = process.env.PORT || 3000;
http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end('Bot de WhatsApp activo!');
}).listen(PORT, () => console.log(`Servidor web escuchando en puerto ${PORT}`));

// 2. Configuración de Gemini
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

async function generarRespuesta(mensajeUsuario) {
  try {
    const response = await ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: mensajeUsuario,
      config: {
        systemInstruction:
          'Eres un asistente automático de WhatsApp. Responde siempre en español, de forma muy breve, clara y amable (máximo 2 o 3 líneas).'
      }
    });
    return response.text || 'Recibí tu mensaje, en un momento te respondo.';
  } catch (err) {
    console.error('Error con Gemini:', err);
    return null;
  }
}

// 3. Conexión a WhatsApp
async function iniciarBot() {
  const { state, saveCreds } = await useMultiFileAuthState('auth_info');
  const { version } = await fetchLatestBaileysVersion();

  const sock = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: 'silent' }),
    browser: ['Bot Render', 'Chrome', '1.0.0']
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      console.log('\n--- ESCANEA ESTE CÓDIGO QR EN WHATSAPP ---');
      qrcode.generate(qr, { small: true });
    }

    if (connection === 'close') {
      const shouldReconnect =
        lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
      console.log('Conexión cerrada. Reconectando:', shouldReconnect);
      if (shouldReconnect) iniciarBot();
    } else if (connection === 'open') {
      console.log('✅ Bot conectado a WhatsApp correctamente!');
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;

    for (const msg of messages) {
      // Ignorar mensajes propios, estados y grupos (para evitar spam)
      if (msg.key.fromMe) continue;
      const remoteJid = msg.key.remoteJid;
      if (!remoteJid || remoteJid.includes('@g.us') || remoteJid === 'status@broadcast') continue;

      const texto =
        msg.message?.conversation ||
        msg.message?.extendedTextMessage?.text;

      if (!texto) continue;

      console.log(`Mensaje recibido de ${remoteJid}: ${texto}`);
      const respuesta = await generarRespuesta(texto);

      if (respuesta) {
        await sock.sendMessage(remoteJid, { text: respuesta });
        console.log(`Respuesta enviada: ${respuesta}`);
      }
    }
  });
}

iniciarBot();