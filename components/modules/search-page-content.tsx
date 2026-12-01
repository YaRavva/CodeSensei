"use client";

import { BookOpen, MagnifyingGlass, TerminalWindow, X } from "@phosphor-icons/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export interface SearchHitView {
  kind: "theory" | "task";
  moduleId: string;
  moduleTitle: string;
  moduleLevel: number;
  title: string;
  anchor: string | null;
  taskId: string | null;
  snippet: { text: string; hit: boolean }[];
}

interface SearchPageContentProps {
  /** Запрос из адресной строки — на нём построена первая выдача. */
  query: string;
  hits: SearchHitView[];
  /** Сколько всего разделов и заданий доступно ученику. */
  indexedModules: number;
}

/** Задержка перед запросом: не дёргаем сервер на каждую букву. */
const DEBOUNCE_MS = 250;

export function SearchPageContent({ query, hits, indexedModules }: SearchPageContentProps) {
  const router = useRouter();
  const [value, setValue] = useState(query);
  const [results, setResults] = useState<SearchHitView[]>(hits);
  const [loading, setLoading] = useState(false);

  // Запрос, для которого выдача уже получена: с сервера при открытии
  // страницы или из API после ввода.
  const shownQueryRef = useRef(query);
  const requestIdRef = useRef(0);

  // Навигация сменила запрос — показываем серверную выдачу.
  useEffect(() => {
    if (shownQueryRef.current === query) return;
    shownQueryRef.current = query;
    setValue(query);
    setResults(hits);
    setLoading(false);
  }, [query, hits]);

  // Ввод: спрашиваем API с задержкой, чтобы не дёргать сервер на каждую букву.
  useEffect(() => {
    const trimmed = value.trim();
    if (trimmed === shownQueryRef.current) return;

    if (!trimmed) {
      setResults([]);
      setLoading(false);
      return;
    }

    const requestId = ++requestIdRef.current;
    setLoading(true);

    const timer = setTimeout(async () => {
      try {
        const response = await fetch(`/api/search?q=${encodeURIComponent(trimmed)}`, {
          credentials: "include",
          cache: "no-store",
        });
        if (!response.ok) return;

        const data = (await response.json()) as { hits?: SearchHitView[] };
        if (requestId !== requestIdRef.current) return;

        shownQueryRef.current = trimmed;
        setResults(data.hits ?? []);
      } catch {
        // Ошибка сети не должна стирать последнюю удачную выдачу.
      } finally {
        if (requestId === requestIdRef.current) setLoading(false);
      }
    }, DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [value]);

  return (
    <div className="container mx-auto px-4 py-8">
      <div className="mx-auto max-w-3xl">
        <h1 className="heading-4 text-foreground">Поиск по курсу</h1>
        <p className="mt-2 body-6 text-muted-foreground">
          Найдите раздел теории или задание по слову или фразе. Ищется по тексту теории модулей и по
          условиям заданий.
        </p>

        <form
          className="mt-6 flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const trimmed = value.trim();
            router.push(
              trimmed ? `/modules/search?q=${encodeURIComponent(trimmed)}` : "/modules/search"
            );
          }}
        >
          <div className="relative flex-1">
            <MagnifyingGlass
              size={18}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              type="search"
              value={value}
              onChange={(event) => setValue(event.target.value)}
              placeholder="Например: цикл while или «список»"
              aria-label="Поисковый запрос"
              className="h-11 pl-10 pr-10"
            />
            {value && (
              <button
                type="button"
                onClick={() => setValue("")}
                aria-label="Очистить запрос"
                className="absolute right-2 top-1/2 grid size-7 -translate-y-1/2 place-items-center rounded-md text-muted-foreground transition-colors duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <X size={16} />
              </button>
            )}
          </div>
          <Button type="submit" className="h-11">
            Найти
          </Button>
        </form>

        <div className="mt-8 space-y-3">
          {loading && (
            <p className="caption-3 text-muted-foreground" role="status">
              Ищем…
            </p>
          )}

          {!loading && value.trim() && results.length === 0 && (
            <div className="rounded-2xl border border-dashed bg-card/40 px-6 py-12 text-center">
              <h2 className="title-3 text-foreground">Ничего не нашлось</h2>
              <p className="mt-2 body-6 text-muted-foreground">
                Попробуйте другое слово или фразу — например, имя функции или название конструкции.
              </p>
            </div>
          )}

          {!loading && !value.trim() && (
            <div className="rounded-2xl border border-dashed bg-card/40 px-6 py-12 text-center">
              <h2 className="title-3 text-foreground">Что ищем?</h2>
              <p className="mt-2 body-6 text-muted-foreground">
                Введите запрос — покажем подходящие разделы теории и задания.
                {indexedModules > 0 && <> Сейчас в поиске {indexedModules} разделов и заданий.</>}
              </p>
            </div>
          )}

          {results.map((hit) => (
            <SearchResult
              key={`${hit.kind}-${hit.moduleId}-${hit.anchor ?? hit.taskId}`}
              hit={hit}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

function SearchResult({ hit }: { hit: SearchHitView }) {
  const href =
    hit.kind === "theory" && hit.anchor
      ? `/modules/${hit.moduleId}?theory=${encodeURIComponent(hit.anchor)}`
      : hit.taskId
        ? `/modules/${hit.moduleId}/tasks/${hit.taskId}`
        : `/modules/${hit.moduleId}`;

  return (
    <Link
      href={href}
      className="block rounded-2xl border bg-card p-4 transition-[border-color] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline" className="gap-1.5">
          {hit.kind === "theory" ? (
            <BookOpen size={12} weight="bold" aria-hidden="true" />
          ) : (
            <TerminalWindow size={12} weight="bold" aria-hidden="true" />
          )}
          {hit.kind === "theory" ? "Теория" : "Задание"}
        </Badge>
        <span className="caption-4 text-muted-foreground">
          {hit.moduleTitle} · уровень {hit.moduleLevel}
        </span>
      </div>

      <p className="mt-2 title-3 text-foreground">{hit.title}</p>

      {hit.snippet.length > 0 && (
        <p className="mt-2 body-6 text-muted-foreground">
          {hit.snippet.map((part, index) =>
            part.hit ? (
              <mark
                // biome-ignore lint/suspicious/noArrayIndexKey: части фрагмента не имеют стабильного ключа
                key={index}
                className="rounded-sm bg-primary/20 px-0.5 text-foreground"
              >
                {part.text}
              </mark>
            ) : (
              // biome-ignore lint/suspicious/noArrayIndexKey: части фрагмента не имеют стабильного ключа
              <span key={index}>{part.text}</span>
            )
          )}
        </p>
      )}
    </Link>
  );
}
