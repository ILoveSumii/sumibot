const predis = new Map();
let _onClose = null;
let _onVote = null;

const THUMBS_UP = new Set(['👍', '👍🏻', '👍🏼', '👍🏽', '👍🏾', '👍🏿']);

function onClose(fn) {
    _onClose = fn;
}

function onVote(fn) {
    _onVote = fn;
}

function scheduleClose(pred, predictionId, ms) {
    if (pred.closeTimer) clearTimeout(pred.closeTimer);
    pred.closeTimer = setTimeout(() => closePrediction(predictionId), ms);
}

function createPrediction(prize, timelimitMinutes, predictionMessage) {
    const predictionTimeLimitInMs = timelimitMinutes * 60 * 1000;
    const instantNow = Date.now();

    const prediccion = {
        predictionMessage,
        sumicoinsPrize: prize,
        createdAt: instantNow,
        expiration: instantNow + predictionTimeLimitInMs,
        positiveVotes: new Set(),
        negativeVotes: new Set(),
        closed: false,
        resolved: false,
        cancelled: false,
        closeTimer: null
    };

    predis.set(predictionMessage.key.id, prediccion);
    scheduleClose(prediccion, predictionMessage.key.id, predictionTimeLimitInMs);

    return prediccion;
}

function closePrediction(predictionId) {
    const pred = predis.get(predictionId);
    if (!pred || pred.closed) return;

    if (pred.closeTimer) {
        clearTimeout(pred.closeTimer);
        pred.closeTimer = null;
    }
    pred.closed = true;
    if (_onClose) _onClose(pred);
}

function isFinished(pred) {
    return pred.resolved || pred.cancelled;
}

function claimResolution(predictionId, { cancel = false } = {}) {
    const pred = predis.get(predictionId);
    if (!pred || isFinished(pred)) return false;

    if (cancel) pred.cancelled = true;
    else pred.resolved = true;
    return true;
}

function reopenPrediction(predictionId, extraMinutes) {
    const pred = predis.get(predictionId);
    if (!pred || isFinished(pred)) return false;

    const extraMs = extraMinutes * 60 * 1000;
    pred.closed = false;
    pred.expiration = Date.now() + extraMs;
    scheduleClose(pred, predictionId, extraMs);
    return true;
}

function vote(pred, userNumber, optionVotedFor) {
    if (!pred || pred.closed || isFinished(pred)) return;

    if (THUMBS_UP.has(optionVotedFor)) {
        pred.negativeVotes.delete(userNumber);
        pred.positiveVotes.add(userNumber);
    } else if (optionVotedFor === '😢') {
        pred.positiveVotes.delete(userNumber);
        pred.negativeVotes.add(userNumber);
    }
}

function getPredi(id) {
    return predis.get(id);
}

export { predis, createPrediction, closePrediction, reopenPrediction, claimResolution, isFinished, onClose, getPredi, vote };