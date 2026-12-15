// Il testo dentro un blocco: codice, grassetto, corsivo, link. Prima si protegge l'HTML.
export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Gli indirizzi accettati nei link: niente javascript: e simili. */
export function safeUrl(url: string): string {
  return /^(https?:|mailto:|\/|#|\.)/i.test(url.trim()) ? url.trim() : "#";
}

export function inline(text: string): string {
  // Il codice prima di tutto: dentro non vale altra sintassi.
  const codes: string[] = [];
  let out = escapeHtml(text).replace(/`([^`]+)`/g, (_, code: string) => {
    codes.push(`<code>${code}</code>`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label: string, url: string) => `<a href="${safeUrl(url)}">${label}</a>`);
  out = out.replace(/\*(.+?)\*/g, "<em>$1</em>");
  out = out.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  return out.replace(/\u0000(\d+)\u0000/g, (_, i: string) => codes[Number(i)]!);
}
