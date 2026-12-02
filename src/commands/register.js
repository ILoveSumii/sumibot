import { createUser, userExists, userNameExists } from '../util/user.js';

export default {
    name: 'register',
    description: 'Registra un nuevo usuario en el sistemita del bot | .sumi register [nombre]',
    longDescription: 'Registrarse en el sistemita del bot para usar varios comandos adicionales.\nSe registrará el número de teléfono como identificador.',
    usage: '.sumi register [nombre]',
    aliases: ['reg'],

    async execute({ sock, msg, args, jid, userId }) {
        const MAX_NAME = 15;
        const chosenName = args.length > 0;
        let contactUsername = chosenName ? args.join(' ') : msg.pushName || userId;

        // Without a name we use their WhatsApp name; if it's too long, shorten it instead of rejecting
        // (Array.from so emojis aren't cut in half)
        if (!chosenName && Array.from(contactUsername).length > MAX_NAME) {
            contactUsername = Array.from(contactUsername).slice(0, MAX_NAME).join('').trim();
        }

        if (await userExists(userId)) {
            await sock.sendMessage(jid, { text: 'Ya estás registrado.' }, { quoted: msg });
            return;
        }

        if (contactUsername.length > MAX_NAME) {
            await sock.sendMessage(jid, { text: 'Nombre menos largo por fa :c (max. 15 letras)' }, { quoted: msg });
            return;
        }

        if (await userNameExists(contactUsername)) {
            const hint = chosenName ? '' : ' Elige otro con *.sumi register [nombre]*';
            await sock.sendMessage(jid, { text: `Alguien más ya tiene ese nombre :P${hint}` }, { quoted: msg });
            return;
        }

        if (!(await createUser(userId, contactUsername))) {
            await sock.sendMessage(jid, { text: 'Ya estás registrado.' }, { quoted: msg });
            return;
        }
        await sock.sendMessage(jid, { text: `Listo, ${contactUsername} ;3 | 100 Sumicoins pa ti.` }, { quoted: msg });
    }
};  