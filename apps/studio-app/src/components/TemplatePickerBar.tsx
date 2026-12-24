import { useState } from 'react';
import { STUDIO_TEMPLATES, type StudioTemplateId } from '../data/templates';

export type StudioTabId = 'product' | 'rules' | 'workflow' | 'simulator';

const TOUR_STEPS: Array<{ tab: StudioTabId; title: string; body: string }> = [
  {
    tab: 'product',
    title: '1 / 4 · Product Builder',
    body: 'Define custom JSON Schema input fields (tiers, coordinates, add-ons) and watch the live form preview update immediately.',
  },
  {
    tab: 'rules',
    title: '2 / 4 · Rule Sandbox',
    body: 'Toggle, edit, add, or delete pricing rules across all 4 phases and inspect the exact subtotal trace for every rule.',
  },
  {
    tab: 'workflow',
    title: '3 / 4 · Workflow Graph',
    body: 'Click any state node in the layered graph to inspect its transitions, allowed actors, guards, and payment/inventory effects.',
  },
  {
    tab: 'simulator',
    title: '4 / 4 · Mobile Simulator',
    body: 'Run your live configuration inside an embedded server, switching Customer ↔ Driver/System to finish the entire flow.',
  },
];

export interface TemplatePickerBarProps {
  activeTemplateId: StudioTemplateId | null;
  onSelectTemplate: (id: StudioTemplateId) => void;
  onJumpToTab: (tab: StudioTabId) => void;
}

export function TemplatePickerBar({
  activeTemplateId,
  onSelectTemplate,
  onJumpToTab,
}: TemplatePickerBarProps) {
  const [tourIndex, setTourIndex] = useState<number | null>(null);

  const startTour = () => {
    setTourIndex(0);
    onJumpToTab('product');
  };

  const stepTour = (nextIndex: number) => {
    const step = TOUR_STEPS[nextIndex];
    if (!step) return;
    setTourIndex(nextIndex);
    onJumpToTab(step.tab);
  };

  const currentTourStep = tourIndex !== null ? TOUR_STEPS[tourIndex] : undefined;

  return (
    <div className="template-shell">
      <div className="template-picker" data-testid="template-picker">
        <span className="template-picker-label">Templates:</span>
        <div className="template-pills">
          {STUDIO_TEMPLATES.map((tpl) => (
            <button
              key={tpl.id}
              type="button"
              className={activeTemplateId === tpl.id ? 'active template-pill' : 'template-pill'}
              title={tpl.tagline}
              onClick={() => onSelectTemplate(tpl.id)}
            >
              {tpl.name}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="tour-btn"
          onClick={() => (tourIndex === null ? startTour() : setTourIndex(null))}
        >
          {tourIndex === null ? '60s Tour' : 'Close Tour'}
        </button>
      </div>

      {currentTourStep && tourIndex !== null ? (
        <div className="panel tour-banner" data-testid="studio-tour">
          <div>
            <strong>{currentTourStep.title}</strong>
            <p className="muted" style={{ margin: '0.2rem 0 0' }}>
              {currentTourStep.body}
            </p>
          </div>
          <div className="tour-actions">
            <button
              type="button"
              disabled={tourIndex === 0}
              onClick={() => stepTour(tourIndex - 1)}
            >
              Back
            </button>
            {tourIndex < TOUR_STEPS.length - 1 ? (
              <button type="button" className="primary" onClick={() => stepTour(tourIndex + 1)}>
                Next Step
              </button>
            ) : (
              <button type="button" className="primary" onClick={() => setTourIndex(null)}>
                Finish Tour
              </button>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
