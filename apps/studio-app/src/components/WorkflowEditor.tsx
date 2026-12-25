import {
  type CheckoutWorkflow,
  type WorkflowActorRole,
  validateWorkflowGraph,
} from '@maetek/kinetik-core';
import { useEffect, useMemo, useState } from 'react';

export interface WorkflowEditorProps {
  workflow: CheckoutWorkflow;
  onChange: (next: CheckoutWorkflow) => void;
}

const NODE_W = 156;
const NODE_H = 54;
const COL_GAP = 220;
const ROW_GAP = 108;

function computeLayeredPositions(workflow: CheckoutWorkflow): {
  positions: Map<string, { x: number; y: number }>;
  width: number;
  height: number;
} {
  const depth = new Map<string, number>();
  const queue: string[] = [workflow.initialState];
  if (workflow.states[workflow.initialState]) {
    depth.set(workflow.initialState, 0);
  }

  while (queue.length > 0) {
    const cur = queue.shift();
    if (!cur) break;
    const node = workflow.states[cur];
    const d = depth.get(cur) ?? 0;
    if (!node) continue;
    for (const t of node.transitions) {
      if (workflow.states[t.target] && !depth.has(t.target)) {
        depth.set(t.target, d + 1);
        queue.push(t.target);
      }
    }
  }

  // Place any unreachable nodes in the rightmost layer
  const maxReachable = Math.max(0, ...depth.values());
  for (const key of Object.keys(workflow.states)) {
    if (!depth.has(key)) {
      depth.set(key, maxReachable + 1);
    }
  }

  const layers = new Map<number, string[]>();
  for (const [id, d] of depth.entries()) {
    const list = layers.get(d) ?? [];
    list.push(id);
    layers.set(d, list);
  }

  const sortedLayers = [...layers.keys()].sort((a, b) => a - b);
  const maxRows = Math.max(1, ...[...layers.values()].map((list) => list.length));
  const width = Math.max(680, sortedLayers.length * COL_GAP + 80);
  const height = Math.max(260, maxRows * ROW_GAP + 100);
  const positions = new Map<string, { x: number; y: number }>();

  sortedLayers.forEach((layerIdx, col) => {
    const nodes = layers.get(layerIdx) ?? [];
    const totalHeight = (nodes.length - 1) * ROW_GAP;
    const startY = height / 2 - totalHeight / 2;
    nodes.forEach((id, row) => {
      positions.set(id, {
        x: 110 + col * COL_GAP,
        y: startY + row * ROW_GAP,
      });
    });
  });

  return { positions, width, height };
}

