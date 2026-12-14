import { useEffect } from 'react';
import { useParams } from 'react-router';
import { API_PUBLIC_URL } from '../api';

declare global {
  interface Window {
    FormFlow?: { mount: () => void };
  }
}

/** Simulates a customer's website: loads the real widget.js exactly as an embed would. */
export function EmbedPreviewPage() {
  const { key = '' } = useParams();

  useEffect(() => {
    if (window.FormFlow) {
      window.FormFlow.mount();
      return;
    }
    if (document.querySelector('script[data-ff-loader]')) return;
    const script = document.createElement('script');
    script.src = `${API_PUBLIC_URL}/widget.js`;
    script.async = true;
    script.dataset.ffLoader = '1';
    document.body.appendChild(script);
  }, [key]);

  return (
    <div className="demo-site">
      <div className="demo-banner">
        Widget preview: this page acts like a customer website and loads <code>widget.js</code> the same way your embed code does.
      </div>
      <div className="demo-content">
        <h1>Admissions open 2027</h1>
        <p className="muted">Fill in the form below and our counsellor will get in touch.</p>
        <div className="demo-form" data-formflow={key} />
      </div>
    </div>
  );
}
