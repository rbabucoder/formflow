import { Link } from 'react-router';
import { API_PUBLIC_URL } from '../api';
import { CopyButton } from './CopyButton';

export function EmbedCode({ publicKey }: { publicKey: string }) {
  const snippet = `<div data-formflow="${publicKey}"></div>\n<script src="${API_PUBLIC_URL}/widget.js" async></script>`;
  return (
    <div className="card">
      <div className="card-head">
        <h3>Embed on your website</h3>
        <CopyButton text={snippet} />
      </div>
      <p className="muted small">
        Paste this where the form should appear. It only works on{' '}
        <Link to="/domains">verified domains</Link> (localhost is allowed during development).
      </p>
      <pre className="code">{snippet}</pre>
      <a className="btn btn-secondary btn-sm" href={`/preview/${publicKey}`} target="_blank" rel="noreferrer">
        Open live widget preview ↗
      </a>
    </div>
  );
}
