// Delayed responses must not overwrite the busy strip or start another Drive read.
import assert from "node:assert/strict";
import { createPopupSyncController } from "../src/popup/modules/sync/index.js";

function deferredResponse() {
  let resolve;
  const promise = new Promise(onResolve => { resolve = onResolve; });
  return { promise, resolve };
}

const previousWindow = globalThis.window;
const intervals = new Set();
globalThis.window = {
  setInterval(fn) { intervals.add(fn); return fn; },
  clearInterval(fn) { intervals.delete(fn); },
};
try {
  const stateEl = { dataset: {}, setAttribute() {} };
  const metaEl = { dataset: {} };
  const pushBtn = { setAttribute() {}, addEventListener(_, fn) { this.click = fn; } };
  const pending = deferredResponse();
  const stale = deferredResponse();
  const calls = [];
  const messages = [];
  let status = {};
  const controller = createPopupSyncController({
    stateEl, metaEl, pushBtn,
    sendMessage(type, options) {
      calls.push(type);
      if (type === "sync:pushLocal") return pending.promise;
      assert.equal(options.refreshRemote, false);
      return calls.length === 1 ? stale.promise : status;
    },
    setStatus(text) { messages.push(text); },
  });
  const first = controller.refresh();
  pushBtn.click();
  pushBtn.click();
  stale.resolve({});
  await first;
  assert.equal(stateEl.dataset.kind, "busy");
  assert.match(stateEl.textContent, /Отправляем/);
  assert.equal(metaEl.textContent, "0 с");
  assert.equal(pushBtn.disabled, true);
  assert.equal(intervals.size, 2);
  pending.resolve({ drivePushed: true });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(calls, ["sync:getStatus", "sync:pushLocal", "sync:getStatus"]);
  assert.equal(intervals.size, 1);
  assert.equal(pushBtn.disabled, false);
  assert.notEqual(stateEl.dataset.kind, "busy");
  assert.deepEqual(messages, ["Списки отправлены в облако"]);
  status = { playlist: { pending: true, lastError: "OAuth2 request failed: Connection failed (-105)." } };
  await controller.refresh();
  assert.match(stateEl.textContent, /DNS.*105/);
  status = { playlist: { pending: false }, drive: { remoteUpdatedAt: Date.now() } };
  await controller.refresh();
  assert.notEqual(stateEl.dataset.kind, "error");
} finally {
  if (previousWindow === undefined) delete globalThis.window;
  else globalThis.window = previousWindow;
}
