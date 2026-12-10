import {binarySTL, indexedMesh, parseSTL, PITCH} from '../core.js?v=1.9.14';
import {partWidth, modelFile, holeAxis, hasHole} from './technic-assets.js?v=5';

export const workspaceSize = 175;
export const boardSize = Math.floor(workspaceSize / PITCH);
export const filletFile = 'MetaFillet.stl';
export const cellKey = (x, y) => y * boardSize + x;
export const voxelKey = (x,y,z=0) => cellKey(x,y)+z*boardSize**2;
export function splitLayers(cells) {
  const layers=new Map();
  for (const p of cells.values()) {
    const z=p.z ?? 0;
    if (!layers.has(z)) layers.set(z,new Map());
    layers.get(z).set(cellKey(p.x,p.y),p);
  }
  return layers;
}
export const partHeight=p=>p.bore==='horizontal' ? partWidth :
  p.profileEnds ? p.profileEnds[0]+p.profileEnds[1] : p.profileDepth ?? p.thickness ?? partWidth;
export const holeCenterHeight=p=>p.profileEnds && p.bore!=='horizontal' ?
  p.profileEnds[p.pose[2]>0?0:1] : partHeight(p)/2;
export function levelHeights(assembly) {
  const heights=[], offsets=[0];
  for (const p of assembly.values()) heights[p.z??0]=Math.max(heights[p.z??0]??0,partHeight(p));
  for (let z=1;z<boardSize;z++) offsets.push(offsets[z-1]+(heights[z-1]??partWidth)+layerClearance);
  return offsets;
}
const half = partWidth / 2;
// Keep the pin hole and its 3.05 mm counterbore unchanged when closing a seam.
const seamStart = 3.2;
const overlap = 0.02;
const layerClearance = PITCH - partWidth;
const layerJoin = layerClearance / 2 + overlap;
const layerBlend = 0.18;
const quadrants = [[-1,-1],[1,-1],[1,1],[-1,1]];
const roundedCorners = {square:0, 'solid-square':0, 'one-rounded':1, 'two-rounded':2};

