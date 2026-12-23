import type {
  DispatchEventResponse,
  PendingPayment,
  RequestOptions,
  StreamConnectionState,
} from '@maetek/kinetik-client';
import type {
  CheckoutSession,
  KinetikStreamEvent,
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
  latestTelemetry: KinetikStreamEvent | null;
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
  onEvent?: (event: KinetikStreamEvent) => void;
  /**
   * Shows the payment provider's authentication (3-D Secure), e.g. by calling
   * stripe.handleNextAction({ clientSecret }). Throw if the customer did not succeed.
   */
  onPaymentAction?: (payment: PendingPayment & { clientSecret: string }) => Promise<void>;
}

function PaymentActionPrompt({
  payment,
  disabled,
  onPaymentAction,
  confirmPayment,
  onError,
}: {
  payment: PendingPayment;
  disabled: boolean;
  onPaymentAction: CheckoutOrchestratorProps['onPaymentAction'];
  confirmPayment: () => Promise<unknown>;
  onError: (message: string | null) => void;
}) {
  const [isVerifying, setIsVerifying] = useState(false);
  const { clientSecret } = payment;

  const verify = async () => {
    setIsVerifying(true);
    onError(null);
    let failure: string | null = null;
    try {
      if (clientSecret && onPaymentAction) {
        await onPaymentAction({ ...payment, clientSecret });
      }
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }
    try {
      // Also needed after a failure, so that the customer can pay another way.
      await confirmPayment();
      onError(failure);
    } catch {
      // Already reported by useCheckoutSession.
    } finally {
      setIsVerifying(false);
    }
  };

  return (
    <div data-kinetik-payment-action="true">
      <p>Your bank needs you to verify this payment.</p>
      <button type="button" disabled={disabled || isVerifying} onClick={() => void verify()}>
        Verify payment
      </button>
    </div>
  );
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
    <div data-kinetik-step="payment_authorization">
      <h3>{currentStep.title ?? 'Payment Authorization'}</h3>
      {currentStep.description ? <p>{currentStep.description}</p> : null}
      {quotedTotal !== null ? (
        <p data-kinetik-amount="true">Amount: {formatMinorUnits(quotedTotal, currency)}</p>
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
                // Failures are shown by the orchestrator.
                dispatchEvent(transition.event, isCancel ? undefined : { paymentMethodId }).catch(
                  () => {},
                );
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
    <div data-kinetik-step={currentStep.stepType}>
      <h3>{currentStep.title ?? defaultTitleByType[currentStep.stepType]}</h3>
      {currentStep.description ? <p>{currentStep.description}</p> : null}
      <p>
        State: <strong>{session.currentState}</strong>
      </p>
      {latestTelemetry ? (
        <p data-kinetik-telemetry="true">
          Telemetry received: {JSON.stringify(latestTelemetry.data)}
        </p>
      ) : null}
      {finalCharge !== null ? (
        <p data-kinetik-final-charge="true">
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
                dispatchEvent(transition.event).catch(() => {});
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
  onPaymentAction,
}: CheckoutOrchestratorProps) {
  const state = useCheckoutSession(sessionId, { stream, onEvent });
  const [actionError, setActionError] = useState<string | null>(null);

  if (state.isLoading && !state.session) {
    return (
      <section
        className={className}
        data-kinetik-component="checkout-orchestrator"
        aria-busy="true"
      >
        <p>Loading checkout session...</p>
      </section>
    );
  }

  if (state.error && !state.session) {
    return (
      <section className={className} data-kinetik-component="checkout-orchestrator" role="alert">
        <p>{state.error.message}</p>
      </section>
    );
  }

  if (!state.session || !state.currentStep) {
    return (
      <section className={className} data-kinetik-component="checkout-orchestrator">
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
      data-kinetik-component="checkout-orchestrator"
      data-kinetik-state={state.session.currentState}
      data-kinetik-connection={state.connectionState}
    >
      {state.error || actionError ? (
        <p role="alert">{state.error?.message ?? actionError}</p>
      ) : null}
      {state.pendingPayment ? (
        <PaymentActionPrompt
          payment={state.pendingPayment}
          disabled={state.isTransitioning}
          onPaymentAction={onPaymentAction}
          confirmPayment={state.confirmPayment}
          onError={setActionError}
        />
      ) : null}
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
