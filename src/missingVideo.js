// Match the visible player notice, never a generic availability or network error.
export function confirmsMissingVideo(text) {
  const message = String(text || "").replace(/\s+/g, " ").trim()
    .replace(/^(?:видео недоступно|video unavailable)[.!:]?\s*/iu, "");
  return [
    /^this video (?:has been |was |is )(?:removed|deleted)/iu,
    /^this video (?:does not exist|doesn't exist|no longer exists)/iu,
    /^(?:the uploader has removed this video|video not found)/iu,
    /^(?:это |данное )?видео (?:(?:было )?удалено|(?:больше )?не существует|не найдено)/iu,
    /^(?:автор|пользователь) удалил (?:это )?видео/iu,
  ].some(pattern => {
    const match = message.match(pattern);
    return match && /^[\s.!?,:]|^$/.test(message.slice(match[0].length));
  });
}
