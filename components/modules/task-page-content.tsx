"use client";

import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Loader2,
  RotateCcw,
  Sparkles,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { CSSProperties } from "react";
import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import { Prism as SyntaxHighlighter } from "react-syntax-highlighter";
import { oneDark, oneLight } from "react-syntax-highlighter/dist/esm/styles/prism";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import { useAuth } from "@/components/auth/auth-provider";
import { CodeEditor } from "@/components/editor/code-editor";
import { ErrorDisplay } from "@/components/editor/error-display";
import {
  defaultProgramInput,
  ProgramInput,
  parseProgramInput,
  usesProgramInput,
} from "@/components/editor/program-input";
import { TestResults } from "@/components/editor/test-results";
import { ScrollIntoViewOnMount } from "@/components/modules/scroll-into-view-on-mount";
import { useTheme } from "@/components/theme-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DifficultyBadge, getDifficultyXP } from "@/components/ui/difficulty-badge";
import { ToastAction } from "@/components/ui/toast";
import { usePyodide } from "@/hooks/use-pyodide";
import { useToast } from "@/hooks/use-toast";
import { toPublicTestCases, visibleTestCases } from "@/lib/security/public-tests";
import { buildPreviewCode, runTestSuite } from "@/lib/utils/test-runner";
import type { Module, Task, TaskAttempt } from "@/types/db";
import type { PublicTestCase, TestSuiteResult } from "@/types/test-case";

interface TaskPageContentProps {
  module: Module;
  task: Task;
  prevTask: { id: string; title: string } | null;
  nextTask: { id: string; title: string } | null;
  lastAttempt: TaskAttempt | null;
}

