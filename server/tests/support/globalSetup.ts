import { workerPorts } from './env.js';

/** The servers belong to runIntegration.ts; without them a bare `vitest` run stops here. */
export default function setup(): void {
  if (workerPorts().length === 0) throw new Error('Run integration tests with npm run test:int, which starts their databases.');
}
