import { Fragment, type ReactNode } from "react";
import styles from "./styles/DevTools.module.css";
import type { TodoState } from "./types.js";

const JSON_TOKEN_PATTERN = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false)\b/g;

function highlightJson(json: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let tokenKey = 0;
  let match: RegExpExecArray | null;

  JSON_TOKEN_PATTERN.lastIndex = 0;
  while ((match = JSON_TOKEN_PATTERN.exec(json)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(<Fragment key={tokenKey++}>{json.slice(lastIndex, match.index)}</Fragment>);
    }

    const quoted = match[1];
    const colon = match[2];
    const booleanLiteral = match[3];

    if (quoted !== undefined && colon !== undefined) {
      nodes.push(
        <Fragment key={tokenKey++}>
          <span className={styles.syntaxKey}>{quoted}</span>
          {colon}
        </Fragment>,
      );
    } else if (booleanLiteral !== undefined) {
      nodes.push(
        <span key={tokenKey++} className={styles.syntaxBool}>
          {booleanLiteral}
        </span>,
      );
    } else {
      nodes.push(<Fragment key={tokenKey++}>{match[0]}</Fragment>);
    }

    lastIndex = JSON_TOKEN_PATTERN.lastIndex;
  }

  if (lastIndex < json.length) {
    nodes.push(<Fragment key={tokenKey++}>{json.slice(lastIndex)}</Fragment>);
  }

  return nodes;
}

export function DevTools({ data, isSyncing, isHydrating, isOffline }: { data: TodoState | undefined; isSyncing: boolean; isHydrating: boolean; isOffline: boolean }) {
  return (
    <div className={styles.devTools}>
      <div className={styles.devToolsHeader}>
        <div className={styles.devToolsTitle}>
          <svg fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4" />
          </svg>
          <span>Store Inspector</span>
        </div>
        <div className={styles.devToolsStatus}>
          <span className={styles.devToolsStatusLabel}>Status</span>
          {isHydrating && <span className={styles.statusDotBlue} title="Hydrating" />}
          {isSyncing && <span className={styles.statusDotAmber} title="Syncing" />}
          {isOffline && <span className={styles.statusDotRed} title="Offline" />}
          {!isOffline && !isSyncing && !isHydrating && <span className={styles.statusDotGreen} title="Idle" />}
        </div>
      </div>
      <div className={styles.devToolsBody}>
        {data ? (
          <pre>
            <span className={styles.syntaxKeyword}>const</span>
            {" storeState "}
            <span className={styles.syntaxKeyword}>=</span>
            {" "}
            {highlightJson(JSON.stringify(data, null, 2))}
          </pre>
        ) : (
          <div className={styles.devToolsEmpty}>No data available</div>
        )}
      </div>
      <div className={styles.devToolsFooter}>
        <span>Powered by IndexedDB</span>
        <span className={styles.devToolsBadge}>Proxy Drafts</span>
      </div>
    </div>
  );
}
