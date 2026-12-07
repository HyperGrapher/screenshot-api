import { PlaygroundView } from './playground-view';

export default function PlaygroundPage() {
  return <PlaygroundView apiUrl={process.env.PUBLIC_API_URL ?? 'http://localhost:8080'} />;
}
