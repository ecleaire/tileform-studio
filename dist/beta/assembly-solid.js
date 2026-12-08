import {binarySTL, indexedMesh, parseSTL, PITCH} from '../core.js?v=1.9.14';
import {partWidth, presets} from './technic-assets.js';

export const boardSize = 9;
export const filletFile = 'MetaFillet.stl';
export const cellKey = (x, y) => y * boardSize + x;
const half = partWidth / 2;
// Keep the pin hole and its 3.05 mm counterbore unchanged when closing a seam.
const seamStart = 3.2;
const overlap = 0.02;
const quadrants = [[-1,-1],[1,-1],[1,1],[-1,1]];
const roundedCorners = {square:0, 'one-rounded':1, 'two-rounded':2};

export function insideCorners(cells) {
  const corners = [];
  for (let y = 1; y < boardSize; y++) {
    for (let x = 1; x < boardSize; x++) {
      const neighbors = quadrants.map(([dx, dy]) => cells.get(cellKey(x + Math.min(dx, 0), y + Math.min(dy, 0))));
      if (neighbors.filter(Boolean).length !== 3) continue;
      const ready = neighbors.every((piece, index) => !piece
        || (index + 2 - piece.turn + 4) % 4 >= roundedCorners[piece.shape]);
      if (ready) corners.push({x, y, turn:(neighbors.indexOf(undefined) + 3) % 4});
    }
  }
  return corners;
}

// A positive quarter turn is clockwise as seen from above.
function rotate(x, y, turn) {
  switch (turn) {
    case 1: return [y, -x];
    case 2: return [-x, -y];
    case 3: return [-y, x];
    default: return [x, y];
  }
}

function closeSeam(value, negative, positive) {
  if (!(value < 0 ? negative : positive)) return value;
  const blend = Math.max(0, (Math.abs(value) - seamStart) / (half - seamStart));
  return value + Math.sign(value) * blend * (PITCH / 2 - half + overlap);
}

function pieceMesh({x, y, shape, turn}, cells, sources) {
  const left = x > 0 && cells.has(cellKey(x-1, y));
  const right = x < boardSize-1 && cells.has(cellKey(x+1, y));
  const top = cells.has(cellKey(x, y-1));
  const bottom = cells.has(cellKey(x, y+1));
  const {positions, size} = sources.get(presets.get(shape));
  const result = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    const [dx, dy] = rotate(positions[i] + 4 - size[0]/2, positions[i+1] + 4 - size[1]/2, turn);
    result[i] = x * PITCH + closeSeam(dx, left, right);
    result[i+1] = -y * PITCH + closeSeam(dy, bottom, top);
    result[i+2] = positions[i+2];
  }
  return result;
}

function filletMesh({x, y, turn}, {positions, size}) {
  const result = new Float32Array(positions.length);
  const inset = PITCH / 2 - half + 2 * overlap;
  for (let i = 0; i < positions.length; i += 3) {
    const [dx, dy] = rotate(positions[i] + 4 - inset, positions[i+1] + 4 - inset, turn);
    result[i] = (x - .5) * PITCH + dx;
    result[i+1] = -(y - .5) * PITCH + dy;
    result[i+2] = positions[i+2] < 1e-6 ? 0 : positions[i+2] * partWidth / size[2];
  }
  return result;
}

export async function buildAssembly(cells, buffers) {
  const {engine} = await import('../solid.js?v=1.9.14');
  const {Manifold, Mesh} = await engine();
  const sources = new Map([...buffers].map(([filename, buffer]) => [filename, parseSTL(buffer)]));
  const parts = [];
  const add = (positions) => {
    const mesh = new Mesh(indexedMesh(positions));
    mesh.merge();
    const part = new Manifold(mesh);
    parts.push(part);
    if (!(part.volume() > 0)) throw Error('Invalid Technic part');
  };
  try {
    for (const part of cells.values()) add(pieceMesh(part, cells, sources));
    for (const corner of insideCorners(cells)) add(filletMesh(corner, sources.get(filletFile)));
    const union = Manifold.union(parts);
    try {
      const solids = union.decompose();
      const connected = solids.length === 1;
      solids.forEach(solid => solid.delete());
      return connected ? binarySTL(union.getMesh()) : null;
    } finally {
      union.delete();
    }
  } finally {
    parts.forEach(part => part.delete());
  }
}
