/** Per-tab navigation state kept across a refresh. Storage can be unavailable in some browsers. */
export function readChatNavigation<T>(key: string, parse: (value: unknown) => T): T | undefined {
  try {
    const value = window.sessionStorage.getItem(`orbit.chat.${key}`);
    if (value !== null) return parse(JSON.parse(value));
  } catch { /* A fresh tab can still use the workbench. */ }
}

/** Saves UI navigation only. Conversation data and workspace assignments remain server-owned. */
export function saveChatNavigation(key: string, value: unknown) {
  try {
    window.sessionStorage.setItem(`orbit.chat.${key}`, JSON.stringify(value));
  } catch { /* Storage availability must not block navigation. */ }
}
