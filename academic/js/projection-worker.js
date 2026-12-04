// Runs Monte Carlo projections off the main thread so the UI stays responsive.
import { projectCourse } from './engine/projection.js';

self.onmessage = (e) => {
  const { id, course, opts } = e.data;
  try {
    self.postMessage({ id, result: projectCourse(course, opts) });
  } catch (err) {
    self.postMessage({ id, error: String(err?.message ?? err) });
  }
};
