"use client";

/* 联系表单——真实收单版（本轮重写）。
   原 "Auto-generated from public/contact.html" 注释已过时：源文件 public/contact.html
   并不存在（生成器也找不到），本文件现为手维护的真实收单实现。 */
import { StudioImage } from "@/components/art/Studio";
import Link from "next/link";
import { useRef, useState } from "react";
import { useHydrationReady } from "@/lib/useHydrationReady";

type SubmitStatus = "idle" | "submitting" | "success" | "error";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL || "/api/v1";

export default function ContentContactEN() {
  const ready = useHydrationReady();
  const [status, setStatus] = useState<SubmitStatus>("idle");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const submitting = useRef(false);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    // A synchronous guard covers Enter and double-clicks before React re-renders the disabled button.
    if (submitting.current) return;
    const form = e.currentTarget;
    if (!form.reportValidity()) return;
    const fd = new FormData(form);
    submitting.current = true;
    setStatus("submitting");
    setErrorMsg(null);
    /* A contact write is never automatically retried, including after a timeout. */
    const controller = new AbortController();
    // Include body parsing in the deadline, even on transports that delay abort events.
    let timeoutId: number | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timeoutId = window.setTimeout(() => {
        controller.abort();
        reject(new DOMException("Contact request timed out", "AbortError"));
      }, 30_000);
    });
    try {
      const request = fetch(`${API_BASE}/contact`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          name: fd.get("name"),
          email: fd.get("email"),
          company: fd.get("company") || "",
          use_case: fd.get("use-case") || "",
          message: fd.get("message") || "",
          website: fd.get("website") || "",
        }),
      });
      const res = await Promise.race([request, deadline]);
      const body = res.json().catch(() => null) as Promise<{ success?: boolean } | null>;
      const payload = await Promise.race([body, deadline]);
      if (res.ok && payload?.success === true) {
        setStatus("success");
        form.reset();
      } else if (res.status === 400 || res.status === 422) {
        setStatus("error");
        setErrorMsg("Please check your input and try again.");
      } else if (res.status === 429) {
        setStatus("error");
        setErrorMsg("Too many submissions. Please try again later.");
      } else {
        setStatus("error");
        setErrorMsg("Server error. Please try again later.");
      }
    } catch (error) {
      setStatus("error");
      setErrorMsg(controller.signal.aborted || (error instanceof DOMException && error.name === "AbortError")
        ? "Request timed out. No automatic retry was made; please try again later."
        : "Network error. No automatic retry was made; please try again later.");
    } finally {
      submitting.current = false;
      window.clearTimeout(timeoutId);
    }
  };

  return (
    <>

    <section className="section fio-page-hero contact-hero" style={{ "paddingTop": "140px" }}>
      <div className="container">
          <div className="page-study"><StudioImage subject="connect" compact priority /></div>
        <div className="reveal" style={{ "textAlign": "center", "maxWidth": "600px", "margin": "0 auto" }}>
          <p className="micro">Contact</p>
          <h1 className="display" style={{ "fontSize": "clamp(2rem, 4.5vw, 3.2rem)" }}>Let's build <span>together</span></h1>
          <p className="lead" style={{ "marginTop": "20px" }}>Tell us which asset, integration path, and deployment environment you are evaluating.</p>
        </div>
      </div>
    </section>

    <section className="section" style={{ "paddingTop": "0" }}>
      <div className="container contact-layout">
        <div className="contact-form reveal">
          {/* 真实收单：POST 网关 /contact；mailto 仅作失败时的降级链接。 */}
          <form
            id="contactForm"
            aria-busy={!ready || status === "submitting"}
            onSubmit={handleSubmit}
          >
            <fieldset disabled={!ready} style={{ display: "contents" }}>
            {/* 蜜罐字段：正常用户不可见不填写，机器人填了后端直接拒绝 */}
            <input
              type="text"
              name="website"
              tabIndex={-1}
              autoComplete="off"
              aria-hidden="true"
              style={{ "position": "absolute", "left": "-9999px", "opacity": 0, "height": 0, "width": 0 }}
            />
            <div className="form-group">
              <label htmlFor="name">Full Name</label>
              <input type="text" id="name" name="name" className="form-input" placeholder="John Doe" required />
            </div>
            <div className="form-group">
              <label htmlFor="email">Work Email</label>
              <input type="email" id="email" name="email" className="form-input" placeholder="john@company.com" required />
            </div>
            <div className="form-group">
              <label htmlFor="company">Company</label>
              <input type="text" id="company" name="company" className="form-input" placeholder="Acme Inc." />
            </div>
            <div className="form-group">
              <label htmlFor="use-case">Use Case</label>
              <select id="use-case" name="use-case" className="form-select">
                <option value="">Select your use case</option>
                <option value="stablecoin">Stablecoin Issuance</option>
                <option value="rwa">RWA Tokenization</option>
                <option value="smart-wallet">Smart Wallet</option>
                <option value="defi">DeFi Protocol</option>
                <option value="other">Other</option>
              </select>
            </div>
            <div className="form-group">
              <label htmlFor="message">Message</label>
              <textarea id="message" name="message" className="form-input" placeholder="Tell us about your project and compliance requirements..." required></textarea>
            </div>
            <button
              type="submit"
              className="btn btn-primary"
              style={{ "width": "100%", "justifyContent": "center" }}
              disabled={status === "submitting"}
            >
              {status === "submitting" ? "Sending..." : "Send Message"}
            </button>
            {status === "success" && (
              <p role="status" style={{ "textAlign": "center", "marginTop": "16px", "fontSize": "0.9rem", "color": "var(--fio-success)" }}>
                Message sent! Your inquiry has been received by the contact service.
              </p>
            )}
            {status === "error" && (
              <p role="alert" style={{ "textAlign": "center", "marginTop": "16px", "fontSize": "0.9rem", "color": "var(--fio-danger)" }}>
                {errorMsg}{" "}
                {/* [AUDIT FIX 2026-09-17 B2-010] 英文页错误提示原为中文残留 */}
                or email us directly at <a href="mailto:contact@fidesorigin.com" style={{ "color": "var(--accent)", "textDecoration": "underline", "textUnderlineOffset": "3px" }}>contact@fidesorigin.com</a>
              </p>
            )}
            <p style={{ "textAlign": "center", "marginTop": "16px", "fontSize": "0.8rem", "color": "var(--text-muted)" }}>Prefer email? Reach us at <a href="mailto:contact@fidesorigin.com" style={{ "color": "var(--accent)", "textDecoration": "underline", "textUnderlineOffset": "3px" }}>contact@fidesorigin.com</a></p>
            </fieldset>
          </form>
        </div>
        <aside className="contact-context reveal" aria-labelledby="contact-context-title">
          <p className="micro">Scope the evaluation</p>
          <h2 id="contact-context-title">A useful first message includes</h2>
          <ol>
            <li><span>01</span><div><h3>Asset and integration path</h3><p>Identify the token, wallet, or protocol; list the mint, transfer, userOp, admin, or upgrade calls you need to cover.</p></div></li>
            <li><span>02</span><div><h3>Policy and data inputs</h3><p>Describe the policy inputs, source lists, update expectations, and what should happen when data is unavailable.</p></div></li>
            <li><span>03</span><div><h3>Evidence and constraints</h3><p>Share the receipts, audit trail, test coverage, and deployment constraints your evaluation must address.</p></div></li>
          </ol>
          <p className="contact-context-note">We can review technical fit and integration boundaries. Legal, licensing, and production-service commitments require separate review and agreement.</p>
        </aside>
      </div>
    </section>

    <section className="section bg-secondary">
      <div className="container">
        <div className="reveal section-intro">
          <p className="micro">Technical context</p>
          <h2 className="h2 section-title">Start with the source and deployment details</h2>
        </div>
        <div className="features-grid" style={{ "marginTop": "48px" }}>
          <div className="feature-card reveal">
            <div className="feature-icon">
              <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4" /></svg>
            </div>
            <h3>GitHub</h3>
            <p>Explore our open-source contracts, SDK, and documentation.</p>
            <a href="https://github.com/FintechGuy71/FidesOrigin" target="_blank" rel="noopener" style={{ "color": "var(--accent)", "textDecoration": "underline", "textUnderlineOffset": "3px", "fontSize": "0.875rem" }}>View on GitHub →</a>
          </div>
          <div className="feature-card reveal">
            <div className="feature-icon">
              <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M4 4h12a4 4 0 014 4v12H8a4 4 0 01-4-4V4z" /><path d="M8 8h8M8 12h6" /></svg>
            </div>
            <h3>Documentation</h3>
            <p>Review the API, SDK, and current Sepolia deployment references before the conversation.</p>
            <Link href="/docs" prefetch={false} style={{ "color": "var(--accent)", "textDecoration": "underline", "textUnderlineOffset": "3px", "fontSize": "0.875rem" }}>Open documentation →</Link>
          </div>
          <div className="feature-card reveal">
            <div className="feature-icon">
              <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" /></svg>
            </div>
            <h3>Email</h3>
            <p>For partnerships, press, and general inquiries.</p>
            <a href="mailto:contact@fidesorigin.com" style={{ "color": "var(--accent)", "textDecoration": "underline", "textUnderlineOffset": "3px", "fontSize": "0.875rem" }}>contact@fidesorigin.com</a>
          </div>
        </div>
      </div>
    </section>

    </>
  );
}
