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
    res.end('<h2 style="font-family:sans-serif;text-align:center;margin-top:50px;">✅ Bot de WhatsApp conectado (Modo solo urgencias)</h2>');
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

// 2. Configuración de Gemini (Solo responde a urgencias)
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

async function evaluarYResponder(mensajeUsuario) {
  try {
    const response = await ai.models.generateContent({
      model: 'gemini-3.5-flash-lite',
      contents: mensajeUsuario,
      config: {
        systemInstruction:
          'Eres un filtro automático para los mensajes de WhatsApp de Sebastian. Tu ÚNICA tarea es decidir si el mensaje es urgente o si alguien lo necesita con apuro (ejemplos: "es urgente", "necesito que vengas", "contesta", "emergencia", "te necesito ya", "estoy de apuro", "llámame"). ' +
          'Si el mensaje ES urgente o alguien lo necesita con apuro, responde brevemente (1 línea) diciendo que por el momento Sebastian no está disponible pero apenas pueda se comunica. ' +
          'Si NO es urgente (saludos, plática normal, memes, preguntas casuales, "hola", "qué tal", "mañana nos vemos"), responde ÚNICAMENTE la palabra exacta: IGNORAR'
      }
    });

    const textoRespuesta = response.text?.trim();
    if (!textoRespuesta || textoRespuesta.toUpperCase().includes('IGNORAR')) {
      return null;
    }
    return textoRespuesta;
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
      console.log('✅ Bot conectado en modo solo urgencias!');
    }
  });

  // Agrupar mensajes seguidos antes de evaluar
  const buffers = new Map();
  const temporizadores = new Map();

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

      if (!buffers.has(remoteJid)) {
        buffers.set(remoteJid, []);
      }
      buffers.get(remoteJid).push(texto);

      if (temporizadores.has(remoteJid)) {
        clearTimeout(temporizadores.get(remoteJid));
      }

      const timer = setTimeout(async () => {
        const mensajesJuntos = buffers.get(remoteJid).join(' ');
        buffers.delete(remoteJid);
        temporizadores.delete(remoteJid);

        console.log(`Evaluando mensaje de ${remoteJid}: ${mensajesJuntos}`);
        const respuesta = await evaluarYResponder(mensajesJuntos);

        if (respuesta) {
          await sock.sendMessage(remoteJid, { text: respuesta });
          console.log(`Urgencia detectada. Respuesta enviada: ${respuesta}`);
        } else {
          console.log('No es urgente, mensaje ignorado.');
        }
      }, 5000);

      temporizadores.set(remoteJid, timer);
    }
  });
}

iniciarBot();