export function insideCorners(cells) {
  const corners = [];
  for (let y = 1; y < boardSize; y++) {
    for (let x = 1; x < boardSize; x++) {
      const neighbors = quadrants.map(([dx, dy]) => cells.get(cellKey(x + Math.min(dx, 0), y + Math.min(dy, 0))));
      if (neighbors.filter(Boolean).length !== 3) continue;
      const ready = neighbors.every((piece, index) => !piece
        || (index + 2 - piece.turn + 4) % 4 >= roundedCorners[piece.shape]);
      if (ready) corners.push({x, y, thickness:Math.min(...neighbors.filter(Boolean).map(piece=>piece.bore==='horizontal' ? partWidth : piece.thickness ?? partWidth)), turn:(neighbors.indexOf(undefined) + 3) % 4});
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

const blockSize = [partWidth,partWidth,partWidth];
const blockVertices = [[0,0,0],[1,0,0],[1,1,0],[0,1,0],[0,0,1],[1,0,1],[1,1,1],[0,1,1]];
const blockFaces = [[0,3,2,1],[4,5,6,7],[0,1,5,4],[1,2,6,5],[2,3,7,6],[3,0,4,7]];
const solidBlock = {
  size:blockSize,
  // Use the same XY origin as parseSTL so the block shares the grid cell center.
  positions:blockFaces.flatMap(([a,b,c,d])=>[a,b,c,a,c,d].flatMap(i=>
    blockVertices[i].map((n,axis)=>n*partWidth-(axis<2 ? PITCH/2 : 0))))
};

export function pieceMesh(piece, cells, sources, assembly, offsets) {
  const {x,y,turn,thickness=partWidth} = piece;
  const horizontal = piece.bore==='horizontal';
  const left = x > 0 && cells.has(cellKey(x-1, y));
  const right = x < boardSize-1 && cells.has(cellKey(x+1, y));
  const top = cells.has(cellKey(x, y-1));
  const bottom = cells.has(cellKey(x, y+1));
  const {positions, size} = (hasHole(piece) ? sources.get(modelFile(piece)) : solidBlock);
  const result = new Float32Array(positions.length);
  const level=piece.z ?? 0;
  const below=assembly?.get(voxelKey(x,y,level-1)), above=assembly?.get(voxelKey(x,y,level+1));
  const height=partHeight(piece), base=offsets?.[level] ?? level*PITCH;
  const joinsBelow=below && base-offsets[level-1]-partHeight(below)<=layerClearance+.001;
  const joinsAbove=above && offsets[level+1]-base-height<=layerClearance+.001;
  for (let i = 0; i < positions.length; i += 3) {
    const px = positions[i] + 4 - size[0]/2, py = positions[i+1] + 4 - size[1]/2;
    let dx, dy, z;
    if (piece.pose) {
      const up=positions[i+2]-size[2]/2;
      const axial=horizontal ? -py : up;
      const depth=piece.profileEnds ? 2*piece.profileEnds[axial<0?0:1] : piece.profileDepth ?? partWidth;
      const local=horizontal ? [px,up,axial*depth/partWidth] : [px,py,axial*depth/partWidth];
      const world=[0,0,0];
      for (let k=0;k<3;k++) world[Math.abs(piece.pose[k])-1]=Math.sign(piece.pose[k])*local[k];
      [dx,dy]=world;
      z=world[2]+holeCenterHeight(piece);
    } else if (horizontal) {
      // The supplied side model is bored along Y. Turn beam ends within the XZ
      // profile so their rounded ends face out and all holes stay parallel.
      const direction = piece.beam ? piece.direction : turn;
      const longitudinal = piece.beam && (holeAxis(piece)==='x')===(direction%2===0);
      const profileTurn = piece.beam && !longitudinal ? (turn-direction+4)%4 : 0;
      const [along,up] = rotate(px,positions[i+2]-size[2]/2,profileTurn);
      let depth=py*thickness/partWidth;
      if (longitudinal) {
        // The positive local Y face points toward the next beam cell after rotation.
        const neighbor = cells.get(cellKey(x+(py>0?1:-1)*[1,0,-1,0][direction],y+(py>0?1:-1)*[0,1,0,-1][direction]));
        if (neighbor?.beam===piece.beam) depth=py;
      }
      [dx,dy] = rotate(along,depth,direction+(longitudinal?1:0));
      z = up + size[2]/2;
    } else {
      [dx,dy] = rotate(px,py,turn);
      z = positions[i+2]*thickness/partWidth;
    }
    result[i] = x * PITCH + closeSeam(dx, left, right);
    result[i+1] = -y * PITCH + closeSeam(dy, bottom, top);
    if (joinsBelow && z<layerBlend) z-=layerJoin*(1-z/layerBlend);
    if (joinsAbove && z>height-layerBlend) z+=layerJoin*(1-(height-z)/layerBlend);
    result[i+2] = base+z;
  }
  return result;
}

export function filletMesh({x, y, turn, thickness,base=0}, {positions, size}) {
  const result = new Float32Array(positions.length);
  const inset = PITCH / 2 - half + 2 * overlap;
  for (let i = 0; i < positions.length; i += 3) {
    const [dx, dy] = rotate(positions[i] + 4 - inset, positions[i+1] + 4 - inset, turn);
    result[i] = (x - .5) * PITCH + dx;
    result[i+1] = -(y - .5) * PITCH + dy;
    result[i+2] = base+(positions[i+2] < 1e-6 ? 0 : positions[i+2] * thickness / size[2]);
  }
  return result;
}

export async function buildAssembly(cells, buffers, checkSupport=false) {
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
    const offsets=levelHeights(cells);
    for (const [z,layer] of splitLayers(cells)) {
      for (const part of layer.values()) add(pieceMesh(part,layer,sources,cells,offsets));
      for (const corner of insideCorners(layer)) add(filletMesh({...corner,base:offsets[z]},sources.get(filletFile)));
    }
    const union = Manifold.union(parts);
    try {
      const solids = union.decompose();
      const componentCount = solids.length;
      let components;
      try {
        if (checkSupport) {
          const invalid=solids.map(solid=>solid.boundingBox()).filter(box=>box.min[2]>=.001 || box.max[2]>workspaceSize+.001);
          return checkSupport==='bounds' ? invalid : !invalid.length;
        }
        if (componentCount > 1) components = solids.map(solid => {
          const mesh = solid.getMesh();
          return {vertices:mesh.vertProperties.slice(), triangles:mesh.triVerts.slice()};
        });
      } finally {
        solids.forEach(solid => solid.delete());
      }
      if (!componentCount) throw Error('Empty assembly');
      return {componentCount, components, buffer:binarySTL(union.getMesh())};
    } finally {
      union.delete();
    }
  } finally {
    parts.forEach(part => part.delete());
  }
}
