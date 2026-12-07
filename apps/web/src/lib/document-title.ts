import { useEffect } from 'react';

/** The browser tab's title outside any project, as index.html sets it. */
export const BASE_TITLE = 'termhub';

/** The browser tab's title: "termhub - <name>" while the page is shown, back to "termhub" when it leaves (TER-1266). */
export function useDocumentTitle(name: string | null | undefined) {
  useEffect(() => {
    document.title = name ? `${BASE_TITLE} - ${name}` : BASE_TITLE;
    return () => {
      document.title = BASE_TITLE;
    };
  }, [name]);
}
