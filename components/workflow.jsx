"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  BackgroundVariant,
  BaseEdge,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
} from "@xyflow/react";
import {
  Aperture,
  FileSearch,
  Frame,
  GitBranch,
  Maximize,
  Minus,
  MousePointer2,
  Plus,
  ScanLine,
  ShieldCheck,
  SquareTerminal,
  UserRoundCheck,
  Workflow,
} from "lucide-react";

export const stages = [
  {
    key: "discover",
    title: "Discover pages",
    icon: GitBranch,
    role: "Browser",
    color: "slate",
    purpose: "Find the pages and signed-in routes that belong to this review.",
    input: "Preview URL, repository and route seeds",
    output: "URL inventory with roles and discovery sources",
  },
  {
    key: "baseline",
    title: "Capture baseline",
    icon: ScanLine,
    role: "Browser",
    color: "slate",
    purpose:
      "Capture desktop and mobile views and check that the supplied preview matches the local source.",
    input: "Discovered URLs and local preview",
    output: "Baseline captures and any differences",
  },
  {
    key: "audit",
    title: "Audit design",
    icon: FileSearch,
    role: "Agent",
    color: "blue",
    purpose:
      "Identify design patterns that get in the way of a visitor’s task and retain those that serve a purpose.",
    input: "Baseline captures, audience and visitor goal",
    output: "Prioritized findings with evidence",
  },
  {
    key: "design",
    title: "Propose redesign",
    icon: Aperture,
    role: "Agent",
    color: "blue",
    purpose:
      "Prepare one visual direction with desktop and mobile proposals for the affected layouts.",
    input: "Verified findings and brand references",
    output: "A versioned proposal with acceptance criteria",
  },
  {
    key: "approval",
    title: "Review direction",
    icon: UserRoundCheck,
    role: "Human",
    color: "amber",
    purpose:
      "Compare the current screens with the proposed direction and decide whether to build it.",
    input: "Versioned redesign proposal",
    output: "Your approval or requested changes",
  },
  {
    key: "implement",
    title: "Implement",
    icon: SquareTerminal,
    role: "Agent",
    color: "blue",
    purpose:
      "Build the approved frontend changes in a separate local copy of the project.",
    input: "Approved proposal and source project",
    output: "Redesigned working copy",
  },
  {
    key: "qa",
    title: "Independent QA",
    icon: ShieldCheck,
    role: "Agent",
    color: "blue",
    purpose:
      "Check the redesigned screens and replay critical frontend journeys. Send reproducible failures back for repair.",
    input: "Redesigned site and acceptance criteria",
    output: "QA evidence, coverage and repair requests",
  },
  {
    key: "delivery",
    title: "Local preview",
    icon: Frame,
    role: "Worker",
    color: "slate",
    purpose:
      "Open the finished site and inspect the outgoing diff before you choose whether to push it.",
    input: "Verified local site",
    output: "Local preview and optional new Git branch",
  },
];

const guidedStages = stages.map((stage) => ({
  ...stage,
  ...({
    discover: {
      purpose:
        "Find the reachable pages and representative layouts in the supplied site or repository.",
      input: "GitHub repository or preview URL",
      output: "Page and layout inventory",
    },
    baseline: {
      purpose:
        "Capture each available page on desktop and mobile as evidence for the audit.",
      input: "Reachable pages",
      output: "Desktop and mobile baseline captures",
    },
    audit: {
      purpose:
        "Identify specific design issues and explain how each affects the visitor.",
      input: "Baseline captures and page content",
      output: "Evidence-backed recommendations",
    },
    design: {
      title: "Render concepts",
      purpose:
        "Render a desktop and mobile design concept for each finding. A redesign request revises just that concept.",
      input: "Audit findings and captured pages",
      output: "Desktop and mobile concept images for each change",
    },
    approval: {
      title: "Review concepts",
      purpose: "Compare each concept with the current site. Approve the direction, request a redesign or keep the current design.",
      input: "Current screens, concepts and acceptance checks",
      output: "A decision for each recommendation",
    },
    implement: {
      purpose:
        "Build the approved outcomes with the project’s own components in a separate local copy.",
      input: "Approved changes, acceptance checks and GitHub repository",
    },
  }[stage.key] || {}),
}));
const advisoryStages = guidedStages.slice(0, 5);
const pipelineStages = guidedStages.map(stage => ({
  ...stage,
  ...({
    audit: {
      purpose: "Audit main navigation pages first and share findings as each page finishes.",
      output: "Page findings, shared issues and matching evidence",
    },
    design: {
      purpose: "Prepare up to five concepts automatically. Request additional concepts from individual findings.",
      output: "Reviewed desktop and mobile concepts",
    },
    approval: {
      purpose: "Review concepts as they arrive. After the audit, choose which approved changes to implement.",
      output: "Individually approved changes",
    },
  }[stage.key] || {}),
}));
const pipelineAnalysisStages = pipelineStages.slice(0, 5);
export function stagesFor(run) {
  if (run && !run.config?.mode) return stages;
  if (run?.config?.pipelineVersion === 1)
    return run.config.mode === "analysis" ? pipelineAnalysisStages : pipelineStages;
  return run?.config?.mode === "analysis" ? advisoryStages : guidedStages;
}

