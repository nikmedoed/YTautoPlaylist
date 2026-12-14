// src/popup/lib/runtimeMessages.js
async function sendMessage(type, payload = {}, options = {}) {
  try {
    return await chrome.runtime.sendMessage({ type, ...payload });
  } catch (err) {
    const recoverable = isRecoverableRuntimeError(err);
    if (!recoverable || options.logRecoverable) {
      console.error(options.label || "Message failed", type, err);
    }
    throw err;
  }
}
function getErrorMessage(err) {
  if (!err) return "";
  if (typeof err === "string") return err;
  if (typeof err.message === "string") return err.message;
  return String(err);
}
function isRecoverableRuntimeError(err) {
  const message = getErrorMessage(err);
  return /receiving end/i.test(message) || /could not establish connection/i.test(message) || /message port closed/i.test(message) || /context invalidated/i.test(message);
}

// src/popup/modules/history/removals.js
var byId = (id) => document.getElementById(id);
var viewport = byId("viewport");
var rows = byId("rows");
var status = byId("status");
var list = byId("list");
var date = byId("date");
var selectAll = byId("selectAll");
var restore = byId("restore");
var clear = byId("clear");
var hint = status.textContent;
var params = new URLSearchParams(location.search);
var tabs = [...document.querySelectorAll("nav button")];
var labels = tabs.map((tab) => tab.textContent);
var mode = params.get("mode") === "removed" ? "deleted" : "watched";
var initial = true;
for (const tab of tabs) {
  tab.onclick = () => {
    if (tab.dataset.kind === mode) return;
    mode = tab.dataset.kind;
    filterRows();
  };
}
var height = 106;
var formatDate = new Intl.DateTimeFormat("ru-RU", {
  day: "numeric",
  month: "long",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit"
});
var selected = /* @__PURE__ */ new Set();
var titles = /* @__PURE__ */ new Map();
var attempted = /* @__PURE__ */ new Set();
var nodes = /* @__PURE__ */ new Map();
var entries = [];
var filtered = [];
var anchor = null;
var titleTimer;
var loadingTitles = false;
var busy = false;
function updateSelection() {
  selectAll.disabled = !filtered.length;
  selectAll.checked = selected.size > 0 && selected.size === filtered.length;
  selectAll.indeterminate = selected.size > 0 && !selectAll.checked;
  clear.hidden = restore.hidden = !selected.size;
  status.textContent = selected.size ? `\u0412\u044B\u0431\u0440\u0430\u043D\u043E ${selected.size}. \u0412\u0438\u0434\u0435\u043E \u0432\u0435\u0440\u043D\u0443\u0442\u0441\u044F \u0432 \u043A\u043E\u043D\u0435\u0446 \u0438\u0441\u0445\u043E\u0434\u043D\u044B\u0445 \u0441\u043F\u0438\u0441\u043A\u043E\u0432 \u0431\u0435\u0437 \u0437\u0430\u043F\u0443\u0441\u043A\u0430.` : hint;
  for (const [index, row] of nodes) {
    row.querySelector("input").checked = selected.has(filtered[index]);
  }
}
selectAll.onchange = () => {
  selected.clear();
  if (selectAll.checked) filtered.forEach((item) => selected.add(item));
  anchor = null;
  updateSelection();
};
function showDetails(row, item) {
  const details = titles.get(item.id);
  const title = item.title || details?.title;
  const channel = item.channelTitle || details?.channelTitle;
  const heading = row.querySelector("strong");
  heading.textContent = title || (attempted.has(item.id) ? "\u041D\u0430\u0437\u0432\u0430\u043D\u0438\u0435 \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u043D\u043E" : "\u0417\u0430\u0433\u0440\u0443\u0436\u0430\u044E \u043D\u0430\u0437\u0432\u0430\u043D\u0438\u0435\u2026");
  heading.title = title || "";
  row.querySelector("small").textContent = [channel, item.name].filter(Boolean).join(" \xB7 ");
}
function makeRow(item, index) {
  const row = document.createElement("div");
  row.className = "row";
  row.setAttribute("role", "listitem");
  row.setAttribute("aria-posinset", index + 1);
  row.setAttribute("aria-setsize", filtered.length);
  row.style.top = index * height + "px";
  row.style.height = height + "px";
  row.innerHTML = `<label><input type="checkbox"><img alt=""><span class="info">
    <strong></strong><small></small><time></time></span></label>
    <a target="_blank" rel="noopener" title="\u041E\u0442\u043A\u0440\u044B\u0442\u044C \u043D\u0430 YouTube">YouTube \u2197</a>`;
  row.querySelector("a").href = "https://www.youtube.com/watch?v=" + encodeURIComponent(item.id);
  const image = row.querySelector("img");
  const fallback = "https://i.ytimg.com/vi/" + encodeURIComponent(item.id) + "/mqdefault.jpg";
  image.onerror = () => {
    if (image.src !== fallback) image.src = fallback;
    else {
      image.onerror = null;
      image.src = "../../icon/icon.png";
    }
  };
  image.src = typeof item.thumbnail === "string" && item.thumbnail || fallback;
  row.querySelector("time").textContent = formatDate.format(item.timestamp);
  showDetails(row, item);
  const check = row.querySelector("input");
  check.checked = selected.has(item);
  check.onclick = (event) => {
    const start = event.shiftKey && anchor !== null ? anchor : index;
    for (let i = Math.min(start, index); i <= Math.max(start, index); i++) {
      if (check.checked) selected.add(filtered[i]);
      else selected.delete(filtered[i]);
    }
    anchor = index;
    updateSelection();
  };
  return row;
}
async function loadTitles() {
  if (loadingTitles || busy) return;
  const first = Math.floor(viewport.scrollTop / height);
  const last = Math.ceil((viewport.scrollTop + viewport.clientHeight) / height);
  const ids = [...new Set(filtered.slice(first, last).filter((item) => !item.title && !attempted.has(item.id)).map((item) => item.id))].slice(0, 50);
  if (!ids.length) return;
  loadingTitles = true;
  ids.forEach((id) => attempted.add(id));
  try {
    const response = await sendMessage("playlist:historyTitles", { ids });
    for (const detail of response?.titles || []) titles.set(detail.id, detail);
  } catch {
  } finally {
    for (const [index, row] of nodes) {
      const item = filtered[index];
      showDetails(row, item);
    }
    loadingTitles = false;
    scheduleTitles();
  }
}
function scheduleTitles() {
  clearTimeout(titleTimer);
  titleTimer = setTimeout(loadTitles, 350);
}
function renderWindow() {
  const start = Math.max(0, Math.floor(viewport.scrollTop / height) - 4);
  const end = Math.min(filtered.length, Math.ceil((viewport.scrollTop + viewport.clientHeight) / height) + 4);
  for (const [index, row] of nodes) {
    if (index < start || index >= end) {
      row.remove();
      nodes.delete(index);
    }
  }
  for (let i = end - 1; i >= start; i--) {
    if (nodes.has(i)) continue;
    const row = makeRow(filtered[i], i);
    rows.insertBefore(row, nodes.get(i + 1) || null);
    nodes.set(i, row);
  }
  scheduleTitles();
}
function filterRows(resetScroll = true) {
  const day = date.value && /* @__PURE__ */ new Date(date.value + "T00:00:00");
  const until = day && new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
  const scoped = entries.filter((item) => (!list.value || item.listId === list.value) && (!day || item.timestamp >= day && item.timestamp < until));
  tabs.forEach((tab, index) => {
    const kind = tab.dataset.kind;
    const count = scoped.filter((item) => item.kind === kind).length;
    tab.hidden = kind === "legacy" && !count && mode !== kind;
    tab.textContent = labels[index] + " \xB7 " + count;
    tab.setAttribute("aria-pressed", String(mode === kind));
  });
  byId("description").hidden = mode !== "legacy";
  filtered = scoped.filter((item) => item.kind === mode);
  selected.clear();
  anchor = null;
  nodes.clear();
  rows.replaceChildren();
  rows.style.height = filtered.length * height + "px";
  if (resetScroll) viewport.scrollTop = 0;
  byId("count").textContent = list.selectedOptions[0]?.textContent || "";
  byId("empty").hidden = filtered.length > 0;
  byId("empty").textContent = entries.length ? "\u041D\u0435\u0442 \u0437\u0430\u043F\u0438\u0441\u0435\u0439 \u043F\u043E \u0432\u044B\u0431\u0440\u0430\u043D\u043D\u044B\u043C \u0443\u0441\u043B\u043E\u0432\u0438\u044F\u043C" : "\u041D\u0435\u0442 \u0432\u0438\u0434\u0435\u043E \u0434\u043B\u044F \u0432\u043E\u0437\u0432\u0440\u0430\u0442\u0430";
  renderWindow();
  updateSelection();
}
async function load() {
  const response = await sendMessage("playlist:queueHistory");
  if (!Array.isArray(response?.entries)) throw new Error("Missing history");
  entries = response.entries;
  const previous = initial ? params.get("listId") || response.currentListId : list.value;
  initial = false;
  list.options.length = 1;
  for (const { id, name } of response.lists) list.add(new Option(name, id));
  list.value = previous;
  if (list.selectedIndex < 0) list.selectedIndex = 0;
  filterRows(false);
}
restore.onclick = async () => {
  if (busy || !selected.size) return;
  busy = true;
  document.querySelector("main").inert = true;
  status.textContent = "\u0412\u043E\u0437\u0432\u0440\u0430\u0449\u0430\u044E \u0432\u0438\u0434\u0435\u043E\u2026";
  const batch = [...selected].map(({ id, listId, removedAt, watchedAt }) => ({ id, listId, removedAt, watchedAt }));
  try {
    const result = await sendMessage(mode === "watched" ? "playlist:restoreWatched" : "playlist:restoreRemovals", { entries: batch });
    if (!Number.isInteger(result?.present)) throw new Error("Missing result");
    const summary = `\u0412 \u0438\u0441\u0445\u043E\u0434\u043D\u044B\u0445 \u0441\u043F\u0438\u0441\u043A\u0430\u0445 ${result.present} \u0438\u0437 ${batch.length}.`;
    try {
      await load();
      status.textContent = summary;
    } catch {
      clear.click();
      status.textContent = summary + " \u041E\u0431\u043D\u043E\u0432\u0438\u0442\u0435 \u0441\u0442\u0440\u0430\u043D\u0438\u0446\u0443 \u0434\u043B\u044F \u0437\u0430\u0433\u0440\u0443\u0437\u043A\u0438 \u0438\u0441\u0442\u043E\u0440\u0438\u0438.";
    }
  } catch {
    status.textContent = "\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u0432\u0435\u0440\u043D\u0443\u0442\u044C \u0432\u0438\u0434\u0435\u043E. \u041F\u043E\u0432\u0442\u043E\u0440\u0438\u0442\u0435 \u043F\u043E\u043F\u044B\u0442\u043A\u0443.";
  } finally {
    busy = false;
    document.querySelector("main").inert = false;
    scheduleTitles();
  }
};
clear.onclick = () => {
  selected.clear();
  anchor = null;
  updateSelection();
};
for (const control of [list, date]) control.onchange = () => filterRows();
viewport.addEventListener("scroll", renderWindow, { passive: true });
new ResizeObserver(renderWindow).observe(viewport);
load().catch(() => {
  byId("empty").textContent = "\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u0437\u0430\u0433\u0440\u0443\u0437\u0438\u0442\u044C \u0438\u0441\u0442\u043E\u0440\u0438\u044E. \u041E\u0431\u043D\u043E\u0432\u0438\u0442\u0435 \u0441\u0442\u0440\u0430\u043D\u0438\u0446\u0443.";
});
