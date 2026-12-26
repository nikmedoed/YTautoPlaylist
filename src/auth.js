// Chrome and YouTube authentication helper. Contains token retrieval and auth retry behavior for API calls.
import { authNetworkMessage } from "./authNetwork.js";

if (typeof chrome !== "undefined") {
  chrome.storage.local.set({ authStatus: false });
}
let currentToken = null;

export async function clearToken() {
  const token = currentToken;
  currentToken = null;
  if (typeof chrome !== "undefined") {
    chrome.storage.local.set({ authStatus: false });
    if (token) {
      await new Promise((resolve) => {
        chrome.identity.removeCachedAuthToken({ token }, resolve);
      });
    }
  }
}

export function signInUser() {
  if (typeof chrome === "undefined") {
    return Promise.reject(new Error("chrome API unavailable"));
  }
  if (currentToken) {
    chrome.identity.removeCachedAuthToken({ token: currentToken }, () => {});
    currentToken = null;
  }
  return new Promise((resolve, reject) => {
    chrome.identity.getAuthToken({ interactive: true }, (token) => {
      if (chrome.runtime.lastError || !token) {
        console.error("Failed to obtain token", chrome.runtime.lastError);
        chrome.storage.local.set({ authStatus: false });
        reject(chrome.runtime.lastError);
      } else {
        currentToken = token;
        chrome.storage.local.set({ authStatus: true });
        resolve(token);
      }
    });
  });
}

function requestSilentToken() {
  return new Promise((resolve, reject) => {
    chrome.identity.getAuthToken({ interactive: false }, (token) => {
      const error = chrome.runtime.lastError;
      if (error || !token) {
        reject(new Error(error?.message || "Auth token unavailable"));
        return;
      }
      currentToken = token;
      chrome.storage.local.set({ authStatus: true });
      resolve(token);
    });
  });
}

export async function getToken({ interactive = true } = {}) {
  if (typeof chrome === "undefined") throw new Error("chrome API unavailable");
  if (currentToken) return currentToken;
  try {
    return await requestSilentToken();
  } catch (error) {
    // A network failure cannot be fixed by prompting for consent.
    // Retry only token acquisition, never replay a Drive write.
    if (authNetworkMessage(error)) {
      await new Promise(resolve => setTimeout(resolve, 1500));
      return currentToken || requestSilentToken();
    }
    if (!interactive) throw error;
    return signInUser();
  }
}
