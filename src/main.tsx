import { StrictMode, Suspense, lazy } from 'react'
import { createRoot } from 'react-dom/client'

// Default to the rich TanStack table demo (VirtualGridTable with native find).
// `?demo=grid` opens the compact NativeFindGrid demo.
// Each demo loads its own styles, so the two never mix.
const Demo = lazy(() => (new URLSearchParams(window.location.search).get('demo') === 'grid' ? import('./demo/NativeFindDemo') : import('./App')))

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Suspense fallback={null}>
      <Demo />
    </Suspense>
  </StrictMode>,
)
