import { DEFAULT_ENGINE } from '@repo/schema';

// Placeholder landing page. Styling waits for the StyleX + Base UI spike (Phase 0, Spike A).
export default function HomePage() {
  return (
    <main>
      <h1>Screenshot API</h1>
      <p>Default engine: {DEFAULT_ENGINE}</p>
    </main>
  );
}
