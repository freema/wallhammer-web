// Worker script of plans=shared: builds the plan of each key once for the page's share (region-plans.ts).
import { serveShareBuilder } from 'wallhammer-web/platform';
import { buildPlanFromKey } from './region-plans.ts';

serveShareBuilder(buildPlanFromKey);
