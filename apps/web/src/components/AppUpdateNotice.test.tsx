// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { checkForAppUpdate, resetAppUpdateForTests } from '../lib/app-update';
import { AppUpdateNotice } from './AppUpdateNotice';

describe('AppUpdateNotice', () => {
  beforeEach(() => resetAppUpdateForTests());

  it('shows nothing until a newer build is live, then offers to reload', async () => {
    render(<AppUpdateNotice />);
    expect(screen.queryByRole('status')).toBeNull();
    await act(async () => {
      await checkForAppUpdate('/assets/index-old.js', async () => '<script type="module" src="/assets/index-new.js"></script>');
    });
    expect(screen.getByRole('status')).toHaveTextContent('Há uma versão nova do termhub.');
    expect(screen.getByRole('button', { name: 'Recarregar' })).toBeInTheDocument();
  });
});
