import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';

afterEach(() => {
  cleanup();
});

describe('@maetek/kinetik-web (kinetik.build)', () => {
  it('renders the hero, install command, and navigates to Live Playground', () => {
    render(<App />);
    expect(screen.getByAltText('Kinetik logo')).toBeTruthy();
    expect(screen.getByTestId('hero-logo')).toBeTruthy();
    expect(screen.getByText('Commerce in Motion.')).toBeTruthy();
    expect(screen.getByTestId('install-cmd').textContent).toContain('@maetek/kinetik-core');

    fireEvent.click(screen.getByRole('button', { name: 'Try Live Playground' }));
    expect(screen.getByTestId('live-playground')).toBeTruthy();

    // Off-peak hour 14 Standard: $18.13
    expect(screen.getByText('$18.13')).toBeTruthy();

    // Switch to peak hour 18 -> 1.35x surge ($23.68)
    fireEvent.change(screen.getByLabelText('Playground Hour'), { target: { value: '18' } });
    expect(screen.getByText('$23.68')).toBeTruthy();
  });

  it('filters documentation sections via search', () => {
    render(<App initialView="docs" />);
    expect(screen.getByText('Quickstart')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Search documentation'), {
      target: { value: 'PostGIS' },
    });
    expect(screen.getByText('Postgres & Stripe Adapters')).toBeTruthy();
    expect(screen.queryByText('Quickstart')).toBeNull();
  });
});
