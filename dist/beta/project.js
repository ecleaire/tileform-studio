import {boardSize,voxelKey} from './assembly-solid.js?v=9';
import {presets,boreDiameter} from './technic-assets.js?v=5';

export const directions = [[1,0],[0,1],[-1,0],[0,-1]];
export function serializeProject(cells,notes=[]) {
  return JSON.stringify({format:'technic-studio',version:1,pieces:[...cells.values()],...(notes.length?{notes}:{})},null,2);
}

export function parseProject(text) {
  const doc = JSON.parse(text);
  const invalid = () => { throw Error('Invalid Technic Studio project'); };
  if (doc?.format!=='technic-studio' || doc.version!==1 || !Array.isArray(doc.pieces) || doc.pieces.length>boardSize**3) invalid();
  const cells = new Map(), beams = new Map();
  const quarter = n => Number.isInteger(n) && n>=0 && n<4;
  for (const p of doc.pieces) {
    if (!p || ![p.x,p.y].every(v=>Number.isInteger(v)&&v>=0&&v<boardSize) || !presets.has(p.shape) || !quarter(p.turn)) invalid();
    if (p.z!==undefined && (!Number.isInteger(p.z)||p.z<0||p.z>=boardSize)) invalid();
    const key = voxelKey(p.x,p.y,p.z);
    if (cells.has(key)) invalid();
    const piece = {x:p.x,y:p.y,shape:p.shape,turn:p.turn};
    if (p.z) piece.z=p.z;
    if (p.bore!==undefined) {
      if (!['vertical','horizontal'].includes(p.bore)) invalid();
      piece.bore=p.bore;
    }
    if (p.pose!==undefined) {
      const a=p.pose;
      if (p.beam || !Array.isArray(a) || a.length!==3 || !a.every(n=>Number.isInteger(n)&&Math.abs(n)>=1&&Math.abs(n)<=3) ||
          new Set(a.map(Math.abs)).size!==3 || (Math.abs(a[2])===3)!==(p.bore!=='horizontal')) invalid();
      const cyclic=Math.abs(a[1])===Math.abs(a[0])%3+1;
      if ((cyclic?1:-1)*Math.sign(a[0]*a[1]*a[2])!==1) invalid();
      piece.pose=[...a];
    }
    if(p.profileEnds!==undefined) {
      if(!p.pose || !Array.isArray(p.profileEnds) || p.profileEnds.length!==2 ||
          !p.profileEnds.every(n=>Number.isFinite(n)&&n>=1&&n<=6)) invalid();
      piece.profileEnds=[...p.profileEnds];
    }
    if(p.profileDepth!==undefined) {
      if(!p.pose || !Number.isFinite(p.profileDepth) || p.profileDepth<2 || p.profileDepth>12) invalid();
      piece.profileDepth=p.profileDepth;
    }
    if(p.group!==undefined) {
      if(typeof p.group!=='string' || !p.group || p.group.length>128) invalid();
      piece.group=p.group;
    }
    if (p.axis!==undefined) {
      if (!p.beam || p.bore!=='horizontal' || !['x','y'].includes(p.axis)) invalid();
      piece.axis=p.axis;
    }
    if (p.beam!==undefined) {
      if (typeof p.beam!=='string' || !p.beam.length || p.beam.length>128 || !quarter(p.direction) ||
          !Number.isInteger(p.offset) || !Number.isFinite(p.thickness) || p.thickness<2 || p.thickness>12 ||
          !Number.isFinite(p.diameter) || p.diameter<4 || p.diameter>5.6) invalid();
      Object.assign(piece,{beam:p.beam,direction:p.direction,offset:p.offset,diameter:boreDiameter(p),thickness:p.thickness});
      if (!beams.has(p.beam)) beams.set(p.beam,[]);
      beams.get(p.beam).push(piece);
    }
    cells.set(key,piece);
  }
  for (const group of beams.values()) {
    group.sort((a,b)=>a.offset-b.offset);
    const first=group[0], [dx,dy]=directions[first.direction];
    if (group.length<2 || group.some((p,i)=>p.z!==first.z || p.offset!==i || p.x!==first.x+i*dx || p.y!==first.y+i*dy ||
      p.direction!==first.direction || p.group!==first.group || p.axis!==first.axis || p.diameter!==first.diameter || p.thickness!==first.thickness ||
      p.shape!==(i===0 || i===group.length-1?'two-rounded':'square'))) invalid();
  }
  return {cells,notes:parseNotes(doc.notes)};
}


export function parseNotes(notes=[]) {
  if(!Array.isArray(notes) || notes.length>50) throw Error('Invalid notes');
  const ids=new Set();
  return notes.map(note=>{
    if(!note || typeof note.id!=='string' || !note.id || note.id.length>80 || ids.has(note.id) ||
      ![note.x,note.y,note.z].every(n=>Number.isInteger(n)&&n>=0&&n<boardSize) ||
      typeof note.text!=='string' || !note.text.trim() || note.text.length>400) throw Error('Invalid note');
    const {id,x,y,z,text}=note;
    ids.add(id);
    return {id,x,y,z,text};
  });
}
