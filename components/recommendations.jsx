"use client";

import { useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  FileText,
  Layers2,
  ExternalLink,
  GitBranch,
  Monitor,
  RotateCcw,
  Smartphone,
  ZoomIn,
} from "lucide-react";
import { hasVisualPreview } from "../lib/visual-preview.mjs";
import { findingViewport, findingsByViewport } from "../lib/finding-viewport.mjs";
import { Modal } from "./review-form";

export const recommendationStates = [
  "waiting_recommendations",
  "analysis_complete",
  "waiting_source",
  "kept",
];
const decisionNames = {
  pending: "Awaiting decision",
  approved: "Approved",
  kept: "Kept current",
  redesigning: "Redesigning",
};

function captureUrl(capture) {
  return capture?.fullPage || capture?.screenshot;
}

function itemTitle(item) {
  return ((item.kind === "layout" || item.patternTitle) && item.design?.title?.trim()) ||
    item.patternTitle || item.element || "Recommended change";
}

function itemKind(item) {
  if (item.patternTitle) return "Component alternative";
  return {layout: "Requested layout direction", "layout-craft": "Layout and spacing",
    "design-pattern": "Web UI pattern", usability: "Usability"}[item.kind] || "";
}

function stateLabel(item, pipeline) {
  if (pipeline && ["queued","rendering"].includes(item.conceptStatus))
    return item.conceptStatus === "queued" ? "Concept queued" : "Rendering";
  if (pipeline && (item.conceptStatus === "unavailable" || (item.redesignError && item.conceptStatus !== "needs_pass")))
    return "Concept unavailable";
  if (pipeline && item.status === "pending") {
    if (item.redesignError || item.conceptStatus === "needs_pass") return "Needs another design pass";
    if (item.conceptStatus === "original_preferred") return "Original preferred";
    return hasVisualPreview(item) ? "Ready for review" : item.renderValue === "quick-fix" ? "Quick fix" : "Finding";
  }
  return decisionNames[item.status] || item.status;
}

function ReviewList({groups, selectedId, onSelect, compact, pipeline}) {
  return <div className="rec-viewport-groups">{groups.map(({ key, heading, items }) => (
    <section key={key} aria-label={heading} className="rec-viewport-section">
      <h4>{heading} <span>({items.length})</span></h4>
      <ReviewRows items={items} heading={heading} selectedId={selectedId} onSelect={onSelect} compact={compact} pipeline={pipeline} />
    </section>
  ))}</div>;
}

