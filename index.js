import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import makeWASocket, {
  DisconnectReason,
  useMultiFileAuthState
} from 'baileys';
import { GoogleGenAI } from '@google/genai';
import pino from 'pino';

const BOT_NAME = process.env.BOT_NAME || 'MADO PERSONAL AI';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const SESSION_DIR = process.env.SESSION_DIR || './session';
const DATA_FILE = process.env.DATA_FILE || './data/conversations.json';
const PHONE_NUMBER = (process.env.PAIRING_NUMBER || '').replace(/\D/g, '');

if (!process.env.GEMINI_API_KEY) {
  console.error('Configuration error: GEMINI_API_KEY is missing.');
  process.exit(1);
}

if (!PHONE_NUMBER) {
  console.error('Configuration error: PAIRING_NUMBER is missing (international format, digits only).');
  process.exit(1);
}

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
const logger = pino({ level: process.env.LOG_LEVEL || 'silent' });

fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
fs.mkdirSync(SESSION_DIR, { recursive: true });

function loadConversations() {
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch {
    return {};
  }
}

let conversations = loadConversations();

function saveConversations() {
  const temporaryFile = DATA_FILE + '.tmp';
  fs.writeFileSync(temporaryFile, JSON.stringify(conversations, null, 2));
  fs.renameSync(temporaryFile, DATA_FILE);
}

function getMessageText(message) {
  if (!message) return '';
  return (
    message.conversation ||
    message.extendedTextMessage?.text ||
    message.imageMessage?.caption ||
    message.videoMessage?.caption ||
    message.documentMessage?.caption ||
    message.buttonsResponseMessage?.selectedDisplayText ||
    message.listResponseMessage?.title ||
    message.templateButtonReplyMessage?.selectedDisplayText ||
    ''
  ).trim();
}

function isMentioned(message, sock) {
  const context = message.message?.extendedTextMessage?.contextInfo;
  const mentioned = context?.mentionedJid || [];
  const botIds = [
    sock.user?.id,
    sock.user?.lid
  ].filter(Boolean).map(id => id.split(':')[0]);

  return mentioned.some(jid => {
    const normalized = jid.split(':')[0];
    return botIds.includes(normalized);
  });
}

async function generateReply(chatId, incomingText) {
  const history = conversations[chatId] || [];
  const historyText = history
    .slice(-12)
    .map(item => `${item.role === 'assistant' ? 'MADO' : 'Contact'}: ${item.text}`)
    .join('\n');

  const prompt = `Tu rédiges les réponses WhatsApp de MADO, à la première personne, comme son représentant conversationnel.

STYLE :
- Français naturel, simple, chaleureux et familier.
- Réponses directes, adaptées à la longueur du message.
- Quelques emojis seulement quand ils conviennent.
- Ne commence pas par « En tant qu'intelligence artificielle ».
- Ne prétends pas être humain. Si on te demande explicitement si tu es une IA ou un assistant automatisé, réponds honnêtement.
- Ne prétends pas connaître des faits personnels qui ne figurent pas dans le contexte.
- N'invente jamais des rendez-vous, souvenirs, actions, disponibilités ou engagements au nom de MADO.
- Pour une décision importante ou une promesse, indique que MADO doit confirmer.
- Si tu ne connais pas une information personnelle, dis naturellement que tu dois vérifier.

HISTORIQUE :
${historyText || '(aucun historique)'}

NOUVEAU MESSAGE :
${incomingText}

Écris uniquement le texte de la réponse à envoyer.`;

  const result = await ai.models.generateContent({
    model: GEMINI_MODEL,
    contents: prompt
  });

  const answer = result.text?.trim();
  if (!answer) throw new Error('Gemini returned an empty response.');

  conversations[chatId] = [
    ...history,
    { role: 'user', text: incomingText },
    { role: 'assistant', text: answer }
  ].slice(-24);

  saveConversations();
  return answer;
}

let reconnectTimer = null;
let isStarting = false;
let activeSocket = null;

async function startBot() {
  if (isStarting) return;
  isStarting = true;

  try {
    const { state, saveCreds } = await useMultiFileAuthState(SESSION_DIR);

    const sock = makeWASocket({
      auth: state,
      logger,
      browser: [BOT_NAME, 'Chrome', '1.0.0'],
      markOnlineOnConnect: false
    });

    activeSocket = sock;
    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', ({ connection, lastDisconnect }) => {
      if (connection === 'connecting') {
        console.log('Connecting to WhatsApp...');
      }

      if (connection === 'open') {
        console.log(`${BOT_NAME} CONNECTED SUCCESSFULLY`);
      }

      if (connection === 'close') {
        const status = lastDisconnect?.error?.output?.statusCode;
        console.log('WhatsApp connection closed:', status ?? 'unknown');

        if (
          status === DisconnectReason.loggedOut ||
          status === DisconnectReason.connectionReplaced
        ) {
          console.error('Reconnect stopped. Check the linked device/session before restarting.');
          return;
        }

        if (!reconnectTimer) {
          reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            activeSocket = null;
            startBot().catch(error => console.error('Reconnect error:', error.message));
          }, 5000);
        }
      }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return;

      for (const msg of messages) {
        try {
          if (!msg.message || msg.key.fromMe) continue;

          const chatId = msg.key.remoteJid;
          if (!chatId || chatId === 'status@broadcast' || chatId.endsWith('@broadcast')) continue;

          const isGroup = chatId.endsWith('@g.us');
          if (isGroup && !isMentioned(msg, sock)) continue;

          const incomingText = getMessageText(msg.message);
          if (!incomingText) continue;

          console.log('Message received:', isGroup ? 'group mention' : 'private chat');

          await sock.sendPresenceUpdate('composing', chatId);
          const answer = await generateReply(chatId, incomingText);

          await sock.sendMessage(chatId, { text: answer }, { quoted: msg });
          await sock.sendPresenceUpdate('paused', chatId);
        } catch (error) {
          console.error('Message processing error:', error.message);
        }
      }
    });

    if (!state.creds.registered) {
      console.log('WhatsApp account is not linked yet. Requesting a pairing code...');
      try {
        const code = await sock.requestPairingCode(PHONE_NUMBER);
        console.log('========================================');
        console.log(`${BOT_NAME} — WHATSAPP PAIRING CODE`);
        console.log('CODE:', code);
        console.log('Enter this code only in your own WhatsApp app.');
        console.log('========================================');
      } catch (error) {
        console.error('Pairing code request failed:', error.message);
      }
    }
  } catch (error) {
    console.error('Startup error:', error.message);
    if (!reconnectTimer) {
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        isStarting = false;
        startBot().catch(err => console.error('Restart error:', err.message));
      }, 10000);
    }
  } finally {
    isStarting = false;
  }
}

process.on('SIGINT', () => {
  console.log('Stopping MADO PERSONAL AI...');
  activeSocket?.end(new Error('Process stopped'));
  process.exit(0);
});

process.on('SIGTERM', () => {
  console.log('Stopping MADO PERSONAL AI...');
  activeSocket?.end(new Error('Process stopped'));
  process.exit(0);
});

startBot().catch(error => {
  console.error('Fatal startup error:', error);
  process.exit(1);
});
