export const partWidth = 7.8;
export const presets = new Set(['two-rounded','one-rounded','square','solid-square']);
export const hasHole = piece => Boolean(piece && piece.shape !== 'solid-square');
export const boreDiameter = piece => piece.bore==='horizontal' ? 4.9 : 5;
// Signed world axes for the local X, Y and Z basis, in quarter-turn increments.
const rotations={x:[1,3,-2],y:[-3,2,1],z:[2,-1,3]};
export function rollPart(piece,axis,quarters) {
  let pose=piece.pose;
  const map=(basis,rotation)=>basis.map(n=>Math.sign(n)*rotation[Math.abs(n)-1]);
  if (!pose) {
    pose=piece.bore==='horizontal' ? [1,3,-2] : [1,2,3];
    for (let i=0;i<piece.turn;i++) pose=map(pose,[-2,1,3]);
  }
  for (let i=0;i<(quarters%4+4)%4;i++) pose=map(pose,rotations[axis]);
  return {...piece,pose,bore:Math.abs(pose[2])===3?'vertical':'horizontal'};
}
export function holeAxis(piece) {
  if (piece.pose) return ['x','y','vertical'][Math.abs(piece.pose[2])-1];
  if (piece.bore!=='horizontal') return 'vertical';
  return piece.axis ?? ((piece.beam ? piece.direction : piece.turn)%2 ? 'x' : 'y');
}
export function withHoleAxis(piece,axis) {
  if (!hasHole(piece)) return piece;
  const bore=axis==='vertical'?'vertical':'horizontal';
  if (piece.pose) {
    const current=holeAxis(piece);
    if(current===axis) return piece;
    const around=['x','y','vertical'].find(value=>value!==current && value!==axis);
    return rollPart(piece,around==='vertical'?'z':around,1);
  }
  const next={...piece,bore};
  delete next.pose;
  delete next.axis;
  if (piece.beam) {
    next.diameter=boreDiameter(next);
    if (bore==='horizontal') next.axis=axis;
  } else if (bore==='horizontal' && holeAxis(next)!==axis) next.turn=(next.turn+1)%4;
  return next;
}
export function modelFile(piece) {
  if (!hasHole(piece)) return null;
  const axis = piece.bore==='horizontal' ? 'horizontal' : 'vertical';
  return `technic-1l-${piece.shape}-${axis}-d${boreDiameter(piece).toFixed(2)}mm-v1.5.0.stl`;
}
const buffers = new Map();

export function loadTechnicSTL(filename) {
  if (!buffers.has(filename)) {
    const request = fetch(new URL(`./assets/${filename}`, import.meta.url)).then(async response => {
      if (!response.ok) throw Error(`Could not load ${filename}`);
      const buffer = await response.arrayBuffer();
      if (buffer.byteLength < 84 || buffer.byteLength !== 84 + new DataView(buffer).getUint32(80,true) * 50) {
        throw Error(`Invalid STL: ${filename}`);
      }
      return buffer;
    }).catch(error => {
      buffers.delete(filename);
      throw error;
    });
    buffers.set(filename, request);
  }
  return buffers.get(filename);
}
