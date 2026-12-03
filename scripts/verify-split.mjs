import assert from 'node:assert/strict';
import {wholeTile, splitTile, groupPieces, getPlateFit, suggestPlateSplit} from '../dist/split.js';

const initial = [wholeTile(12,8)];
const thirds = splitTile(initial,'0',3,1);
const split = splitTile(thirds,'1',1,[4]);
assert.deepEqual(split,[
  {x:0,y:0,cols:4,rows:8},
  {x:4,y:0,cols:4,rows:4},
  {x:4,y:4,cols:4,rows:4},
  {x:8,y:0,cols:4,rows:8},
]);
assert.equal(split.reduce((sum,piece)=>sum+piece.rows*piece.cols,0),96);
assert.deepEqual(groupPieces(split),[{cols:4,rows:8,count:2},{cols:4,rows:4,count:2}]);
assert.deepEqual(groupPieces(splitTile([wholeTile(10,8)],0,2,2)),[{cols:5,rows:4,count:4}]);
assert.deepEqual(splitTile([wholeTile(11,8)],0,3,1).map(piece=>piece.cols),[4,4,3]);
for (const index of ['', '1.5', null, 3, -1]) assert.equal(splitTile(thirds,index,1,2),null);
for (const division of [0, 1.5, 5, [1], [3], [2,3]]) assert.equal(splitTile(thirds,1,division,1),null);
const capacity = {cols:4,rows:6};
assert.equal(getPlateFit({cols:4,rows:6},capacity),'fits');
assert.equal(getPlateFit({cols:6,rows:4},capacity),'rotated');
assert.equal(getPlateFit({cols:7,rows:5},capacity),'outside');
assert.equal(suggestPlateSplit(wholeTile(11,8),{cols:4,rows:4}).across,3);
assert.deepEqual(suggestPlateSplit(wholeTile(12,8),capacity),{across:2,down:2});
assert.deepEqual(suggestPlateSplit(wholeTile(12,4),capacity),{across:2,down:1});
assert.equal(suggestPlateSplit(wholeTile(3,3),{cols:2,rows:2}),null);
console.log('Tile split and grouping checks passed.');
