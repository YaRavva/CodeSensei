/**
 * Якоря заголовков Markdown.
 *
 * Один и тот же алгоритм используют рендер теории (components/modules/workshop/markdown.tsx)
 * и поиск по теории (lib/search/course-index.ts): без общего идентификатора
 * ссылка из результата поиска не попала бы в нужный раздел.
 */

/** Префикс id заголовков теории на странице модуля. */
export const THEORY_HEADING_PREFIX = "cs-theory";

/** Стабильный slug текста заголовка: кириллица допустима и переживает перерисовку. */
export function headingSlug(text: string): string {
  return (
    text
      .toLowerCase()
      .trim()
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-|-$/g, "") || "section"
  );
}

/**
 * id заголовка: slug плюс номер строки в исходнике.
 * Номер строки делает якорь уникальным и не зависящим от порядка перерисовки.
 */
export function headingAnchor(prefix: string, slug: string, line: number): string {
  return `${prefix}-${slug}-${line}`;
}

/**
 * Узел разметки Markdown.
 *
 * Структурный тип вместо hast: react-markdown тянет свою копию @types/hast,
 * и типы из разных копий несовместимы между собой.
 */
export interface MarkdownNode {
  type: string;
  value?: string;
  children?: MarkdownNode[];
  position?: { start: { line: number } };
}

/**
 * Видимый текст узла разметки.
 *
 * У заголовка это ровно то, что видит читатель: инлайн-разметка (`код`,
 * **жирный**) даёт своё текстовое содержимое, а не исходные символы.
 */
export function nodeText(node: MarkdownNode | undefined): string {
  if (!node) return "";

  if (node.type === "text") return node.value ?? "";
  if (!node.children) return "";

  return node.children.map((child) => nodeText(child)).join("");
}
