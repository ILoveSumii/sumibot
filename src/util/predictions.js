import { collection } from './db.js';
import { addSumicoins } from './user.js';

/**
 * Predictions are kept in MongoDB (the "predictions" collection) so they survive
 * a restart. Open ones are also kept in memory (`active`) so reactions can be
 * handled fast; they leave memory as soon as they're resolved or cancelled.
 */
const active = new Map();
let _onClose = null;

const THUMBS_UP = new Set(['👍', '👍🏻', '👍🏼', '👍🏽', '👍🏾', '👍🏿']);
const THUMBS_DOWN = '😢';

const MAX_TIMER_MS = 2 ** 31 - 1;

const predictions = () => collection('predictions');

function onClose(fn) {
    _onClose = fn;
}

function isFinished(pred) {
    return pred.resolved || pred.cancelled;
}

function persist(pred, update) {
    pred.writes = pred.writes
        .then(() => predictions().updateOne({ id: pred.id }, update))
        .catch(err => console.error(`Could not save prediction ${pred.id}:`, err));
    return pred.writes;
}

function storableMessage(message) {
    const { remoteJid, fromMe, id, participant } = message.key;
    const key = { remoteJid, fromMe: !!fromMe, id };
    if (participant) key.participant = participant;
    const text = message.message?.conversation || message.message?.extendedTextMessage?.text || '';
    return { key, message: { conversation: text } };
}

function fromDoc(doc) {
    const votes = Object.entries(doc.votes || {});
    return {
        id: doc.id,
        predictionMessage: doc.predictionMessage,
        sumicoinsPrize: doc.sumicoinsPrize,
        createdAt: doc.createdAt,
        expiration: doc.expiration,
        positiveVotes: new Set(votes.filter(([, side]) => side === 'yes').map(([user]) => user)),
        negativeVotes: new Set(votes.filter(([, side]) => side === 'no').map(([user]) => user)),
        closed: !!doc.closed,
        resolved: !!doc.resolved,
        cancelled: !!doc.cancelled,
        winningSide: doc.winningSide ?? null,
        paid: new Set(doc.paid || []),
        closeTimer: null,
        writes: Promise.resolve()
    };
}

function scheduleClose(pred) {
    if (pred.closeTimer) clearTimeout(pred.closeTimer);
    const ms = Math.max(0, pred.expiration - Date.now());
    pred.closeTimer = setTimeout(() => {
        pred.closeTimer = null;
        if (Date.now() < pred.expiration) scheduleClose(pred); // a long timer, not done yet
        else closePrediction(pred);
    }, Math.min(ms, MAX_TIMER_MS));
}

async function createPrediction(prize, timelimitMinutes, predictionMessage) {
    const now = Date.now();
    const pred = fromDoc({
        id: predictionMessage.key.id,
        predictionMessage: storableMessage(predictionMessage),
        sumicoinsPrize: prize,
        createdAt: now,
        expiration: now + timelimitMinutes * 60 * 1000
    });

    await predictions().insertOne({
        id: pred.id,
        chatJid: pred.predictionMessage.key.remoteJid,
        predictionMessage: pred.predictionMessage,
        sumicoinsPrize: pred.sumicoinsPrize,
        createdAt: pred.createdAt,
        expiration: pred.expiration,
        votes: {},
        closed: false,
        resolved: false,
        cancelled: false,
        winningSide: null,
        paid: [],
        payoutDone: false
    });

    active.set(pred.id, pred);
    scheduleClose(pred);
    return pred;
}

function closePrediction(pred) {
    if (!pred || pred.closed) return;

    if (pred.closeTimer) {
        clearTimeout(pred.closeTimer);
        pred.closeTimer = null;
    }
    pred.closed = true;
    persist(pred, { $set: { closed: true } });
    if (_onClose) _onClose(pred);
}

async function reopenPrediction(pred, extraMinutes) {
    if (!pred || isFinished(pred) || !active.has(pred.id)) return false;

    pred.closed = false;
    pred.expiration = Date.now() + extraMinutes * 60 * 1000;
    scheduleClose(pred);
    await persist(pred, { $set: { closed: false, expiration: pred.expiration } });
    return true;
}

async function claimResolution(pred, { cancel = false, side = null } = {}) {
    if (!pred || isFinished(pred)) return false;

    await pred.writes;
    const result = await predictions().findOneAndUpdate(
        { id: pred.id, resolved: false, cancelled: false },
        { $set: cancel ? { cancelled: true } : { resolved: true, winningSide: side } }
    );
    if (!result) return false;

    if (cancel) pred.cancelled = true;
    else {
        pred.resolved = true;
        pred.winningSide = side;
    }
    active.delete(pred.id);
    return true;
}

async function payWinners(pred) {
    const winners = pred.winningSide === 'yes' ? pred.positiveVotes : pred.negativeVotes;
    const names = [];

    for (const winner of winners) {
        if (pred.paid.has(winner)) continue;
        const user = await addSumicoins(winner, pred.sumicoinsPrize);
        pred.paid.add(winner);
        await predictions().updateOne({ id: pred.id }, { $addToSet: { paid: winner } });
        if (user) names.push(user.username);
    }

    await predictions().updateOne({ id: pred.id }, { $set: { payoutDone: true } });
    return names;
}

function vote(pred, userId, optionVotedFor) {
    if (!pred || pred.closed || isFinished(pred)) return;

    pred.positiveVotes.delete(userId);
    pred.negativeVotes.delete(userId);

    let side = null;
    if (THUMBS_UP.has(optionVotedFor)) {
        pred.positiveVotes.add(userId);
        side = 'yes';
    } else if (optionVotedFor === THUMBS_DOWN) {
        pred.negativeVotes.add(userId);
        side = 'no';
    }

    persist(pred, side ? { $set: { [`votes.${userId}`]: side } } : { $unset: { [`votes.${userId}`]: '' } });
}

function getPredi(id) {
    return active.get(id);
}

async function findPrediction(id) {
    if (active.has(id)) return active.get(id);
    const doc = await predictions().findOne({ id }, { projection: { _id: 0 } });
    return doc ? fromDoc(doc) : null;
}

let loaded = false;

/**
 * Runs once the bot connects: brings back the predictions that were open
 * before a restart, closes the ones that expired meanwhile, and finishes
 * paying any prediction that was resolved while the bot died mid-payout.
 */
async function loadPredictions() {
    if (loaded) return;
    loaded = true;

    const open = await predictions().find({ resolved: false, cancelled: false }, { projection: { _id: 0 } }).toArray();
    for (const doc of open) {
        const pred = fromDoc(doc);
        active.set(pred.id, pred);
        if (pred.closed) continue;
        if (Date.now() >= pred.expiration) closePrediction(pred);
        else scheduleClose(pred);
    }

    const unpaid = await predictions().find({ resolved: true, payoutDone: false }, { projection: { _id: 0 } }).toArray();
    for (const doc of unpaid) {
        const names = await payWinners(fromDoc(doc));
        console.log(`Finished paying prediction ${doc.id}${names.length ? ': ' + names.join(', ') : ''}`);
    }

    if (open.length) console.log(`Restored ${open.length} open prediction(s)`);
}

export {
    THUMBS_UP, THUMBS_DOWN, createPrediction, closePrediction, reopenPrediction, claimResolution,
    payWinners, isFinished, onClose, getPredi, findPrediction, vote, loadPredictions
};
