"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ArrowRight, FileSearch, SquareTerminal, X } from "lucide-react";

export function Modal({ title, children, close, wide = false }) {
  const ref = useRef(null);
  const id = useId();
  useEffect(() => {
    const prior = document.activeElement;
    const dialog = ref.current;
    dialog.showModal();
    return () => {
      dialog.close();
      prior?.focus?.();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={`modal ${wide ? "wide" : ""}`}
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onClick={(event) => {
        if (
          event.target === ref.current &&
          (event.clientX < ref.current.getBoundingClientRect().left ||
            event.clientX > ref.current.getBoundingClientRect().right ||
            event.clientY < ref.current.getBoundingClientRect().top ||
            event.clientY > ref.current.getBoundingClientRect().bottom)
        )
          close();
      }}
    >
      <header>
        <h2 id={id}>{title}</h2>
        <button
          className="icon-button"
          aria-label="Close dialog"
          onClick={close}
        >
          <X size={18} />
        </button>
      </header>
      {children}
    </dialog>
  );
}

export function NewReview({ close, create, providerName }) {
  const [sourceUrl, setSourceUrl] = useState("");
  const [mode, setMode] = useState("analysis");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  async function submit(event) {
    event.preventDefault();
    setError("");
    setSaving(true);
    try {
      await create({ sourceUrl: sourceUrl.trim(), mode });
    } catch (cause) {
      setError(cause.message);
      setSaving(false);
    }
  }
  return (
    <Modal title="New review" close={saving ? () => {} : close}>
      <form onSubmit={submit}>
        <div className="form-fields">
          {providerName && <p className="small-muted">Review provider · {providerName}</p>}
          <label>
            GitHub repository or preview URL
            <input
              required
              type="text"
              inputMode="url"
              autoFocus
              autoComplete="off"
              value={sourceUrl}
              onChange={(e) => setSourceUrl(e.target.value)}
              placeholder="https://…"
            />
          </label>
          <fieldset className="mode-options">
            <legend>Review mode</legend>
            {[
              [
                "analysis",
                FileSearch,
                "Analysis & recommendations",
                "Review findings as pages finish and compare up to five automatic concepts. Request more as needed.",
              ],
              [
                "implementation",
                SquareTerminal,
                "Full implementation",
                "Compare visual concepts, choose changes to build, then inspect the tested site.",
              ],
            ].map(([key, Icon, title, description]) => (
              <label key={key} className={mode === key ? "chosen" : ""}>
                <input
                  type="radio"
                  name="mode"
                  value={key}
                  checked={mode === key}
                  onChange={() => setMode(key)}
                />
                <span>
                  <strong>
                    <Icon size={15} />
                    {title}
                  </strong>
                  <span>{description}</span>
                </span>
              </label>
            ))}
          </fieldset>
        </div>
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
        <footer>
          <button
            type="button"
            className="quiet-button"
            onClick={close}
            disabled={saving}
          >
            Cancel
          </button>
          <button className="primary-button" disabled={saving}>
            {saving ? "Starting…" : "Start review"}
            <ArrowRight size={15} />
          </button>
        </footer>
      </form>
    </Modal>
  );
}
