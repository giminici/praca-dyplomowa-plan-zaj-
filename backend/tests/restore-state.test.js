const assert = require('node:assert/strict');
const test = require('node:test');
const { EventEmitter } = require('node:events');
const { beginRestore, endRestore, restoreMiddleware } = require('../common/restore-state');

const createResponse = () => {
  const response = new EventEmitter();
  response.status = (status) => {
    response.statusCode = status;
    return response;
  };
  response.json = (body) => {
    response.body = body;
    return response;
  };
  return response;
};

test('restore gate waits for active requests and rejects new work until released', async () => {
  const activeResponse = createResponse();
  let activeNextCalled = false;
  restoreMiddleware(
    { path: '/api/example', resume() {} },
    activeResponse,
    () => { activeNextCalled = true; }
  );
  assert.equal(activeNextCalled, true);

  const restoreReady = beginRestore();
  let requestResumed = false;
  const rejectedResponse = createResponse();
  restoreMiddleware(
    { path: '/api/example', resume() { requestResumed = true; } },
    rejectedResponse,
    () => assert.fail('Requests must be blocked while a restore is running.')
  );
  assert.equal(rejectedResponse.statusCode, 503);
  assert.equal(requestResumed, true);

  const duplicateRestoreResponse = createResponse();
  restoreMiddleware(
    { path: '/api/auth/settings/restore/sql', resume() {} },
    duplicateRestoreResponse,
    () => assert.fail('A second restore must not start concurrently.')
  );
  assert.equal(duplicateRestoreResponse.statusCode, 409);

  activeResponse.emit('finish');
  await restoreReady;
  endRestore();
});
