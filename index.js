import http from 'http';
import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion
} from '@whiskeysockets/baileys';
import { GoogleGenAI } from '@google/genai';
import pino from 'pino';

let ultimoQR = null;
let conectado = false;

// 1. Página web que muestra el QR limpio
const PORT = process.env.PORT || 3000;
http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  if (conectado) {
    res.end('<h2 style="font-family:sans-serif;text-align:center;margin-top:50px;">✅ Bot de WhatsApp conectado y activo!</h2>');
  } else if (ultimoQR) {
    const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=320x320&data=${encodeURIComponent(ultimoQR)}`;
    res.end(`
      <div style="text-align:center;font-family:sans-serif;padding:40px;">
        <h2>Escanea este QR en WhatsApp</h2>
        <img src="${qrUrl}" alt="QR WhatsApp" style="border:1px solid #ccc;padding:10px;border-radius:8px;" />
        <p>Si dice expirado, recarga esta página (F5) en unos segundos.</p>
      </div>
    `);
  } else {
    res.end('<h2 style="font-family:sans-serif;text-align:center;margin-top:50px;">Generando código QR... recarga esta página en 5 segundos.</h2>');
  }
}).listen(PORT, () => console.log(`Servidor web escuchando en puerto ${PORT}`));

// 2. Configuración de Gemini
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

async function generarRespuesta(mensajeUsuario) {
  try {
    const response = await ai.models.generateContent({
      model: 'gemini-3.5-flash-lite',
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
      ultimoQR = qr;
      conectado = false;
      console.log('Nuevo QR listo! Abre la URL de tu servicio en Render para escanearlo.');
    }

    if (connection === 'close') {
      conectado = false;
      const shouldReconnect =
        lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
      console.log('Conexión cerrada. Reconectando:', shouldReconnect);
      if (shouldReconnect) iniciarBot();
    } else if (connection === 'open') {
      conectado = true;
      ultimoQR = null;
      console.log('✅ Bot conectado a WhatsApp correctamente!');
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;

    for (const msg of messages) {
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