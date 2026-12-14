import { sendMessage } from "../../lib/runtimeMessages.js";

const byId = id => document.getElementById(id);
const viewport = byId("viewport");
const rows = byId("rows");
const status = byId("status");
const list = byId("list");
const date = byId("date");
const selectAll = byId("selectAll");
const restore = byId("restore");
const clear = byId("clear");
const hint = status.textContent;
const params = new URLSearchParams(location.search);
const tabs = [...document.querySelectorAll("nav button")];
const labels = tabs.map(tab => tab.textContent);
let mode = params.get("mode") === "removed" ? "deleted" : "watched";
let initial = true;
for (const tab of tabs) {
  tab.onclick = () => {
    if (tab.dataset.kind === mode) return;
    mode = tab.dataset.kind;
    filterRows();
  };
}
const height = 106;
const formatDate = new Intl.DateTimeFormat("ru-RU", {
  day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit"
});
const selected = new Set();
const titles = new Map();
const attempted = new Set();
const nodes = new Map();
let entries = [];
let filtered = [];
let anchor = null;
let titleTimer;
let loadingTitles = false;
let busy = false;

function updateSelection() {
  selectAll.disabled = !filtered.length;
  selectAll.checked = selected.size > 0 && selected.size === filtered.length;
  selectAll.indeterminate = selected.size > 0 && !selectAll.checked;
  clear.hidden = restore.hidden = !selected.size;
  status.textContent = selected.size
    ? `Выбрано ${selected.size}. Видео вернутся в конец исходных списков без запуска.`
    : hint;
  for (const [index, row] of nodes) {
    row.querySelector("input").checked = selected.has(filtered[index]);
  }
}

selectAll.onchange = () => {
  selected.clear();
  if (selectAll.checked) filtered.forEach(item => selected.add(item));
  anchor = null;
  updateSelection();
};

function showDetails(row, item) {
  const details = titles.get(item.id);
  const title = item.title || details?.title;
  const channel = item.channelTitle || details?.channelTitle;
  const heading = row.querySelector("strong");
  heading.textContent = title || (attempted.has(item.id) ? "Название недоступно" : "Загружаю название…");
  heading.title = title || "";
  row.querySelector("small").textContent = [channel, item.name].filter(Boolean).join(" · ");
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
    <a target="_blank" rel="noopener" title="Открыть на YouTube">YouTube ↗</a>`;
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
  check.onclick = event => {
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
  const ids = [...new Set(filtered.slice(first, last)
    .filter(item => !item.title && !attempted.has(item.id)).map(item => item.id))].slice(0, 50);
  if (!ids.length) return;
  loadingTitles = true;
  ids.forEach(id => attempted.add(id));
  try {
    const response = await sendMessage("playlist:historyTitles", { ids });
    for (const detail of response?.titles || []) titles.set(detail.id, detail);
  } catch {
    // Stored details and thumbnails remain usable without the API.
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
  const day = date.value && new Date(date.value + "T00:00:00");
  const until = day && new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
  const scoped = entries.filter(item => (!list.value || item.listId === list.value) &&
    (!day || (item.timestamp >= day && item.timestamp < until)));
  tabs.forEach((tab, index) => {
    const kind = tab.dataset.kind;
    const count = scoped.filter(item => item.kind === kind).length;
    tab.hidden = kind === "legacy" && !count && mode !== kind;
    tab.textContent = labels[index] + " · " + count;
    tab.setAttribute("aria-pressed", String(mode === kind));
  });
  byId("description").hidden = mode !== "legacy";
  filtered = scoped.filter(item => item.kind === mode);
  selected.clear();
  anchor = null;
  nodes.clear();
  rows.replaceChildren();
  rows.style.height = filtered.length * height + "px";
  if (resetScroll) viewport.scrollTop = 0;
  byId("count").textContent = list.selectedOptions[0]?.textContent || "";
  byId("empty").hidden = filtered.length > 0;
  byId("empty").textContent = entries.length ? "Нет записей по выбранным условиям" : "Нет видео для возврата";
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
  status.textContent = "Возвращаю видео…";
  const batch = [...selected].map(({ id, listId, removedAt, watchedAt }) => ({ id, listId, removedAt, watchedAt }));
  try {
    const result = await sendMessage(mode === "watched" ? "playlist:restoreWatched" : "playlist:restoreRemovals", { entries: batch });
    if (!Number.isInteger(result?.present)) throw new Error("Missing result");
    const summary = `В исходных списках ${result.present} из ${batch.length}.`;
    try {
      await load();
      status.textContent = summary;
    } catch {
      clear.click();
      status.textContent = summary + " Обновите страницу для загрузки истории.";
    }
  } catch {
    status.textContent = "Не удалось вернуть видео. Повторите попытку.";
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
  byId("empty").textContent = "Не удалось загрузить историю. Обновите страницу.";
});
