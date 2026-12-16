const restoreEndpointPattern = /^\/api\/auth\/settings\/restore\/(?:sql|json)$/;

let restoreInProgress = false;
let activeRequests = 0;
let resolveWhenIdle = null;

const finishTrackedRequest = () => {
  activeRequests -= 1;
  if (activeRequests === 0 && resolveWhenIdle) {
    const resolve = resolveWhenIdle;
    resolveWhenIdle = null;
    resolve();
  }
};

const restoreMiddleware = (req, res, next) => {
  const isRestoreRequest = restoreEndpointPattern.test(req.path);
  if (restoreInProgress) {
    req.resume();
    const status = isRestoreRequest ? 409 : 503;
    const message = isRestoreRequest
      ? 'Inne przywracanie danych jest już uruchomione.'
      : 'Trwa przywracanie danych. Spróbuj ponownie za chwilę.';
    return res.status(status).json({ error: message });
  }
  if (isRestoreRequest) return next();

  activeRequests += 1;
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    finishTrackedRequest();
  };
  res.once('finish', finish);
  res.once('close', finish);
  next();
};

const beginRestore = async () => {
  if (restoreInProgress) return false;
  restoreInProgress = true;
  if (activeRequests > 0) {
    await new Promise((resolve) => {
      resolveWhenIdle = resolve;
    });
  }
  return true;
};

const endRestore = () => {
  restoreInProgress = false;
};

module.exports = { beginRestore, endRestore, restoreMiddleware };
