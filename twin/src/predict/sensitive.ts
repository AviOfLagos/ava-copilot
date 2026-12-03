/**
 * Money, legal and medical talk (docs/twin/README.md, rule 4). A draft for such a message may be shown; it is never
 * sent without the user. Plain word lists, erring towards marking too much.
 */

export type Sensitive = 'money' | 'legal' | 'medical';

const MONEY =
  /(?:[₦$£€]\s?\d|\b\d[\d,.]*\s?(?:k|m|naira|ngn|usd|dollars?|pounds?|euros?|bucks)\b|\b(?:send|transfer|pay|paid|payment|refund|loan|lend|borrow|owe|debt|invoice|salary|account (?:number|details|no)|acct|bank|deposit|urgent 2k|airtime|crypto|bitcoin|usdt|wallet address|price|discount|quote|balance)\b)/i;
const LEGAL =
  /\b(?:lawyer|attorney|barrister|court|sue|sued|lawsuit|legal|contract|agreement|affidavit|police|arrest(?:ed)?|bail|tenancy|eviction|nda|liable|liability|settlement|summons|visa|immigration)\b/i;
const MEDICAL =
  /\b(?:diagnos\w+|hospital|doctor|clinic|surgery|prescription|medication|dosage|symptoms?|pregnan\w+|test results?|scan results?|blood (?:test|pressure|sugar)|cancer|hiv|malaria|typhoid|therapy|therapist|depress\w+|suicid\w+|overdose|emergency)\b/i;

export function sensitiveIn(...texts: string[]): Sensitive | null {
  const text = texts.join('\n');
  if (MONEY.test(text)) return 'money';
  if (LEGAL.test(text)) return 'legal';
  if (MEDICAL.test(text)) return 'medical';
  return null;
}
