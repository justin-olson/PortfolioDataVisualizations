export default function Issues({ error, onRemove }) {
  if (!error) return null;
  const issues = error.issues || [];
  return (
    <section className="panel issues" role="alert" aria-labelledby="issues-h">
      <h2 id="issues-h">{error.message}</h2>
      {issues.length > 0 && (
        <ul>
          {issues.map((i, k) => (
            <li key={`${i.symbol}-${i.code}-${k}`}>
              {i.symbol && <strong>{i.symbol}: </strong>}
              {i.reason}
              {i.remediation && <span className="hint"> {i.remediation}</span>}
              {i.symbol && onRemove && error.removable?.includes(i.symbol) && (
                <button type="button" className="link" onClick={() => onRemove(i.symbol)}>
                  Remove {i.symbol}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
