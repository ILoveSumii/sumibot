import { getContentType, normalizeMessageContent } from '@whiskeysockets/baileys';
import { mediaToSticker, mediaToSoundSticker, soundStickerErrorText, isViewOnce } from '../util/media.js';
import { sendSoundSticker } from '../util/soundSticker.js';

const VISUAL_TYPES = ['imageMessage', 'videoMessage'];
const AUDIO_TYPES = ['audioMessage', 'videoMessage'];

export default {
    name: 'asticker',
    description: 'Crea un sticker con sonido',
    longDescription: 'Crea un sticker con sonido.\n\n'
        + '- Manda un video con el comando, o responde a un video: usa su imagen y su audio (hasta 10 s).\n'
        + '- Manda una imagen o video con el comando respondiendo a un audio o nota de voz: usa ese audio (hasta 10 s).\n\n',
    usage: '.sumi asticker',
    aliases: ['ss', 'sst', 'stickeraudio', 'ast'],

    async execute({ sock, msg, jid, viewOnce }) {
        const ownType = getContentType(msg.message);
        const context = msg.message?.[ownType]?.contextInfo;
        const quoted = normalizeMessageContent(context?.quotedMessage);
        const quotedType = quoted ? getContentType(quoted) : null;
        const quotedMsg = quoted ? {
            key: { remoteJid: jid, id: context.stanzaId, participant: context.participant },
            message: quoted
        } : null;

        let visualMsg = null, visualType = null, audioMsg = null, audioType = null;
        let fromViewOnce = viewOnce || !!msg.message?.[ownType]?.viewOnce;

        if (VISUAL_TYPES.includes(ownType)) {
            visualMsg = msg;
            visualType = ownType;
            if (quotedType && AUDIO_TYPES.includes(quotedType)) {
                audioMsg = quotedMsg;
                audioType = quotedType;
                fromViewOnce = fromViewOnce || isViewOnce(context.quotedMessage);
            }
        } else if (quotedType === 'videoMessage') {
            // Reply to a video: image and sound from it
            visualMsg = quotedMsg;
            visualType = quotedType;
            fromViewOnce = isViewOnce(context.quotedMessage);
        }

        if (!visualMsg) {
            await sock.sendMessage(jid, {
                text: 'Manda un video con el comando (o responde a uno), o manda una imagen con el comando respondiendo a un audio d:'
            }, { quoted: msg });
            return;
        }

        if (fromViewOnce) {
            await sock.sendMessage(jid, { text: 'Pero mandalo normal no de ver una vez fantasma' }, { quoted: msg });
            return;
        }

        if (visualType === 'imageMessage' && !audioMsg) {
            let webp;
            try {
                webp = await mediaToSticker(visualMsg, visualType);
            } catch (err) {
                const text = soundStickerErrorText(err);
                if (!text) throw err;
                await sock.sendMessage(jid, { text }, { quoted: msg });
                return;
            }
            if (webp) await sock.sendMessage(jid, { sticker: webp }, { quoted: msg });
            return;
        }

        let result;
        try {
            result = await mediaToSoundSticker(visualMsg, visualType, audioMsg, audioType);
        } catch (err) {
            const text = soundStickerErrorText(err);
            if (!text) throw err;
            await sock.sendMessage(jid, { text }, { quoted: msg });
            return;
        }
        if (!result) return;

        await sendSoundSticker(sock, jid, result.webp, result.ogg, { quoted: msg });
    }
};
