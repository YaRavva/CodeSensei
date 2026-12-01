import { NextResponse } from "next/server";
import { badRequest } from "@/lib/appwrite/api";
import { searchDocuments } from "@/lib/search/course-search";
import { buildIndexForUser } from "@/lib/search/index-for-user";
import { getAuthContext } from "@/lib/utils/auth";

/** Максимальная длина запроса: длиннее строка всё равно не найдёт ничего полезного. */
const MAX_QUERY_LENGTH = 200;

/** Сколько результатов отдаём за один запрос. */
const RESULT_LIMIT = 30;

export async function GET(request: Request) {
  const context = await getAuthContext();
  if (!context) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const query = (new URL(request.url).searchParams.get("q") ?? "").trim();
  if (query.length > MAX_QUERY_LENGTH) {
    return badRequest("Слишком длинный запрос");
  }

  if (!query) {
    return NextResponse.json({ query: "", hits: [] });
  }

  const index = await buildIndexForUser(context.user.$id, context.profile.role);
  const hits = searchDocuments(index.documents, query, RESULT_LIMIT);

  return NextResponse.json({
    query,
    hits: hits.map((hit) => ({
      kind: hit.document.kind,
      moduleId: hit.document.moduleId,
      moduleTitle: hit.document.moduleTitle,
      moduleLevel: hit.document.moduleLevel,
      title: hit.document.title,
      anchor: hit.document.anchor,
      taskId: hit.document.taskId,
      snippet: hit.snippet,
      score: hit.score,
    })),
  });
}
