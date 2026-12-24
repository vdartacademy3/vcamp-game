/**
 * Multilingual text language detection helper (Tamil, Tanglish, English).
 */
export function detectLanguage(text: string): 'ta' | 'en' | 'tanglish' {
  const tamilRegex = /[\u0B80-\u0BFF]/;
  if (tamilRegex.test(text)) {
    return 'ta';
  }

  const tanglishPatterns = [
    /\b(epdi|eppadi|irukinga|irukka|vaanga|ponga|sollunga|solu|pannunga|panna|venum|venam|aama|illa|romba|nalla|theriyum|theriyala|enna|edhu|yaar|enge|engu|kooda|apram|appuram)\b/i,
    /\b(vanakkam|nanri|kudunga|edunga|paaru|kelu|solunga|theriyum)\b/i,
  ];

  if (tanglishPatterns.some((pattern) => pattern.test(text))) {
    return 'tanglish';
  }

  return 'en';
}
