"use client";

import { useState } from "react";
import {
  ChevronDown,
  ExternalLink,
  Files,
  Image as ImageIcon,
  ListChecks,
  Search,
} from "lucide-react";
import { displayStatus, stagesFor } from "./workflow";
import { findingsByViewport } from "../lib/finding-viewport.mjs";

function label(s) {
  return String(s)
    .replaceAll("_", " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/^./, (c) => c.toUpperCase());
}
const isArtifact = (s) =>
  typeof s === "string" && s.startsWith("/api/artifacts/");
function readable(v) {
  return typeof v === "string"
    ? v
    : v == null
      ? ""
      : typeof v === "object"
        ? JSON.stringify(v)
        : String(v);
}
function linksIn(value, path = [], links = []) {
  if (isArtifact(value))
    links.push({
      url: value,
      label: path
        .filter((p) => !/^\d+$/.test(p))
        .slice(-3)
        .map(label)
        .join(" / "),
    });
  else if (value && typeof value === "object")
    for (const [k, v] of Object.entries(value)) linksIn(v, [...path, k], links);
  return links;
}

export function Assets({ value }) {
  const links = linksIn(value).filter(
    (asset, index, all) => all.findIndex((a) => a.url === asset.url) === index,
  );
  if (!links.length) return null;
  return (
    <div className="asset-grid">
      {links.map(({ url, label: title }) => (
        <a
          className="asset"
          key={url}
          href={url}
          target="_blank"
          rel="noreferrer"
        >
          {/\.(?:png|jpe?g|webp)(?:\?|$)/i.test(url) ? (
            <img src={url} alt={title || "Page capture"} loading="lazy" />
          ) : (
            <span className="asset-file">
              <ImageIcon size={18} />
            </span>
          )}
          <span>
            {title || "Open artifact"}
            <ExternalLink size={13} />
          </span>
        </a>
      ))}
    </div>
  );
}

function ReadItems({ items }) {
  if (!items?.length) return null;
  return (
    <ul className="read-items">
      {items.map((item, i) => {
        if (!item || typeof item !== "object")
          return <li key={i}>{String(item)}</li>;
        const heading =
          item.title ||
          item.problem ||
          item.name ||
          item.rule ||
          item.check ||
          item.summary ||
          item.id;
        const details = Object.entries(item).filter(
          ([k, v]) =>
            v !== heading &&
            !isArtifact(v) &&
            v !== "" &&
            v != null &&
            typeof v !== "object",
        );
        return (
          <li key={i}>
            {heading && <strong>{String(heading)}</strong>}
            {details.map(([k, v]) => (
              <span key={k}>
                <b>{label(k)}</b> {String(v)}
              </span>
            ))}
            <Assets value={item} />
            {!heading && !details.length && <code>{readable(item)}</code>}
          </li>
        );
      })}
    </ul>
  );
}
function Structured({ data }) {
  if (!data) return null;
  return (
    <details className="raw">
      <summary>
        View structured output <ChevronDown size={14} />
      </summary>
      <pre>{JSON.stringify(data, null, 2)}</pre>
    </details>
  );
}

export function Evidence({ run, stage }) {
  const active = run?.nodes?.[stage];
  const design = stage === "approval" ? run?.nodes?.design?.result : null;
  const result = design || active?.result;
  if (!result)
    return (
      <p className="empty-copy">
        {active?.error || "This step’s evidence will appear after it runs."}
      </p>
    );
  const sets = [
    ["findings", "Findings"],
    ["changes", "Proposed changes"],
    ["criteria", "Acceptance criteria"],
    ["preserve", "Preserve"],
    ["checks", "Checks"],
    ["files", "Changed files"],
  ];
  const metrics = result.measurement || {};
  const layouts = ["design", "approval"].includes(stage)
    ? result.layouts || []
    : [];
  return (
    <div className="evidence-body">
      {result.summary && <p>{readable(result.summary)}</p>}
      {sets.map(
        ([k, title]) =>
          Array.isArray(result[k]) &&
          result[k].length > 0 && (
            <section key={k}>
              <h4>{title}</h4>
              {stage === "audit" && k === "findings" ? findingsByViewport(result[k]).map(group => (
                <section key={group.key} aria-label={group.heading}>
                  <h5>{group.heading} ({group.items.length})</h5>
                  <ReadItems items={group.items} />
                </section>
              )) : <ReadItems items={result[k]} />}
            </section>
          ),
      )}
      {layouts.map((layout, i) => {
        const base = run?.nodes?.baseline?.result;
        const chosen = run?.baselineChoice || base?.choice || "supplied";
        const match =
          base?.pages?.find(
            (p) =>
              p.path &&
              p.path === layout.path &&
              (!layout.role || layout.role === p.role),
          ) || base?.pages?.find((p) => p.template === layout.template);
        const original = {
          desktop:
            layout.beforeDesktop ||
            match?.[chosen]?.desktop ||
            match?.local?.desktop ||
            match?.supplied?.desktop,
          mobile:
            layout.beforeMobile ||
            match?.[chosen]?.mobile ||
            match?.local?.mobile ||
            match?.supplied?.mobile,
        };
        return (
          <section key={i} className="layout-proof">
            <h4>{layout.path || layout.template || `Layout ${i + 1}`}</h4>
            {["desktop", "mobile"].map((size) => (
              <div key={size}>
                <h5>{label(size)}</h5>
                <div className="proposal-pair">
                  <div>
                    <span>Current layout</span>
                    {original?.[size] ? (
                      <Assets value={original[size]} />
                    ) : (
                      <p className="empty-copy">Capture unavailable</p>
                    )}
                  </div>
                  <div>
                    <span>Proposed layout</span>
                    {layout[size] ? (
                      <Assets value={layout[size]} />
                    ) : (
                      <p className="empty-copy">Proposal unavailable</p>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </section>
        );
      })}
      {stage === "qa" && (
        <>
          <h4>QA review</h4>
          <p>{readable(result.review?.summary)}</p>
          <ReadItems items={result.review?.findings} />
          <ReadItems items={result.review?.checks} />
          {result.review?.unverified?.length > 0 && (
            <section>
              <h4>Unverified</h4>
              <ReadItems items={result.review.unverified} />
            </section>
          )}
          <ReadItems items={metrics.issues} />
          <ReadItems items={metrics.blocked} />
          {run.baselineGaps?.length > 0 && (
            <section>
              <h4>Missing baseline captures</h4>
              <ReadItems items={run.baselineGaps} />
            </section>
          )}
          {metrics.projectChecks?.length > 0 && (
            <section>
              <h4>Project checks</h4>
              <ReadItems items={metrics.projectChecks} />
            </section>
          )}
          {run.qaHistory?.length > 0 && (
            <section>
              <h4>Repair history</h4>
              <ol className="repair-history">
                {run.qaHistory.map((round, i) => (
                  <li key={i}>
                    <div>
                      <strong>
                        {round.round ? `Repair ${round.round}` : "Initial QA"}
                      </strong>
                      <span
                        className={`status-tag tag-${round.passed ? "done" : "failed"}`}
                      >
                        {round.passed ? "Passed" : "Needs repair"}
                      </span>
                    </div>
                    <p>{round.summary}</p>
                    {round.revision && (
                      <small className="mono">
                        {round.revision.slice(0, 12)}
                      </small>
                    )}
                    <ReadItems items={round.findings} />
                    <ReadItems items={round.issues} />
                  </li>
                ))}
              </ol>
            </section>
          )}
        </>
      )}
      {Array.isArray(result.pages || metrics.pages) && (
        <p className="empty-copy">
          {(result.pages || metrics.pages).length} page records. Open Coverage
          to inspect individual routes and their captures.
        </p>
      )}
      {(stage === "implement" || stage === "delivery") && result.revision && (
        <p className="mono">Revision {String(result.revision).slice(0, 12)}</p>
      )}
      {!(run.config?.mode && ["discover", "baseline", "audit"].includes(stage)) && <Structured data={result} />}
    </div>
  );
}

export function StepInputs({ run, stage }) {
  const c = run.config || {},
    n = run.nodes || {},
    inventory = n.discover?.result?.pages;
  const rows = Object.entries({
    "Source URL": c.sourceUrl,
    "Visitor task": c.goal,
    Audience: c.audience,
    "Brand references": c.brand,
    "Preview URL": c.previewUrl,
    Repository: c.repoUrl || (!c.mode ? c.repo : null),
    "Known pages": Array.isArray(inventory) ? inventory.length : null,
    Baseline:
      run.baselineChoice ||
      (n.baseline?.status === "done"
        ? c.mode
          ? "Captured site"
          : "Captured source and preview"
        : null),
    "Proposal version": n.design?.result?.version,
    "Approved version": run.approval?.version,
    "Reviewed revision": n.qa?.result?.revision,
  });
  const fields = {
    discover: ["Source URL", "Preview URL", "Repository", "Visitor task"],
    baseline: ["Source URL", "Preview URL", "Known pages"],
    audit: [
      "Visitor task",
      "Audience",
      "Brand references",
      "Known pages",
      "Baseline",
    ],
    design: ["Visitor task", "Audience", "Brand references", "Baseline"],
    approval: ["Proposal version", "Visitor task"],
    implement: ["Repository", "Approved version"],
    qa: ["Visitor task", "Approved version", "Known pages"],
    delivery: ["Approved version", "Reviewed revision"],
  };
  return (
    <details className="step-inputs">
      <summary>
        Inputs used <ChevronDown size={14} />
      </summary>
      <dl>
        {rows
          .filter(
            ([key, value]) =>
              fields[stage]?.includes(key) &&
              value !== undefined &&
              value !== null &&
              value !== "",
          )
          .map(([key, value]) => (
            <div key={key}>
              <dt>{key}</dt>
              <dd>{readable(value)}</dd>
            </div>
          ))}
      </dl>
    </details>
  );
}

export function Coverage({ run }) {
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState(null);
  const discover = run?.nodes?.discover?.result?.pages || [];
  const excluded = run?.nodes?.discover?.result?.excluded || [];
  const baseline = run?.nodes?.baseline?.result?.pages || [];
  const qa = run?.nodes?.qa?.result?.measurement?.pages || [];
  const auditLayouts = run?.config?.pipelineVersion === 1 ? run.nodes.audit.result?.layouts || [] : [];
  const audited = new Map();
  for (const layout of auditLayouts) {
    for (const route of layout.affectedPaths || [layout.path])
      audited.set((layout.role || "public").toLowerCase() + " " + route, layout);
  }
  const byKey = new Map();
  for (const [step, rows] of [
    ["inventory", discover],
    ["baseline", baseline],
    ["qa", qa],
  ])
    for (const raw of rows) {
      const page = typeof raw === "string" ? { url: raw } : raw;
      let path = page.path;
      if (!path && page.url) {
        try {
          const url = new URL(page.url);
          path = url.pathname + url.search;
        } catch {
          path = page.url;
        }
      }
      const role = page.role || "public";
      const key = role + " " + path;
      byKey.set(key, { ...byKey.get(key), path, role, key, [step]: page });
    }
  const pages = Array.from(byKey.values());
  const filtered = pages.filter((p) =>
    (p.path + " " + p.role + " " + (p.inventory?.template || ""))
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  return (
    <section className="panel data-panel">
      <div className="panel-head">
        <div>
          <Files size={17} />
          <h2>Page coverage</h2>
        </div>
        <span className="small-muted">{pages.length} records</span>
      </div>
      {pages.length === 0 ? (
        <p className="empty-copy panel-padding">
          Run page discovery to see routes, roles and screenshots here.
        </p>
      ) : (
        <>
          <div className="coverage-tools">
            <label className="search-box">
              <Search size={15} />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label="Filter page coverage"
                placeholder="Filter routes or roles"
              />
            </label>
          </div>
          <div className="coverage-table">
            <div className="coverage-row table-label">
              <span>Route</span>
              <span>Role</span>
              <span>Latest status</span>
            </div>
            {filtered.map((p) => {
              const last = p.qa || p.baseline || p.inventory;
              const audit = audited.get(p.role.toLowerCase() + " " + p.path);
              const status =
                last.status ||
                (last.blocked
                  ? "blocked"
                  : p.qa
                    ? "Checked"
                    : p.baseline
                      ? "Captured"
                      : "Discovered");
              return (
                <div key={p.key}>
                  <button
                    className="coverage-row"
                    onClick={() =>
                      setExpanded(expanded === p.key ? null : p.key)
                    }
                    aria-expanded={expanded === p.key}
                  >
                    <span>{p.path}</span>
                    <span>{p.role}</span>
                    <span>
                      {audit && !p.qa ? "Audited" : displayStatus(status)} <ChevronDown size={13} />
                    </span>
                  </button>
                  {expanded === p.key && (
                    <div className="route-details">
                      {last.reason && <p>{readable(last.reason)}</p>}
                      {audit && <p>{audit.path === p.path ? "Audit evidence reviewed for this page." :
                        <>Equivalent audit evidence reviewed on <code>{audit.path}</code>.</>}</p>}
                      {p.baseline && (
                        <>
                          <h4>Baseline</h4>
                          {["supplied","local"].flatMap(source => ["desktop","mobile"].map(device => {
                            const note=p.baseline?.[source]?.[device]?.motionNote;
                            return note && <p key={source+device}>{label(source)} {device} capture. {note}</p>;
                          }))}
                          <Assets value={p.baseline} />
                        </>
                      )}
                      {p.qa && (
                        <>
                          <h4>Redesigned site</h4>
                          <Assets value={p.qa} />
                        </>
                      )}
                      {!run?.config?.mode && <Structured data={p} />}
                    </div>
                  )}
                </div>
              );
            })}
            {filtered.length === 0 && (
              <p className="empty-copy">No matching routes.</p>
            )}
          </div>
        </>
      )}
      {excluded.length > 0 && (
        <details className="coverage-excluded">
          <summary>Excluded from design review ({excluded.length})</summary>
          <ul>{excluded.map(({page, role, reason}, index) => (
            <li key={index}><strong>{page}</strong> · {role} · {reason}</li>
          ))}</ul>
        </details>
      )}
    </section>
  );
}

function duration(ms) {
  const seconds=Math.round(ms/1000);
  return seconds<60 ? seconds+"s" : Math.floor(seconds/60)+"m "+(seconds%60)+"s";
}

function PipelineTimings({pipeline}) {
  const started=Date.parse(pipeline.startedAt);
  const milestones=[
    ["First concept", pipeline.readyAt?.[0]], ["Third concept", pipeline.readyAt?.[2]],
    ["Audit finished",pipeline.auditCompletedAt],
  ].filter(([,time])=>Number.isFinite(started) && Number.isFinite(Date.parse(time)));
  const timings=pipeline.timings || [];
  if(!milestones.length && !timings.length) return null;
  return (
    <details className="step-inputs panel-padding">
      <summary>Review timings <ChevronDown size={14} /></summary>
      {milestones.length > 0 && <dl>{milestones.map(([name,time]) => (
        <div key={name}><dt>{name}</dt><dd>{duration(Date.parse(time)-started)} from review start</dd></div>
      ))}</dl>}
      {timings.length > 0 && <>
        <h4>Combined time across calls</h4>
        <dl>{timings.map(({phase,calls,elapsedMs,failures,rateLimited}) => (
          <div key={phase}><dt>{label(phase)}</dt><dd>{duration(elapsedMs)} · {calls} {calls===1?"call":"calls"}
            {failures>0 && <> · {failures} failed</>}{rateLimited>0 && <> · {rateLimited} rate-limited</>}</dd></div>
        ))}</dl>
      </>}
    </details>
  );
}

export function Activity({ run }) {
  const events = run?.events || [];
  return (
    <section className="panel data-panel">
      <div className="panel-head">
        <div>
          <ListChecks size={17} />
          <h2>Run activity</h2>
        </div>
        <span className="small-muted">{events.length} events</span>
      </div>
      {run?.pipeline && <PipelineTimings pipeline={run.pipeline} />}
      {events.length === 0 ? (
        <p className="panel-padding empty-copy">
          Events appear here as the worker moves through the workflow.
        </p>
      ) : (
        <ol className="event-list">
          {events
            .slice()
            .reverse()
            .map((e, i) => (
              <li key={i}>
                <time>
                  {e.time
                    ? new Date(e.time).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                      })
                    : "—"}
                </time>
                <div>
                  <strong>
                    {stagesFor(run).find((s) => s.key === e.node)?.title ||
                      "Review"}
                  </strong>
                  <p>{readable(e.message)}</p>
                </div>
              </li>
            ))}
        </ol>
      )}
    </section>
  );
}