export function stageStatus(run,key) {
  if (run?.config?.pipelineVersion === 1 && run.stage === "audit" && key === "design") {
    const items=run.recommendations || [];
    if (items.some(item => item.conceptStatus === "rendering")) return "running";
    if (items.some(item => item.conceptStatus === "ready")) return "ready";
  }
  return run?.nodes?.[key]?.status || "pending";
}

export const displayStatus = (value) =>
  ({
    waiting_approval: "Awaiting approval",
    waiting_baseline: "Choose baseline",
    waiting_recommendations: "Review changes",
    analysis_complete: "Analysis complete",
    waiting_source: "Repository needed",
    kept: "Current design kept",
    approved: "Approved",
    skipped: "Skipped",
    queued: "Queued",
    running: "Running",
    failed: "Failed",
    blocked: "Blocked",
    stale: "Outdated",
    done: "Done",
    waiting: "Waiting",
    complete: "Complete",
    incomplete: "Incomplete",
    pending: "Pending",
    ready: "Ready",
  })[value] || String(value || "Pending").replaceAll("_", " ");

function Station({ data }) {
  const { stage, selected, index, status, select } = data;
  const Icon = stage.icon;
  const targets = [
    Position.Left,
    Position.Right,
    Position.Top,
    Position.Bottom,
  ];
  return (
    <>
      {targets.map((position) => (
        <span key={position}>
          <Handle id={`in-${position}`} type="target" position={position} />
          <Handle id={`out-${position}`} type="source" position={position} />
        </span>
      ))}
      <button
        className={`station ${selected ? "is-selected" : ""} s-${status || "pending"}`}
        aria-pressed={selected}
        aria-label={`Step ${index + 1}, ${stage.title}`}
        onClick={() => select(stage.key)}
      >
        <span className="station-top">
          <span className={`icon-block ${stage.color}`}>
            <Icon size={20} strokeWidth={1.7} />
          </span>
          <span className="step-index">
            {String(index + 1).padStart(2, "0")}
          </span>
        </span>
        <strong>{stage.title}</strong>
        <span className="station-role">
          {status && status !== "pending" ? (
            <>
              <i className={`status-dot dot-${status}`} />
              {displayStatus(status)}
            </>
          ) : (
            stage.role
          )}
        </span>
      </button>
    </>
  );
}
const nodeTypes = { station: Station };
function ReturnEdge({
  id,
  sourceX: x,
  sourceY: y,
  targetX: tx,
  targetY: ty,
  data,
  markerEnd,
  style,
}) {
  const bend = 16;
  const direction = data.side === "left" ? -1 : 1;
  const path =
    data.side === "bottom"
      ? `M ${x},${y} L ${x},${y + bend - 4} Q ${x},${y + bend} ${x + 4},${y + bend} H ${tx - 4} Q ${tx},${ty + bend} ${tx},${ty + bend - 4} L ${tx},${ty + 1}`
      : `M ${x},${y} H ${x + direction * (bend - 4)} Q ${x + direction * bend},${y} ${x + direction * bend},${y - 4} V ${ty + 4} Q ${tx + direction * bend},${ty} ${tx + direction * (bend - 4)},${ty} H ${tx + direction}`;
  return <BaseEdge id={id} path={path} markerEnd={markerEnd} style={style} />;
}
const edgeTypes = { return: ReturnEdge };

