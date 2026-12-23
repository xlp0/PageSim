import { DRAG_SPEC_IR_V2_SCHEMA_VERSION } from '@pkcjs/poly-ir';

const slots = [
  ['slot-compact', 'Compact', 320],
  ['slot-tablet', 'Tablet', 768],
  ['slot-desktop', 'Desktop', 1280],
];

export const DEFAULT_LAB_DRAG_SPEC = {
  schemaVersion: DRAG_SPEC_IR_V2_SCHEMA_VERSION,
  specId: 'responsive-lab-slot',
  inputPortType: 'position',
  outputPortType: 'position',
  unit: 'px',
  lensMode: 'closest',
  observationSpace: { kind: 'euclidean2d', collisionEpsilon: 0 },
  successors: slots.map(([targetId, accessibleName]) => ({ targetId, accessibleName })),
  root: {
    op: 'closest',
    id: 'lab-slots',
    tieBreak: 'ambiguous',
    candidates: slots.map(([targetId, , position]) => ({
      targetId, position, affordanceId: targetId, anchor: { x: position, y: 0 },
    })),
  },
};

export const DEFAULT_LAB_SNAPSHOT = {
  snapshotVersion: 1,
  // MCard address of the canonical specification above, verified by the coordinator.
  policyDigest: 'blake3:ad904427cd852bd28fe0b887092a359a0885061296ab73ea61f5b59e5f03033e',
  ports: [{ id: 'primary', portType: 'position' }],
  affordanceIds: slots.map(([targetId]) => targetId),
};
