import 'server-only';
import { router } from '../trpc';
import { jobsRouter } from './jobs';
import { keysRouter } from './keys';
import { overviewRouter } from './overview';
import { playgroundRouter } from './playground';
import { requestsRouter } from './requests';
import { storageRouter } from './storage';

export const appRouter = router({
  overview: overviewRouter,
  keys: keysRouter,
  requests: requestsRouter,
  jobs: jobsRouter,
  storage: storageRouter,
  playground: playgroundRouter,
});
export type AppRouter = typeof appRouter;
