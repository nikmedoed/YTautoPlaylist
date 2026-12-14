// Popup history controller. Renders playback/deletion history and wires restore or play-previous actions.
import { createVideoItem } from "../../lib/videoItem.js";
import { buildDetailParts } from "../../lib/detailParts.js";

function getDeletedHistoryItems(state) {
  const source = Array.isArray(state?.deletedHistory) ? state.deletedHistory : [];
  return source
    .map((entry, index) =>
      entry && typeof entry === "object"
        ? { ...entry, __historyPosition: index }
        : entry
    )
    .filter((entry) => entry?.reason !== "watched");
}

const MODE_CONFIG = {
  latest: {
    limit: 1,
    source: (state) => (Array.isArray(state?.history) ? state.history : []),
    emptyText: "Истории пока нет",
    restore: "history",
  },
  recent: {
    limit: 10,
    source: (state) => (Array.isArray(state?.history) ? state.history : []),
    emptyText: "Истории пока нет",
    restore: "history",
  },
  deleted: {
    limit: 10,
    source: getDeletedHistoryItems,
    emptyText: "Удалённых пока нет",
    restore: "deleted",
  },
};

// Renders playback history, active markers, row actions, and drag-to-reorder behavior in the popup.
export function createHistoryController({
  historyList,
  historyEmpty,
  fallbackThumbnail,
  getListName = () => "",
  setStatus = () => {},
  hideMoveMenu = () => {},
  sendMessage,
  onStateChange = () => {},
  modeButtons = [],
}) {
  if (!historyList || typeof sendMessage !== "function") {
    return { render() {} };
  }

  const buttons = Array.isArray(modeButtons) ? modeButtons.filter(Boolean) : [];
  let currentMode = "latest";
  let lastState = null;
  const titleRequests = new Map();

  if (historyList) {
    historyList.setAttribute("role", "tabpanel");
  }

  const openHistory = document.getElementById("openHistory");
  openHistory?.addEventListener("click", () => {
    const url = new URL(chrome.runtime.getURL("src/popup/history.html"));
    if (currentMode === "deleted") url.searchParams.set("mode", "removed");
    if (lastState?.currentListId) url.searchParams.set("listId", lastState.currentListId);
    chrome.tabs.create({ url: url.href });
  });

  function updateButtonsState() {
    let activeId = null;
    buttons.forEach((button) => {
      const mode = button?.dataset?.historyMode;
      const isActive = mode === currentMode;
      button.classList.toggle("is-active", isActive);
      button.setAttribute("aria-selected", isActive ? "true" : "false");
      if (isActive) {
        button.setAttribute("tabindex", "0");
        if (button.id) {
          activeId = button.id;
        }
      } else {
        button.setAttribute("tabindex", "-1");
      }
    });
    if (historyList && activeId) {
      historyList.setAttribute("aria-labelledby", activeId);
    }
  }

  function setMode(mode) {
    if (!mode || mode === currentMode) {
      return;
    }
    currentMode = mode;
    updateButtonsState();
    renderHistory(lastState);
  }

  buttons.forEach((button) => {
    button.addEventListener("click", () => {
      const mode = button?.dataset?.historyMode;
      if (mode) {
        setMode(mode);
      }
    });
  });

  updateButtonsState();

  function renderHistory(state) {
    lastState = state;
    historyList.textContent = "";
    const modeConfig = MODE_CONFIG[currentMode] || MODE_CONFIG.latest;
    const items = modeConfig.source(state);
    const limit = modeConfig.limit;
    let rendered = 0;

    if (!items.length) {
      if (historyEmpty) {
        historyEmpty.textContent = state?.legacyHistoryCount
          ? `Нет видео для возврата в этом разделе. Вся история → Без категории — ${state.legacyHistoryCount}.`
          : currentMode === "deleted" ? "Нет удалённых видео для возврата" : "Нет просмотренных видео для возврата";
        historyEmpty.hidden = false;
      }
      return;
    }
    if (historyEmpty) {
      historyEmpty.textContent = modeConfig.emptyText;
      historyEmpty.hidden = true;
    }
    const missing = [];
    items.forEach((entry, index) => {
      if (typeof limit === "number" && rendered >= limit) {
        return;
      }
      const position = Number.isInteger(entry.__historyPosition)
        ? entry.__historyPosition
        : index;
      const dataset = { id: entry.id, position, listId: entry.listId || "", timestamp: entry.timestamp };

      const detailParts = buildDetailParts(entry, {
        listIdKey: "listId",
        getListName,
      });

      const isDeletedMode = modeConfig.restore === "deleted";
      const restoreAction = isDeletedMode ? "restore-deleted" : "restore";
      const restoreTitle = isDeletedMode
        ? "Восстановить в список"
        : currentMode === "latest" ? "Вернуть и воспроизвести" : "Вернуть без запуска";

      const element = createVideoItem(entry, {
        tag: "li",
        classes: ["video-item--static"],
        dataset,
        thumbnail: { fallback: fallbackThumbnail },
        details: detailParts,
        detailActions: [
          {
            className: "video-copy-link",
            textContent: "",
            title: "Скопировать ссылку на видео",
          },
        ],
        actions: [
          {
            className: "icon-button history-restore",
            textContent: "↺",
            title: restoreTitle,
            dataset: { action: restoreAction },
          },
        ],
      });

      if (!entry.title) missing.push([entry.id, element]);
      historyList.appendChild(element);
      rendered += 1;
    });

    if (missing.length) {
      const ids = missing.map(([id]) => id).filter(id => !titleRequests.has(id));
      if (ids.length) {
        const batch = sendMessage("playlist:historyTitles", { ids }).catch(() => null);
        for (const id of ids) titleRequests.set(id, batch);
      }
      for (const [id, element] of missing) {
        titleRequests.get(id).then(result => {
          const title = result?.titles?.find(item => item.id === id)?.title;
          const node = element.querySelector(".video-title");
          if (title && node) node.textContent = title;
        });
      }
    }
    if (rendered === 0 && historyEmpty) {
      historyEmpty.hidden = false;
    }
  }

  function handleHistoryClick(event) {
    const copyLinkBtn = event.target.closest(".video-copy-link");
    if (copyLinkBtn) {
      event.stopPropagation();
      const videoId = copyLinkBtn.closest(".video-item")?.dataset.id;
      if (videoId) {
        navigator.clipboard
          .writeText(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`)
          .then(() => setStatus("Ссылка на видео скопирована", "success", 2200))
          .catch((err) => {
            console.error("Failed to copy video link", err);
            setStatus("Не удалось скопировать ссылку", "error", 3500);
          });
      }
      return;
    }
    const restoreBtn = event.target.closest("[data-action='restore']");
    const restoreDeletedBtn = event.target.closest(
      "[data-action='restore-deleted']"
    );
    if (!restoreBtn && !restoreDeletedBtn) return;
    event.stopPropagation();
    const li = event.target.closest(".video-item");
    if (!li) return;
    const position = Number(li.dataset.position || "0");
    const target = { id: li.dataset.id, listId: li.dataset.listId,
      watchedAt: Number(li.dataset.timestamp), removedAt: Number(li.dataset.timestamp) };
    if (restoreDeletedBtn) {
      setStatus("Восстанавливаю видео...", "info");
      hideMoveMenu();
      sendMessage("playlist:restoreDeleted", { position, target })
        .then((state) => {
          if (state) onStateChange(state.state || state);
        })
        .catch((err) => {
          console.error(err);
          setStatus("Не удалось восстановить видео", "error", 3000);
        });
      return;
    }
    setStatus("Возвращаю видео...", "info");
    hideMoveMenu();
    sendMessage(currentMode === "latest" ? "playlist:playPrevious" : "playlist:restoreRecent",
      { position, target, placement: "beforeCurrent", id: li.dataset.id, listId: li.dataset.listId })
      .then((state) => {
        if (state) onStateChange(state.state || state);
      })
      .catch((err) => {
        console.error(err);
        setStatus("Не удалось вернуть видео", "error", 3000);
      });
  }

  historyList.addEventListener("click", handleHistoryClick);

  return {
    render: renderHistory,
  };
}
