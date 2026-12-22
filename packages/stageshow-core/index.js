export { auditLayout, layoutResult } from './scripts/layout-core.mjs';
export { record, analyse, contentChanges } from './scripts/jumps-core.mjs';

// The reference page stays in the consumer's browser fixture suite.
export const CONTROL_PAGE_NAME = 'wb03-control.html';
