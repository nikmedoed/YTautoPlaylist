(() => {
  // src/content/playback/mediaSessionEvents.js
  var MEDIA_SESSION_OWNERSHIP = "yta:media-session-ownership";
  var MEDIA_SESSION_TRACK = "yta:media-session-track";

  // src/content/playback/mediaSessionPage.js
  var session = navigator.mediaSession;
  if (session) {
    let dispatchTrackAction = function(details) {
      const event = new CustomEvent(MEDIA_SESSION_TRACK, {
        detail: details.action,
        cancelable: true
      });
      if (window.dispatchEvent(event)) {
        trackActions.get(details.action)?.(details);
      }
    };
    const setActionHandler = session.setActionHandler.bind(session);
    const trackActions = /* @__PURE__ */ new Map([
      ["nexttrack", null],
      ["previoustrack", null]
    ]);
    let controlled = false;
    session.setActionHandler = function(action, handler) {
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
})();