export function TaskPageContent({
  module,
  task,
  prevTask,
  nextTask,
  lastAttempt,
}: TaskPageContentProps) {
  const { theme } = useTheme();
  const router = useRouter();
  const { refreshProfile } = useAuth();
  const { toast } = useToast();
  const { pyodide, loading: pyodideLoading, error: pyodideError, executeCode } = usePyodide();
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    // Сохраняем время открытия задания в localStorage
    if (typeof window !== "undefined") {
      const openTimeKey = `task_open_time_${task.id}`;
      localStorage.setItem(openTimeKey, Date.now().toString());
    }
  }, [task.id]);

  // Состояние кода
  const [code, setCode] = useState(task.starter_code || "");
  const initialProgramInput = defaultProgramInput(visibleTestCases(task.test_cases));
  const [programInput, setProgramInput] = useState(initialProgramInput);
  const [initialCode] = useState(task.starter_code || "");

  // Состояние выполнения
  const [executionResult, setExecutionResult] = useState<{
    output: string;
    error: string | null;
    executionTime: number;
  } | null>(null);
  const [running, setRunning] = useState(false);

  // Состояние тестов
  const [testResults, setTestResults] = useState<TestSuiteResult | null>(null);
  const [testing, setTesting] = useState(false);
  const [isCompleted, setIsCompleted] = useState(lastAttempt?.is_successful || false);

  // Дебаунс для кнопки проверки задания (защита от спама)
  const testTaskDebounceRef = useRef<NodeJS.Timeout | null>(null);

  // Состояние AI-подсказки (inline)
  const [hintVisible, setHintVisible] = useState(false);
  const [hintLoading, setHintLoading] = useState(false);
  const [hintData, setHintData] = useState<{ type: string; hint: string; steps: string[] } | null>(
    null
  );

  // Ключи шагов строим по тексту: одинаковые шаги различаются порядковым номером
  // повтора, а не индексом массива.
  const hintSteps = (() => {
    const occurrences = new Map<string, number>();
    return (hintData?.steps ?? []).map((step) => {
      const occurrence = occurrences.get(step) ?? 0;
      occurrences.set(step, occurrence + 1);
      return { step, key: occurrence === 0 ? step : `${step}#${occurrence}` };
    });
  })();

  // Состояние AI-оценки (inline)
  const [feedbackVisible, setFeedbackVisible] = useState(false);
  const [feedbackData, setFeedbackData] = useState<{ score: number; feedback: string } | null>(
    null
  );

  // Загружаем сохраненный код из последней попытки, если есть.
  // Код подставляется один раз при смене задания: иначе очистка редактора
  // откатывалась бы назад, и ввод выглядел бы «прыгающим».
  const loadedAttemptCodeRef = useRef<string | null>(null);
  useEffect(() => {
    if (loadedAttemptCodeRef.current === task.id) return;
    loadedAttemptCodeRef.current = task.id;
    if (lastAttempt?.code_solution && !code) {
      setCode(lastAttempt.code_solution);
    }
  }, [lastAttempt, code, task.id]);

  // Парсим тестовые случаи. В браузере доступны только видимые проверки:
  // ожидаемые значения скрытых тестов остаются на сервере.
  const testCases: PublicTestCase[] = visibleTestCases(task.test_cases);
  // Полный список нужен только для отображения результатов: у скрытых проверок
  // нет ожидаемого значения, и в результатах они помечаются как скрытые.
  const allTestCases: PublicTestCase[] = toPublicTestCases(task.test_cases);

  async function handleRunCode() {
    if (pyodideError) {
      toast({
        title: "Ошибка Pyodide",
        description: "Не удалось загрузить Python среду. Попробуйте перезагрузить страницу.",
        variant: "destructive",
        action: (
          <ToastAction altText="Перезагрузить" onClick={() => window.location.reload()}>
            Перезагрузить
          </ToastAction>
        ),
      });
      return;
    }

    if (!pyodide || !code.trim()) {
      const msg = pyodide
        ? "Код не может быть пустым"
        : "Python среда еще не загружена. Подождите немного.";
      toast({
        title: "Ошибка",
        description: msg,
        variant: "destructive",
        action: (
          <ToastAction altText="Скопировать" onClick={() => navigator.clipboard.writeText(msg)}>
            Скопировать
          </ToastAction>
        ),
      });
      return;
    }

    setRunning(true);
    setTestResults(null);
    setExecutionResult(null);

    try {
      const result = await executeCode(
        buildPreviewCode(code, testCases[0], task.task_type),
        10000,
        parseProgramInput(programInput)
      );
      setExecutionResult(result);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      setExecutionResult({
        output: "",
        error: errorMessage,
        executionTime: 0,
      });
    } finally {
      setRunning(false);
    }
  }

  async function handleTestTask() {
    // КЛИЕНТСКАЯ ЗАЩИТА ОТ ЭКСПЛОИТА: Проверяем, не выполняется ли уже проверка
    if (testing) {
      return; // Игнорируем повторные вызовы во время обработки
    }

    // Дебаунс: отменяем предыдущий таймер, если он был установлен
    if (testTaskDebounceRef.current) {
      clearTimeout(testTaskDebounceRef.current);
    }

    // Устанавливаем новый таймер для дебаунса (500мс)
    // Если кнопка будет нажата повторно в течение 500мс, предыдущий вызов будет отменен
    testTaskDebounceRef.current = setTimeout(async () => {
      testTaskDebounceRef.current = null;
      await executeTestTask();
    }, 500);
  }

  async function executeTestTask() {
    if (pyodideError) {
      toast({
        title: "Ошибка Pyodide",
        description: "Не удалось загрузить Python среду. Попробуйте перезагрузить страницу.",
        variant: "destructive",
        action: (
          <ToastAction altText="Перезагрузить" onClick={() => window.location.reload()}>
            Перезагрузить
          </ToastAction>
        ),
      });
      return;
    }

    if (!pyodide) {
      const msg = "Python среда еще не загружена. Подождите немного.";
      toast({
        title: "Ошибка",
        description: msg,
        variant: "destructive",
        action: (
          <ToastAction altText="Скопировать" onClick={() => navigator.clipboard.writeText(msg)}>
            Скопировать
          </ToastAction>
        ),
      });
      return;
    }

    if (!code.trim()) {
      toast({
        title: "Ошибка",
        description: "Код не может быть пустым",
        variant: "destructive",
      });
      return;
    }

    // ЗАПРЕТ ФУНКЦИЙ В ЛИНЕЙНЫХ ЗАДАНИЯХ
    if (
      task.task_type !== "function" &&
      /\bdef\s+\w+\s*\(/.test(code) &&
      task.task_type !== "class"
    ) {
      toast({
        title: "Ошибка",
        description:
          "В этом задании нельзя использовать функции (ключевое слово def). Используйте линейный код с input/print.",
        variant: "destructive",
      });
      setTestResults({
        results: testCases.map((tc) => ({
          testCaseId: tc.id,
          passed: false,
          error:
            "В этом задании нельзя использовать функции (ключевое слово def). Используйте линейный код с input/print.",
          executionTime: 0,
        })),
        passedCount: 0,
        totalCount: testCases.length,
        allPassed: false,
        executionTime: 0,
      });
      return;
    }

    // КЛИЕНТСКАЯ ЗАЩИТА ОТ ЭКСПЛОИТА: Если задание уже выполнено, показываем сообщение
    // Серверная проверка всё равно защитит, но это улучшает UX
    if (isCompleted) {
      toast({
        title: "Задание уже выполнено",
        description:
          "Это задание уже было успешно выполнено. Вы можете улучшить решение, но XP не будет начислен повторно.",
        variant: "default",
        duration: 3000,
      });
    }

    setTesting(true);
    setTestResults(null);

    try {
      const results = await runTestSuite(code, testCases, pyodide, task.task_type);
      setTestResults(results);

      if (results.allPassed) {
        // AI-оценка решения (сервер)
        try {
          const evalRes = await fetch("/api/tasks/evaluate", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              taskId: task.id,
              code,
              runtimeOutput: executionResult?.output,
              testSummary: {
                allPassed: results.allPassed,
                passedCount: results.passedCount,
                total: results.totalCount,
              },
            }),
          });
          if (!evalRes.ok) {
            throw new Error(`HTTP error! status: ${evalRes.status}`);
          }
          const contentType = evalRes.headers.get("content-type");
          if (!contentType?.includes("application/json")) {
            throw new Error("Response is not JSON");
          }
          const evalJson = await evalRes.json();
          if (evalRes.ok && evalJson.success) {
            setFeedbackData({ score: evalJson.score, feedback: evalJson.feedback });
            setFeedbackVisible(true);
          }
        } catch {
          // ignore AI failure
        }

        // Сохраняем попытку в БД и начисляем XP
        // The server identifies the user by the session cookie; the client-side
        // auth state may still be loading and must not block saving the attempt.
        {
          // Вычисляем время решения (от открытия до проверки)
          let solvingTimeMs: number | null = null;
          if (typeof window !== "undefined") {
            const openTimeKey = `task_open_time_${task.id}`;
            const openTimeStr = localStorage.getItem(openTimeKey);
            if (openTimeStr) {
              const openTime = parseInt(openTimeStr, 10);
              const currentTime = Date.now();
              solvingTimeMs = currentTime - openTime;
              // Удаляем время открытия после использования
              localStorage.removeItem(openTimeKey);
            }
          }

          const attemptResponse = await fetch("/api/tasks/attempts", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            body: JSON.stringify({
              taskId: task.id,
              code,
              solvingTimeMs,
              usedAiHint: false,
            }),
          });

          if (!attemptResponse.ok) {
            const failure = (await attemptResponse.json().catch(() => null)) as {
              error?: string;
            } | null;
            toast({
              title: "Решение не сохранено",
              description:
                failure?.error ?? "Не удалось проверить решение на сервере. Повторите позже.",
              variant: "destructive",
            });
            return;
          }

          const attemptData = (await attemptResponse.json()) as {
            attemptNumber: number;
            isFirstSuccessfulAttempt: boolean;
            isSuccessful: boolean;
            testResults: TestSuiteResult;
          };

          // The server re-runs the tests; only its verdict counts.
          if (!attemptData.isSuccessful) {
            setTestResults(attemptData.testResults);
            toast({
              title: "Решение не прошло проверку на сервере",
              description: "Посмотрите результаты тестов и исправьте решение.",
              variant: "destructive",
            });
            return;
          }

          const attemptNumber = attemptData.attemptNumber;
          const isFirstSuccessfulAttempt = attemptData.isFirstSuccessfulAttempt;

          // КЛИЕНТСКАЯ ЗАЩИТА ОТ ЭКСПЛОИТА: Не вызываем API начисления XP, если задание уже было выполнено
          // Это уменьшает нагрузку на сервер и улучшает UX
          // Серверная проверка всё равно защитит от обхода этой проверки
          if (!isCompleted || isFirstSuccessfulAttempt) {
            // Начисляем XP при успешном выполнении по тестам (AI в следующем шаге)
            const xpResponse = await fetch("/api/tasks/award-xp", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                taskId: task.id,
                lessonId: "legacy",
                attemptNumber,
                usedAiHint: false,
                executionTime: results.executionTime,
                isFirstAttempt: isFirstSuccessfulAttempt,
              }),
            });

            if (!xpResponse.ok) {
              throw new Error(`HTTP error! status: ${xpResponse.status}`);
            }
            const contentType = xpResponse.headers.get("content-type");
            if (!contentType?.includes("application/json")) {
              throw new Error("Response is not JSON");
            }
            const xpData = await xpResponse.json();

            if (xpResponse.ok && xpData.success) {
              // Обрабатываем ответ от сервера
              if (xpData.alreadyCompleted) {
                // Сервер вернул, что задание уже было выполнено
                toast({
                  title: "Тесты пройдены",
                  description:
                    xpData.message ||
                    "Задание уже было успешно выполнено ранее. XP не начисляется повторно.",
                  variant: "default",
                  duration: 3000,
                });
                setIsCompleted(true);
              } else if (xpData.xpAwarded > 0) {
                // XP был начислен
                toast({
                  title: "Тесты пройдены",
                  description: `Все тесты пройдены. Вы заработали ${xpData.xpAwarded} XP${xpData.newLevel !== undefined && xpData.newLevel !== null ? ` (уровень ${xpData.newLevel})` : ""}`,
                  duration: 5000,
                });

                // Показываем уведомления о новых достижениях
                if (
                  xpData.newlyUnlockedAchievements &&
                  xpData.newlyUnlockedAchievements.length > 0
                ) {
                  for (const achievement of xpData.newlyUnlockedAchievements) {
                    setTimeout(() => {
                      toast({
                        title: `Достижение разблокировано`,
                        description: `${achievement.title}: ${achievement.description} (+${achievement.xp_reward} XP)`,
                        duration: 7000,
                      });
                    }, 600);
                  }
                }

                setIsCompleted(true);
                refreshProfile?.().catch(() => {});
                router.refresh();
              } else {
                // Успех, но XP не начислен (возможно, это не первая попытка)
                toast({
                  title: "Тесты пройдены",
                  description: "Задание выполнено",
                  variant: "default",
                  duration: 3000,
                });
                setIsCompleted(true);
                refreshProfile?.().catch(() => {});
                router.refresh();
              }
            } else {
              toast({
                title: "Задание засчитано",
                description: "Ошибка при начислении XP, но задание засчитано",
                variant: "default",
              });
              setIsCompleted(true);
            }
          } else {
            // Задание уже было выполнено ранее, не вызываем API начисления XP
            toast({
              title: "Тесты пройдены",
              description: "Задание уже было успешно выполнено ранее. Попытка сохранена в историю.",
              variant: "default",
              duration: 3000,
            });
            setIsCompleted(true);
          }
        }
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      toast({
        title: "Ошибка выполнения тестов",
        description: errorMessage,
        variant: "destructive",
        action: (
          <ToastAction
            altText="Скопировать"
            onClick={() => navigator.clipboard.writeText(errorMessage)}
          >
            Скопировать
          </ToastAction>
        ),
      });
    } finally {
      setTesting(false);
    }
  }

  function handleResetCode() {
    setCode(initialCode);
    setExecutionResult(null);
    setTestResults(null);
  }

  async function handleAiHint() {
    if (hintVisible) {
      setHintVisible(false);
      return;
    }
    setHintLoading(true);
    setHintVisible(true);
    try {
      const res = await fetch("/api/ai/hint", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ taskId: task.id, code }),
      });
      if (!res.ok) {
        throw new Error(`HTTP error! status: ${res.status}`);
      }
      const contentType = res.headers.get("content-type");
      if (!contentType?.includes("application/json")) {
        throw new Error("Response is not JSON");
      }
      const data = await res.json();
      const hint = data?.hint;
      setHintData({
        type: hint?.type || "concept",
        hint: hint?.hint || "Попробуйте ещё раз",
        steps: Array.isArray(hint?.steps) ? hint.steps : [],
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Неизвестная ошибка";
      setHintData({ type: "error", hint: msg, steps: [] });
    } finally {
      setHintLoading(false);
    }
  }

  return (
    <>
      <div className="container mx-auto px-4 py-8">
        {/* Навигация */}
        <div className="mb-6 flex items-center gap-4">
          <Button variant="ghost" asChild>
            <Link href={`/modules/${module.id}`}>
              <ArrowLeft className="mr-2 h-4 w-4" />
              Назад к модулю
            </Link>
          </Button>
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Link href="/modules" className="hover:underline">
              Модули
            </Link>
            <span>/</span>
            <Link href={`/modules/${module.id}`} className="hover:underline">
              {module.title}
            </Link>
            <span>{task.title}</span>
          </div>
        </div>

        {/* Заголовок задания */}
        <div className="mb-8">
          <div className="flex items-start justify-between mb-4">
            <div>
              <h1 className="text-3xl font-bold mb-2">{task.title}</h1>
              <div className="flex items-center gap-3 flex-wrap">
                <DifficultyBadge difficulty={task.difficulty} />
                <Badge variant="outline" className="border-primary/30 bg-primary/10 text-primary">
                  +{getDifficultyXP(task.difficulty)} XP
                </Badge>
                {(lastAttempt?.is_successful || isCompleted) && (
                  <Badge variant="success" className="gap-2">
                    <CheckCircle2 className="size-3.5" />
                    Выполнено
                  </Badge>
                )}
              </div>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 items-start lg:grid-cols-2 gap-6">
          {/* Левая колонка: Теория и Описание */}
          <div className="space-y-6">
            {/* Теория модуля */}
            {module.description && (
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <BookOpen className="h-5 w-5" />
                    Теория
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="prose prose-sm dark:prose-invert max-w-none">
                    <ReactMarkdown
                      remarkPlugins={[remarkGfm, remarkBreaks]}
                      components={{
                        code(props) {
                          const {
                            node: _node,
                            className,
                            children,
                            style: _style,
                            ref: _ref,
                            key: _key,
                            ...rest
                          } = props;
                          const inline = !className?.includes("language-");
                          const match = /language-(\w+)/.exec(className || "");
                          const isDark =
                            mounted &&
                            (theme === "dark" ||
                              (theme === "system" &&
                                typeof window !== "undefined" &&
                                window.matchMedia("(prefers-color-scheme: dark)").matches));
                          return !inline && match ? (
                            <SyntaxHighlighter
                              style={(isDark ? oneDark : oneLight) as Record<string, CSSProperties>}
                              language={match[1]}
                              PreTag="div"
                              className="font-mono rounded-md"
                              customStyle={{ fontFamily: "Geist Mono, monospace" }}
                              {...rest}
                            >
                              {String(children).replace(/\n$/, "")}
                            </SyntaxHighlighter>
                          ) : (
                            <code
                              className={className ? `font-mono ${className}` : "font-mono"}
                              {...rest}
                            >
                              {children}
                            </code>
                          );
                        },
                        p: ({ children }) => (
                          <p className="mb-4 last:mb-0 whitespace-pre-line">{children}</p>
                        ),
                      }}
                    >
                      {module.description}
                    </ReactMarkdown>
                  </div>
                </CardContent>
              </Card>
            )}

            {/* Описание задания */}
            <Card>
              <CardHeader>
                <CardTitle>Описание задания</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="prose prose-sm dark:prose-invert max-w-none">
                  <ReactMarkdown
                    remarkPlugins={[remarkGfm, remarkBreaks]}
                    components={{
                      code({ node: _node, className, children, ...rest }) {
                        const match = /language-(\w+)/.exec(className || "");
                        const isDark =
                          mounted &&
                          (theme === "dark" ||
                            (theme === "system" &&
                              typeof window !== "undefined" &&
                              window.matchMedia("(prefers-color-scheme: dark)").matches));
                        const inline = !className?.includes("language-");
                        return !inline && match ? (
                          <SyntaxHighlighter
                            style={(isDark ? oneDark : oneLight) as Record<string, CSSProperties>}
                            language={match[1]}
                            PreTag="div"
                            className="font-mono rounded-md"
                            customStyle={{ fontFamily: "Geist Mono, monospace" }}
                          >
                            {String(children).replace(/\n$/, "")}
                          </SyntaxHighlighter>
                        ) : (
                          <code
                            className={className ? `font-mono ${className}` : "font-mono"}
                            {...rest}
                          >
                            {children}
                          </code>
                        );
                      },
                      p: ({ children }) => (
                        <p className="mb-4 last:mb-0 whitespace-pre-line">{children}</p>
                      ),
                    }}
                  >
                    {task.description}
                  </ReactMarkdown>
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Правая колонка: Редактор кода */}
          <div className="space-y-6 self-start">
            <Card className="h-fit">
              <CardHeader>
                <CardTitle>Редактор кода</CardTitle>
                <CardDescription>Напишите решение задачи на Python</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <CodeEditor
                  value={code}
                  onChange={(value) => setCode(value || "")}
                  height="400px"
                  language="python"
                  path={`task-${task.id}`}
                />

                {usesProgramInput(code, initialProgramInput) && (
                  <ProgramInput
                    id={`program-input-${task.id}`}
                    value={programInput}
                    onChange={setProgramInput}
                  />
                )}

                {/* Кнопки управления */}
                <div className="flex flex-wrap gap-2">
                  <Button
                    onClick={handleRunCode}
                    variant="default"
                    disabled={running || pyodideLoading || !code.trim()}
                  >
                    {running ? (
                      <>
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                        Выполнение...
                      </>
                    ) : (
                      "Запустить код"
                    )}
                  </Button>
                  <Button
                    onClick={handleTestTask}
                    variant="default"
                    disabled={testing || pyodideLoading || !code.trim()}
                  >
                    {testing ? (
                      <>
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                        Проверка...
                      </>
                    ) : (
                      "Проверить задание"
                    )}
                  </Button>
                  <Button
                    onClick={handleResetCode}
                    variant="outline"
                    disabled={code === initialCode}
                  >
                    <RotateCcw className="mr-2 h-4 w-4" />
                    Сбросить код
                  </Button>
                  <Button onClick={handleAiHint} variant="outline" disabled={hintLoading}>
                    {hintLoading ? (
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    ) : (
                      <Sparkles className="mr-2 h-4 w-4" />
                    )}
                    {hintVisible ? "Скрыть подсказку" : "AI-подсказка"}
                  </Button>
                </div>

                {/* Отображение ошибки Pyodide */}
                {pyodideError && (
                  <div className="mt-4 p-4 rounded-md bg-destructive/10 border border-destructive">
                    <div className="flex items-start gap-2">
                      <AlertCircle className="h-5 w-5 text-destructive mt-0.5 flex-shrink-0" />
                      <div>
                        <h4 className="font-medium text-destructive">
                          Ошибка загрузки Python среды
                        </h4>
                        <p className="text-sm text-muted-foreground mt-1">{pyodideError.message}</p>
                        <Button
                          onClick={() => window.location.reload()}
                          variant="outline"
                          size="sm"
                          className="mt-2"
                        >
                          Перезагрузить страницу
                        </Button>
                      </div>
                    </div>
                  </div>
                )}

                {/* Индикатор загрузки Pyodide */}
                {pyodideLoading && (
                  <div className="mt-4 p-4 rounded-md bg-muted">
                    <div className="flex items-center gap-2">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span className="text-sm">
                        Загрузка Python среды... Это может занять несколько секунд
                      </span>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Выполнение кода */}
            {executionResult && (
              <>
                {executionResult.error ? (
                  <ErrorDisplay error={executionResult.error} code={code} />
                ) : (
                  <Card>
                    <CardHeader>
                      <CardTitle className="flex items-center gap-2">
                        <CheckCircle2 className="h-5 w-5 text-emerald-600" />
                        Код выполнен успешно
                      </CardTitle>
                      {executionResult.executionTime > 0 && (
                        <CardDescription>
                          Время выполнения: {executionResult.executionTime} мс
                        </CardDescription>
                      )}
                    </CardHeader>
                    <CardContent>
                      <div className="space-y-2">
                        <h4 className="text-sm font-medium">Вывод:</h4>
                        <div className="rounded-md bg-muted p-4">
                          <pre className="whitespace-pre-wrap font-mono text-sm">
                            {executionResult.output || "(нет вывода)"}
                          </pre>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                )}
              </>
            )}

            {/* Результаты тестов */}
            {testResults && <TestResults testResults={testResults} testCases={allTestCases} />}

            {/* Inline AI-подсказка */}
            {hintVisible && (
              <Card className="border-primary/30 bg-primary/[0.04]">
                <CardHeader className="pb-3">
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Sparkles className="h-4 w-4 text-primary" />
                    AI-помощник
                  </CardTitle>
                </CardHeader>
                <CardContent className="pt-0">
                  {hintLoading ? (
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Думаю над подсказкой...
                    </div>
                  ) : hintData ? (
                    <div className="space-y-3">
                      <p className="text-sm leading-relaxed">{hintData.hint}</p>
                      {hintData.steps.length > 0 && (
                        <div className="rounded-md bg-muted/60 p-3">
                          <p className="text-xs font-medium text-muted-foreground mb-2">
                            Шаги к решению:
                          </p>
                          <ol className="space-y-1.5">
                            {hintSteps.map(({ step, key }, i) => (
                              <li key={key} className="text-sm flex gap-2">
                                <span className="shrink-0 font-medium text-primary">{i + 1}.</span>
                                <span>{step}</span>
                              </li>
                            ))}
                          </ol>
                        </div>
                      )}
                    </div>
                  ) : null}
                </CardContent>
              </Card>
            )}

            {/* Inline AI-оценка */}
            {feedbackVisible && feedbackData && (
              <ScrollIntoViewOnMount>
                <Card className="border-emerald-500/30 bg-emerald-500/[0.04]">
                  <CardHeader className="pb-3">
                    <div className="flex items-center justify-between">
                      <CardTitle className="flex items-center gap-2 text-base">
                        <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                        AI-оценка решения
                      </CardTitle>
                      <Badge
                        variant={feedbackData.score >= 0.7 ? "success" : "outline"}
                        className="text-sm"
                      >
                        {Math.round(feedbackData.score * 100)}%
                      </Badge>
                    </div>
                  </CardHeader>
                  <CardContent className="pt-0">
                    <p className="text-sm leading-relaxed">{feedbackData.feedback}</p>
                  </CardContent>
                </Card>
              </ScrollIntoViewOnMount>
            )}
          </div>
        </div>

        {/* Навигация между заданиями */}
        <div className="flex justify-between gap-4 mt-8 pt-6">
          {prevTask ? (
            <Button variant="outline" asChild>
              <Link href={`/modules/${module.id}/tasks/${prevTask.id}`}>
                <ArrowLeft className="mr-2 h-4 w-4" />
                Предыдущее задание: {prevTask.title}
              </Link>
            </Button>
          ) : (
            <div />
          )}
          {nextTask ? (
            <Button variant="outline" asChild>
              <Link href={`/modules/${module.id}/tasks/${nextTask.id}`}>
                Следующее задание: {nextTask.title}
                <ArrowRight className="ml-2 h-4 w-4" />
              </Link>
            </Button>
          ) : (
            <div />
          )}
        </div>
      </div>

      {/* Модальные окна удалены — теперь inline-блоки под редактором */}
    </>
  );
}
