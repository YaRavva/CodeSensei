import { SearchPageContent } from "@/components/modules/search-page-content";
import { searchDocuments } from "@/lib/search/course-search";
import { buildIndexForUser } from "@/lib/search/index-for-user";
import { requireAuth } from "@/lib/utils/auth";
import { checkNameAndRedirect } from "@/lib/utils/auth-redirect";

/** Сколько результатов показываем на странице. */
const RESULT_LIMIT = 40;

export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const { user, profile } = await requireAuth();

  checkNameAndRedirect(profile);

  const params = await searchParams;
  const query = (params.q ?? "").trim();

  const index = await buildIndexForUser(user.$id, profile.role);
  const hits = searchDocuments(index.documents, query, RESULT_LIMIT);

  return (
    <SearchPageContent
      query={query}
      hits={hits.map((hit) => ({
        kind: hit.document.kind,
        moduleId: hit.document.moduleId,
        moduleTitle: hit.document.moduleTitle,
        moduleLevel: hit.document.moduleLevel,
        title: hit.document.title,
        anchor: hit.document.anchor,
        taskId: hit.document.taskId,
        snippet: hit.snippet,
      }))}
      indexedModules={index.documents.length}
    />
  );
}
