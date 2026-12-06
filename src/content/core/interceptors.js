// YouTube navigation interceptor. Contains hooks for SPA navigation events and page-change detection.
import { canHandlePlaybackActions, getCurrentVideoId, state } from "./base.js";
import { parseVideoId } from "../../utils.js";
import { requestNext, requestPrevious } from "../playback/controls.js";
import { MEDIA_SESSION_TRACK } from "../playback/mediaSessionEvents.js";

export function setupControlInterceptors() {
  window.addEventListener(MEDIA_SESSION_TRACK, (event) => {
    const videoId = getCurrentVideoId();
    if (!state.controlsActive || !videoId || videoId !== parseVideoId(window.location.href)) return;
    if (event.detail === "nexttrack") {
      event.preventDefault();
      requestNext();
    } else if (event.detail === "previoustrack") {
      event.preventDefault();
      requestPrevious();
    }
  });

  document.addEventListener(
    "click",
    (event) => {
      if (!canHandlePlaybackActions()) return;
      const path = event.composedPath();
      const hasNext = path.some(
        (node) => node?.classList && node.classList.contains("ytp-next-button")
      );
      const hasPrev = path.some(
        (node) => node?.classList && node.classList.contains("ytp-prev-button")
      );
      if (hasNext) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        requestNext();
      } else if (hasPrev) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        requestPrevious();
      }
    },
    true
  );

  document.addEventListener(
    "keydown",
    (event) => {
      const code = event.code;
      const key = event.key;
      const isMediaNext =
        code === "MediaTrackNext" || key === "MediaTrackNext";
      const isMediaPrevious =
        code === "MediaTrackPrevious" || key === "MediaTrackPrevious";
      if (isMediaNext || isMediaPrevious) {
        if (!canHandlePlaybackActions()) return;
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        if (isMediaNext) {
          requestNext();
        } else {
          requestPrevious();
        }
        return;
      }
      if (!canHandlePlaybackActions()) return;
      if (event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const lower = (event.key || "").toLowerCase();
        if (lower === "n") {
          event.preventDefault();
          requestNext();
        } else if (lower === "p") {
          event.preventDefault();
          requestPrevious();
        }
      }
    },
    true
  );
}
