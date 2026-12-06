import {
  MEDIA_SESSION_OWNERSHIP,
  MEDIA_SESSION_TRACK,
} from "./mediaSessionEvents.js";

const session = navigator.mediaSession;
if (session) {
  const setActionHandler = session.setActionHandler.bind(session);
  const trackActions = new Map([
    ["nexttrack", null],
    ["previoustrack", null],
  ]);
  let controlled = false;

  function dispatchTrackAction(details) {
    const event = new CustomEvent(MEDIA_SESSION_TRACK, {
      detail: details.action,
      cancelable: true,
    });
    if (window.dispatchEvent(event)) {
      trackActions.get(details.action)?.(details);
    }
  }

  // YouTube can register its actions again during the lifetime of a video.
  // Keep its latest handlers so control can be handed back on navigation.
  session.setActionHandler = function (action, handler) {
    if (!trackActions.has(action) || !controlled) {
      setActionHandler(action, handler);
    }
    if (trackActions.has(action)) {
      trackActions.set(action, handler);
    }
  };

  window.addEventListener(MEDIA_SESSION_OWNERSHIP, (event) => {
    const next = event.detail === true;
    if (controlled === next) return;
    controlled = next;
    for (const [action, handler] of trackActions) {
      setActionHandler(action, controlled ? dispatchTrackAction : handler);
    }
  });
}
