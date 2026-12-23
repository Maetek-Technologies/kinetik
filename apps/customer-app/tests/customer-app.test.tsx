import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { createPlatformBridge } from '../src/platform/bridge';

afterEach(() => {
  cleanup();
});

describe('@maetek/kinetik-customer-app', () => {
  it('provides web fallbacks for PlatformBridge (location, vault, payments)', async () => {
    const bridge = createPlatformBridge({ runtime: 'web' });
    expect(bridge.runtime).toBe('web');

    const pos = await bridge.location.getCurrentPosition();
    expect(pos.lat).toBeCloseTo(37.7749, 4);
    expect(pos.lng).toBeCloseTo(-122.4194, 4);

    await bridge.vault.set('test_key', 'tok_abc');
    expect(await bridge.vault.get('test_key')).toBe('tok_abc');
    await bridge.vault.remove('test_key');
    expect(await bridge.vault.get('test_key')).toBeNull();

    const payment = await bridge.payments.selectPaymentMethod({ preferredId: 'pm_test' });
    expect(payment.paymentMethodId).toBe('pm_test');
  });

  it('completes the full 5-stage MetroRide flow with live telemetry in Demo Mode', async () => {
    const bridge = createPlatformBridge({ runtime: 'web' });
    render(<App bridge={bridge} initialMode="demo" />);
    expect(document.querySelector('[data-kinetik-target="mobile"]')).not.toBeNull();
    expect(screen.getByAltText('Kinetik logo')).toBeTruthy();

    // Wait for product schema & peak-hour Standard quote ($23.68)
    await waitFor(() => {
      expect(screen.getByText('$23.68')).toBeTruthy();
    });

    // Start Checkout -> enters Quote (payment_authorization)
    fireEvent.click(screen.getByRole('button', { name: 'Start Checkout' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'AUTHORIZE_PAYMENT' })).toBeTruthy();
    });

    // Authorize payment -> advances to custom radar view (PreAuthHold)
    fireEvent.click(screen.getByRole('button', { name: 'AUTHORIZE_PAYMENT' }));
    await waitFor(() => {
      expect(screen.getByTestId('radar-view').textContent).toContain('PreAuthHold');
    });

    // Driver Simulator: Assign Driver -> DispatchMatch live tracking view
    fireEvent.click(screen.getByRole('button', { name: 'Assign Driver' }));
    await waitFor(() => {
      expect(screen.getByTestId('live-tracking-view').textContent).toContain('DispatchMatch');
    });

    // Driver Simulator: Send GPS Ping -> live telemetry rendered & driver marker visible
    fireEvent.click(screen.getByRole('button', { name: 'Send GPS Ping' }));
    await waitFor(() => {
      expect(screen.getByTestId('telemetry-readout').textContent).toContain('37.7812');
      expect(screen.getByTestId('driver-marker')).toBeTruthy();
    });

    // Driver Simulator: Start Trip -> InProgressMetering
    fireEvent.click(screen.getByRole('button', { name: 'Start Trip' }));
    await waitFor(() => {
      expect(screen.getByTestId('live-tracking-view').textContent).toContain('InProgressMetering');
    });

    // Driver Simulator: Complete Trip (+$5 Tip) -> FinalCaptureAndTip
    fireEvent.click(screen.getByRole('button', { name: 'Complete Trip (+$5 Tip)' }));
    await waitFor(() => {
      expect(screen.getByText('FinalCaptureAndTip')).toBeTruthy();
      expect(screen.getByText(/Total charged:/)).toBeTruthy();
    });
  });
});
