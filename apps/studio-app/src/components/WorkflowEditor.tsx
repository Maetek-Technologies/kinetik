import { type CheckoutWorkflow, validateWorkflowGraph } from '@maetek/kinetik-core';
import { useMemo, useState } from 'react';

export interface WorkflowEditorProps {
  workflow: CheckoutWorkflow;
  onChange: (next: CheckoutWorkflow) => void;
}

export function WorkflowEditor({ workflow, onChange }: WorkflowEditorProps) {
  const [fromState, setFromState] = useState(workflow.initialState);
  const [eventName, setEventName] = useState('');
  const [targetState, setTargetState] = useState('');

  const issues = useMemo(() => validateWorkflowGraph(workflow), [workflow]);
  const stateNodes = Object.values(workflow.states);

  const positions = useMemo(() => {
    const map = new Map<string, { x: number; y: number }>();
    stateNodes.forEach((node, idx) => {
      const col = idx % 3;
      const row = Math.floor(idx / 3);
      map.set(node.id, { x: 110 + col * 200, y: 70 + row * 120 });
    });
    return map;
  }, [stateNodes]);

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
              allowedActors: ['system'],
            },
          ],
        },
      },
    });
    setEventName('');
    setTargetState('');
  };

  return (
    <div className="split-grid" data-testid="workflow-editor">
      <section className="panel">
        <div className="panel-header">
          <h2>Workflow Graph: {workflow.name}</h2>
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

        <svg
          viewBox="0 0 640 260"
          className="graph-svg"
          role="img"
          aria-label="Checkout workflow directed state graph"
        >
          {stateNodes.flatMap((node) => {
            const p1 = positions.get(node.id);
            if (!p1) return [];
            return node.transitions.map((t, idx) => {
              const p2 = positions.get(t.target);
              if (!p2) return null;
              const mx = (p1.x + p2.x) / 2;
              const my = (p1.y + p2.y) / 2 - 8;
              return (
                <g key={`${node.id}-${t.event}-${idx}`}>
                  <line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} stroke="#64748b" strokeWidth="2" />
                  <text x={mx} y={my} fontSize="9" fill="#94a3b8" textAnchor="middle">
                    {t.event}
                  </text>
                </g>
              );
            });
          })}

          {stateNodes.map((node) => {
            const pos = positions.get(node.id);
            if (!pos) return null;
            return (
              <g key={node.id} transform={`translate(${pos.x - 68}, ${pos.y - 24})`}>
                <rect
                  width="136"
                  height="48"
                  rx="10"
                  fill={node.terminal ? '#14532d' : '#1e293b'}
                  stroke={node.id === workflow.initialState ? '#38bdf8' : '#475569'}
                  strokeWidth={node.id === workflow.initialState ? 2.5 : 1.5}
                />
                <text
                  x="68"
                  y="21"
                  fontSize="11"
                  fontWeight="600"
                  fill="#f8fafc"
                  textAnchor="middle"
                >
                  {node.id}
                </text>
                <text x="68" y="36" fontSize="9" fill="#94a3b8" textAnchor="middle">
                  {node.terminal ? 'terminal' : node.uiStepSchema.stepType}
                </text>
              </g>
            );
          })}
        </svg>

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
        </div>
        <button type="button" className="primary" onClick={handleAddTransition}>
          Add Transition
        </button>

        <h3>States ({stateNodes.length})</h3>
        <ul className="item-list">
          {stateNodes.map((node) => (
            <li key={node.id}>
              <span>
                <strong>{node.id}</strong> ({node.transitions.length} outgoing)
              </span>
              <span className="muted">
                {node.terminal ? 'terminal' : node.uiStepSchema.stepType}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
