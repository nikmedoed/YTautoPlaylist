// YouTube playback error monitor. Only explicit removal notices may advance the queue.
import {
  determinePageContext,
  getCurrentVideoId,
  inlinePlaylistState,
  sendMessage,
  state,
  ytaDiagMeasure,
} from "../core/base.js";
import { confirmsMissingVideo } from "../../missingVideo.js";
import { parseVideoId } from "../../utils.js";
import { showPlaybackNotification } from "./notification.js";

const playerErrorObserverState = {
  observer: null,
  host: null,
};
let playerErrorEventsBound = false;

function extractPlayerErrorMessage(details) {
  if (!details) {
    return "";
  }
  if (typeof details === "string") {
    return details;
  }
  if (typeof details.message === "string" && details.message.trim()) {
    return details.message;
  }
  if (typeof details.errorMessage === "string" && details.errorMessage.trim()) {
    return details.errorMessage;
  }
  if (typeof details.reason === "string" && details.reason.trim()) {
    return details.reason;
  }
  if (typeof details.status === "string" && details.status.trim()) {
    return details.status;
  }
  if (typeof details.errorCode === "string" && details.errorCode.trim()) {
    return details.errorCode;
  }
  if (typeof details.data === "object" && details.data !== null) {
    return extractPlayerErrorMessage(details.data);
  }
  return "";
}

function readPlayerResponseCandidates() {
  const candidates = [];
  if (
    window.ytInitialPlayerResponse &&
    typeof window.ytInitialPlayerResponse === "object"
  ) {
    candidates.push(window.ytInitialPlayerResponse);
  }
  const rawResponse = window.ytplayer?.config?.args?.player_response;
  if (rawResponse) {
    if (typeof rawResponse === "object") {
      candidates.push(rawResponse);
    } else if (typeof rawResponse === "string") {
      try {
        const parsed = JSON.parse(rawResponse);
        if (parsed && typeof parsed === "object") {
          candidates.push(parsed);
        }
      } catch {
        /* ignore malformed player_response */
      }
    }
  }
  return candidates;
}

function extractPlayabilityIssue() {
  const responses = readPlayerResponseCandidates();
  for (const response of responses) {
    const status = String(response?.playabilityStatus?.status || "").trim();
    if (!status || status === "OK") {
      continue;
    }
    const reason =
      response?.playabilityStatus?.reason ||
      response?.playabilityStatus?.errorScreen?.playerErrorMessage?.simpleText ||
      response?.playabilityStatus?.messages?.[0] ||
      status;
    return { status, reason };
  }
  return null;
}

