export const SETTINGS_KEY='tileform.settings.v1';
const SPLIT_KEY='tileform.split.v1';
export function browserSettings(beta){
  const key=beta ? name=>name.replace(/^tileform\./,'tileform.beta.') : name=>name;
  return {
    getItem: name=>localStorage.getItem(key(name)),
    setItem: (name,value)=>localStorage.setItem(key(name),value),
    removeItem: name=>localStorage.removeItem(key(name))
  };
}
export const DEFAULT_SETTINGS=Object.freeze({rows:2,cols:4,color:false,modelColor:'#adb4bc',plateWidth:180,plateDepth:180,platePreset:'a1-mini',modelVersion:'v4',relief:true,showFloor:true});
export function readSettings(storage){
 try{
  const saved=JSON.parse(storage.getItem(SETTINGS_KEY));
  if(![1,2].includes(saved?.version)||!saved.settings||typeof saved.settings!=='object')return {...DEFAULT_SETTINGS};
  const input=saved.settings,result={...DEFAULT_SETTINGS};
  for(const key of ['rows','cols'])if(Number.isInteger(input[key])&&input[key]>=2&&input[key]<=32)result[key]=input[key];
  for(const key of ['plateWidth','plateDepth'])if(Number.isFinite(input[key])&&input[key]>=16&&input[key]<=1000)result[key]=input[key];
  if(typeof input.color==='boolean')result.color=input.color;
  if(typeof input.relief==='boolean')result.relief=input.relief;
  if(typeof input.showFloor==='boolean')result.showFloor=input.showFloor;
  if(typeof input.modelColor==='string'&&/^#[0-9a-f]{6}$/i.test(input.modelColor))result.modelColor=input.modelColor.toLowerCase()==='#d3d5d8'?DEFAULT_SETTINGS.modelColor:input.modelColor.toLowerCase();
  if(typeof input.platePreset==='string')result.platePreset=input.platePreset;
  if(['v2','v3.2','v4'].includes(input.modelVersion))result.modelVersion=input.modelVersion;
  if(['v3','v3.1'].includes(input.modelVersion))result.modelVersion='v3.2';
  if(saved.version===1&&['v3','v3.1','v3.2'].includes(input.modelVersion))result.modelVersion='v4';
  return result;
 }catch{return {...DEFAULT_SETTINGS};}
}
export function writeSettings(storage,state){
 try{const settings=Object.fromEntries(Object.keys(DEFAULT_SETTINGS).map(key=>[key,state[key]]));storage.setItem(SETTINGS_KEY,JSON.stringify({version:2,settings}));return true;}catch{return false;}
}

export function readSplitLayout(storage, {cols,rows}){
  try{
    const saved=JSON.parse(storage.getItem(SPLIT_KEY));
    if(saved?.cols!==cols||saved.rows!==rows||!Array.isArray(saved.pieces)
      ||saved.pieces.length<2||saved.pieces.length>Math.floor(cols*rows/4))return null;
    const covered=new Uint8Array(cols*rows);
    let area=0;
    for(const piece of saved.pieces){
      const {x,y,cols:width,rows:height}=piece??{};
      if(![x,y,width,height].every(Number.isInteger)||x<0||y<0||width<2||height<2
        ||x+width>cols||y+height>rows)return null;
      for(let row=y;row<y+height;row++)for(let col=x;col<x+width;col++){
        const index=row*cols+col;
        if(covered[index])return null;
        covered[index]=1;
      }
      area+=width*height;
    }
    return area===cols*rows?saved.pieces:null;
  }catch{return null;}
}

export function writeSplitLayout(storage,{cols,rows},pieces){
  try{
    if(pieces.length>1)storage.setItem(SPLIT_KEY,JSON.stringify({cols,rows,pieces}));
    else storage.removeItem(SPLIT_KEY);
    return true;
  }catch{return false;}
}
