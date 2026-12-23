import type {
  DispatchEventResponse,
  RequestOptions,
  StreamConnectionState,
} from '@maetek/kinetik-client';
import type {
  CheckoutSession,
  KinetixStreamEvent,
  UiStep,
  UiStepType,
  WorkflowTransition,
} from '@maetek/kinetik-core';
import { useCheckoutSession } from '@maetek/kinetik-react';
import { type ComponentType, useState } from 'react';
import { formatMinorUnits } from './format-money';

export interface CheckoutStepComponentProps {
  session: CheckoutSession;
  currentStep: UiStep;
  availableTransitions: WorkflowTransition[];
  latestTelemetry: KinetixStreamEvent | null;
  connectionState: StreamConnectionState;
  isTransitioning: boolean;
  dispatchEvent: (
    event: string,
    payload?: Record<string, unknown>,
    options?: RequestOptions,
  ) => Promise<DispatchEventResponse>;
}

export type CustomStepComponents = Partial<
  Record<UiStepType, ComponentType<CheckoutStepComponentProps>>
>;

export interface CheckoutOrchestratorProps {
  sessionId: string;
  customStepComponents?: CustomStepComponents;
  locale?: string;
  stream?: boolean;
  className?: string;
  onEvent?: (event: KinetixStreamEvent) => void;
}

function DefaultPaymentAuthorizationStep({
  session,
  currentStep,
  availableTransitions,
  isTransitioning,
  dispatchEvent,
}: CheckoutStepComponentProps) {
  const [paymentMethodId, setPaymentMethodId] = useState('pm_default_card');
  const quotedTotal =
    typeof session.context.quotedTotalMinor === 'number' ? session.context.quotedTotalMinor : null;
  const currency = typeof session.context.currency === 'string' ? session.context.currency : 'USD';

  return (
    <div data-kinetix-step="payment_authorization">
      <h3>{currentStep.title ?? 'Payment Authorization'}</h3>
      {currentStep.description ? <p>{currentStep.description}</p> : null}
      {quotedTotal !== null ? (
        <p data-kinetix-amount="true">Amount: {formatMinorUnits(quotedTotal, currency)}</p>
      ) : null}
      <label htmlFor={`pm-${session.id}`}>Payment Method ID</label>
      <input
        id={`pm-${session.id}`}
        type="text"
        value={paymentMethodId}
        disabled={isTransitioning}
        onChange={(e) => setPaymentMethodId(e.target.value)}
      />
      <div>
        {availableTransitions.map((transition) => {
          const isCancel = transition.event === 'CANCEL';
          return (
            <button
              key={transition.event}
              type="button"
              disabled={isTransitioning}
              onClick={() => {
                void dispatchEvent(transition.event, isCancel ? undefined : { paymentMethodId });
              }}
            >
              {transition.event}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function DefaultStepView({
  session,
  currentStep,
  availableTransitions,
  latestTelemetry,
  isTransitioning,
  dispatchEvent,
}: CheckoutStepComponentProps) {
  const defaultTitleByType: Record<UiStepType, string> = {
    collect_inputs: 'Review Details',
    payment_authorization: 'Payment Authorization',
    awaiting_assignment: 'Awaiting Assignment',
    live_fulfillment: 'Live Fulfillment',
    post_fulfillment: 'Completed',
    receipt: 'Receipt',
    cancelled: 'Cancelled',
    custom: 'Checkout Step',
  };

  const finalCharge =
    typeof session.context.finalChargeMinor === 'number'
      ? session.context.finalChargeMinor
      : typeof session.context.capturedAmountMinor === 'number'
        ? session.context.capturedAmountMinor
        : null;
  const currency = typeof session.context.currency === 'string' ? session.context.currency : 'USD';

  return (
    <div data-kinetix-step={currentStep.stepType}>
      <h3>{currentStep.title ?? defaultTitleByType[currentStep.stepType]}</h3>
      {currentStep.description ? <p>{currentStep.description}</p> : null}
      <p>
        State: <strong>{session.currentState}</strong>
      </p>
      {latestTelemetry ? (
        <p data-kinetix-telemetry="true">
          Telemetry received: {JSON.stringify(latestTelemetry.data)}
        </p>
      ) : null}
      {finalCharge !== null ? (
        <p data-kinetix-final-charge="true">
          Total charged: {formatMinorUnits(finalCharge, currency)}
        </p>
      ) : null}
      {availableTransitions.length > 0 ? (
        <div>
          {availableTransitions.map((transition) => (
            <button
              key={transition.event}
              type="button"
              disabled={isTransitioning}
              onClick={() => {
                void dispatchEvent(transition.event);
              }}
            >
              {transition.event}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function CheckoutOrchestrator({
  sessionId,
  customStepComponents,
  stream = true,
  className,
  onEvent,
}: CheckoutOrchestratorProps) {
  const state = useCheckoutSession(sessionId, { stream, onEvent });

  if (state.isLoading && !state.session) {
    return (
      <section
        className={className}
        data-kinetix-component="checkout-orchestrator"
        aria-busy="true"
      >
        <p>Loading checkout session...</p>
      </section>
    );
  }

  if (state.error && !state.session) {
    return (
      <section className={className} data-kinetix-component="checkout-orchestrator" role="alert">
        <p>{state.error.message}</p>
      </section>
    );
  }

  if (!state.session || !state.currentStep) {
    return (
      <section className={className} data-kinetix-component="checkout-orchestrator">
        <p>No active checkout session.</p>
      </section>
    );
  }

  const stepType = state.currentStep.stepType;
  const CustomComponent = customStepComponents?.[stepType];

  const stepProps: CheckoutStepComponentProps = {
    session: state.session,
    currentStep: state.currentStep,
    availableTransitions: state.availableTransitions,
    latestTelemetry: state.latestTelemetry,
    connectionState: state.connectionState,
    isTransitioning: state.isTransitioning,
    dispatchEvent: state.dispatchEvent,
  };

  return (
    <section
      className={className}
      data-kinetix-component="checkout-orchestrator"
      data-kinetix-state={state.session.currentState}
      data-kinetix-connection={state.connectionState}
    >
      {state.error ? <p role="alert">{state.error.message}</p> : null}
      {CustomComponent ? (
        <CustomComponent {...stepProps} />
      ) : stepType === 'payment_authorization' ? (
        <DefaultPaymentAuthorizationStep {...stepProps} />
      ) : (
        <DefaultStepView {...stepProps} />
      )}
    </section>
  );
}
