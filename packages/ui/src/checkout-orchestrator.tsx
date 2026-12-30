import type {
  DispatchEventResponse,
  PendingPayment,
  RequestOptions,
  StreamConnectionState,
} from '@maetek/kinetik-client';
import {
  type CheckoutSession,
  type KinetikStreamEvent,
  type UiStep,
  type UiStepType,
  type WorkflowTransition,
  planInstallment,
} from '@maetek/kinetik-core';
import { useCheckoutSession } from '@maetek/kinetik-react';
import { type ComponentType, type ReactNode, useEffect, useRef, useState } from 'react';
import { formatMinorUnits } from './format-money';

export interface CheckoutStepComponentProps {
  session: CheckoutSession;
  currentStep: UiStep;
  availableTransitions: WorkflowTransition[];
  latestTelemetry: KinetikStreamEvent | null;
  connectionState: StreamConnectionState;
  isTransitioning: boolean;
  pendingPayment: PendingPayment | null;
  dispatchEvent: (
    event: string,
    payload?: Record<string, unknown>,
    options?: RequestOptions,
  ) => Promise<DispatchEventResponse>;
}

export type CustomStepComponents = Partial<
  Record<UiStepType, ComponentType<CheckoutStepComponentProps>>
>;

export interface CheckoutPaymentMethodRenderProps {
  paymentMethodId: string;
  setPaymentMethodId: (next: string) => void;
  disabled: boolean;
  session: CheckoutSession;
}

export interface CheckoutOrchestratorLabels {
  loading?: string;
  empty?: string;
  paymentActionPrompt?: string;
  verifyPayment?: string;
  paymentMethodLabel?: string;
  paymentMethodSummary?: string;
  missingPaymentMethod?: string;
  amountPrefix?: string;
  statePrefix?: string;
  totalPrefix?: string;
  totalChargedPrefix?: string;
  stepTitles?: Partial<Record<UiStepType, string>>;
  transitions?: Record<string, string>;
  stateNames?: Record<string, string>;
}

export interface CheckoutOrchestratorProps {
  sessionId: string;
  customStepComponents?: CustomStepComponents;
  labels?: CheckoutOrchestratorLabels;
  locale?: string;
  stream?: boolean;
  defaultPaymentMethodId?: string;
  showPaymentMethodInput?: boolean;
  showRawTelemetry?: boolean;
  renderPaymentMethod?: (props: CheckoutPaymentMethodRenderProps) => ReactNode;
  className?: string;
  onEvent?: (event: KinetikStreamEvent) => void;
  /**
   * Shows the payment provider's authentication (3-D Secure), e.g. by calling
   * stripe.handleNextAction({ clientSecret }). Throw if the customer did not succeed.
   */
  onPaymentAction?: (payment: PendingPayment & { clientSecret: string }) => Promise<void>;
}

export function humanizeEvent(event: string): string {
  const normalized = event
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-\s]+/g, ' ')
    .toLowerCase();
  if (!normalized) {
    return event;
  }
  return normalized.charAt(0).toUpperCase() + normalized.slice(1);
}

function resolveTransitionLabel(
  transition: WorkflowTransition,
  labels?: CheckoutOrchestratorLabels,
): string {
  const override =
    labels?.transitions && Object.hasOwn(labels.transitions, transition.event)
      ? labels.transitions[transition.event]
      : undefined;
  return override ?? transition.label ?? humanizeEvent(transition.event);
}

function resolveStateLabel(stateName: string, labels?: CheckoutOrchestratorLabels): string {
  const override =
    labels?.stateNames && Object.hasOwn(labels.stateNames, stateName)
      ? labels.stateNames[stateName]
      : undefined;
  return override ?? humanizeEvent(stateName);
}

/** What each installment transition of a step charges, or `null` if the step has none. */
function getInstallmentAmounts(
  session: CheckoutSession,
  transitions: WorkflowTransition[],
): Array<{ transition: WorkflowTransition; amountMinor: number }> | null {
  const amounts = transitions.flatMap((transition) => {
    const effect = transition.effects?.find(({ type }) => type === 'COLLECT_INSTALLMENT');
    const plan = effect && planInstallment(session.context, effect.params);
    return plan ? [{ transition, amountMinor: plan.amountMinor }] : [];
  });
  return amounts.length > 0 ? amounts : null;
}

