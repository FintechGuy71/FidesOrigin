'use client';

import { useRef, useState } from 'react';
import { useHydrationReady } from '@/lib/useHydrationReady';

export type ContactFormCopy = {
  name: string;
  nameExample: string;
  email: string;
  company: string;
  companyExample: string;
  useCase: string;
  choose: string;
  stablecoin: string;
  rwa: string;
  wallet: string;
  defi: string;
  other: string;
  message: string;
  prompt: string;
  send: string;
  sending: string;
  success: string;
  draft: string;
  receipt: string;
  invalid: string;
  rateLimit: string;
  server: string;
  timeout: string;
  network: string;
  fallback: string;
  emailUs: string;
};

type SubmitStatus = 'idle' | 'submitting' | 'success' | 'draft' | 'error';

const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL || '/api/v1';

export default function ContactForm({ copy }: { copy: ContactFormCopy }) {
  const ready = useHydrationReady();
  const [status, setStatus] = useState<SubmitStatus>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<string>();
  const submitting = useRef(false);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    // A synchronous guard covers Enter and double-clicks before React re-renders the disabled button.
    if (submitting.current) return;
    const form = e.currentTarget;
    if (!form.reportValidity()) return;
    const fd = new FormData(form);
    submitting.current = true;
    setStatus('submitting');
    setErrorMsg(null);
    setReceipt(undefined);
    /* A contact write is never automatically retried, including after a timeout. */
    const controller = new AbortController();
    // Include body parsing in the deadline, even on transports that delay abort events.
    let timeoutId: number | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timeoutId = window.setTimeout(() => {
        controller.abort();
        reject(new DOMException('Contact request timed out', 'AbortError'));
      }, 30_000);
    });
    try {
      const request = fetch(`${API_BASE}/contact`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          name: fd.get('name'),
          email: fd.get('email'),
          company: fd.get('company') || '',
          use_case: fd.get('use-case') || '',
          message: fd.get('message') || '',
          website: fd.get('website') || '',
        }),
      });
      const res = await Promise.race([request, deadline]);
      const body = res.json().catch(() => null) as Promise<{
        success?: boolean;
        receiptId?: string;
        receiptScope?: string;
      } | null>;
      const payload = await Promise.race([body, deadline]);
      if (res.ok && payload?.success === true) {
        if (payload.receiptScope === 'stored' && typeof payload.receiptId === 'string')
          setReceipt(payload.receiptId);
        // The receipt covers only the captured payload. Keep any newer draft intact.
        const current = new FormData(form);
        const changed = Array.from(fd).some(([name, value]) => current.get(name) !== value);
        if (!changed) form.reset();
        setStatus(changed ? 'draft' : 'success');
      } else if (res.status === 400 || res.status === 422) {
        setStatus('error');
        setErrorMsg(copy.invalid);
      } else if (res.status === 429) {
        setStatus('error');
        setErrorMsg(copy.rateLimit);
      } else {
        setStatus('error');
        setErrorMsg(copy.server);
      }
    } catch (error) {
      setStatus('error');
      setErrorMsg(
        controller.signal.aborted || (error instanceof DOMException && error.name === 'AbortError')
          ? copy.timeout
          : copy.network
      );
    } finally {
      submitting.current = false;
      window.clearTimeout(timeoutId);
    }
  };

  return (
    <form
      id="contactForm"
      aria-busy={!ready || status === 'submitting'}
      onSubmit={handleSubmit}
      onInput={() => {
        if (status === 'success' || status === 'draft') setStatus('idle');
      }}
    >
      <fieldset disabled={!ready} style={{ display: 'contents' }}>
        <input
          type="text"
          name="website"
          tabIndex={-1}
          autoComplete="off"
          aria-hidden="true"
          style={{ position: 'absolute', left: '-9999px', opacity: 0, height: 0, width: 0 }}
        />
        <div className="form-group">
          <label htmlFor="name">{copy.name}</label>
          <input
            type="text"
            id="name"
            name="name"
            className="form-input"
            placeholder={copy.nameExample}
            autoComplete="name"
            maxLength={100}
            required
          />
        </div>
        <div className="form-group">
          <label htmlFor="email">{copy.email}</label>
          <input
            type="email"
            id="email"
            name="email"
            className="form-input"
            placeholder="name@company.com"
            autoComplete="email"
            maxLength={255}
            required
          />
        </div>
        <div className="form-group">
          <label htmlFor="company">{copy.company}</label>
          <input
            type="text"
            id="company"
            name="company"
            className="form-input"
            placeholder={copy.companyExample}
            autoComplete="organization"
            maxLength={100}
          />
        </div>
        <div className="form-group">
          <label htmlFor="use-case">{copy.useCase}</label>
          <select id="use-case" name="use-case" className="form-select">
            <option value="">{copy.choose}</option>
            <option value="stablecoin">{copy.stablecoin}</option>
            <option value="rwa">{copy.rwa}</option>
            <option value="smart-wallet">{copy.wallet}</option>
            <option value="defi">{copy.defi}</option>
            <option value="other">{copy.other}</option>
          </select>
        </div>
        <div className="form-group">
          <label htmlFor="message">{copy.message}</label>
          <textarea
            id="message"
            name="message"
            className="form-input"
            placeholder={copy.prompt}
            maxLength={5000}
            required
          />
        </div>
        <button
          type="submit"
          className="btn btn-primary"
          style={{ width: '100%', justifyContent: 'center' }}
          disabled={status === 'submitting'}
        >
          {status === 'submitting' ? copy.sending : copy.send}
        </button>
        {(status === 'success' || status === 'draft') && (
          <p
            role="status"
            style={{
              textAlign: 'center',
              marginTop: '16px',
              fontSize: '0.9rem',
              color: status === 'draft' ? 'var(--text-secondary)' : 'var(--fio-success)',
            }}
          >
            {status === 'draft' ? copy.draft : copy.success}
            {receipt && (
              <span style={{ display: 'block', overflowWrap: 'anywhere' }}>
                {copy.receipt} <bdi>{receipt}</bdi>
              </span>
            )}
          </p>
        )}
        {status === 'error' && (
          <p
            role="alert"
            style={{
              textAlign: 'center',
              marginTop: '16px',
              fontSize: '0.9rem',
              color: 'var(--fio-danger)',
            }}
          >
            {errorMsg} {copy.fallback} <EmailLink />
          </p>
        )}
        <p
          style={{
            textAlign: 'center',
            marginTop: '16px',
            fontSize: '0.8rem',
            color: 'var(--text-muted)',
          }}
        >
          {copy.emailUs} <EmailLink />
        </p>
      </fieldset>
    </form>
  );
}

function EmailLink() {
  return (
    <a
      href="mailto:contact@fidesorigin.com"
      style={{ color: 'var(--accent)', textDecoration: 'underline', textUnderlineOffset: '3px' }}
    >
      contact@fidesorigin.com
    </a>
  );
}
