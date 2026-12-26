// Chrome Identity reports network failures through runtime.lastError.
export function authNetworkMessage(error) {
  const text = String(error?.message || error || "");
  if (!/OAuth2.*Connection failed/i.test(text)) return "";
  return text.includes("(-105)")
    ? "Chrome не получил адрес Google (DNS, −105). Повторим автоматически."
    : "Сбой подключения к Google при входе. Повторим автоматически.";
}
