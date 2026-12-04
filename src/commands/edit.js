import { getUser, userNameExists, editUser, usernameLength, MAX_USERNAME_LENGTH } from '../util/user.js';

const subcommands = new Map();

subcommands.set('help', async ({ sock, msg, jid }) => {
    let response = `*Cositas q puedes editar:*\n\n`;
    subcommands.forEach((_, cmd) => {
        if (cmd !== 'help') response += `.sumi edit ${cmd}\n`;
    });
    await sock.sendMessage(jid, { text: response }, { quoted: msg });
});

subcommands.set('nombre', async ({ sock, msg, jid, userId, args }) => {
    const user = await getUser(userId);

    if (!user) {
        await sock.sendMessage(jid, { text: 'No estás registrado. Usa *.sumi register* para registrarte.' }, { quoted: msg });
        return;
    }

    const newName = args.slice(1).join(' ');

    if (!newName) {
        await sock.sendMessage(jid, { text: 'No pusiste nada. *.sumi edit nombre [nuevo_nombre]*' }, { quoted: msg });
        return;
    }

    if (await userNameExists(newName, userId)) {
        await sock.sendMessage(jid, { text: 'Ya alguien tiene ese nombre u.u' }, { quoted: msg });
        return;
    }

    if (usernameLength(newName) > MAX_USERNAME_LENGTH) {
        await sock.sendMessage(jid, { text: `Muy largo :d max. ${MAX_USERNAME_LENGTH} caracteres.` }, { quoted: msg });
        return;
    }

    await editUser(userId, { username: newName });
    await sock.sendMessage(jid, { text: `Ya quedó tu nuevo nombre, ${newName} n.n` }, { quoted: msg });
});

export default {
    name: 'edit',
    description: 'Edita la información de tu usuario de sumibot',
    usage: '.sumi edit [algo]',

    async execute({ sock, msg, args, jid, userId }) {
        const sub = args[0]?.toLowerCase();

        if (!sub) {
            await subcommands.get('help')({ sock, msg, jid });
            return;
        }

        const subcommand = subcommands.get(sub);

        if (!subcommand) {
            await sock.sendMessage(jid, { text: `Subcomando desconocido: ${sub}` }, { quoted: msg });
            return;
        }

        await subcommand({ sock, msg, args, jid, userId });
    }
};