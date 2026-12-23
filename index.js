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
// 2. Configuración de Gemini con memoria por chat
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

// Guarda los últimos mensajes de cada contacto en memoria
const historiales = new Map();

async function generarRespuesta(remoteJid, mensajeUsuario) {
  try {
    if (!historiales.has(remoteJid)) {
      historiales.set(remoteJid, []);
    }
    const historial = historiales.get(remoteJid);

    // Agregar lo que escribió la otra persona
    historial.push({ role: 'user', parts: [{ text: mensajeUsuario }] });

    // Mantener solo los últimos 10 mensajes para no gastar cuota ni confundir al modelo
    if (historial.length > 10) {
      historial.splice(0, historial.length - 10);
    }

    const response = await ai.models.generateContent({
      model: 'gemini-3.5-flash-lite',
      contents: historial,
      config: {
        systemInstruction:
          'Responde los mensajes de WhatsApp de Sebastian de forma natural, relajada y breve en español (máximo 1 o 2 líneas), como una persona real chateando con amigos o conocidos. Sigue el hilo de la conversación. NUNCA saludes diciendo "¿en qué puedo ayudarte hoy?" ni actúes como servicio al cliente ni inventes servicios o ventas.'
      }
    });

    const textoRespuesta = response.text?.trim();
    if (textoRespuesta) {
      historial.push({ role: 'model', parts: [{ text: textoRespuesta }] });
      return textoRespuesta;
    }
    return null;
  } catch (err) {
    console.error('Error con Gemini:', err);
    return null;
  }
}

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
      const respuesta = await generarRespuesta(remoteJid, texto);

      if (respuesta) {
        await sock.sendMessage(remoteJid, { text: respuesta });
        console.log(`Respuesta enviada: ${respuesta}`);
      }
    }
  });
}

iniciarBot();