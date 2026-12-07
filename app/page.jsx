"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity as ActivityIcon,
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleDot,
  FileText,
  FolderGit2,
  GitBranch,
  History,
  Layers3,
  ListChecks,
  ListTree,
  Monitor,
  PanelRight,
  Play,
  Plug,
  Plus,
  RefreshCw,
  ScanLine,
  Workflow,
} from "lucide-react";
import { WorkflowMap, displayStatus, stagesFor, stageStatus } from "../components/workflow";
import { hasVisualPreview } from "../lib/visual-preview.mjs";
import {
  RecommendationReview,
  recommendationStates,
} from "../components/recommendations";
import { Modal, NewReview } from "../components/review-form";
import { DesignMemory } from "../components/design-memory";
import { LlmConnection, providerNames } from "../components/llm-connection";
import {
  Activity,
  Coverage,
  Evidence,
  StepInputs,
} from "../components/evidence";

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    cache: "no-store",
    headers: { "Content-Type": "application/json", ...options.headers },
  });
  const value = await response.json().catch(() => ({}));
  if (!response.ok)
    throw new Error(
      value.error?.message ||
        value.error ||
        value.message ||
        `Request failed (${response.status})`,
    );
  return value;
}
const post = (data) => ({ method: "POST", body: JSON.stringify(data) });
const previewAllowed = (str) => {
  try {
    const u = new URL(str);
    return ["http:", "https:"].includes(u.protocol);
  } catch {
    return false;
  }
};
function State({ value }) {
  return (
    <span className={`status-tag tag-${value || "ready"}`}>
      <i className={`status-dot dot-${value || "ready"}`} />
      {displayStatus(value || "ready")}
    </span>
  );
}
function Recent({ runs, active, choose, create, full, loading, disconnected }) {
  return (
    <section className="panel history-panel" id="run-history">
      <div className="panel-head">
        <div>
          <History size={17} />
          <h2>{full ? "Review history" : "Recent reviews"}</h2>
        </div>
        <span className="small-muted">
          {loading
            ? "…"
            : runs.length + (runs.length === 1 ? " review" : " reviews")}
        </span>
      </div>
      {loading ? (
        <p className="empty-copy panel-padding">
          {disconnected
            ? "Review history is unavailable."
            : "Loading review history…"}
        </p>
      ) : runs.length ? (
        <div className="runs-table">
          <div className="run-row table-label">
            <span>Project</span>
            <span>Stage</span>
            <span>Status</span>
            <span>Updated</span>
          </div>
          {(full ? runs : runs.slice(0, 5)).map((r) => (
            <button
              className={`run-row ${active === r.id ? "active-run" : ""}`}
              key={r.id}
              onClick={() => choose(r.id)}
            >
              <span>
                <FolderGit2 size={16} />
                <strong>{r.name}</strong>
              </span>
              <span>
                {stagesFor(
                  r.config ? r : { ...r, config: { mode: r.mode } },
                ).find((s) => s.key === r.stage)?.title || "—"}
              </span>
              <span>
                <State value={r.status} />
              </span>
              <span>
                {r.updatedAt
                  ? new Date(r.updatedAt).toLocaleDateString(undefined, {
                      month: "short",
                      day: "numeric",
                    })
                  : "—"}
                <ArrowUpRight size={14} />
              </span>
            </button>
          ))}
        </div>
      ) : (
        <div className="empty-history">
          <span className="empty-icon">
            <FolderGit2 size={22} />
          </span>
          <div>
            <strong>No reviews yet</strong>
            <p>
              Start a review to track your projects and return to earlier runs.
            </p>
          </div>
          <button className="text-button" onClick={create}>
            New review <ArrowRight size={14} />
          </button>
        </div>
      )}
    </section>
  );
}

