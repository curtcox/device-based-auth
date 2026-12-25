/** This browser's localStorage, or null where the browser refuses it (private windows, blocked site data). */
export function store() { try { return window.localStorage; } catch { return null; } }
