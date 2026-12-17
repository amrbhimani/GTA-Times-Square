import { createPlanner } from './recast.js';

const planner = createPlanner();
self.onmessage = async ({ data }) => {
  try { self.postMessage((await planner).plan(data)); }
  catch (error) { self.postMessage({ error: String(error) }); }
};