export default function Studio() {
  const [index, setIndex] = useState({
    runs: [],
    profiles: [],
    workerOnline: null,
  });
  const [selectedId, setSelectedId] = useState("");
  const [run, setRun] = useState(null);
  const [selected, setSelected] = useState("discover");
  const [section, setSection] = useState("studio");
  const [view, setView] = useState("map");
  const [reviewPage, setReviewPage] = useState("");
  const [recommendationId, setRecommendationId] = useState("");
  const [modal, setModal] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [network, setNetwork] = useState("");
  const [feedback, setFeedback] = useState("");
  const [diff, setDiff] = useState(null);
  const [notice, setNotice] = useState("");
  const currentId = useRef("");
  const manifest = useRef(0);
  const latestDetail = useRef(0);
  const [ready, setReady] = useState(false);
  const stages = stagesFor(run);
  const stage = stages.find((s) => s.key === selected) || stages[0];
  const hasRecommendations = Array.isArray(run?.recommendations);
  const streaming = run?.config?.pipelineVersion === 1 && ["audit","design"].includes(run.stage) &&
    ["running","queued"].includes(run.status) && !run.implementationSelection;
  const pausedDesign = run?.config?.pipelineVersion === 1 && run.status === "blocked" &&
    run.stage === "design" && run.nodes.audit.status === "done";
  const decisionReady = streaming || pausedDesign ? (run.recommendations || []).filter(item => item.status === "pending" &&
    !["rendering","queued"].includes(item.conceptStatus) && hasVisualPreview(item)) : [];
  const guided = Boolean(run?.config?.mode);
  const analysis = run?.config?.mode === "analysis";
  const Icon = stage.icon;
  const node = run?.nodes?.[selected];
  const pick = useCallback((key) => {
    setSelected(key);
    setError("");
  }, []);
  function choose(id) {
    if (currentId.current !== id) {
      setRun(null);
      setSelected("discover");
      setReviewPage("");
      setRecommendationId("");
      setNotice("");
      setError("");
    }
    currentId.current = id;
    setSelectedId(id);
    setSection("studio");
    setView("map");
    try {
      localStorage.setItem("proofroom-last-run", id);
      const url = new URL(window.location.href);
      if (url.searchParams.has("review")) {
        url.searchParams.set("review", id);
        url.hash = "";
        window.history.replaceState(null, "", url);
      }
    } catch {}
  }
  const refreshIndex = useCallback(async () => {
    const sequence = ++manifest.current;
    const data = await api("/api/runs");
    if (sequence !== manifest.current) return;
    setIndex(data);
    setReady(true);
    setNetwork("");
    if (!currentId.current && data.runs?.length) {
      let stored = "";
      try {
        stored = localStorage.getItem("proofroom-last-run");
      } catch {}
      const requested = new URL(window.location.href).searchParams.get("review");
      const id = [requested, stored].find(id => data.runs.some(r => r.id === id)) || data.runs[0].id;
      currentId.current = id;
      setSelectedId(id);
    }
  }, []);
  const refreshRun = useCallback(async (id) => {
    if (!id) return;
    const seq = ++latestDetail.current;
    const result = await api("/api/runs/" + encodeURIComponent(id));
    if (currentId.current === id && seq === latestDetail.current)
      setRun(result);
  }, []);
  useEffect(() => {
    let off = false;
    const poll = () =>
      refreshIndex().catch((e) => {
        if (!off) setNetwork(e.message);
      });
    poll();
    const handle = setInterval(poll, 3500);
    return () => {
      off = true;
      clearInterval(handle);
    };
  }, [refreshIndex]);
  useEffect(() => {
    let off = false;
    const poll = () =>
      refreshRun(selectedId).catch((e) => {
        if (!off) setNetwork(e.message);
      });
    poll();
    const handle = setInterval(poll, 2500);
    return () => {
      off = true;
      clearInterval(handle);
    };
  }, [selectedId, refreshRun]);
  const previousGate = useRef("");
  function newReview() {
    setError("");
    setModal(index.llmConnection ? "new" : "connect-new");
  }
  useEffect(() => {
    function openBookmark() {
      const item = run?.recommendations?.find(i => "#recommendation-" + i.id === window.location.hash);
      if (!item) return;
      setReviewPage(current => current ? item.path || "/" : "");
      setRecommendationId(item.id);
      setSection("studio");
      setView("recommendations");
      requestAnimationFrame(() => document.getElementById("recommendation-" + item.id)?.focus());
    }
    openBookmark();
    window.addEventListener("hashchange", openBookmark);
    return () => window.removeEventListener("hashchange", openBookmark);
  }, [run?.id, run?.recommendations?.length]);
  useEffect(() => {
    const key = run?.id + "-" + run?.status;
    if (previousGate.current !== key) {
      if (run?.status === "waiting_approval") setSelected("approval");
      if (run?.status === "waiting_baseline") {
        setSelected("baseline");
        setView("map");
      }
      if (recommendationStates.includes(run?.status) && hasRecommendations) {
        setSelected("approval");
        setView("recommendations");
      }
      if (
        run?.status === "blocked" &&
        stages.some((s) => s.key === run.stage)
      ) {
        setSelected(run.stage);
        setView("map");
      }
      previousGate.current = key;
    }
  }, [run?.id, run?.status, hasRecommendations, stages]);
  async function create(form) {
    const created = await api("/api/runs", post({...form,provider:index.llmConnection?.provider}));
    const id = created.id || created.run?.id;
    if (!id) throw Error("The worker did not return a review ID.");
    choose(id);
    setModal("");
    await Promise.all([refreshIndex(), refreshRun(id)]);
  }
  async function action(type, extra = {}) {
    if (!run || busy) return;
    const id = run.id;
    setBusy(type);
    setError("");
    setNotice("");
    try {
      await api(
        `/api/runs/${encodeURIComponent(id)}/actions`,
        post({ action: type, ...extra }),
      );
      if (type === "preview") {
        setNotice(
          "Preview requested. The link will update when the worker is ready.",
        );
      }
      if (type === "push")
        setNotice("Push queued. Open Activity to follow publication.");
      if (type === "revise") setFeedback("");
      if (["approve", "revise", "rerun", "push", "baseline"].includes(type))
        setModal("");
      await Promise.all([refreshIndex(), refreshRun(id)]);
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    } finally {
      setBusy("");
    }
  }
  async function preparePush() {
    if (!run || busy) return;
    setBusy("diff");
    setError("");
    try {
      setDiff(await api(`/api/runs/${encodeURIComponent(run.id)}/diff`));
      setModal("push");
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy("");
    }
  }
  const gate = run?.status;
  const complete = !analysis && gate === "complete";
  const preview = run?.previewUrl || run?.nodes?.delivery?.result?.previewUrl;
  const pushed = run?.nodes?.delivery?.result?.push;
  const rerunnable =
    run &&
    !["running", "queued"].includes(gate) &&
    (selected !== "approval" || (guided && node?.status === "failed")) &&
    (!guided || selected !== "design" || (run.stage === "design" && node?.status === "failed")) &&
    (selected !== "delivery" || node?.status === "failed") &&
    node &&
    !["pending", "stale", "running"].includes(node.status);
  const approvalVersion = run?.nodes?.design?.result?.version;
  function selectGate(key) {
    setView("map");
    setSelected(key);
    setSection("studio");
  }

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main">
        Skip to workspace
      </a>
      <header className="topbar">
        <div className="topbar-inner">
          <button
            className="wordmark"
            onClick={() => {
              setSection("studio");
              setView("map");
            }}
            aria-label="Proofroom studio"
          >
            <span className="brand-sign">
              <ScanLine size={23} strokeWidth={2.2} />
            </span>
            Proofroom
          </button>
          <nav className="main-nav" aria-label="Main navigation">
            {[
              ["studio", Workflow, "Studio"],
              ["history", History, "History"],
            ].map(([key, NavIcon, title]) => (
              <button
                aria-current={section === key ? "page" : undefined}
                className={section === key ? "active" : ""}
                onClick={() => setSection(key)}
                key={key}
              >
                <NavIcon size={15} />
                {title}
              </button>
            ))}
          </nav>
          <span className="worker-state">
            <i
              className={`status-dot ${index.workerOnline === true ? "dot-done" : "dot-pending"}`}
            />
            {index.workerOnline === true
              ? "Worker online"
              : index.workerOnline === false
                ? "Worker offline"
                : "Connecting"}
          </span>
        </div>
      </header>
      <main id="main" className="main-wrap">
        <div className="breadcrumb">
          <Monitor size={14} />
          <span>Local workspace</span>
          <ChevronRight size={13} />
          <span>{section === "history" ? "History" : "Studio"}</span>
        </div>
        <div className="page-heading">
          <div>
            <h1>
              {section === "history" ? "Review history" : "Workflow studio"}
            </h1>
            <p>
              {section === "history"
                ? "Open a previous review to inspect its evidence and decisions."
                : "Review and redesign websites with your local agent workflow."}
            </p>
          </div>
          <div className="studio-actions">
          <button type="button" className="quiet-button" onClick={() => setModal("design-memory")}>Design memory</button>
          <button type="button" className="quiet-button llm-button" onClick={() => setModal("connect")}>
            <Plug size={16} aria-hidden="true" />
            {index.llmConnection ? "LLM · " + providerNames[index.llmConnection.provider] : "Connect LLM"}
          </button>
          <button
            className="primary-button new-review"
            onClick={newReview}
          >
            <Plus size={17} />
            New review
          </button>
          </div>
        </div>
        {network && (
          <div className="alert" role="alert">
            Dashboard connection failed. {network}
          </div>
        )}
        {error && !modal && (
          <div className="alert" role="alert">
            {error}
            <button onClick={() => setError("")}>Dismiss</button>
          </div>
        )}
        {notice && (
          <div className="success-note" role="status">
            <CheckCircle2 size={16} />
            {notice}
            <button onClick={() => setNotice("")}>Dismiss</button>
          </div>
        )}
        {section === "history" ? (
          <Recent
            loading={!ready}
            disconnected={!!network}
            runs={index.runs || []}
            active={selectedId}
            choose={choose}
            create={newReview}
            full
          />
        ) : (
          <>
            <div className="workspace-tabs">
              <div
                className="tab-group"
                role="navigation"
                aria-label="Review views"
              >
                {[
                  ["map", Workflow, "Workflow"],
                  ...(hasRecommendations
                    ? [["recommendations", ListChecks, "Recommendations"]]
                    : []),
                  ["coverage", ListTree, "Coverage"],
                  ["activity", ActivityIcon, "Activity"],
                ].map(([key, TabIcon, title]) => (
                  <button
                    key={key}
                    aria-current={view === key ? "page" : undefined}
                    className={view === key ? "active" : ""}
                    onClick={() => setView(key)}
                  >
                    <TabIcon size={15} />
                    {title}
                  </button>
                ))}
              </div>
              <span className="workspace-context">
                {run ? (
                  <>
                    <FolderGit2 size={14} />
                    {run.name}
                    {guided && (
                      <span className="mode-label">
                        {analysis ? "Analysis" : "Full implementation"}
                      </span>
                    )}
                    <State value={run.status} />
                  </>
                ) : (
                  <>
                    <Layers3 size={14} /> Workflow template
                  </>
                )}
              </span>
            </div>
            {decisionReady.length > 0 && view !== "recommendations" && (
              <div className="decision-banner">
                <UserDecisionIcon />
                <strong>{decisionReady.length} {decisionReady.length === 1 ? "concept is" : "concepts are"} ready for review.</strong>
                <button className="text-button" onClick={() => {
                  setReviewPage("");
                  setRecommendationId(decisionReady[0].id);
                  setView("recommendations");
                  requestAnimationFrame(() => document.getElementById("rec-workspace-title")?.focus());
                }}>Review concepts <ArrowRight size={14} /></button>
              </div>
            )}
            {run && ["waiting_approval", "waiting_baseline"].includes(gate) && (
              <div className="decision-banner">
                <UserDecisionIcon />
                <strong>
                  {gate === "waiting_approval"
                    ? "Your redesign proposal is ready."
                    : "The local source and supplied preview differ."}
                </strong>
                <button
                  className="text-button"
                  onClick={() =>
                    selectGate(
                      gate === "waiting_approval" ? "approval" : "baseline",
                    )
                  }
                >
                  {gate === "waiting_approval"
                    ? "Review direction"
                    : "Choose baseline"}
                  <ArrowRight size={14} />
                </button>
              </div>
            )}
            {view === "recommendations" && hasRecommendations ? (
              <RecommendationReview
                key={run.id}
                run={run}
                busy={busy}
                action={action}
                page={reviewPage}
                setPage={setReviewPage}
                selectedId={recommendationId}
                selectItem={setRecommendationId}
              />
            ) : view === "coverage" ? (
              <Coverage run={run} />
            ) : view === "activity" ? (
              <Activity run={run} />
            ) : (
              <>
                <div className="studio-grid">
                  <WorkflowMap run={run} selected={selected} select={pick} />
                  <aside className="panel inspector">
                    <div className="panel-head">
                      <div>
                        <PanelRight size={17} />
                        <h2>Step inspector</h2>
                      </div>
                      <span className="step-counter">
                        {String(stages.indexOf(stage) + 1).padStart(2, "0")} /{" "}
                        {String(stages.length).padStart(2, "0")}
                      </span>
                    </div>
                    <div className="inspector-body">
                      <div
                        className={`inspector-icon icon-block ${stage.color}`}
                      >
                        <Icon size={25} strokeWidth={1.7} />
                      </div>
                      <h3>{stage.title}</h3>
                      <p>{stage.purpose}</p>
                      <dl className="io-list">
                        <div>
                          <dt>
                            <ArrowDownLeft size={14} />
                            Input
                          </dt>
                          <dd>{stage.input}</dd>
                        </div>
                        <div>
                          <dt>
                            <ArrowUpRight size={14} />
                            Output
                          </dt>
                          <dd>{stage.output}</dd>
                        </div>
                      </dl>
                    </div>
                    <div className="inspector-foot">
                      <span>{!run ? "Step type" : "Step status"}</span>
                      {run ? (
                        <State value={stageStatus(run,selected)} />
                      ) : (
                        <strong>{stage.role}</strong>
                      )}
                    </div>
                  </aside>
                </div>
                {run && !(["approval", "design"].includes(selected) && hasRecommendations && node?.status !== "failed") && (
                    <section className="panel result-panel">
                      <div className="panel-head">
                        <div>
                          <FileText size={17} />
                          <h2>{stage.title} evidence</h2>
                        </div>
                        {rerunnable && (
                          <button
                            className="text-button"
                            onClick={() => setModal("rerun")}
                          >
                            <RefreshCw size={14} />
                            Rerun step
                          </button>
                        )}
                      </div>
                      <div className="result-content">
                        {node?.error && (
                          <p className="form-error">{node.error}</p>
                        )}
                        {selected === "baseline" &&
                          gate === "waiting_baseline" && (
                            <div className="decision-box">
                              <strong>
                                Choose the baseline for this redesign.
                              </strong>
                              <p>
                                Compare the local and supplied page captures in
                                Coverage.
                              </p>
                              <div className="action-row">
                                <button
                                  className="quiet-button"
                                  onClick={() => setView("coverage")}
                                >
                                  View captures
                                </button>
                                <button
                                  className="primary-button"
                                  disabled={!!busy}
                                  onClick={() =>
                                    action("baseline", { choice: "local" })
                                  }
                                >
                                  Use local source
                                </button>
                                <button
                                  className="quiet-button"
                                  disabled={!!busy}
                                  onClick={() =>
                                    action("baseline", { choice: "supplied" })
                                  }
                                >
                                  Use supplied preview
                                </button>
                              </div>
                            </div>
                          )}
                        {selected === "approval" &&
                          gate === "waiting_approval" && (
                            <div className="decision-box">
                              <strong>
                                Review the direction before implementation.
                              </strong>
                              <p>
                                Compare the proposed screens below with the
                                captured site, then approve this version or
                                request changes.
                              </p>
                              <div className="action-row">
                                <button
                                  disabled={!!busy}
                                  className="primary-button"
                                  onClick={() =>
                                    action("approve", {
                                      version: approvalVersion,
                                    })
                                  }
                                >
                                  <Check size={15} />
                                  Approve direction
                                </button>
                                <button
                                  disabled={!!busy}
                                  className="quiet-button"
                                  onClick={() => setModal("revise")}
                                >
                                  Request changes
                                </button>
                              </div>
                            </div>
                          )}
                        <StepInputs run={run} stage={selected} />
                        <Evidence run={run} stage={selected} />
                      </div>
                    </section>
                )}
                {hasRecommendations && (
                  <RecommendationReview
                    compact
                    key={run.id}
                    run={run}
                    busy={busy}
                    action={action}
                    page={reviewPage}
                    setPage={setReviewPage}
                    selectedId={recommendationId}
                    selectItem={(id) => {
                      setRecommendationId(id);
                      setView("recommendations");
                      requestAnimationFrame(() => document.getElementById("rec-workspace-title")?.focus());
                    }}
                  />
                )}
                {run && !analysis && (complete || gate === "incomplete") && (
                  <section className="panel delivery">
                    <div>
                      <span className="icon-block blue">
                        <Monitor size={20} />
                      </span>
                      <div>
                        <h2>Redesigned site</h2>
                        <p>
                          {complete
                            ? "Review the local site before publishing a branch."
                            : "Inspect the local result and review the remaining QA findings."}
                        </p>
                      </div>
                    </div>
                    <div className="action-row">
                      {hasRecommendations && run.nodes.qa?.result?.measurement?.pages?.length > 0 && (
                        <button className="quiet-button" onClick={() => setView("recommendations")}>
                          <ListChecks size={15} /> Compare reviewed designs
                        </button>
                      )}
                      {previewAllowed(preview) ? (
                        <a
                          className="primary-button"
                          href={preview}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Open redesigned site
                          <ArrowUpRight size={15} />
                        </a>
                      ) : (
                        <button
                          className="primary-button"
                          disabled={!!busy}
                          onClick={() => action("preview")}
                        >
                          <Play size={14} />
                          Start preview
                        </button>
                      )}
                      {previewAllowed(preview) && (
                        <button
                          className="text-button"
                          disabled={!!busy}
                          onClick={() => action("preview")}
                        >
                          Restart preview
                        </button>
                      )}
                      {!complete ? null : pushed ? (
                        <span className="success-inline">
                          <Check size={14} />
                          Branch pushed
                        </span>
                      ) : (
                        <button
                          className="quiet-button"
                          disabled={!!busy}
                          onClick={preparePush}
                        >
                          <GitBranch size={15} />
                          {busy === "diff"
                            ? "Reading diff…"
                            : "Push to new branch"}
                        </button>
                      )}
                    </div>
                  </section>
                )}
              </>
            )}
            {view === "map" && (
              <Recent
                loading={!ready}
                disconnected={!!network}
                runs={index.runs || []}
                active={selectedId}
                choose={choose}
                create={newReview}
              />
            )}
          </>
        )}
        <footer className="workspace-footer">
          <span>
            <ScanLine size={13} /> Proofroom
          </span>
          <span>Local workspace</span>
        </footer>
      </main>
      {modal === "new" && (
        <NewReview create={create} providerName={providerNames[index.llmConnection?.provider]} close={() => setModal("")} />
      )}
      {modal === "design-memory" && <DesignMemory api={api} close={() => setModal("")} />}
      {["connect", "connect-new"].includes(modal) && <LlmConnection api={api} close={() => setModal("")}
        connected={connection => {
          setIndex(previous => ({...previous,llmConnection:connection}));
          setNotice(providerNames[connection.provider] + " is connected for new reviews on this device.");
          setModal(modal === "connect-new" ? "new" : "");
        }} />}
      {modal === "revise" && (
        <Modal
          title="Request design changes"
          close={() => !busy && setModal("")}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              action("revise", {
                version: approvalVersion,
                feedback: feedback.trim(),
              });
            }}
          >
            <div className="form-fields">
              <label>
                What should change?
                <textarea
                  required
                  autoFocus
                  rows={4}
                  value={feedback}
                  onChange={(e) => setFeedback(e.target.value)}
                />
              </label>
            </div>
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <footer>
              <button
                type="button"
                className="quiet-button"
                disabled={!!busy}
                onClick={() => setModal("")}
              >
                Cancel
              </button>
              <button
                className="primary-button"
                disabled={!!busy || !feedback.trim()}
              >
                Send revision request
              </button>
            </footer>
          </form>
        </Modal>
      )}
      {modal === "rerun" && (
        <Modal
          title={`Rerun ${stage.title.toLowerCase()}?`}
          close={() => !busy && setModal("")}
        >
          <div className="modal-copy">
            Later steps that depend on this result will need to run again.
          </div>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <footer>
            <button
              className="quiet-button"
              disabled={!!busy}
              onClick={() => setModal("")}
            >
              Cancel
            </button>
            <button
              className="primary-button"
              disabled={!!busy}
              onClick={() => action("rerun", { node: selected })}
            >
              Rerun step
            </button>
          </footer>
        </Modal>
      )}
      {modal === "push" && diff && (
        <Modal
          wide
          title="Push reviewed changes"
          close={() => !busy && setModal("")}
        >
          <div className="form-fields">
            <dl className="diff-meta">
              {[
                ["Remote", diff.remote],
                ["New branch", diff.branch],
                ["Reviewed revision", diff.revision],
              ].map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v || "Unavailable"}</dd>
                </div>
              ))}
            </dl>
            <h3>Outgoing diff</h3>
            <pre className="diff-code">
              {diff.diff?.trim() ||
                "The reviewed site matches the source revision. There are no changes to push."}
            </pre>
          </div>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <footer>
            <button
              className="quiet-button"
              disabled={!!busy}
              onClick={() => setModal("")}
            >
              Cancel
            </button>
            <button
              className="primary-button"
              disabled={
                !!busy || !diff.revision || !diff.remote || !diff.diff?.trim()
              }
              onClick={() =>
                action("push", {
                  revision: diff.revision,
                  remote: diff.remote,
                  branch: diff.branch,
                })
              }
            >
              <GitBranch size={15} />
              {busy === "push" ? "Pushing…" : "Confirm push"}
            </button>
          </footer>
        </Modal>
      )}
    </div>
  );
}
function UserDecisionIcon() {
  return <CircleDot size={16} aria-hidden="true" />;
}
