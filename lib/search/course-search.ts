import type { SearchDocument } from "@/lib/search/course-index";

/**
 * Поиск по теории модулей и заданиям.
 *
 * Индекс небольшой (30 модулей, ~150 заданий), поэтому запрос разбирается
 * целиком в памяти: полнотекстовый индекс БД здесь не нужен.
 */

/** Результат поиска с готовым фрагментом текста. */
export interface SearchHit {
  document: SearchDocument;
  /** Фрагмент текста с подсвеченными вхождениями: [{text, hit}]. */
  snippet: SnippetPart[];
  /** Число совпадений — по нему сортируются результаты. */
  score: number;
}

export interface SnippetPart {
  text: string;
  hit: boolean;
}

/** Нормализация строки: регистр, «ё» и лишние пробелы. */
export function normalize(text: string): string {
  return text.toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ").trim();
}

/**
 * Markdown превращается в читаемый текст: в сниппете ученик не должен
 * видеть служебные символы разметки.
 */
export function toPlainText(markdown: string): string {
  return markdown
    .replace(/```[a-zA-Z]*\n?/g, "\n")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+\.\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/^\s*\|.*\|\s*$/gm, "")
    .replace(/^\s*[-:| ]+\s*$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Запрос: слова и фразы в кавычках. */
export interface ParsedQuery {
  /** Фразы в кавычках — ищутся как есть, целиком. */
  phrases: string[];
  /** Отдельные слова — ищутся по отдельности. */
  terms: string[];
}

/** Разбирает запрос пользователя на слова и фразы. */
export function parseQuery(query: string): ParsedQuery {
  const phrases: string[] = [];
  const terms: string[] = [];

  const pattern = /"([^"]+)"|(\S+)/g;
  let match = pattern.exec(query);

  while (match) {
    if (match[1]) {
      const phrase = normalize(match[1]);
      if (phrase) phrases.push(phrase);
    } else if (match[2]) {
      const term = normalize(match[2]);
      if (term) terms.push(term);
    }
    match = pattern.exec(query);
  }

  return { phrases, terms };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Регулярное выражение для терма.
 *
 * «е» и «ё» считаются одной буквой: искомое «список» должно находиться
 * и в «списокъ», и в «список».
 */
function termPattern(term: string): RegExp {
  const letters = [...term].map((char) => (char === "е" ? "[её]" : escapeRegExp(char))).join("");
  return new RegExp(letters, "iu");
}

/**
 * Слово целиком встречается в тексте?
 * Границы проверяются по буквам и цифрам, чтобы «print» не находился в «printx».
 */
function hasWord(text: string, word: string): boolean {
  const pattern = new RegExp(`(^|[^\\p{L}\\p{N}_])${escapeRegExp(word)}($|[^\\p{L}\\p{N}_])`, "u");
  return pattern.test(text);
}

/**
 * Слово начинается с терма: по «спи» находится «список».
 *
 * Граница задаётся явно, а не через \b: в JavaScript \b опирается на
 * ASCII-слово и не работает с кириллицей.
 */
function startsWithWord(text: string, term: string): boolean {
  const pattern = new RegExp(`(^|[^\\p{L}\\p{N}_])${escapeRegExp(term)}`, "u");
  return pattern.test(text);
}

/** Все термы встречаются в документе (с учётом начала слова для терма). */
function matchesTerms(text: string, terms: string[]): number {
  let matched = 0;

  for (const term of terms) {
    if (hasWord(text, term) || startsWithWord(text, term)) {
      matched += 1;
    }
  }

  return matched;
}

/** Оценка документа по запросу. */
function scoreDocument(document: SearchDocument, parsed: ParsedQuery): number {
  const title = normalize(document.title);
  const text = normalize(document.text);
  const haystack = `${title} ${text}`;

  let score = 0;

  for (const phrase of parsed.phrases) {
    if (!haystack.includes(phrase)) return 0;
    score += 40;
    if (title.includes(phrase)) score += 20;
  }

  if (parsed.terms.length > 0) {
    const matched = matchesTerms(haystack, parsed.terms);
    if (matched === 0) return 0;

    // Совпадение в заголовке весит больше, чем в тексте.
    const matchedInTitle = matchesTerms(title, parsed.terms);
    score += matched * 10 + matchedInTitle * 15;

    // Точное совпадение слова целиком — сильнее, чем совпадение начала слова.
    for (const term of parsed.terms) {
      if (hasWord(haystack, term)) score += 3;
    }
  }

  if (score === 0) return 0;

  // Совпадения в начале раздела читаются лучше.
  score += Math.max(0, 5 - Math.floor(document.text.length / 800));

  return score;
}

/**
 * Фрагмент текста вокруг первого совпадения с подсветкой.
 *
 * Совпадения ищутся в исходном тексте, а не в нормализованном: иначе
 * смещения вхождений не совпадут с границами фрагмента.
 */
export function buildSnippet(document: SearchDocument, parsed: ParsedQuery): SnippetPart[] {
  const text = toPlainText(document.text);
  if (!text) return [];

  const needles = [...parsed.phrases, ...parsed.terms].filter(Boolean);
  if (needles.length === 0) {
    return [{ text: text.slice(0, 220), hit: false }];
  }

  // Первое совпадение задаёт начало фрагмента.
  let firstIndex = -1;
  for (const needle of needles) {
    const match = termPattern(needle).exec(text);
    if (match && (firstIndex === -1 || match.index < firstIndex)) firstIndex = match.index;
  }

  if (firstIndex === -1) {
    return [{ text: text.slice(0, 220), hit: false }];
  }

  const start = Math.max(0, firstIndex - 80);
  const end = Math.min(text.length, firstIndex + 140);
  const window = text.slice(start, end);

  const parts: SnippetPart[] = [];
  let cursor = 0;

  while (cursor < window.length) {
    let hitIndex = -1;
    let hitLength = 0;

    for (const needle of needles) {
      const match = termPattern(needle).exec(window.slice(cursor));
      if (match && (hitIndex === -1 || match.index < hitIndex)) {
        // Индекс найден в остатке окна, а нужен в самом окне.
        hitIndex = cursor + match.index;
        hitLength = match[0].length;
      }
    }

    if (hitIndex === -1) {
      parts.push({ text: window.slice(cursor), hit: false });
      break;
    }

    if (hitIndex > cursor) {
      parts.push({ text: window.slice(cursor, hitIndex), hit: false });
    }
    parts.push({ text: window.slice(hitIndex, hitIndex + hitLength), hit: true });
    cursor = hitIndex + hitLength;
  }

  if (start > 0) {
    const first = parts[0];
    if (first) parts[0] = { ...first, text: `…${first.text}` };
  }
  if (end < text.length) {
    const last = parts[parts.length - 1];
    if (last) parts[parts.length - 1] = { ...last, text: `${last.text}…` };
  }

  return parts;
}

/**
 * Ищет по индексу и возвращает отсортированные результаты.
 *
 * Пустой запрос не ищет ничего: показывать все 300+ разделов бессмысленно.
 */
export function searchDocuments(
  documents: SearchDocument[],
  query: string,
  limit = 30
): SearchHit[] {
  const parsed = parseQuery(query);
  if (parsed.phrases.length === 0 && parsed.terms.length === 0) return [];

  const hits: SearchHit[] = [];

  for (const document of documents) {
    const score = scoreDocument(document, parsed);
    if (score <= 0) continue;

    hits.push({ document, snippet: buildSnippet(document, parsed), score });
  }

  hits.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.document.moduleLevel !== b.document.moduleLevel) {
      return a.document.moduleLevel - b.document.moduleLevel;
    }
    if (a.document.orderIndex !== b.document.orderIndex) {
      return a.document.orderIndex - b.document.orderIndex;
    }
    return a.document.title.localeCompare(b.document.title, "ru");
  });

  return hits.slice(0, limit);
}
