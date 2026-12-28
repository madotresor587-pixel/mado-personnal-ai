import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import makeWASocket, {
  DisconnectReason,
  useMultiFileAuthState,
  downloadMediaMessage
} from 'baileys';
import { GoogleGenAI } from '@google/genai';
import pino from 'pino';

const BOT_NAME = process.env.BOT_NAME || 'MADO PERSONAL AI';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const SESSION_DIR = process.env.SESSION_DIR || './session';
const DATA_FILE = process.env.DATA_FILE || './data/conversations.json';
const ASSISTANT_STATE_FILE = process.env.ASSISTANT_STATE_FILE || './data/assistant-state.json';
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

function loadAssistantState() {
  try {
    const saved = JSON.parse(fs.readFileSync(ASSISTANT_STATE_FILE, 'utf8'));
    return saved.enabled !== false;
  } catch {
    return true;
  }
}

let assistantEnabled = loadAssistantState();

function saveAssistantState() {
  fs.mkdirSync(path.dirname(ASSISTANT_STATE_FILE), { recursive: true });
  const temporaryFile = ASSISTANT_STATE_FILE + '.tmp';
  fs.writeFileSync(temporaryFile, JSON.stringify({ enabled: assistantEnabled }, null, 2));
  fs.renameSync(temporaryFile, ASSISTANT_STATE_FILE);
}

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

async function generateReply(chatId, incomingText, stickerBuffer = null) {
  const history = conversations[chatId] || [];
  const historyText = history
    .slice(-12)
    .map(item => `${item.role === 'assistant' ? 'MADO' : 'Contact'}: ${item.text}`)
    .join('\n');

  const prompt = `Tu es le conseiller conversationnel personnel de MADO. Tu réfléchis avec son style de communication, mais tu apportes davantage de recul, de logique, de créativité et de précision.

IDENTITÉ ET STYLE :
- Rédige les messages comme le représentant conversationnel de MADO, à la première personne lorsque c'est naturel.
- Français naturel, simple, chaleureux et familier; adapte le ton au contact et à la situation.
- Réponds directement, avec des réponses utiles, nuancées et bien réfléchies. Comprends le contexte avant de répondre.
- Tu peux proposer une meilleure formulation ou une idée plus intelligente, mais ne change pas les opinions de MADO et ne prétends pas connaître ses pensées.
- Ne commence pas par « En tant qu'intelligence artificielle ».
- Ne prétends pas être humain. Si on te demande explicitement si tu es une IA ou un assistant automatisé, réponds honnêtement.
- N'invente jamais de souvenirs, faits personnels, opinions, rendez-vous, actions, disponibilités ou engagements au nom de MADO.
- Si une information personnelle manque, dis naturellement qu'il faut la vérifier. Pour une décision ou un engagement important, précise que MADO doit confirmer.
- Reste respectueux; ne sois ni agressif ni manipulateur.

HISTORIQUE :
${historyText || '(aucun historique)'}

NOUVEAU MESSAGE :
${incomingText}

Analyse aussi l'image jointe si elle existe. Pour un sticker, décris brièvement ce qu'il exprime (émotion, geste, personnage ou texte visible), puis réponds naturellement en tenant compte du contexte. Si son contenu est ambigu, ne prétends pas le reconnaître avec certitude.

Écris uniquement le texte de la réponse à envoyer.`;


  const contents = stickerBuffer
    ? [{ role: 'user', parts: [
        { text: prompt },
        { inlineData: { mimeType: 'image/webp', data: stickerBuffer.toString('base64') } }
      ] }]
    : prompt;

  const result = await ai.models.generateContent({
    model: GEMINI_MODEL,
    contents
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
          if (!msg.message) continue;

          const chatId = msg.key.remoteJid;
          if (!chatId || chatId === 'status@broadcast' || chatId.endsWith('@broadcast')) continue;

          const isGroup = chatId.endsWith('@g.us');
          const messageText = getMessageText(msg.message);
          const chatNumber = chatId.split('@')[0].replace(/\\D/g, '');
          const ownNumber = (sock.user?.id || '').split('@')[0].split(':')[0].replace(/\\D/g, '');
          const isOwnerChat = !isGroup && (chatNumber === PHONE_NUMBER || chatNumber === ownNumber);
          const isAssistantToggle = isOwnerChat && messageText.toLowerCase() === '.assistant';

          if (msg.key.fromMe && !isAssistantToggle) continue;

          if (isAssistantToggle) {
            assistantEnabled = !assistantEnabled;
            saveAssistantState();
            console.log('Assistant mode:', assistantEnabled ? 'ACTIVE' : 'PAUSED');
            await sock.sendMessage(chatId, {
              text: assistantEnabled
                ? '✅ MADO PERSONAL AI est maintenant ACTIVÉ. Je reprends les réponses automatiques.'
                : '⏸️ MADO PERSONAL AI est maintenant EN PAUSE. La connexion WhatsApp reste active.'
            });
            continue;
          }

          if (!assistantEnabled) continue;
          if (isGroup && !isMentioned(msg, sock)) continue;

          const stickerMessage = msg.message.stickerMessage;
          const isSticker = Boolean(stickerMessage);
          const incomingText = getMessageText(msg.message) || (isSticker
            ? 'Le contact vient de m’envoyer un sticker WhatsApp. Analyse son image et réponds de façon naturelle.'
            : '');

          if (!incomingText && !isSticker) continue;

          console.log('Message received:', isGroup ? 'group mention' : 'private chat', isSticker ? '(sticker)' : '');

          await sock.sendPresenceUpdate('composing', chatId);

          let stickerBuffer = null;
          if (isSticker) {
            try {
              stickerBuffer = await downloadMediaMessage(
                msg,
                'buffer',
                {},
                { logger, reuploadRequest: sock.updateMediaMessage }
              );
            } catch (mediaError) {
              console.error('Sticker download error:', mediaError.message);
            }
          }

          const answer = await generateReply(chatId, incomingText, stickerBuffer);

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
