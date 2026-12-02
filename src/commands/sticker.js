import { downloadMediaMessage, getContentType, normalizeMessageContent } from '@whiskeysockets/baileys';
import { imageToWebp, videoToWebp } from '../util/media.js';

export default {
    name: 'sticker',
    description: 'Convierte una imagen o video en sticker',
    aliases: ['st', 's'],

    async execute({ sock, msg, jid }) {
        let mediaMsg = msg;
        let msgType = getContentType(msg.message);

        // Used as a reply to an image/video: take the media from the quoted message
        if (msgType !== 'imageMessage' && msgType !== 'videoMessage') {
            const context = msg.message?.[msgType]?.contextInfo;
            const quoted = normalizeMessageContent(context?.quotedMessage);
            const quotedType = quoted ? getContentType(quoted) : null;

            if (quotedType === 'imageMessage' || quotedType === 'videoMessage') {
                mediaMsg = {
                    key: { remoteJid: jid, id: context.stanzaId, participant: context.participant },
                    message: quoted
                };
                msgType = quotedType;
            }
        }

        if (msgType !== 'imageMessage' && msgType !== 'videoMessage') {
            await sock.sendMessage(jid, { text: 'Manda la imagen o video junto con el comando, o responde a una con él d:' }, { quoted: msg });
            return;
        }

        const buffer = await downloadMediaMessage(mediaMsg, 'buffer', {});
        if (!buffer) return;

        if (msgType === 'imageMessage') {
            const webp = await imageToWebp(buffer);
            await sock.sendMessage(jid, { sticker: webp }, { quoted: msg });
        } else if (msgType === 'videoMessage') {
            const webp = await videoToWebp(buffer);
            await sock.sendMessage(jid, { sticker: webp }, { quoted: msg });
        }
    }
};