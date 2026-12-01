import type { Root } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { toString as mdastToString } from "mdast-util-to-string";
import { headingAnchor, headingSlug, THEORY_HEADING_PREFIX } from "@/lib/markdown/anchors";

/**
 * Индекс поиска по курсу.
 *
 * Appwrite не умеет полнотекстовый поиск по этим таблицам (в схеме нет
 * fulltext-индексов), поэтому индекс собирается и ранжируется на сервере.
 * Корпус небольшой: 30 модулей, ~150 заданий, 146 КБ текста.
 */

/** Раздел теории: заголовок и следующий за ним текст до следующего заголовка. */
export interface TheorySection {
  /** id заголовка в разметке теории — по нему работает переход к разделу. */
  anchor: string;
  title: string;
  /** Текст раздела без заголовка. */
  text: string;
  /** Номер строки раздела в исходном markdown. */
  line: number;
}

/** Разобранная теория модуля. */
export interface SplitTheory {
  /** Вступление до первого заголовка: описание темы и первые объяснения. */
  intro: string;
  /** Разделы по заголовкам. */
  sections: TheorySection[];
}

/** Один элемент индекса: раздел теории или задание. */
export interface SearchDocument {
  /** Раздел теории или задание. */
  kind: "theory" | "task";
  moduleId: string;
  moduleTitle: string;
  moduleLevel: number;
  /** Заголовок раздела теории или название задания. */
  title: string;
  /** Текст для поиска и для сниппета. */
  text: string;
  /** Якорь заголовка теории; для модуля и задания — null. */
  anchor: string | null;
  /** id задания — для перехода к нему из выдачи. */
  taskId: string | null;
  /** Позиция внутри модуля: номер модуля или номер задания. */
  orderIndex: number;
}

export interface CourseIndex {
  documents: SearchDocument[];
  /** Разделы теории по модулям — для подписей и хлебных крошек. */
  sectionsByModule: Map<string, TheorySection[]>;
}

/**
 * Разбирает markdown теории на вступление и разделы.
 *
 * Заголовки совпадают с тем, что рендерит страница модуля: тот же префикс,
 * тот же slug и тот же номер строки в исходнике (lib/markdown/anchors.ts).
 */
export function splitTheory(markdown: string): SplitTheory {
  let tree: Root;
  try {
    tree = fromMarkdown(markdown);
  } catch {
    return { intro: "", sections: [] };
  }

  const lines = markdown.split(/\r?\n/);
  const sections: TheorySection[] = [];
  const headings = tree.children.filter((child) => child.type === "heading");

  for (const node of headings) {
    const line = node.position?.start.line ?? 0;
    const title = mdastToString(node).trim();

    // Текст раздела: от заголовка до следующего заголовка того же уровня.
    const nextHeading = headings.find(
      (child) => (child.position?.start.line ?? 0) > line && child.depth <= node.depth
    );
    const endLine = nextHeading?.position?.start.line ?? lines.length + 1;
    const body = lines
      .slice(line, endLine - 1)
      .join("\n")
      .trim();

    sections.push({
      anchor: headingAnchor(THEORY_HEADING_PREFIX, headingSlug(title), line),
      title,
      text: body,
      line,
    });
  }

  // Вступление: всё, что до первого заголовка.
  const firstLine = headings[0]?.position?.start.line ?? lines.length + 1;
  const intro = lines
    .slice(0, Math.max(0, firstLine - 1))
    .join("\n")
    .trim();

  return { intro, sections };
}

/** Минимальные данные модуля, нужные индексу. */
export interface IndexableModule {
  id: string;
  title: string;
  topic: string;
  description: string | null;
  level: number;
  order_index: number;
}

/** Минимальные данные задания, нужные индексу. */
export interface IndexableTask {
  id: string;
  module_id: string;
  title: string;
  description: string;
  order_index: number;
}

/** Строит индекс по опубликованным модулям и их заданиям. */
export function buildCourseIndex(modules: IndexableModule[], tasks: IndexableTask[]): CourseIndex {
  const documents: SearchDocument[] = [];
  const sectionsByModule = new Map<string, TheorySection[]>();

  for (const module of modules) {
    const theory = module.description ?? "";
    const { intro, sections } = splitTheory(theory);
    sectionsByModule.set(module.id, sections);

    // Модуль целиком: название, тема и вступление к теории. Якоря у него нет:
    // переход ведёт на страницу модуля.
    if (intro || module.topic) {
      documents.push({
        kind: "theory",
        moduleId: module.id,
        moduleTitle: module.title,
        moduleLevel: module.level,
        title: module.title,
        text: module.topic ? `${module.topic}\n\n${intro}`.trim() : intro,
        anchor: null,
        taskId: null,
        orderIndex: module.order_index,
      });
    }

    // Разделы теории идут дальше: они объясняют тему по частям.
    for (const section of sections) {
      documents.push({
        kind: "theory",
        moduleId: module.id,
        moduleTitle: module.title,
        moduleLevel: module.level,
        title: section.title,
        text: section.text,
        anchor: section.anchor,
        taskId: null,
        orderIndex: module.order_index,
      });
    }

    const moduleTasks = tasks
      .filter((task) => task.module_id === module.id)
      .sort((a, b) => a.order_index - b.order_index);

    for (const task of moduleTasks) {
      documents.push({
        kind: "task",
        moduleId: module.id,
        moduleTitle: module.title,
        moduleLevel: module.level,
        title: task.title,
        text: task.description,
        anchor: null,
        taskId: task.id,
        orderIndex: task.order_index,
      });
    }
  }

  return { documents, sectionsByModule };
}