function isElementVisible(element) {
  if (!element || element.nodeType !== Node.ELEMENT_NODE) {
    return false;
  }
  if (element.hasAttribute("hidden")) {
    return false;
  }
  const style = window.getComputedStyle(element);
  if (!style || style.display === "none" || style.visibility === "hidden") {
    return false;
  }
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

// A recycled watch page can still show the previous video's error panel.
const observedPanels = new WeakMap();
let pendingPanel = null;

function checkMissingPanel() {
  const videoId = getCurrentVideoId();
  const listId = inlinePlaylistState.currentListId;
  const host = document.querySelector("ytd-watch-flexy[video-id]");
  if (!videoId || !listId || state.watchNavigationPending || !navigator.onLine ||
      parseVideoId(location.href) !== videoId || host?.getAttribute("video-id") !== videoId ||
      inlinePlaylistState.currentVideoId !== videoId) return false;
  const panel = [...host.querySelectorAll(
    "ytd-player-error-message-renderer, yt-playability-error-supported-renderers, .ytp-error-content-wrap"
  )].find(node => isElementVisible(node) && confirmsMissingVideo(node.innerText));
  if (!panel) return false;
  const reason = panel.innerText;
  const previous = observedPanels.get(panel);
  if (previous && previous.videoId !== videoId && previous.reason === reason) return false;
  if (pendingPanel === panel || (previous?.sent && previous.videoId === videoId)) return true;
  observedPanels.set(panel, { videoId, reason });
  pendingPanel = panel;
  window.setTimeout(async () => {
    if (pendingPanel !== panel) return;
    pendingPanel = null;
    if (state.watchNavigationPending || !navigator.onLine || !host.isConnected ||
        !host.contains(panel) || host.getAttribute("video-id") !== videoId ||
        parseVideoId(location.href) !== videoId || getCurrentVideoId() !== videoId ||
        inlinePlaylistState.currentListId !== listId || inlinePlaylistState.currentVideoId !== videoId ||
        !isElementVisible(panel) || panel.innerText !== reason) return;
    observedPanels.set(panel, { videoId, reason, sent: true });
    const response = await sendMessage("player:confirmedMissing", { videoId, listId, reason });
    if (response?.nextVideoId && !response.navigated && !state.watchNavigationPending &&
        parseVideoId(location.href) === videoId) {
      location.assign("/watch?v=" + encodeURIComponent(response.nextVideoId));
    }
  }, 1500);
  return true;
}

export function detectUnavailableWatchState() {
  const run = () => {
    if (determinePageContext() !== "watch") {
      return false;
    }
    if (checkMissingPanel()) return true;
    const playabilityIssue = extractPlayabilityIssue();
    if (playabilityIssue) {
      handleVideoUnavailable(
        { reason: playabilityIssue.reason || playabilityIssue.status }
      );
      return true;
    }
    const host = document.querySelector("ytd-watch-flexy");
    if (host && host.hasAttribute("player-unavailable")) {
      const reason = host.getAttribute("player-unavailable") || "";
      const message = host.getAttribute("player-error-message") || reason;
      if (message && message.trim()) {
        handleVideoUnavailable({ reason: message });
        return true;
      }
    }
    const offlineSlate = document.querySelector(".ytp-offline-slate");
    if (offlineSlate && isElementVisible(offlineSlate)) {
      const mainTextElement = offlineSlate.querySelector(
        ".ytp-offline-slate-main-text"
      );
      const subtitleTextElement = offlineSlate.querySelector(
        ".ytp-offline-slate-subtitle-text"
      );
      const mainText = (
        (mainTextElement?.textContent || mainTextElement?.getAttribute("aria-label") || "")
      ).trim();
      const subtitleText = (
        subtitleTextElement?.textContent ||
        subtitleTextElement?.getAttribute("aria-label") ||
        ""
      ).trim();
      handleVideoUnavailable({
        reason: [mainText, subtitleText].filter(Boolean).join(". ") || "OFFLINE_SLATE",
      });
      return true;
    }
    const promo = document.querySelector("ytd-background-promo-renderer");
    if (promo && isElementVisible(promo)) {
      const title = promo.querySelector(".promo-title");
      const body = promo.querySelector(".promo-body-text");
      const text =
        (body && body.textContent && body.textContent.trim()) ||
        (title && title.textContent && title.textContent.trim()) ||
        "";
      handleVideoUnavailable({ reason: text });
      return true;
    }
    const errorRenderer = document.querySelector("ytd-player-error-message-renderer");
    if (errorRenderer && isElementVisible(errorRenderer)) {
      const text = errorRenderer.textContent ? errorRenderer.textContent.trim() : "";
      handleVideoUnavailable({ reason: text });
      return true;
    }
    const playabilityError = document.querySelector(
      "yt-playability-error-supported-renderers"
    );
    if (playabilityError && isElementVisible(playabilityError)) {
      const text = playabilityError.textContent ? playabilityError.textContent.trim() : "";
      if (text) {
        handleVideoUnavailable({ reason: text });
        return true;
      }
    }
    return false;
  };
  return ytaDiagMeasure("player.detectUnavailableWatchState", run);
}

export function handleVideoUnavailable(details = {}) {
  const videoId = getCurrentVideoId();
  if (!videoId) {
    return;
  }
  if (state.lastUnavailableVideoId === videoId) {
    return;
  }
  state.lastUnavailableVideoId = videoId;
  const reason = extractPlayerErrorMessage(details) || "";
  const trimmedReason = reason.trim();
  showPlaybackNotification({
    title: "Очередь сохранена",
    body: trimmedReason || "Не удалось загрузить видео. Повторите попытку или переключите вручную.",
    duration: 6000,
  });
}

function teardownPlayerErrorObserver() {
  if (playerErrorObserverState.observer) {
    try {
      playerErrorObserverState.observer.disconnect();
    } catch {
      /* ignore */
    }
  }
  playerErrorObserverState.observer = null;
  playerErrorObserverState.host = null;
}

function handlePlayerErrorMutation(target) {
  if (!target) {
    return;
  }
  if (detectUnavailableWatchState()) {
    return;
  }
  const message = target.getAttribute("player-error-message");
  if (message && message.trim()) {
    handleVideoUnavailable({ reason: message });
  }
}

function ensurePlayerErrorObserver() {
  if (
    playerErrorObserverState.host &&
    !document.contains(playerErrorObserverState.host)
  ) {
    teardownPlayerErrorObserver();
  }
  const host = document.querySelector("ytd-watch-flexy");
  if (!host) {
    teardownPlayerErrorObserver();
    return;
  }
  if (playerErrorObserverState.host === host) {
    return;
  }
  teardownPlayerErrorObserver();
  const observer = new MutationObserver(() => {
    handlePlayerErrorMutation(host);
  });
  observer.observe(host, {
    attributes: true,
    attributeFilter: ["player-error-message"],
  });
  playerErrorObserverState.observer = observer;
  playerErrorObserverState.host = host;
  handlePlayerErrorMutation(host);
}

function ensurePlayerErrorEvents() {
  if (playerErrorEventsBound) {
    return;
  }
  const errorListener = (event) => {
    if (!event) return;
    handleVideoUnavailable(event.detail || event);
  };
  const pageDataListener = (event) => {
    const detail = event?.detail;
    if (!detail) {
      return;
    }
    const playerResponse =
      detail.pageData?.playerResponse ||
      detail.playerResponse ||
      detail.response?.playerResponse;
    if (!playerResponse) {
      return;
    }
    const status = playerResponse?.playabilityStatus?.status || "";
    if (!status || status === "OK") {
      return;
    }
    const reason =
      playerResponse.playabilityStatus?.reason ||
      playerResponse.playabilityStatus?.errorScreen?.playerErrorMessage?.simpleText ||
      status;
    handleVideoUnavailable({ reason });
  };
  window.addEventListener("yt-player-error", errorListener, true);
  window.addEventListener("yt-page-data-updated", pageDataListener, true);
  playerErrorEventsBound = true;
}

export function ensurePlayerErrorMonitoring() {
  ensurePlayerErrorEvents();
  ensurePlayerErrorObserver();
}
