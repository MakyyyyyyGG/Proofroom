"use client";

import {useEffect, useState} from "react";
import {ExternalLink, Plug} from "lucide-react";
import {Modal} from "./review-form";

export const providerNames = {codex:"Codex", claude:"Claude Code", antigravity:"Antigravity CLI"};

export function LlmConnection({api, close, connected}) {
  const [providers, setProviders] = useState([]);
  const [selected, setSelected] = useState("");
  const [current, setCurrent] = useState(null);
  const [loading, setLoading] = useState(true);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    api("/api/llm").then(data => {
      if (!active) return;
      setProviders(data.providers);
      setCurrent(data.connection);
      setSelected(previous => previous || data.connection?.provider || data.providers.find(p => p.installed)?.id || "codex");
    }).catch(e => { if (active) setError(e.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [api, refresh]);
  const provider = providers.find(p => p.id === selected);
  async function connect(event) {
    event.preventDefault();
    if (!provider?.installed || testing || loading) return;
    setTesting(true);
    setError("");
    try {
      const connection = await api("/api/llm", {method:"POST",body:JSON.stringify({provider:selected})});
      connected(connection);
    } catch (e) { setError(e.message); }
    finally { setTesting(false); }
  }
  return (
    <Modal title="LLM connection" close={testing ? () => {} : close}>
      <form onSubmit={connect}>
        <div className="form-fields llm-settings">
          <p>Choose the provider for new reviews on this device. Sign in through its CLI with your own account.</p>
          <fieldset disabled={testing || loading}>
            <legend>Provider</legend>
            {providers.map(p => (
              <label key={p.id} className="llm-option">
                <input type="radio" name="llm" value={p.id} checked={selected === p.id}
                  onChange={() => {setSelected(p.id);setError("");}} />
                <strong>{p.name}</strong>
                <span>{!p.installed ? "CLI missing" : p.id === current?.provider ? "Connected" : "CLI found"}</span>
              </label>
            ))}
          </fieldset>
          {provider && <div className="llm-setup">
            <p>{provider.installed ? "Sign-in command" : "Install the CLI, then sign in from a terminal on this device."}</p>
            <code>{provider.login}</code>
            <a href={provider.setup} target="_blank" rel="noreferrer">{provider.name} setup <ExternalLink size={12} aria-hidden="true" /></a>
          </div>}
          <div><button type="button" className="text-button" disabled={loading || testing}
            onClick={() => setRefresh(n => n + 1)}>Check installed CLIs again</button></div>
          <p className="small-muted">The connection test sends a generated color sample to the selected provider. It uses a small model request.</p>
          <div role="status" aria-live="polite">{loading ? "Checking this device…" : testing ? "Testing image recognition and structured output…" : ""}</div>
          {error && <p className="form-error" role="alert">{error}</p>}
        </div>
        <footer>
          <button type="button" className="quiet-button" onClick={close} disabled={testing}>Cancel</button>
          <button className="primary-button" disabled={!provider?.installed || testing || loading}><Plug size={15} />
            {testing ? "Testing…" : "Test and connect"}</button>
        </footer>
      </form>
    </Modal>
  );
}
