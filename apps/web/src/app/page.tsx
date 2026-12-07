import { DEFAULT_ENGINE } from '@repo/schema';
import { Demo } from './demo';

export default function HomePage() {
  return <Demo engine={DEFAULT_ENGINE} />;
}
