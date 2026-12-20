import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App.jsx';

// The original static-CSV network view is kept, unchanged, until the new
// screens reach parity (spec section 4). Open it with ?view=legacy-network.
const LegacyNetwork = lazy(() => import('./legacy/LegacyNetwork.jsx'));
const legacy = new URLSearchParams(window.location.search).get('view') === 'legacy-network';

createRoot(document.getElementById('root')).render(
  <StrictMode>
    {legacy ? (
      <Suspense fallback={null}>
        <LegacyNetwork />
      </Suspense>
    ) : (
      <App />
    )}
  </StrictMode>,
);