function PaymentActionPrompt({
  payment,
  disabled,
  labels,
  onPaymentAction,
  confirmPayment,
  onError,
}: {
  payment: PendingPayment;
  disabled: boolean;
  labels?: CheckoutOrchestratorLabels;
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
      <p>{labels?.paymentActionPrompt ?? 'Your bank needs you to verify this payment.'}</p>
      <button type="button" disabled={disabled || isVerifying} onClick={() => void verify()}>
        {labels?.verifyPayment ?? 'Verify payment'}
      </button>
    </div>
  );
}

function DefaultPaymentAuthorizationStep({
  session,
  currentStep,
  availableTransitions,
  isTransitioning,
  pendingPayment,
  dispatchEvent,
  labels,
  locale,
  defaultPaymentMethodId,
  showPaymentMethodInput = false,
  renderPaymentMethod,
}: CheckoutStepComponentProps & {
  labels?: CheckoutOrchestratorLabels;
  locale?: string;
  defaultPaymentMethodId?: string;
  showPaymentMethodInput?: boolean;
  renderPaymentMethod?: CheckoutOrchestratorProps['renderPaymentMethod'];
}) {
  const [paymentMethodId, setPaymentMethodId] = useState(defaultPaymentMethodId ?? '');
  const prevDefaultPaymentMethodIdRef = useRef(defaultPaymentMethodId);
  useEffect(() => {
    if (prevDefaultPaymentMethodIdRef.current !== defaultPaymentMethodId) {
      prevDefaultPaymentMethodIdRef.current = defaultPaymentMethodId;
      setPaymentMethodId(defaultPaymentMethodId ?? '');
    }
  }, [defaultPaymentMethodId]);
  const trimmedPaymentMethodId = paymentMethodId.trim();
  const hasPaymentMethod = trimmedPaymentMethodId.length > 0;
  const quotedTotal =
    typeof session.context.quotedTotalMinor === 'number' ? session.context.quotedTotalMinor : null;
  const currency = typeof session.context.currency === 'string' ? session.context.currency : 'USD';
  const installments = getInstallmentAmounts(session, availableTransitions);
  const hasPendingPayment = Boolean(pendingPayment);
  const paymentControlsDisabled = isTransitioning || hasPendingPayment;

  return (
    <div data-kinetik-step="payment_authorization">
      <h3>
        {currentStep.title ?? labels?.stepTitles?.payment_authorization ?? 'Payment Authorization'}
      </h3>
      {currentStep.description ? <p>{currentStep.description}</p> : null}
      {installments ? (
        installments.map(({ transition, amountMinor }) => (
          <p key={transition.event} data-kinetik-amount="true">
            {installments.length > 1
              ? resolveTransitionLabel(transition, labels)
              : (labels?.amountPrefix ?? 'Amount')}
            : {formatMinorUnits(amountMinor, currency, locale)}
          </p>
        ))
      ) : quotedTotal !== null ? (
        <p data-kinetik-amount="true">
          {labels?.amountPrefix ?? 'Amount'}: {formatMinorUnits(quotedTotal, currency, locale)}
        </p>
      ) : null}
      {renderPaymentMethod ? (
        renderPaymentMethod({
          paymentMethodId,
          setPaymentMethodId,
          disabled: paymentControlsDisabled,
          session,
        })
      ) : showPaymentMethodInput ? (
        <>
          <label htmlFor={`pm-${session.id}`}>
            {labels?.paymentMethodLabel ?? 'Payment Method ID'}
          </label>
          <input
            id={`pm-${session.id}`}
            type="text"
            value={paymentMethodId}
            disabled={paymentControlsDisabled}
            onChange={(e) => setPaymentMethodId(e.target.value)}
          />
        </>
      ) : hasPaymentMethod ? (
        <p data-kinetik-payment-method-summary="true">
          {labels?.paymentMethodSummary ?? 'Payment method on file'}
        </p>
      ) : (
        /* biome-ignore lint/a11y/useSemanticElements: preserves CheckoutOrchestrator paragraph styling with role="status" live region */
        <p role="status" data-kinetik-payment-method-missing="true">
          {labels?.missingPaymentMethod ?? 'No payment method selected.'}
        </p>
      )}
      <div>
        {availableTransitions.map((transition) => {
          const isCancel = transition.event === 'CANCEL';
          return (
            <button
              key={transition.event}
              type="button"
              disabled={isTransitioning || (!isCancel && (hasPendingPayment || !hasPaymentMethod))}
              onClick={() => {
                if (!isCancel && !hasPaymentMethod) {
                  return;
                }
                // Failures are shown by the orchestrator.
                dispatchEvent(
                  transition.event,
                  isCancel ? undefined : { paymentMethodId: trimmedPaymentMethodId },
                ).catch(() => {});
              }}
            >
              {resolveTransitionLabel(transition, labels)}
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
  pendingPayment,
  dispatchEvent,
  labels,
  locale,
  showRawTelemetry = false,
}: CheckoutStepComponentProps & {
  labels?: CheckoutOrchestratorLabels;
  locale?: string;
  showRawTelemetry?: boolean;
}) {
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
  const isPaymentCaptured =
    session.context.paymentStatus === 'captured' ||
    session.context.paymentStatus === 'refunded' ||
    (typeof session.context.capturedAmountMinor === 'number' &&
      session.context.capturedAmountMinor > 0);
  const hasPendingPayment = Boolean(pendingPayment);

  return (
    <div data-kinetik-step={currentStep.stepType}>
      <h3>
        {currentStep.title ??
          labels?.stepTitles?.[currentStep.stepType] ??
          defaultTitleByType[currentStep.stepType]}
      </h3>
      {currentStep.description ? <p>{currentStep.description}</p> : null}
      <p>
        {labels?.statePrefix ?? 'State'}:{' '}
        <strong>{resolveStateLabel(session.currentState, labels)}</strong>
      </p>
      {latestTelemetry ? (
        <p data-kinetik-telemetry="true">
          {showRawTelemetry
            ? `Telemetry received: ${JSON.stringify(latestTelemetry.data)}`
            : 'Live update received'}
        </p>
      ) : null}
      {finalCharge !== null ? (
        <p data-kinetik-final-charge="true">
          {isPaymentCaptured
            ? (labels?.totalChargedPrefix ?? 'Total charged')
            : (labels?.totalPrefix ?? 'Total')}
          : {formatMinorUnits(finalCharge, currency, locale)}
        </p>
      ) : null}
      {availableTransitions.length > 0 ? (
        <div>
          {availableTransitions.map((transition) => {
            const isCancel = transition.event === 'CANCEL';
            return (
              <button
                key={transition.event}
                type="button"
                disabled={isTransitioning || (!isCancel && hasPendingPayment)}
                onClick={() => {
                  dispatchEvent(transition.event).catch(() => {});
                }}
              >
                {resolveTransitionLabel(transition, labels)}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

export function CheckoutOrchestrator({
  sessionId,
  customStepComponents,
  labels,
  locale,
  stream = true,
  defaultPaymentMethodId,
  showPaymentMethodInput = false,
  showRawTelemetry = false,
  renderPaymentMethod,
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
        <p>{labels?.loading ?? 'Loading checkout session...'}</p>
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
        <p>{labels?.empty ?? 'No active checkout session.'}</p>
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
    pendingPayment: state.pendingPayment,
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
          labels={labels}
          onPaymentAction={onPaymentAction}
          confirmPayment={state.confirmPayment}
          onError={setActionError}
        />
      ) : null}
      {CustomComponent ? (
        <CustomComponent {...stepProps} />
      ) : stepType === 'payment_authorization' ? (
        <DefaultPaymentAuthorizationStep
          {...stepProps}
          labels={labels}
          locale={locale}
          defaultPaymentMethodId={defaultPaymentMethodId}
          showPaymentMethodInput={showPaymentMethodInput}
          renderPaymentMethod={renderPaymentMethod}
        />
      ) : (
        <DefaultStepView
          {...stepProps}
          labels={labels}
          locale={locale}
          showRawTelemetry={showRawTelemetry}
        />
      )}
    </section>
  );
}