function ReviewRows({items, heading, selectedId, onSelect, compact, pipeline}) {
  return (
    <ul className="rec-list" aria-label={heading}>
      {items.map(item => {
        const image = item.visual?.[item.viewport === "mobile" ? "mobile" : "desktop"] || item.screenshot;
        const state = item.status || "pending";
        return (
          <li key={item.id}>
            <button className="rec-list-row" type="button" onClick={() => onSelect(item.id)}
              aria-current={!compact && item.id === selectedId ? "true" : undefined}>
              <span className="rec-thumb" aria-hidden="true">
                <Layers2 size={18} />
                {image?.startsWith("/api/artifacts/") &&
                  <img key={image} src={image} alt="" loading="lazy" onError={e => { e.currentTarget.hidden = true; }} />}
              </span>
              <span className="rec-row-copy">
                <strong>{itemTitle(item)}</strong>
                <span><code>{item.path || "/"}</code>{item.role && item.role.toLowerCase() !== "public" && <span>{item.role}</span>}</span>
              </span>
              {compact && <span className="rec-row-summary">{item.fix}</span>}
              <span className={"rec-state rec-" + state}>{stateLabel(item, pipeline)}</span>
              {compact && <ChevronRight size={16} aria-hidden="true" />}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function designReferences(design) {
  if (!Array.isArray(design?.references?.items)) return [];
  return design.references.items.filter((ref) => {
    if (!ref || typeof ref.app !== "string" || !ref.app.trim() ||
        typeof ref.observation !== "string" || !ref.observation.trim() ||
        typeof ref.url !== "string") return false;
    try {
      if (ref.source === "captured-site") return /^\/api\/artifacts\/[\w-]+\/[\w./%-]+\.png$/.test(ref.url) && !decodeURIComponent(ref.url).includes("..");
      const url = new URL(ref.url);
      return url.protocol === "https:" && !url.username && !url.password;
    } catch {
      return false;
    }
  });
}

function CaptureDialog({ zoom, setZoom }) {
  return (
    <Modal title={zoom.title} close={() => setZoom(null)} wide>
      <div
        className={`rec-enlarged${zoom.actual ? " at-actual-size" : ""}`}
        tabIndex={0}
        role="region"
        aria-label="Image viewport"
      >
        <img src={zoom.url} alt={zoom.title} />
      </div>
      <footer>
        <button type="button" className="quiet-button"
          aria-pressed={!!zoom.actual}
          onClick={() => setZoom({ ...zoom, actual: !zoom.actual })}>
          Actual size
        </button>
        <a className="quiet-button" href={zoom.url} target="_blank" rel="noreferrer">
          Open full-resolution image <ExternalLink size={14} aria-hidden="true" />
        </a>
      </footer>
    </Modal>
  );
}

function DetectedPatterns({ patterns, items, canPropose, rendering, busy, action, selectItem }) {
  const [zoom, setZoom] = useState(null);
  if (!patterns.length) return null;
  return (
    <section className="detected-patterns" aria-label="Detected patterns">
      <h3>Detected patterns <small>{patterns.length}</small></h3>
      <p className="small-muted">Inspect each captured example and decide where the pattern would help or hinder a product.</p>
      <div className="pattern-grid">
        {patterns.map((pattern, index) => {
          const { path, role, title } = pattern;
          const item = items.find((candidate) => candidate.patternTitle === title &&
            candidate.path === path && (candidate.role || "public") === role);
          const captures = [["Desktop", pattern.desktop], ["Mobile", pattern.mobile]]
            .filter(([, url]) => typeof url === "string" && url.startsWith("/api/artifacts/"));
          return (
            <details key={JSON.stringify([path, role, title])} open={index === 0} className="pattern-card">
              <summary>
                {captures.length > 0 &&
                  <img className="pattern-thumb" src={captures[0][1]} loading="lazy" alt="" />}
                <span className="pattern-text">
                  <strong>{title}</strong>
                  <span>{pattern.signal}</span>
                </span>
                <ChevronDown size={15} aria-hidden="true" />
              </summary>
              <div className="pattern-detail">
                <div className="pattern-captures">
                  <code>{path}{role !== "public" && ` · ${role}`}</code>
                  {captures.map(([device, url]) => (
                    <button key={device} type="button" className="text-button"
                      aria-label={`Enlarge ${device.toLowerCase()} capture of ${title}`}
                      onClick={() => setZoom({ title: `${title} · ${device} capture`, url })}>
                      <ZoomIn size={14} aria-hidden="true" /> {device}
                    </button>
                  ))}
                </div>
                <dl className="rec-details">
                  <div><dt>Potential product impact</dt><dd>{pattern.risk}</dd></div>
                  <div><dt>Alternative</dt><dd>{pattern.alternative}</dd></div>
                  <div><dt>Keep it when</dt><dd>{pattern.keepWhen}</dd></div>
                </dl>
                {item ? (
                  <a className="quiet-button" href={`#recommendation-${item.id}`}
                    onClick={() => selectItem(item.id)}>View alternative</a>
                ) : canPropose && captures.length > 0 ? (
                  <button type="button" className="quiet-button" disabled={!!busy}
                    onClick={() => action("propose_pattern", { path, role, title })}>
                    Preview alternative
                  </button>
                ) : rendering && captures.length > 0 && (
                  <span className="small-muted">You can request an alternative when rendering finishes.</span>
                )}
              </div>
            </details>
          );
        })}
      </div>
      {zoom && <CaptureDialog zoom={zoom} setZoom={setZoom} />}
    </section>
  );
}

function Item({ item, active, queueDevice, pattern, baseline, measured, pipeline, rendering, canDecide, canRequest, busy, action }) {
  const [redesign, setRedesign] = useState(false);
  const [editing, setEditing] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [noteOpen, setNoteOpen] = useState(false);
  const [shareNote, setShareNote] = useState(false);
  const [preview, setPreview] = useState(null);
  const device = preview?.queueDevice === queueDevice ? preview.device :
    queueDevice === "all" ? (item.viewport === "mobile" ? "mobile" : "desktop") : queueDevice;
  const [zoom, setZoom] = useState(null);
  const [imageStates, setImageStates] = useState({});
  if (!active) return null;
  const isLayout = item.kind === "layout";
  const isCraft = item.kind === "layout-craft";
  const study = item.originalPreferred?.comparison || item.design?.exploration;
  const concepts = (study?.directions || []).filter(d =>
    typeof d.title === "string" && typeof d[device] === "string" && d[device].startsWith("/api/artifacts/"));
  const matched = study?.matched?.[device];
  const originalFrame = matched?.original || study?.[device === "desktop" ? "beforeDesktop" : "beforeMobile"];
  const proposedTitle = concepts.find(d => d.id === study?.selected)?.title;
  const heading = itemTitle(item);
  const ready = hasVisualPreview(item);
  const canApprove = ready && [item.visual.desktop, item.visual.mobile]
    .every((url) => imageStates[url] === "loaded");
  const failedDevice = ready && ["desktop", "mobile"].find(
    (size) => imageStates[item.visual[size]] === "failed",
  );
  const desktop = device === "desktop";
  const otherConcept = item.visual?.[desktop ? "mobile" : "desktop"];
  const rationale = typeof item.design?.rationale === "string" && item.design.rationale.trim();
  const references = designReferences(item.design);
  function imageState(url, status) {
    setImageStates((previous) => ({ ...previous, [url]: status }));
  }
  const before =
    item.design?.[desktop ? "beforeDesktop" : "beforeMobile"] ||
    pattern?.[device] ||
    captureUrl(baseline?.[device]);
  const unlabelled = !before && !baseline && desktop && item.screenshot;
  const frames = [
    [unlabelled ? "Current capture · device unrecorded" : pattern?.[device] ? "Captured component" : "Current site", before || unlabelled, "Baseline capture unavailable."],
    [
      "Redesign concept",
      item.visual?.[device],
      rendering ? "Rendering this concept…" : "Concept preview unavailable.",
      true,
    ],
  ];
  if (captureUrl(measured?.desktop) || captureUrl(measured?.mobile))
    frames.push([
      "Implemented site · QA",
      captureUrl(measured[device]),
      "QA capture unavailable for this device.",
    ]);
  async function decide(decision) {
    const ok = await action("recommendation", {
      decision,
      id: item.id,
      version: item.version,
      ...(feedback.trim()
        ? { feedback: feedback.trim(), shareNote }
        : {}),
    });
    if (ok) {
      setRedesign(false);
      setEditing(false);
      setFeedback("");
      setNoteOpen(false);
      setShareNote(false);
    }
  }
  const current = item.status || "pending";
  const noteField = <div className="revision-inline">
    <label>{redesign ? "Redesign feedback" : "Decision note"} <small>Optional</small>
      <textarea rows={2} maxLength={4000} autoFocus={redesign} value={feedback}
        onChange={e => setFeedback(e.target.value)}
        placeholder={redesign ? "What would you like to see instead?" : "What made this direction work or miss the mark?"} />
    </label>
    <label className="share-note"><input type="checkbox" checked={shareNote} disabled={!feedback.trim()}
      onChange={e => setShareNote(e.target.checked)} /> Use this note on other projects</label>
  </div>;
  return (
    <article className="recommendation" id={`recommendation-${item.id}`} tabIndex={-1}>
      <div className="rec-header">
        <div>
          <div className="rec-location">
            <FileText size={13} aria-hidden="true" /><code>{item.path || "/"}</code>
            <span>{findingViewport(item).label}</span>
            {itemKind(item) && <span>{itemKind(item)}</span>}
            {item.role && item.role.toLowerCase() !== "public" && <span>{item.role}</span>}
          </div>
          <h3>{heading}</h3>
          {item.patternName && <p>{item.patternName}</p>}
        </div>
        <span className={"rec-state rec-" + current}>
          {!pipeline && rendering && !ready ? "Awaiting preview" : stateLabel(item, pipeline)}
        </span>
      </div>
      {typeof item.redesignError === "string" && item.redesignError.trim() && (
        <div className="rec-redesign-error">
          <p role="status">
            {pipeline && item.conceptStatus !== "needs_pass" ? "Concept generation is unavailable. You can retry this request." :
              pipeline && !ready ? "This finding needs another design pass." : !ready && item.patternTitle ? "The component alternative could not be generated." :
              (isLayout || isCraft) && !ready ? "The layout concept could not be generated." :
                "The redesign stopped. Your previous version is available below."}
            {!pipeline && canDecide && ((isLayout || isCraft || item.patternTitle) && !ready
              ? " Choose Redesign to try again or Keep current to close this request."
              : " You can request another redesign.")}
          </p>
          <details>
            <summary>Why the redesign stopped</summary>
            <p>{item.redesignError}</p>
          </details>
        </div>
      )}
      {item.originalPreferred && <div className="rec-direction"><h4>Why the original was preferred</h4><p>{item.originalPreferred.assessment}</p></div>}
      {pipeline && !ready && !item.originalPreferred && <p>{item.fix}</p>}
      {pipeline && item.affectedPaths?.length > 1 && (
        <details className="rec-evidence">
          <summary>Affected pages ({item.affectedPaths.length})</summary>
          <ul>{item.affectedPaths.map(path => <li key={path}><code>{path}</code></li>)}</ul>
        </details>
      )}
      <div className="rec-comparison">
        <div className="rec-device" role="group" aria-label={`Preview size for ${heading}`}>
          {[["desktop", Monitor, "Desktop"], ["mobile", Smartphone, "Mobile"]].map(([size, Icon, label]) => (
            <button key={size} type="button" aria-pressed={device === size} onClick={() => setPreview({queueDevice, device:size})}>
              <Icon size={14} aria-hidden="true" /> {label}
            </button>
          ))}
        </div>
        <div className={`rec-frames device-${device}`}>
          {frames.filter(([, , , isConcept]) => !pipeline || !isConcept || ready).map(([label, url, unavailable, isConcept]) => {
            const present = typeof url === "string" &&
              url.startsWith("/api/artifacts/") && imageStates[url] !== "failed";
            const title = [label, url !== unlabelled && device, heading].filter(Boolean).join(" — ");
            return (
              <div key={label} className={isConcept ? "rec-view rec-concept" : "rec-view"}>
                <figure className="rec-frame">
                  <figcaption>
                    <strong>{label}</strong>
                    {present && (
                      <button type="button" onClick={() => setZoom({ title, url })} aria-label={"Enlarge " + title}>
                        <ZoomIn size={15} aria-hidden="true" /> Enlarge
                      </button>
                    )}
                  </figcaption>
                  {present ? (
                    <div className="rec-frame-image" tabIndex={0} role="region" aria-label={title}>
                      <img
                        src={url}
                        alt={title}
                        loading="lazy"
                        onLoad={() => imageState(url, "loaded")}
                        onError={() => imageState(url, "failed")}
                      />
                    </div>
                  ) : <p className="rec-no-image">{unavailable}</p>}
                </figure>
              </div>
            );
          })}
        </div>
        {canDecide && ready && imageStates[item.visual[device]] === "loaded" &&
          !imageStates[otherConcept] && (
            <img hidden alt="" src={otherConcept}
              onLoad={() => imageState(otherConcept, "loaded")}
              onError={() => imageState(otherConcept, "failed")}
            />
          )}
        {zoom && <CaptureDialog zoom={zoom} setZoom={setZoom} />}
      </div>
      {rationale && (
        <div className="rec-direction">
          {proposedTitle && proposedTitle !== heading && <h4>{proposedTitle}</h4>}
          <p>{rationale}</p>
        </div>
      )}
      {item.design?.removals?.length > 0 && (
        <section className="rec-direction" aria-label="Proposed control removals">
          <h4>Controls this change would remove</h4>
          <ul>{item.design.removals.map(({kind,label,reason}, i) => (
            <li key={i}><strong>{label}</strong> ({kind}) — {reason}</li>
          ))}</ul>
        </section>
      )}
      {study?.desktop && study?.mobile && <dl className="rec-details">
        <div><dt>Desktop trade-off</dt><dd>{study.desktop}</dd></div>
        <div><dt>Mobile trade-off</dt><dd>{study.mobile}</dd></div>
      </dl>}
      {concepts.length > 0 && (
        <details className="concept-study">
          <summary>{study.beforeMobile ? "Compare with the original" : "Compare design directions"}</summary>
          {matched && <p>Gray hatching marks areas hidden by an overlay or outside a captured viewport.</p>}
          <div className="concept-study-grid">
            {originalFrame && <div>
              <button type="button" className="study-preview" aria-label={`Enlarge ${device} original`}
                onClick={() => setZoom({title:"Original · " + device,url:originalFrame})}>
                <img src={originalFrame} alt="" loading="lazy" />
              </button><h4>Original{study.selected === "original" && " (preferred)"}</h4>
            </div>}
            {concepts.map(d => (
              <div key={d.id}>
                <button type="button" className="study-preview"
                  aria-label={`Enlarge ${device} concept ${d.id}, ${d.title}`}
                  onClick={() => setZoom({ title: `${d.title} · ${device}`, url: matched?.[d.id === "A" ? "minimal" : "redesign"] || d[device] })}>
                  <img src={matched?.[d.id === "A" ? "minimal" : "redesign"] || d[device]} alt="" loading="lazy" />
                </button>
                <h4>{study.beforeMobile ? (d.id === "A" ? "Minimal fix" : "Redesign") : d.id} · {d.title}{d.id === study.selected && " (proposed)"}</h4>
                {d.rationale && <p>{d.rationale}</p>}
                {d.id !== study.selected && d.removals?.map(({kind,label,reason}, i) => (
                  <p key={i}>Removes the {kind} “{label}”. {reason}</p>
                ))}
                {canDecide && ready && d.id !== study.selected && (
                  <button type="button" className="text-button" disabled={!!busy} onClick={() => {
                    setFeedback(`Explore the “${d.title}” direction. ${d.rationale || ""}`.trim());
                    setEditing(true);
                    setRedesign(true);
                  }}>Use this idea in a redesign</button>
                )}
              </div>
            ))}
          </div>
          {study.reason && <p><strong>Why this proposal was selected. </strong>{study.reason}</p>}
        </details>
      )}
      <details className="rec-evidence">
        <summary>Evidence and acceptance check</summary>
        {item.design?.memorySources && <p className="small-muted">Design memory consulted · {[
          [item.design.memorySources.projectDecisions,"project decision"],
          [item.design.memorySources.sharedNotes,"shared note"],
          [item.design.memorySources.patterns,"recurring technique"],
        ].filter(([count]) => count).map(([count,label]) => count+" "+label+(count===1?"":"s")).join(" · ")}</p>}
        <dl className="rec-details">
        {[
          ["Proposed change", item.fix],
          ["Acceptance check", item.criterion],
          ["Visitor decision", item.designBrief?.decision],
          ["Preserve", item.designBrief?.preserve],
          ["Guardrail", item.designBrief?.guardrail],
          [item.patternTitle ? "Observed pattern" : "Evidence", pattern?.signal || item.evidence],
          [item.patternTitle ? "Potential product impact" : "Visitor impact", pattern?.risk || item.impact],
          item.patternTitle ? ["Keep it when", pattern?.keepWhen] : ["Severity", item.severity],
        ]
          .filter(([, v]) => typeof v === "string" && v.trim())
          .map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        {references.length > 0 && (
          <section className="rec-references" aria-label="Design references">
            <h4>Design references</h4>
            <ul>{references.map((ref, i) => (
              <li key={ref.url + i}>
                <a href={ref.url} target="_blank" rel="noreferrer">{ref.app} <ExternalLink size={12} aria-hidden="true" /></a>
                <p>{ref.observation}</p>
              </li>
            ))}</ul>
          </section>
        )}
      </details>
      {canDecide && failedDevice && (
        <p className="form-error" role="status">
          The {failedDevice} concept could not load. Request a redesign to review a new preview.
        </p>
      )}
      {pipeline && !ready && canRequest && (
        <div className="rec-actions">
          <button className="primary-button" disabled={!!busy}
            onClick={() => action("render_concept", {id:item.id,version:item.version})}>
            {item.redesignError || ["needs_pass","unavailable"].includes(item.conceptStatus) ? "Retry concept" : "Render concept"}
          </button>
          {canDecide && current !== "kept" && <button className="text-button" disabled={!!busy} onClick={() => decide("keep")}>Keep current</button>}
        </div>
      )}
      {canDecide && (!pipeline || ready) &&
        (current === "pending" || editing ? (
          redesign ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                decide("redesign");
              }}
            >
              {noteField}
              <div className="action-row">
                <button disabled={!!busy} className="primary-button">
                  <RotateCcw size={14} />
                  Request redesign
                </button>
                <button
                  type="button"
                  className="quiet-button"
                  disabled={!!busy}
                  onClick={() => {setRedesign(false);setNoteOpen(false);setFeedback("");setShareNote(false);}}
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <>
            {noteOpen ? noteField : <button type="button" className="text-button" onClick={() => setNoteOpen(true)}>Add a decision note</button>}
            <div className="rec-actions">
              <button
                className="primary-button"
                disabled={!!busy || (current === "approved" && !feedback.trim()) || !canApprove}
                onClick={() => decide("approve")}
              >
                <Check size={14} />
                Approve direction
              </button>
              <button
                className="quiet-button"
                disabled={!!busy}
                onClick={() => setRedesign(true)}
              >
                <RotateCcw size={14} />
                {pipeline && item.redesignError ? "Retry redesign" : "Redesign"}
              </button>
              <button
                className="text-button"
                disabled={!!busy || (current === "kept" && !feedback.trim())}
                onClick={() => decide("keep")}
              >
                Keep current
              </button>
              {editing && (
                <button
                  className="text-button"
                  onClick={() => {setEditing(false);setNoteOpen(false);setFeedback("");setShareNote(false);}}
                >
                  Cancel
                </button>
              )}
            </div>
            </>
          )
        ) : (
          <button
            className="text-button"
            onClick={() => setEditing(true)}
            disabled={!!busy}
          >
            Change decision
          </button>
        ))}
    </article>
  );
}

function ExploreLayout({ layouts, busy, action }) {
  const [open, setOpen] = useState(false);
  const pages = new Map();
  for (const layout of layouts || []) {
    if (layout?.path && layout.role && (layout.desktop || layout.mobile))
      pages.set(JSON.stringify([layout.path, layout.role]), layout);
  }
  if (!pages.size) return null;

  async function submit(event) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const page = pages.size === 1 ? pages.values().next().value : pages.get(fields.get("page"));
    if (!page || busy) return;
    const ok = await action("explore_layout", {
      path: page.path,
      role: page.role,
      feedback: String(fields.get("feedback") || "").trim(),
    });
    if (ok) setOpen(false);
  }

  return (
    <div className="rec-explore">
      <button
        className="text-button"
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        disabled={!!busy}
      >
        Explore layout <ChevronDown size={14} aria-hidden="true" />
      </button>
      {open && (
        <form className="form-fields" onSubmit={submit}>
          <p>You can review this new layout direction separately from the audit findings.</p>
          {pages.size > 1 && (
            <label>
              Reviewed page
              <select name="page">
                {Array.from(pages, ([key, page]) => (
                  <option key={key} value={key}>{page.path} · {page.role}</option>
                ))}
              </select>
            </label>
          )}
          <label>
            Design brief <small>Optional</small>
            <textarea name="feedback" rows={2} maxLength={4000} placeholder="What layout would you like to explore?" />
          </label>
          <div className="action-row">
            <button className="quiet-button" disabled={!!busy}>
              {busy === "explore_layout" ? "Requesting…" : "Generate layout concept"}
            </button>
            <button type="button" className="text-button" disabled={!!busy} onClick={() => setOpen(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

export function RecommendationReview({ run, busy, action, page, setPage, selectedId, selectItem, compact = false }) {
  const [repoUrl, setRepoUrl] = useState("");
  const [queueDevice, setQueueDevice] = useState("all");
  const items = run.recommendations || [];
  const layouts = run.nodes?.audit?.result?.layouts || [];
  const patterns = layouts.flatMap(layout =>
    (layout.patterns || []).filter(pattern => pattern?.title).map(pattern => ({
      ...pattern, path: pattern.path || layout.path || "/", role: pattern.role || layout.role || "public",
    })));
  const analysis = run.config?.mode === "analysis";
  const pipeline = run.config?.pipelineVersion === 1;
  const reviewing = ["analysis_complete", "waiting_recommendations", "waiting_source"].includes(run.status);
  const streaming = pipeline && ["queued","running"].includes(run.status) &&
    ["audit","design"].includes(run.stage) && !run.revisionRequest;
  const pausedDesign = pipeline && run.status === "blocked" && run.stage === "design" && run.nodes.audit.status === "done";
  const canDecide = (reviewing || streaming || pausedDesign) && !run.implementationSelection;
  const canRequest = canDecide || ["kept","complete","incomplete"].includes(run.status);
  const approved = items.filter(item => item.status === "approved");
  const canImplement = pipeline && !analysis && canDecide && run.nodes.audit.status === "done" && approved.length > 0;
  const canExplore = reviewing && !run.implementationSelection;
  const missing = items.filter(item => item.kind !== "layout" && !hasVisualPreview(item));
  const canRender = !pipeline && analysis && run.status === "analysis_complete" && missing.length > 0;
  const rendering = run.stage === "design" && ["queued", "running"].includes(run.status);
  const baselines = run.nodes?.baseline?.result?.pages || [];
  const measured = run.nodes?.qa?.result?.measurement?.pages || [];
  const coveredPaths = row => row.affectedPaths?.length ? row.affectedPaths : [row.path || "/"];
  const paths = [...new Set([...layouts, ...baselines, ...patterns, ...items].flatMap(coveredPaths))].sort();
  const countByPath = new Map();
  for (const item of items) {
    for (const path of coveredPaths(item)) countByPath.set(path, (countByPath.get(path) || 0) + 1);
  }
  const activePage = paths.includes(page) ? page : "";
  const onPage = row => !activePage || coveredPaths(row).includes(activePage);
  const visible = items.filter(onPage);
  if (pipeline) visible.sort((left,right) => Number(hasVisualPreview(right)) - Number(hasVisualPreview(left)));
  const groups = findingsByViewport(visible);
  const visiblePatterns = patterns.filter(onPage);
  const webUiFindings = visible.filter(item => item.kind === "design-pattern" && !item.patternTitle);
  const checkedWebUi = layouts.filter(layout => onPage(layout) && layout.webUiReviewed);
  const matchesDevice = (item, device) => device === "all" || item.viewport === "both" || item.viewport === device;
  const requested = visible.find(item => item.id === selectedId);
  // Direct links and pattern-index selections can open findings outside the current device filter.
  const activeDevice = requested && !matchesDevice(requested, queueDevice) ? "all" : queueDevice;
  const queue = visible.filter(item => matchesDevice(item, activeDevice));
  const queueGroups = findingsByViewport(queue);
  const selected = requested || queue[0];
  function changeDevice(device) {
    setQueueDevice(device);
    const next = selected && matchesDevice(selected, device) ? selected : visible.find(item => matchesDevice(item, device));
    openItem(next?.id || "");
  }
  const reviewed = visible.filter(item => ["kept", "approved"].includes(item.status)).length;
  function changePage(value) {
    if (window.location.hash.startsWith("#recommendation-")) history.replaceState(null, "", location.pathname + location.search);
    setPage(value);
  }
  function openItem(id) {
    if (window.location.hash.startsWith("#recommendation-")) history.replaceState(null, "", location.pathname + location.search);
    selectItem(id);
  }
  return (
    <section
      className={"panel recommendations-panel" + (compact ? " rec-home" : "")}
      aria-label="Recommendations"
    >
      <header className="rec-toolbar">
        <div>
          <h2 id="rec-workspace-title" tabIndex={-1}>Recommendations</h2>
          <p className="rec-count" role="status">{visible.length} {visible.length === 1 ? "recommendation" : "recommendations"}
            {pipeline && <> · {visible.filter(hasVisualPreview).length} with concepts</>}
            {visible.length > 0 && <> · {reviewed} of {visible.length} reviewed</>}</p>
        </div>
        <label className="rec-filter">
          <span>Filter by page</span>
          <span className="rec-select"><FileText size={15} aria-hidden="true" />
            <select value={activePage} onChange={event => changePage(event.target.value)}>
              <option value="">All pages</option>
              {paths.map(path => <option key={path} value={path}>
                {path === "/" ? "Homepage (/)" : path} ({countByPath.get(path) || 0})
              </option>)}
            </select><ChevronDown size={14} aria-hidden="true" />
          </span>
        </label>
      </header>
      {webUiFindings.length > 0 ? <details className="rec-pattern-index">
        <summary>Web UI patterns ({webUiFindings.length})</summary>
        <ul>{webUiFindings.map(item => <li key={item.id}>
          <button type="button" className="text-button" onClick={() => openItem(item.id)}>
            {item.patternName || item.element}{item.patternName && item.element && " · " + item.element}
          </button>
          <small>{item.path || "/"} · {findingViewport(item).label}</small>
        </li>)}</ul>
      </details> : checkedWebUi.length > 0 && <p className="rec-pattern-index">No web UI patterns flagged in the reviewed layouts.</p>}
      {!visible.length && <div className="rec-empty">
        <strong>{activePage ? "No recommendations for this page" : "No recommendations"}</strong>
        <p>{visiblePatterns.length ? "The captured patterns are available to explore." :
          streaming ? "Findings appear as pages finish auditing." : rendering ? "The worker is preparing the designs." : !items.length && ["analysis_complete", "kept"].includes(run.status) ?
            "The audit returned no actionable findings here." : !activePage ? "Findings will appear here after the audit." : null}</p>
        {activePage && <button type="button" className="text-button" onClick={() => changePage("")}>Show all pages</button>}
        {!compact && canExplore && <ExploreLayout key={activePage} layouts={layouts.filter(onPage)} busy={busy} action={action} />}
      </div>}
      {compact ? <>
        {visible.length > 0 && <>
          <div className="rec-list-labels" aria-hidden="true"><span>Recommendation</span><span>Proposed change</span><span>Decision</span></div>
          <ReviewList groups={groups} onSelect={openItem} pipeline={pipeline} compact />
        </>}
        <div className="rec-home-foot"><button className="text-button" type="button" onClick={() => openItem(selected?.id || "")}>
          Open recommendations <ChevronRight size={15} aria-hidden="true" />
        </button></div>
      </> : <>
      <div className="rec-body">
        {pausedDesign && <div className="rec-backfill">
          <p>Concept generation paused. Completed concepts are available for review.</p>
          {run.nodes.design.error && <details><summary>Why generation paused</summary><p>{run.nodes.design.error}</p></details>}
        </div>}
        {canImplement && (
          <div className="rec-backfill">
            <p>Only approved changes will be included. The other findings will stay in this report.</p>
            <button type="button" className="primary-button" disabled={!!busy}
              onClick={() => action("implement_approved", {items:approved.map(({id,version}) => ({id,version}))})}>
              Implement {approved.length} approved {approved.length === 1 ? "change" : "changes"}
            </button>
          </div>
        )}
        {streaming && run.implementationSelection && <p role="status">Approved changes submitted. Finishing active work.</p>}
        {canRender && (
          <div className="rec-backfill">
            <p>{missing.length} {missing.length === 1 ? "recommendation in this review needs" : "recommendations in this review need"} visual previews.{missing.some(item => item.status === "approved") && " Previously approved text-only items will need your approval again after rendering."}</p>
            <button className="quiet-button" disabled={!!busy} onClick={() => action("render_previews")}>Render missing previews</button>
          </div>
        )}
        {run.status === "waiting_source" && (
          <form
            className="attach-source"
            onSubmit={(e) => {
              e.preventDefault();
              action("attach_source", { repoUrl: repoUrl.trim() });
            }}
          >
            <GitBranch size={19} />
            <div>
              <h3>Connect the source repository</h3>
              <p>
                The preview has approved changes. Add the matching GitHub
                repository so the worker can build them in a local copy.
              </p>
              <label>
                GitHub repository URL
                <input
                  required
                  type="text"
                  inputMode="url"
                  placeholder="https://github.com/owner/project"
                  value={repoUrl}
                  onChange={(e) => setRepoUrl(e.target.value)}
                />
              </label>
              <button className="primary-button" disabled={!!busy}>
                Connect repository
              </button>
            </div>
          </form>
        )}
      </div>
      <div className="rec-desk" hidden={!visible.length}>
        <aside className="rec-rail" aria-label="Recommendation selection">
          <div className="rec-rail-head">
            <h3>Review queue</h3>
            <div className="rec-device" role="group" aria-label="Filter findings by device">
              {["all","mobile","desktop"].map(size => <button key={size} type="button"
                aria-pressed={activeDevice === size} onClick={() => changeDevice(size)}>
                {{all:"All",mobile:"Mobile",desktop:"Desktop"}[size]}
              </button>)}
            </div>
          </div>
          <div className="rec-rail-scroll" key={activePage + ":" + activeDevice} role="region" aria-label="Findings list" tabIndex={0}>
            <ReviewList groups={queueGroups} selectedId={selected?.id} onSelect={openItem} pipeline={pipeline} />
          </div>
          {queue.length > 0 && <label className="rec-picker">Recommendation
            <select value={selected?.id} onChange={event => openItem(event.target.value)}>
              {queueGroups.map(({key,heading,items}) => <optgroup key={key} label={heading}>
                {items.map(item => <option key={item.id} value={item.id}>{itemTitle(item)} · {stateLabel(item, pipeline)}</option>)}
              </optgroup>)}
            </select>
          </label>}
          {selected && canExplore && <ExploreLayout key={activePage} layouts={layouts.filter(onPage)} busy={busy} action={action} />}
        </aside>
        <div className="rec-sheet">
        {!selected && <p role="status">No {activeDevice} findings for the selected pages.</p>}
        {items.map((item) => {
          const matches = (page) => page.path === item.path &&
            (page.role || "public").toLowerCase() === (item.role || "public").toLowerCase();
          const base = baselines.find(matches);
          return (
            <Item
              key={item.id + "-" + item.version}
              item={item}
              active={selected?.id === item.id}
              queueDevice={activeDevice}
              pattern={item.patternTitle && patterns.find(pattern => matches(pattern) && pattern.title === item.patternTitle)}
              baseline={base?.[run.baselineChoice || (run.config.repoUrl ? "local" : "supplied")]}
              measured={item.status === "approved" ? measured.find(matches) : null}
              rendering={rendering}
              pipeline={pipeline}
              busy={busy}
              canDecide={canDecide && !item.conceptRequest && !["queued","rendering"].includes(item.conceptStatus)}
              canRequest={canRequest && !item.conceptRequest && !["queued","rendering"].includes(item.conceptStatus) &&
                !run.approval?.items?.some(entry => entry.id === item.id)}
              action={action}
            />
          );
        })}
        {selected && <p className="rec-guidance">{analysis ? "Analysis only. Your decisions are saved in this review." :
          "In full implementation, approval selects the outcome and acceptance check. The visual guides the implementation."}</p>}
        </div>
      </div>
      <DetectedPatterns patterns={visiblePatterns} items={visible} canPropose={canExplore || run.status === "kept"}
        rendering={rendering} busy={busy} action={action} selectItem={selectItem} />
      </>}
    </section>
  );
}
