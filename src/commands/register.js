import { createUser, userExists, userNameExists, usernameLength, truncateUsername, MAX_USERNAME_LENGTH } from '../util/user.js';

export default {
    name: 'register',
    description: 'Registra un nuevo usuario en el sistemita del bot | .sumi register [nombre]',
    longDescription: 'Registrarse en el sistemita del bot para usar varios comandos adicionales.\nSe registrará el número de teléfono como identificador.',
    usage: '.sumi register [nombre]',
    aliases: ['reg'],

    async execute({ sock, msg, args, jid, userId }) {
        const chosenName = args.length > 0;
        let contactUsername = chosenName ? args.join(' ') : msg.pushName || userId;

        // Without a name we use their WhatsApp name; if it's too long, shorten it instead of rejecting
        if (!chosenName && usernameLength(contactUsername) > MAX_USERNAME_LENGTH) {
            contactUsername = truncateUsername(contactUsername);
        }

        if (await userExists(userId)) {
            await sock.sendMessage(jid, { text: 'Ya estás registrado.' }, { quoted: msg });
            return;
        }

        if (usernameLength(contactUsername) > MAX_USERNAME_LENGTH) {
            await sock.sendMessage(jid, { text: `Nombre menos largo por fa :c (max. ${MAX_USERNAME_LENGTH} letras)` }, { quoted: msg });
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