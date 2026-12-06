import { view } from '@forge/bridge';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { Gadget } from './Gadget';
import './styles.css';

// Match the Jira theme (light/dark) so the app feels native.
view.theme.enable().catch(() => undefined);

// The same bundle serves the full page and the dashboard gadget.
async function start() {
  let isGadget = false;
  let context: unknown = null;
  try {
    context = await view.getContext();
    isGadget = (context as { extension?: { type?: string } }).extension?.type === 'jira:dashboardGadget';
  } catch {
    /* outside Jira (local preview): render the full app */
  }
  createRoot(document.getElementById('root')!).render(
    <StrictMode>{isGadget ? <Gadget context={context as Parameters<typeof Gadget>[0]['context']} /> : <App />}</StrictMode>,
  );
}

void start();
