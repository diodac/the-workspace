import test from 'node:test';
import assert from 'node:assert/strict';
import { questionContext,selectionQuote } from './canvas-question.mts';
const diagram = {version:1 as const,layout:{},nodes:['a','b','c','d'].map(id=>({id,props:{name:id,extra:`private-${id}`},labels:['Idea']})),edges:[['a','b'],['b','c'],['c','d']].map(([from,to])=>({id:from+to,from,to,label:'LINKED_WITH',props:{}}))};
test('question snapshot includes selected cards, connecting relations and only endpoint references for an explicit edge',()=>{
  const ctx=questionContext({diagram,revision:'r1'},'task','notes.canvas.json',new Set(['a','b']),new Set(['cd']));
  assert.deepEqual(ctx.connections.map(e=>[e.id,e.selected]),[['ab',false],['cd',true]]);
  assert.deepEqual(ctx.cards.map(n=>n.id),['a','b']);
  const text=selectionQuote(ctx);
  assert.ok(text.startsWith('Canvas selection'));assert.ok(text.includes('private-a'));assert.ok(!text.includes('private-c'));
});
