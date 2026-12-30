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
        your verified domains, which your FormFlow admin adds and verifies for you (localhost is allowed during development).
      </p>
      <pre className="code">{snippet}</pre>
      <a className="btn btn-secondary btn-sm" href={`/preview/${publicKey}`} target="_blank" rel="noreferrer">
        Open live widget preview ↗
      </a>
    </div>
  );
}
