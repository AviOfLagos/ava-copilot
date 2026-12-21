/**
 * Who an email from an agent may go to (docs/growth-team.md, Part 12), shared by the extension and Ava Brain so both
 * judge an address the same way. Plain code, no model.
 */

// New people one sender's agents may email in a day, to start (Part 12)
export const MAIL_NEW_PEOPLE_PER_DAY = 20;

/** An address in one form: lower case, no "+tag", and the address alone from `Name <a@b.com>`. */
export function mailAddress(text: string): string {
  const angled = /<([^<>\s]+)>\s*$/.exec(text.trim());
  const address = (angled ? angled[1] : text).trim().toLowerCase();
  const at = address.lastIndexOf('@');
  if (at <= 0) return address;
  return `${address.slice(0, at).replace(/\+.*$/, '')}${address.slice(at)}`;
}

const EMAIL = /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[a-z]{2,}$/i;

// Personal mailboxes, by name whatever the country ending (yahoo.co.uk, hotmail.com.br, gmx.net…)
const PERSONAL_NAMES =
  /^(?:gmail|googlemail|yahoo|ymail|rocketmail|hotmail|outlook|live|msn|windowslive|aol|icloud|proton|protonmail|gmx|yandex|zoho|mail|inbox|fastmail|tutanota|tuta|hushmail|lycos|rediffmail|naver|daum|hanmail|libero|virgilio|laposte|orange|wanadoo|free|sfr|seznam|wp|onet|interia|rambler|sina|sohu|aliyun|foxmail)\.(?:[a-z]{2,3}|co\.[a-z]{2}|com\.[a-z]{2})$/;
const PERSONAL_EXACT = new Set([
  'me.com',
  'mac.com',
  'pm.me',
  'hey.com',
  'qq.com',
  '163.com',
  '126.com',
  'yeah.net',
  'web.de',
  't-online.de',
  'freenet.de',
  'mail.ru',
  'bk.ru',
  'list.ru',
  'uol.com.br',
  'bol.com.br',
  'terra.com.br',
  'ig.com.br',
  'btinternet.com',
  'sky.com',
  'comcast.net',
  'verizon.net',
  'att.net',
  'sbcglobal.net',
]);

export const isEmail = (address: string) => EMAIL.test(address.trim());

export function isPersonalMailbox(address: string): boolean {
  const domain = mailAddress(address).split('@')[1] ?? '';
  return PERSONAL_EXACT.has(domain) || PERSONAL_NAMES.test(domain);
}

// Tools that send mail: NexMail's send_email and reply_to_conversation, and any send_/reply_/forward_ tool it adds
const SENDS = /^(send|reply|forward)(_|$)/;

/** Whether a connector is NexMail: added from the suggestion, or named so. */
export function isMailConnector(row: { name: string; url: string }): boolean {
  if (/^nex\s*mail$/i.test(row.name.trim())) return true;
  try {
    return /(^|\.)nexmail\.nexprove\.com$/.test(new URL(row.url).hostname);
  } catch {
    return false;
  }
}

export const sendsMail = (tool: string) => SENDS.test(tool);
