function reasonText(issue) {
  // Reasons usually start with the symbol already; don't print it twice.
  return issue.symbol && issue.reason.startsWith(issue.symbol)
    ? issue.reason
    : `${issue.symbol ? `${issue.symbol}: ` : ''}${issue.reason}`;
}

export default function Issues({ error, onRemove }) {
  if (!error) return null;
  const issues = error.issues || [];
  const removable = error.removable || [];
  return (
    <section className="panel issues" role="alert" aria-labelledby="issues-h">
      <h2 id="issues-h">{issues.length || !error.note ? error.message : 'Holdings removed'}</h2>
      {error.note && <p className="note">{error.note}</p>}
      {issues.length > 0 && (
        <ul>
          {issues.map((i, k) => (
            <li key={`${i.symbol}-${i.code}-${k}`}>
              {reasonText(i)}
              {i.remediation && <span className="hint"> {i.remediation}</span>}
              {i.symbol && onRemove && removable.includes(i.symbol) && (
                <button type="button" className="link" onClick={() => onRemove([i.symbol])}>
                  Remove {i.symbol}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {onRemove && removable.length > 1 && (
        <button type="button" onClick={() => onRemove(removable)}>
          Remove all {removable.length} unavailable holdings
        </button>
      )}
    </section>
  );
}