function Graph({ run, selected, select }) {
  const visibleStages = stagesFor(run);
  const advisory = run?.config?.mode === "analysis";
  const host = useRef(null);
  const { fitView } = useReactFlow();
  const [width, setWidth] = useState(900);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) =>
      setWidth(Math.floor(entry.contentRect.width)),
    );
    observer.observe(host.current);
    return () => observer.disconnect();
  }, []);
  const mobile = width < 620;
  const cols = mobile ? 2 : 4;
  const nodeWidth = Math.min(
    226,
    Math.max(
      128,
      Math.floor((width - (mobile ? 60 : 84) - (cols - 1) * 26) / cols),
    ),
  );
  const nodes = useMemo(
    () =>
      visibleStages.map((stage, index) => {
        const row = Math.floor(index / cols);
        const col = row % 2 ? cols - 1 - (index % cols) : index % cols;
        return {
          id: stage.key,
          type: "station",
          position: { x: col * (nodeWidth + 26), y: row * 139 },
          style: { width: nodeWidth },
          data: {
            stage,
            index,
            selected: selected === stage.key,
            status: stageStatus(run,stage.key),
            select,
          },
          selectable: false,
          draggable: false,
          focusable: false,
        };
      }),
    [run, selected, select, cols, nodeWidth, visibleStages],
  );
  const edges = useMemo(() => {
    const sequence = visibleStages.slice(0, -1).map((stage, i) => {
      const row = Math.floor(i / cols);
      const turn = (i + 1) % cols === 0;
      const from = turn ? "bottom" : row % 2 ? "left" : "right";
      const to = turn ? "top" : row % 2 ? "right" : "left";
      return {
        id: `${stage.key}-next`,
        source: stage.key,
        target: visibleStages[i + 1].key,
        sourceHandle: `out-${from}`,
        targetHandle: `in-${to}`,
        type: "straight",
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: "#9c9ca7",
          width: 14,
          height: 14,
        },
        style: {
          stroke: "#aaaab4",
          strokeWidth: 1.65,
        },
        focusable: false,
      };
    });
    const returns = [
      ["approval", "design", mobile ? "left" : "right", "Request a revised design"],
    ];
    if (!advisory)
      returns.push(["qa", "implement", mobile ? "right" : "bottom", "Repair failed QA"]);
    return [
      ...sequence,
      ...returns.map(([source, target, side, label]) => ({
        id: source + "-returns",
        source,
        target,
        sourceHandle: "out-" + side,
        targetHandle: "in-" + side,
        type: "return",
        data: { side },
        ariaLabel: label,
        focusable: false,
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: "#7e70aa",
          width: 11,
          height: 11,
        },
        style: { stroke: "#897ab1", strokeWidth: 1.4, strokeDasharray: "3 3" },
      })),
    ];
  }, [cols, mobile, advisory, visibleStages]);
  useEffect(() => {
    const id = requestAnimationFrame(() =>
      fitView({ padding: 0.12, minZoom: 0.45, maxZoom: 1.04 }),
    );
    return () => cancelAnimationFrame(id);
  }, [width, fitView, nodeWidth, visibleStages]);
  return (
    <div
      ref={host}
      className={`graph-space ${mobile ? "graph-mobile" : ""} ${advisory ? "graph-advisory" : ""}`}
    >
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        nodesConnectable={false}
        nodesDraggable={false}
        elementsSelectable={false}
        edgesFocusable={false}
        panOnScroll={false}
        zoomOnScroll={false}
        minZoom={0.4}
        maxZoom={1.75}
        fitView
        fitViewOptions={{ padding: 0.12, maxZoom: 1.04 }}
        noWheelClassName="station"
      >
        <Background
          variant={BackgroundVariant.Dots}
          gap={15}
          size={1.2}
          color="#cfced5"
        />
      </ReactFlow>
    </div>
  );
}

function ZoomTools() {
  const { fitView, zoomIn, zoomOut } = useReactFlow();
  return (
    <div className="graph-controls">
      <button
        title="Zoom out"
        aria-label="Zoom out"
        onClick={() => zoomOut({ duration: 140 })}
      >
        <Minus size={15} />
      </button>
      <button
        title="Zoom in"
        aria-label="Zoom in"
        onClick={() => zoomIn({ duration: 140 })}
      >
        <Plus size={15} />
      </button>
      <button
        title="Fit workflow"
        aria-label="Fit workflow"
        onClick={() => fitView({ padding: 0.12, maxZoom: 1.04 })}
      >
        <Maximize size={14} />
      </button>
    </div>
  );
}

export function WorkflowMap({ run, selected, select }) {
  return (
    <ReactFlowProvider>
      <section className="panel canvas-panel" aria-label="Workflow canvas">
        <div className="panel-head">
          <div>
            <Workflow size={17} />
            <h2>Workflow canvas</h2>
          </div>
          <div className="panel-tools">
            <span className="small-muted">{stagesFor(run).length} steps</span>
            <ZoomTools />
          </div>
        </div>
        <Graph run={run} selected={selected} select={select} />
        <div className="canvas-foot">
          <span>
            <MousePointer2 size={14} /> Select a step to inspect it
          </span>
          <span className="role-legend">
            <i className="return-key" />{" "}
            {run?.config?.mode === "analysis"
              ? "Revise one item"
              : run?.repairs
                ? `QA repair ${run.repairs} of 3`
                : "Revision or QA repair"}
          </span>
        </div>
      </section>
    </ReactFlowProvider>
  );
}
