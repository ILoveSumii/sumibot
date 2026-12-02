import { getUser, addSumicoins } from '../util/user.js';
import { createPrediction, getPredi, closePrediction, reopenPrediction, claimResolution, isFinished } from '../util/predictions.js';

const THUMBS_UP = new Set(['👍', '👍🏻', '👍🏼', '👍🏽', '👍🏾', '👍🏿']);

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function parsePositiveInt(value) {
    if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
    const n = Number(value);
    return n > 0 ? n : null;
}

async function resolvePrediction({ sock, msg, jid, args, predictToResolve }) {
    const predictionId = predictToResolve.predictionMessage.key.id;
    const emoji = args[0];
    const isThumbsUp = THUMBS_UP.has(emoji);
    const isThumbsDown = emoji === '😢';
    const isCancel = emoji === 'cancel';
    const isReopen = emoji === 'reopen';

    if (!isThumbsUp && !isThumbsDown && !isCancel && !isReopen) {
        await sock.sendMessage(jid, { text: 'Opción inválida. Usa 👍, 😢, reopen [minutos] o cancel 3:' }, { quoted: msg });
        return;
    }

    if (isFinished(predictToResolve)) {
        const text = predictToResolve.cancelled
            ? 'Esta predicción ya fue cancelada 3:'
            : 'Esta predicción ya fue resuelta antes 3:';
        await sock.sendMessage(jid, { text }, { quoted: msg });
        return;
    }

    if (isReopen) {
        const extraMinutes = parsePositiveInt(args[1]);
        if (!extraMinutes) {
            await sock.sendMessage(jid, { text: '¿Cuántos minutos la extiendo? Usa: reopen [minutos] (número entero) 3:' }, { quoted: msg });
            return;
        }
        if (!reopenPrediction(predictionId, extraMinutes)) {
            await sock.sendMessage(jid, { text: 'Esta predicción ya terminó, no se puede reabrir 3:' }, { quoted: msg });
            return;
        }
        await sock.sendMessage(jid, { text: `¡Predicción reabierta por ${extraMinutes} minuto${extraMinutes == 1 ? '' : 's'} más! ⏳` }, { quoted: predictToResolve.predictionMessage });
        return;
    }

    if (!claimResolution(predictionId, { cancel: isCancel })) {
        await sock.sendMessage(jid, { text: 'Esta predicción ya fue resuelta antes 3:' }, { quoted: msg });
        return;
    }

    if (!predictToResolve.closed) {
        closePrediction(predictionId);
        await sleep(3000);
    }

    if (isCancel) {
        await sock.sendMessage(jid, { text: '¡Predicción cancelada! No hay ganadores esta vez 3:' }, { quoted: predictToResolve.predictionMessage });
        return;
    }

    const winners = isThumbsUp ? predictToResolve.positiveVotes : predictToResolve.negativeVotes;
    const sideEmoji = isThumbsUp ? '👍' : '😢';
    const sideLabel = isThumbsUp ? 'sí' : 'no';
    const winnersNames = [];

    for (const winner of winners) {
        const userWinner = await addSumicoins(winner, predictToResolve.sumicoinsPrize);
        if (userWinner) winnersNames.push(userWinner.username);
    }

    let replyMsg = `Ganó el ${sideLabel} (${sideEmoji}) | *+${predictToResolve.sumicoinsPrize}🌸 para:*\n`;
    if (winnersNames.length <= 0) {
        replyMsg += `¡Nadie acertó! u.u`;
    } else {
        winnersNames.forEach(name => replyMsg += `${name}\n`);
        replyMsg += `\n¡Felicidades a todos los que acertaron! n.n 🌸`;
    }

    await sock.sendMessage(jid, { text: replyMsg }, { quoted: predictToResolve.predictionMessage });
}

export default {
    name: 'predict',
    description: 'Predicciones para obtener Sumicoins :P',
    usage: '.sumi predict [Premio] [Limite (minutos)] [Prediccion]',
    aliases: ['pred', 'p'],

    async execute({ sock, msg, args, jid, userId }) {
        const predAuthor = await getUser(userId);
        if (!predAuthor || predAuthor.role !== 'ADMIN') return;

        const quotedMsg = msg.message?.extendedTextMessage?.contextInfo;

        if (quotedMsg?.quotedMessage) {
            const quotedId = quotedMsg.stanzaId;
            const predictToResolve = getPredi(quotedId);

            if (!predictToResolve) {
                await sock.sendMessage(jid, { text: 'Ese mensaje no es una predicción 3:' }, { quoted: msg });
                return;
            }

            await resolvePrediction({ sock, msg, jid, args, predictToResolve });
            return;
        }

        const [prizeArg, timeArg, ...predictionWords] = args;
        const prediction = predictionWords.join(' ');

        if (args.length < 3) {
            await sock.sendMessage(jid, { text: 'Faltan argumentos. Uso: .sumi predict [premio] [minutos] [predicción] 3:' }, { quoted: msg });
            return;
        }
        const prizeInSumicoins = parsePositiveInt(prizeArg);
        const timeLimitInMinutes = parsePositiveInt(timeArg);

        if (!prizeInSumicoins) {
            await sock.sendMessage(jid, { text: 'El premio tiene que ser un número entero mayor a 0 3:' }, { quoted: msg });
            return;
        }
        if (!timeLimitInMinutes) {
            await sock.sendMessage(jid, { text: 'El tiempo tiene que ser un número entero de minutos mayor a 0 3:' }, { quoted: msg });
            return;
        }
        if (!prediction) {
            await sock.sendMessage(jid, { text: 'No pusiste la predicción 3:' }, { quoted: msg });
            return;
        }

        const predictionMessageBody = `*Por ${prizeInSumicoins}🌸 Sumicoins | Expira en ${timeLimitInMinutes == 1 ? '1 minuto' : `${timeLimitInMinutes} minutos`}*\n${prediction}\n\nReaccionar 👍(Sí) / 😢(No)`;

        const predictionMessage = await sock.sendMessage(jid, { text: predictionMessageBody });
        createPrediction(prizeInSumicoins, timeLimitInMinutes, predictionMessage);
    }
};