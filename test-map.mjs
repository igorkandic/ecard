// Verify the hand/table-relative mapping math with mock layout values.
function dragNorm(clientX, clientY, hand, rz) {
  const cx = rz.left + rz.width / 2;
  const cy = rz.top + rz.height / 2;
  const hy = hand.top + hand.height / 2;
  const hw = hand.width || 1;
  const range = Math.max(1, Math.abs(hy - cy));
  return { fx: (clientX - cx) / hw, fy: (hy - clientY) / range };
}
function unDragNorm(fx, fy, oppHand, rz) {
  const cx = rz.left + rz.width / 2;
  const cy = rz.top + rz.height / 2;
  const hy = oppHand.top + oppHand.height / 2;
  const hw = oppHand.width || 1;
  return { x: cx - fx * hw, y: hy + fy * (cy - hy) };
}

// Mobile sender (portrait 400x800): hand at bottom, table at middle.
const mobHand = { top: 560, height: 150, width: 370 };
const mobRz = { top: 300, height: 168, width: 370, left: 15 };

// PC receiver (landscape 1920x1080): opponent-hand at top, table at middle.
const pcHand = { top: 150, height: 170, width: 520 };
const pcRz = { top: 340, height: 168, width: 880, left: 520 };

// Mobile player at their HAND (bottom).
let n = dragNorm(200, 635, mobHand, mobRz); // clientY = hand center
let p = unDragNorm(n.fx, n.fy, pcHand, pcRz);
console.log("mobile at hand:", { fy: n.fy.toFixed(3), y: p.y.toFixed(1) }, "| PC oppHand center:", (pcHand.top + pcHand.height/2).toFixed(1));

// Mobile player at their TABLE (middle).
n = dragNorm(200, 384, mobHand, mobRz); // clientY = table center
p = unDragNorm(n.fx, n.fy, pcHand, pcRz);
console.log("mobile at table:", { fy: n.fy.toFixed(3), y: p.y.toFixed(1) }, "| PC table center:", (pcRz.top + pcRz.height/2).toFixed(1));

// Check direction: hand should map to ~oppHand center (235), table to ~table center (424).
