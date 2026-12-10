import {withHoleAxis} from './technic-assets.js?v=5';

function frame(width,height,allSideHoles=false) {
  const pieces=[];
  for (let y=0;y<height;y++) {
    for (let x=0;x<width;x++) {
      const onLongEdge=y===0 || y===height-1;
      const onShortEdge=x===0 || x===width-1;
      if (!onLongEdge && !onShortEdge) continue;
      if (onLongEdge && onShortEdge) {
        const turn=y===0 ? (x===0?0:1) : (x===0?3:2);
        pieces.push({x,y,shape:'one-rounded',turn});
      } else {
        const sideways=onLongEdge ? x%2!==0 : allSideHoles || y%2!==0;
        pieces.push(withHoleAxis({x,y,shape:'square',turn:0},sideways ? (onLongEdge?'y':'x') : 'vertical'));
      }
    }
  }
  return pieces;
}

function angle() {
  return [
    {x:0,y:0,shape:'one-rounded',turn:0},
    {x:1,y:0,shape:'square',turn:0},
    {x:2,y:0,shape:'two-rounded',turn:1},
    {x:0,y:1,shape:'square',turn:0},
    {x:0,y:2,shape:'square',turn:0},
    {x:0,y:3,shape:'square',turn:0},
    {x:0,y:4,shape:'two-rounded',turn:2}
  ];
}

function iShape() {
  const crossbar=y=>[
    {x:0,y,shape:'two-rounded',turn:3},
    {x:1,y,shape:'square',turn:0},
    {x:2,y,shape:'two-rounded',turn:1}
  ];
  const spine=[1,2,3].map(y=>withHoleAxis({x:1,y,shape:'square',turn:0},'x'));
  return [...crossbar(0),...spine,...crossbar(4)];
}

export function straightTemplate(length) {
  return Array.from({length},(_,x)=>({
    x,y:0,
    shape:x===0 || x===length-1 ? 'two-rounded' : 'square',
    turn:x===0 ? 3 : x===length-1 ? 1 : 0
  }));
}

export const assemblyTemplates = new Map([
  ['frame-15x11',frame(15,11)],
  ['frame-11x7',frame(11,7)],
  ['frame-7x5',frame(7,5,true)],
  ['angle-3x5',angle()],
  ['i-3x5',iShape()]
]);
