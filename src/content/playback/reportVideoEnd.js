// A waking service worker may lose the first message. Concurrent reports
// for the same tab and video share one advance in the background.
export async function reportVideoEnd(send, isCurrent) {
  for (const delay of [0, 350, 1200]) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    if (!isCurrent()) return null;
    let timer;
    try {
      const response = await Promise.race([
        send(),
        new Promise((resolve) => {
          timer = setTimeout(() => resolve(null), 5000);
        }),
      ]);
      if (response && !response.error) return response;
    } catch (error) {
      console.debug("Video end report failed", error);
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}
