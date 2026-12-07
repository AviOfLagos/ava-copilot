/**
 * The sites a chat is about (#213, the panel's per-tab chats as per-site chats in the app): the web addresses in his
 * messages and in Ava's tool steps (a page she read, a browser task), newest first. Shown under the chat's name in the
 * list, and searched like its words, so "github" finds the chats about github.com. Plain code, no model.
 */

export const SITES_MAX = 3;
// A site name longer than this is not one he would recognise, and would crowd the list
const SITE_LENGTH_MAX = 60;
// Only so much of each text is looked at, so a pasted page costs no more than a short message
const TEXT_MAX = 20_000;

const URL_PATTERN = /https?:\/\/[^\s"'<>()\\]+/gi;

/** The site of one address, as he would say it: "github.com", never "www.github.com"; null when it is not one. */
export function siteOf(address: string): string | null {
  try {
    const url = new URL(address);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    // Loopback and bare names (localhost, a printer) are not sites he browses
    if (!host.includes('.') || host.length > SITE_LENGTH_MAX || /^(\d+\.){3}\d+$/.test(host) || host === '127.0.0.1')
      return null;
    return host;
  } catch {
    return null;
  }
}

/** The sites in these texts, newest first (texts come oldest first), each once, at most SITES_MAX. */
export function sitesIn(texts: string[]): string[] {
  const found: string[] = [];
  for (let i = texts.length - 1; i >= 0 && found.length < SITES_MAX; i--) {
    const inText: string[] = [];
    for (const match of texts[i].slice(0, TEXT_MAX).matchAll(URL_PATTERN)) {
      const site = siteOf(match[0].replace(/[.,;:!?]+$/, ''));
      if (site && !inText.includes(site)) inText.push(site);
    }
    for (const site of inText) {
      if (found.length >= SITES_MAX) break;
      if (!found.includes(site)) found.push(site);
    }
  }
  return found;
}
