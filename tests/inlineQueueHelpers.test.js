// Inline queue helper tests. Covers metadata resolution for progress and current queue entries.
import assert from "assert";
import { getProgressPercent } from "../src/progress.js";
import { resolveInlineQueueCurrentEntry } from "../src/content/inline-queue/renderer.js";
import { requireInlineQueueResponse } from "../src/content/inline-queue/itemActions.js";
import { autoScrollInlineQueueToCurrentItem, ensureInlineQueueElements, inlineQueueUI } from "../src/content/inline-queue/ui.js";
import {
  filterPendingInlineQueueRemovals,
  finishInlineQueueRemovals,
  isInlineQueueRenderLocked,
  markInlineQueueRemovalPending,
} from "../src/content/inline-queue/pendingRemovals.js";

{
  const previousHTMLElement = globalThis.HTMLElement;
  const previousCSS = globalThis.CSS;
  const previousDocument = globalThis.document;
  let focused = false;
  let acceptsFocus = false;
  let rowHeight = 0;
  const row = {
    getBoundingClientRect: () => ({ top: 180 - list.scrollTop, height: rowHeight }),
    focus: () => {
      if (acceptsFocus) {
        focused = true;
        globalThis.document.activeElement = row;
      }
    },
  };
  const list = {
    isConnected: true,
    clientHeight: 100,
    clientTop: 0,
    scrollHeight: 500,
    scrollTop: 0,
    getBoundingClientRect: () => ({ top: 20 }),
    querySelector: (selector) => selector.includes("'current'") ? row : null,
  };
  try {
    globalThis.HTMLElement = Object;
    globalThis.CSS = { escape: (value) => value };
    globalThis.document = { activeElement: null };
    inlineQueueUI.list = list;
    assert.equal(autoScrollInlineQueueToCurrentItem("current"), false);
    assert.equal(focused, false);
    rowHeight = 40;
    assert.equal(autoScrollInlineQueueToCurrentItem("missing"), false);
    assert.equal(autoScrollInlineQueueToCurrentItem("current"), false);
    acceptsFocus = true;
    assert.equal(autoScrollInlineQueueToCurrentItem("current"), true);
    assert.equal(list.scrollTop, 160);
    assert.equal(focused, true);
  } finally {
    inlineQueueUI.list = null;
    globalThis.HTMLElement = previousHTMLElement;
    globalThis.CSS = previousCSS;
    globalThis.document = previousDocument;
  }
  console.log("inline queue waits for the exact row to be laid out before scrolling and focusing");
}

{
  const previousGlobals = {
    HTMLElement: globalThis.HTMLElement,
    document: globalThis.document,
    window: globalThis.window,
  };
  const container = { dataset: {} };
  let mountCount = 0;
  const below = {
    parentElement: {},
    previousElementSibling: null,
    insertAdjacentElement(position, element) {
      assert.equal(position, "beforebegin");
      this.previousElementSibling = element;
      mountCount += 1;
    },
  };
  try {
    globalThis.HTMLElement = Object;
    globalThis.document = {
      querySelector: () => null,
      getElementById: (id) => id === "below" ? below : null,
    };
    globalThis.window = {};
    inlineQueueUI.container = container;
    ensureInlineQueueElements();
    ensureInlineQueueElements();
    assert.equal(mountCount, 1);
    below.previousElementSibling = null;
    ensureInlineQueueElements();
    assert.equal(mountCount, 2);
  } finally {
    inlineQueueUI.container = null;
    Object.assign(globalThis, previousGlobals);
  }
  console.log("inline queue keeps its DOM position across updates and remounts after removal");
}

{
  const progress = {
    hidden: { percent: 0 },
    rounded: { percent: 49.6 },
    clamped: { percent: 101 },
  };
  assert.strictEqual(getProgressPercent(progress, "missing"), null);
  assert.strictEqual(getProgressPercent(progress, "hidden"), null);
  assert.strictEqual(getProgressPercent(progress, "rounded"), 50);
  assert.strictEqual(getProgressPercent(progress, "clamped"), 100);
  assert.strictEqual(getProgressPercent({ stored: { percent: 33.2 } }, "stored"), 33);

  const entries = [{ id: "first" }, { id: "second" }];
  assert.strictEqual(
    resolveInlineQueueCurrentEntry({
      entries,
      currentIndex: 1,
      currentVideoId: "first",
    }),
    entries[1]
  );
  assert.strictEqual(
    resolveInlineQueueCurrentEntry({
      entries,
      currentIndex: 5,
      currentVideoId: "first",
    }),
    entries[0]
  );
  assert.strictEqual(
    resolveInlineQueueCurrentEntry({
      entries,
      currentIndex: null,
      currentVideoId: "unknown",
    }),
    null
  );
  console.log(
    "inline queue render metadata helpers resolve progress and current entries"
  );
}

{
  const entries = [{ id: "first" }, { id: "second" }, { id: "third" }];
  markInlineQueueRemovalPending("list-a", "second");
  assert.strictEqual(isInlineQueueRenderLocked("list-a"), true);
  assert.deepStrictEqual(
    filterPendingInlineQueueRemovals(entries, "list-a").map((entry) => entry.id),
    ["first", "third"]
  );
  assert.deepStrictEqual(
    filterPendingInlineQueueRemovals(entries, "list-b").map((entry) => entry.id),
    ["first", "second", "third"]
  );
  markInlineQueueRemovalPending("list-a", "third");
  finishInlineQueueRemovals("list-a", ["second"]);
  assert.strictEqual(isInlineQueueRenderLocked("list-a"), true);
  finishInlineQueueRemovals("list-a", ["third"]);
  assert.strictEqual(filterPendingInlineQueueRemovals(entries, "list-a"), entries);
  assert.strictEqual(isInlineQueueRenderLocked("list-a"), false);
  console.log("inline queue pending removals suppress stale state per list");
}

{
  const response = { currentQueue: { queue: [] } };
  assert.strictEqual(requireInlineQueueResponse(response), response);
  assert.throws(
    () => requireInlineQueueResponse(null),
    /QUEUE_ACTION_NO_RESPONSE/
  );
  assert.throws(
    () => requireInlineQueueResponse({ error: "mutation failed" }),
    /mutation failed/
  );
  console.log("inline queue actions reject missing and error responses");
}
