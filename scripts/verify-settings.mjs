import assert from 'node:assert/strict';
import {DEFAULT_SETTINGS,SETTINGS_KEY,readSettings,writeSettings,readSplitLayout,writeSplitLayout} from '../dist/settings.js';
import {maxTileSize,tileSpan} from '../dist/core.js';
let value=null;const storage={getItem:()=>value,setItem:(key,input)=>{assert.equal(key,SETTINGS_KEY);value=input;}};
assert.deepEqual(readSettings(storage),DEFAULT_SETTINGS);
const state={...DEFAULT_SETTINGS,rows:6,cols:4,plateWidth:179.5,plateDepth:120,platePreset:'custom',modelColor:'#123456',color:true,explode:true,modelVersion:'v2',relief:false,showFloor:false};
assert.equal(writeSettings(storage,state),true);assert.deepEqual(readSettings(storage),Object.fromEntries(Object.keys(DEFAULT_SETTINGS).map(key=>[key,state[key]])));
value=JSON.stringify({version:1,settings:{modelVersion:'bad'}});assert.equal(readSettings(storage).modelVersion,'v4');
assert.equal(tileSpan(4,'v3.2'),31.8);assert.equal(tileSpan(4,'v2'),32);assert.throws(()=>tileSpan(4,'bad'));
value=JSON.stringify({version:1,settings:{modelColor:'#D3D5D8'}});assert.equal(readSettings(storage).modelColor,'#adb4bc');
value=JSON.stringify({version:1,settings:{modelColor:'#123456'}});assert.equal(readSettings(storage).modelColor,'#123456');
for(const version of ['v2','v3.2','v4'])for(let count=3;count<=32;count++){
 const exact=tileSpan(count,version);
 assert.deepEqual(maxTileSize(exact,exact,version),{rows:count,cols:count},`${version}: exact physical boundary ${exact}`);
 assert.equal(maxTileSize(exact-1e-7,exact,version).cols,count-1,`${version}: must not overrun bed`);
}
assert.equal(maxTileSize(31.8,47.8,'v3.2').cols,4);assert.equal(maxTileSize(31.8,47.8,'v2').cols,3);
assert.throws(()=>maxTileSize(180,180,'bad'));
value=JSON.stringify({version:1,settings:{relief:'bad',showFloor:'false'}});assert.equal(readSettings(storage).relief,true);assert.equal(readSettings(storage).showFloor,true);
value='bad JSON';assert.deepEqual(readSettings(storage),DEFAULT_SETTINGS);
value=JSON.stringify({version:1,settings:{rows:33,cols:2.5,plateWidth:Infinity,plateDepth:-1,modelColor:'<script>',color:'false'}});assert.deepEqual(readSettings(storage),DEFAULT_SETTINGS);
const blocked={getItem(){throw Error('blocked');},setItem(){throw Error('blocked');}};assert.deepEqual(readSettings(blocked),DEFAULT_SETTINGS);assert.equal(writeSettings(blocked,state),false);
assert.deepEqual(maxTileSize(180,180),{rows:22,cols:22});assert.deepEqual(maxTileSize(250,210),{rows:26,cols:31});assert.deepEqual(maxTileSize(179.5,16),{rows:2,cols:22});assert.deepEqual(maxTileSize(1000,1000),{rows:32,cols:32});
for(const [w,h] of [[0,180],[15.9,180],[1001,180],[NaN,180],[180,Infinity]])assert.throws(()=>maxTileSize(w,h));
console.log('Settings and maximum-size checks passed.');

for(const legacy of ['v3','v3.1','v3.2']){value=JSON.stringify({version:1,settings:{modelVersion:legacy,rows:6,cols:8,modelColor:'#123456'}});const migrated=readSettings(storage);assert.equal(migrated.modelVersion,'v4');assert.equal(migrated.rows,6);assert.equal(migrated.cols,8);assert.equal(migrated.modelColor,'#123456');}

assert.equal(tileSpan(4,'v4'),31.2);assert.equal(tileSpan(2,'v4'),15.2);
for(const selected of ['v4','v3.2','v2']){const state={...DEFAULT_SETTINGS,modelVersion:selected};assert.equal(writeSettings(storage,state),true);assert.equal(JSON.parse(value).version,2);assert.equal(readSettings(storage).modelVersion,selected);}

const splitStorage=new Map();
const layoutStorage={getItem:key=>splitStorage.get(key),setItem:(key,data)=>splitStorage.set(key,data),removeItem:key=>splitStorage.delete(key)};
const tile={cols:6,rows:4};
const layout=[{x:0,y:0,cols:2,rows:4},{x:2,y:0,cols:4,rows:4}];
assert.equal(writeSplitLayout(layoutStorage,tile,layout),true);
assert.deepEqual(readSplitLayout(layoutStorage,tile),layout);
assert.equal(readSplitLayout(layoutStorage,{...tile,cols:8}),null);
for(const invalid of [[layout[0],{...layout[1],x:1}],[layout[0],{...layout[1],cols:3}],[layout[0],null]]){
  writeSplitLayout(layoutStorage,tile,invalid);
  assert.equal(readSplitLayout(layoutStorage,tile),null);
}
writeSplitLayout(layoutStorage,tile,[{x:0,y:0,...tile}]);
assert.equal(splitStorage.size,0);
assert.equal(readSplitLayout(blocked,tile),null);
assert.equal(writeSplitLayout(blocked,tile,layout),false);
