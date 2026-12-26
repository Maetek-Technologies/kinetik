import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
      expect(screen.getByRole('button', { name: 'Authorize payment' })).toBeTruthy();
    });

    // Authorize payment -> advances to custom radar view (PreAuthHold)
    fireEvent.click(screen.getByRole('button', { name: 'Authorize payment' }));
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

    // Driver Simulator: Complete Trip (+$5 Tip) -> FinalCaptureAndTip with receipt delta
    fireEvent.click(screen.getByRole('button', { name: 'Complete Trip (+$5 Tip)' }));
    await waitFor(() => {
      expect(screen.getByTestId('receipt-summary')).toBeTruthy();
      expect(screen.getByTestId('receipt-delta')).toBeTruthy();
      expect(
        within(screen.getByTestId('receipt-summary')).getByText('FinalCaptureAndTip'),
      ).toBeTruthy();
      expect(screen.getByText(/Total charged:/)).toBeTruthy();
    });

    // Completed trip appears in Trip History panel
    await waitFor(() => {
      const historyPanel = screen.getByTestId('trip-history-panel');
      expect(historyPanel.textContent).toContain('FinalCaptureAndTip');
      expect(historyPanel.textContent).toContain('Charged');
    });
  });

  it('updates live quotes for route presets, rejects out-of-geofence SFO pickup, and lets riders reopen trips from Trip History', async () => {
    const bridge = createPlatformBridge({ runtime: 'web' });
    render(<App bridge={bridge} initialMode="demo" />);

    await waitFor(() => {
      expect(screen.getByText('$23.68')).toBeTruthy();
      const profilePanel = screen.getByTestId('customer-profile-panel');
      expect(profilePanel.textContent).toContain('Alex Rivera');
      expect(profilePanel.textContent).toContain('gold');
      expect(profilePanel.textContent).toContain('Home (Mission)');
    });

    // Clicking a saved place updates pickup coordinates & recalculates the quote
    fireEvent.click(
      within(screen.getByTestId('customer-profile-panel')).getByRole('button', {
        name: 'Home (Mission)',
      }),
    );
    await waitFor(() => {
      expect(screen.queryByText('$23.68')).toBeNull();
    });

    // SFO Airport preset is outside the service geofence -> rejected and checkout disabled
    fireEvent.click(screen.getByRole('button', { name: 'SFO Airport (Outside Geofence)' }));
    await waitFor(() => {
      expect(screen.getByText(/outside the MetroRide service zone/i)).toBeTruthy();
      expect(
        (screen.getByRole('button', { name: 'Start Checkout' }) as HTMLButtonElement).disabled,
      ).toBe(true);
    });

    // Mission -> Ferry Building preset recalculates a valid higher quote
    fireEvent.click(screen.getByRole('button', { name: 'Mission → Ferry Building' }));
    await waitFor(() => {
      const startBtn = screen.getByRole('button', { name: 'Start Checkout' }) as HTMLButtonElement;
      expect(startBtn.disabled).toBe(false);
      expect(screen.queryByText('$23.68')).toBeNull();
    });

    // Start checkout, return to booking, and reopen from Trip History
    fireEvent.click(screen.getByRole('button', { name: 'Start Checkout' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Authorize payment' })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Book Another Ride' }));
    await waitFor(() => {
      const historyPanel = screen.getByTestId('trip-history-panel');
      expect(within(historyPanel).getByRole('button', { name: 'View / Resume' })).toBeTruthy();
    });

    fireEvent.click(
      within(screen.getByTestId('trip-history-panel')).getByRole('button', {
        name: 'View / Resume',
      }),
    );
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Authorize payment' })).toBeTruthy();
    });
  });

  it('disables payment authorization when PlatformBridge returns no payment method', async () => {
    const bridge = createPlatformBridge({
      runtime: 'web',
      payments: {
        selectPaymentMethod: async () => ({ paymentMethodId: '' }),
      },
    });
    render(<App bridge={bridge} initialMode="demo" />);

    await waitFor(() => {
      expect(screen.getByText('$23.68')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Start Checkout' }));
    const authorizeBtn = (await screen.findByRole('button', {
      name: 'Authorize payment',
    })) as HTMLButtonElement;

    expect(authorizeBtn.disabled).toBe(true);
    const missingStatus = screen.getByRole('status');
    expect(missingStatus.getAttribute('data-kinetik-payment-method-missing')).toBe('true');
    expect(missingStatus.textContent).toBe('No payment method selected.');
  });
});