export function WorkflowEditor({ workflow, onChange }: WorkflowEditorProps) {
  const [fromState, setFromState] = useState(workflow.initialState);
  const [selectedState, setSelectedState] = useState(workflow.initialState);
  const [eventName, setEventName] = useState('');
  const [targetState, setTargetState] = useState('');
  const [actorRole, setActorRole] = useState<WorkflowActorRole>('system');

  useEffect(() => {
    if (!workflow.states[selectedState]) {
      setSelectedState(workflow.initialState);
    }
    if (!workflow.states[fromState]) {
      setFromState(workflow.initialState);
    }
  }, [workflow, selectedState, fromState]);

  const issues = useMemo(() => validateWorkflowGraph(workflow), [workflow]);
  const stateNodes = Object.values(workflow.states);
  const { positions, width, height } = useMemo(() => computeLayeredPositions(workflow), [workflow]);

  const selectedNode = workflow.states[selectedState] ?? workflow.states[workflow.initialState];

  const handleAddTransition = () => {
    const ev = eventName.trim();
    const tgt = targetState.trim();
    const sourceNode = workflow.states[fromState];
    if (!ev || !tgt || !sourceNode) {
      return;
    }

    onChange({
      ...workflow,
      states: {
        ...workflow.states,
        [fromState]: {
          ...sourceNode,
          transitions: [
            ...sourceNode.transitions,
            {
              event: ev,
              target: tgt,
              allowedActors: [actorRole],
            },
          ],
        },
      },
    });
    setEventName('');
    setTargetState('');
    setSelectedState(fromState);
  };

  const handleRemoveTransition = (stateId: string, index: number) => {
    const sourceNode = workflow.states[stateId];
    if (!sourceNode) return;
    onChange({
      ...workflow,
      states: {
        ...workflow.states,
        [stateId]: {
          ...sourceNode,
          transitions: sourceNode.transitions.filter((_, idx) => idx !== index),
        },
      },
    });
  };

  const handleAddTimeout = (stateId: string) => {
    const sourceNode = workflow.states[stateId];
    if (!sourceNode) return;
    const preferredTransition =
      sourceNode.transitions.find((t) => t.allowedActors.includes('system')) ??
      sourceNode.transitions[0];
    onChange({
      ...workflow,
      states: {
        ...workflow.states,
        [stateId]: {
          ...sourceNode,
          timeout: {
            afterSeconds: 300,
            event: preferredTransition?.event ?? 'TIMEOUT',
          },
        },
      },
    });
  };

  const handleUpdateTimeout = (
    stateId: string,
    patch: Partial<{ afterSeconds: number; event: string }>,
  ) => {
    const sourceNode = workflow.states[stateId];
    if (!sourceNode?.timeout) return;
    onChange({
      ...workflow,
      states: {
        ...workflow.states,
        [stateId]: {
          ...sourceNode,
          timeout: {
            ...sourceNode.timeout,
            ...patch,
          },
        },
      },
    });
  };

  const handleRemoveTimeout = (stateId: string) => {
    const sourceNode = workflow.states[stateId];
    if (!sourceNode?.timeout) return;
    const { timeout: _removed, ...restNode } = sourceNode;
    onChange({
      ...workflow,
      states: {
        ...workflow.states,
        [stateId]: restNode,
      },
    });
  };

  return (
    <div className="workflow-layout" data-testid="workflow-editor">
      <section className="panel">
        <div className="panel-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
            <h2 style={{ margin: 0 }}>Workflow Graph: {workflow.name}</h2>
            {issues.length === 0 ? (
              <span className="badge ok" data-testid="workflow-status">
                Valid graph (0 issues)
              </span>
            ) : (
              <span className="badge err" data-testid="workflow-status">
                {issues.length} issue(s)
              </span>
            )}
          </div>
          <a
            className="learn-more-link"
            href="https://docs.kinetik.build/docs/concepts/payment-safety"
            target="_blank"
            rel="noreferrer"
          >
            Learn more ↗
          </a>
        </div>

        <p className="muted" style={{ marginTop: 0 }}>
          Click any state node to inspect its outgoing transitions, allowed actors, guards, and
          effects.
        </p>

        <div className="graph-scroll">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            width={width}
            height={height}
            className="graph-svg"
            role="img"
            aria-label="Checkout workflow directed state graph"
          >
            <defs>
              <marker
                id="wf-arrow"
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 0 L 10 5 L 0 10 z" fill="#64748b" />
              </marker>
            </defs>

            {stateNodes.flatMap((node) => {
              const p1 = positions.get(node.id);
              if (!p1) return [];
              return node.transitions.map((t, idx) => {
                const p2 = positions.get(t.target);
                if (!p2) return null;
                const x1 = p1.x + NODE_W / 2;
                const y1 = p1.y;
                const x2 = p2.x - NODE_W / 2;
                const y2 = p2.y;
                const dx = Math.max(40, Math.abs(x2 - x1) * 0.45);
                const curveOffset = (idx - (node.transitions.length - 1) / 2) * 20;
                const cx1 = x1 + dx;
                const cy1 = y1 + curveOffset;
                const cx2 = x2 - dx;
                const cy2 = y2 + curveOffset;
                const midX = (x1 + x2) / 2;
                const midY = (y1 + y2) / 2 + curveOffset * 0.65 - 6;
                const labelText = t.event.length > 20 ? `${t.event.slice(0, 19)}…` : t.event;
                const pillW = Math.max(66, labelText.length * 6.2 + 14);
                const isSelectedEdge = node.id === selectedState;

                return (
                  <g key={`${node.id}-${t.event}-${idx}`}>
                    <path
                      d={`M ${x1} ${y1} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${x2} ${y2}`}
                      fill="none"
                      stroke={isSelectedEdge ? '#38bdf8' : '#64748b'}
                      strokeWidth={isSelectedEdge ? 2.2 : 1.6}
                      markerEnd="url(#wf-arrow)"
                    />
                    <rect
                      x={midX - pillW / 2}
                      y={midY - 9}
                      width={pillW}
                      height={18}
                      rx={9}
                      fill="#0f172a"
                      stroke={isSelectedEdge ? '#38bdf8' : '#334155'}
                      strokeWidth="1"
                    />
                    <text
                      x={midX}
                      y={midY + 3.5}
                      fontSize="9.5"
                      fontWeight="600"
                      fill={isSelectedEdge ? '#7dd3fc' : '#cbd5e1'}
                      textAnchor="middle"
                    >
                      {labelText}
                    </text>
                  </g>
                );
              });
            })}

            {stateNodes.map((node) => {
              const pos = positions.get(node.id);
              if (!pos) return null;
              const isSelected = node.id === selectedState;
              const isInitial = node.id === workflow.initialState;
              return (
                <g
                  key={node.id}
                  data-testid={`graph-node-${node.id}`}
                  // biome-ignore lint/a11y/useSemanticElements: SVG node cannot be a button element
                  role="button"
                  tabIndex={0}
                  aria-label={`Inspect state ${node.id}`}
                  style={{ cursor: 'pointer' }}
                  transform={`translate(${pos.x - NODE_W / 2}, ${pos.y - NODE_H / 2})`}
                  onClick={() => setSelectedState(node.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedState(node.id);
                    }
                  }}
                >
                  <rect
                    width={NODE_W}
                    height={NODE_H}
                    rx="11"
                    fill={node.terminal ? '#14532d' : '#1e293b'}
                    stroke={isSelected ? '#facc15' : isInitial ? '#38bdf8' : '#475569'}
                    strokeWidth={isSelected ? 3 : isInitial ? 2.2 : 1.4}
                  />
                  <text
                    x={NODE_W / 2}
                    y="23"
                    fontSize="11.5"
                    fontWeight="700"
                    fill="#f8fafc"
                    textAnchor="middle"
                  >
                    {node.id}
                  </text>
                  <text x={NODE_W / 2} y="40" fontSize="9.5" fill="#94a3b8" textAnchor="middle">
                    {node.terminal ? 'terminal' : node.uiStepSchema.stepType}
                  </text>
                  {node.timeout
                    ? (() => {
                        const label = `⏱ ${node.timeout.afterSeconds}s`;
                        const badgeW = Math.max(46, label.length * 6.1 + 14);
                        return (
                          <g
                            data-testid={`graph-node-timeout-${node.id}`}
                            transform={`translate(${NODE_W - badgeW - 4}, -10)`}
                          >
                            <rect
                              width={badgeW}
                              height={18}
                              rx="9"
                              fill="#78350f"
                              stroke="#f59e0b"
                              strokeWidth="1.2"
                            />
                            <text
                              x={badgeW / 2}
                              y="12.5"
                              fontSize="9"
                              fontWeight="700"
                              fill="#fde68a"
                              textAnchor="middle"
                            >
                              {label}
                            </text>
                          </g>
                        );
                      })()
                    : null}
                </g>
              );
            })}
          </svg>
        </div>

        {issues.length > 0 ? (
          <ul role="alert" data-testid="workflow-issues">
            {issues.map((issue, idx) => (
              <li key={`${issue.code}-${idx}`}>
                <strong>{issue.code}:</strong> {issue.message}
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      <div className="split-grid" style={{ marginTop: '1rem' }}>
        <section className="panel" data-testid="state-details">
          <h2>State Details: {selectedNode?.id ?? '—'}</h2>
          {selectedNode ? (
            <>
              <div className="state-meta-row">
                <span className="badge">{selectedNode.terminal ? 'terminal' : 'active'}</span>
                <code>{selectedNode.uiStepSchema.stepType}</code>
                {selectedNode.id === workflow.initialState ? (
                  <span className="badge ok">initial</span>
                ) : null}
              </div>

              {selectedNode.onEnterEffects && selectedNode.onEnterEffects.length > 0 ? (
                <p className="muted">
                  <strong>onEnter:</strong>{' '}
                  {selectedNode.onEnterEffects.map((e) => e.type).join(', ')}
                </p>
              ) : null}
              {selectedNode.onExitEffects && selectedNode.onExitEffects.length > 0 ? (
                <p className="muted">
                  <strong>onExit:</strong>{' '}
                  {selectedNode.onExitEffects.map((e) => e.type).join(', ')}
                </p>
              ) : null}

              <div className="timeout-section">
                <div className="rule-row-top">
                  <h3 style={{ marginBottom: 0 }}>State Timeout</h3>
                  {selectedNode.timeout ? (
                    <button
                      type="button"
                      className="danger-btn"
                      onClick={() => handleRemoveTimeout(selectedNode.id)}
                    >
                      Remove Timeout
                    </button>
                  ) : !selectedNode.terminal ? (
                    <button type="button" onClick={() => handleAddTimeout(selectedNode.id)}>
                      Add Timeout
                    </button>
                  ) : null}
                </div>
                {selectedNode.timeout ? (
                  <div className="field-grid" style={{ marginTop: '0.5rem' }}>
                    <label>
                      Timeout After (seconds)
                      <input
                        type="number"
                        aria-label="Timeout After (seconds)"
                        min={1}
                        step={1}
                        value={selectedNode.timeout.afterSeconds}
                        onChange={(e) => {
                          const next = Number(e.target.value);
                          if (Number.isFinite(next) && next > 0) {
                            handleUpdateTimeout(selectedNode.id, { afterSeconds: next });
                          }
                        }}
                      />
                    </label>
                    <label>
                      Timeout Event
                      <input
                        type="text"
                        aria-label="Timeout Event"
                        list={`timeout-events-${selectedNode.id}`}
                        value={selectedNode.timeout.event}
                        onChange={(e) =>
                          handleUpdateTimeout(selectedNode.id, { event: e.target.value })
                        }
                      />
                      <datalist id={`timeout-events-${selectedNode.id}`}>
                        {selectedNode.transitions.map((t, idx) => (
                          <option key={`${t.event}-${idx}`} value={t.event} />
                        ))}
                      </datalist>
                    </label>
                  </div>
                ) : (
                  <p className="muted" style={{ marginTop: '0.35rem' }}>
                    {selectedNode.terminal
                      ? 'Terminal states cannot time out.'
                      : 'No timeout configured for this state.'}
                  </p>
                )}
              </div>

              <h3>Outgoing Transitions ({selectedNode.transitions.length})</h3>
              {selectedNode.transitions.length === 0 ? (
                <p className="muted">Terminal state — zero outgoing transitions.</p>
              ) : (
                <ul className="item-list">
                  {selectedNode.transitions.map((t, idx) => (
                    <li key={`${t.event}-${idx}`} className="transition-detail-item">
                      <div className="rule-row-top">
                        <span>
                          <strong>{t.event}</strong> →{' '}
                          <button
                            type="button"
                            className="link-btn"
                            onClick={() => {
                              if (workflow.states[t.target]) {
                                setSelectedState(t.target);
                              }
                            }}
                          >
                            {t.target}
                          </button>
                        </span>
                        <button
                          type="button"
                          className="danger-btn"
                          onClick={() => handleRemoveTransition(selectedNode.id, idx)}
                        >
                          Remove
                        </button>
                      </div>
                      <div className="rule-summary muted">
                        Actors: <code>{t.allowedActors.join(', ')}</code>
                        {t.guard ? ` · Guard: ${JSON.stringify(t.guard)}` : ''}
                        {t.effects && t.effects.length > 0
                          ? ` · Effects: ${t.effects.map((e) => e.type).join(', ')}`
                          : ''}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </>
          ) : null}
        </section>

        <section className="panel">
          <h2>Add Transition</h2>
          <div className="field-grid">
            <label>
              From State
              <select
                aria-label="From State"
                value={fromState}
                onChange={(e) => setFromState(e.target.value)}
              >
                {stateNodes.map((node) => (
                  <option key={node.id} value={node.id}>
                    {node.id}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Event Name
              <input
                type="text"
                aria-label="Transition Event"
                placeholder="e.g. ESCALATE"
                value={eventName}
                onChange={(e) => setEventName(e.target.value)}
              />
            </label>
            <label>
              Target State
              <input
                type="text"
                aria-label="Target State"
                placeholder="e.g. DispatchMatch or Ghost"
                value={targetState}
                onChange={(e) => setTargetState(e.target.value)}
              />
            </label>
            <label>
              Allowed Actor
              <select
                aria-label="Allowed Actor"
                value={actorRole}
                onChange={(e) => setActorRole(e.target.value as WorkflowActorRole)}
              >
                <option value="customer">customer</option>
                <option value="operator">operator</option>
                <option value="system">system</option>
                <option value="admin">admin</option>
              </select>
            </label>
          </div>
          <button type="button" className="primary" onClick={handleAddTransition}>
            Add Transition
          </button>

          <h3>States ({stateNodes.length})</h3>
          <ul className="item-list">
            {stateNodes.map((node) => (
              <li
                key={node.id}
                className={node.id === selectedState ? 'state-list-active' : undefined}
              >
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => setSelectedState(node.id)}
                >
                  <strong>{node.id}</strong> ({node.transitions.length} outgoing)
                </button>
                <span className="muted">
                  {node.terminal ? 'terminal' : node.uiStepSchema.stepType}
                </span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
