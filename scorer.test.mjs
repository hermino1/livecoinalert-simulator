import test from 'node:test';import assert from 'node:assert/strict';import {scoreSite} from './scorer.mjs';
const mint='9Dhqtqn6CbMobNBcEZVDD6MUNJjsxdx4RNrtKWAUSoLC';
test('contrato diferente zera',()=>assert.equal(scoreSite({mint,url:'https://x.test',text:'Contract 11111111111111111111111111111111',mobile:true}).score,0));
test('seed zera',()=>assert.equal(scoreSite({mint,url:'https://x.test',text:'Enter your seed phrase',mobile:true}).score,0));
test('site completo chega a dez',()=>assert.equal(scoreSite({mint,url:'https://x.test',text:('Explorer tool network project about '+mint+' ').repeat(20),internalPages:2,utilityLevel:4,mobile:true}).score,10));
test('sem contrato fica limitado a seis',()=>{const r=scoreSite({mint,url:'https://x.test',text:'Explorer tool network project about '.repeat(30),internalPages:2,utilityLevel:4,mobile:true});assert.equal(r.score,6);assert.equal(r.tag,'Site não confirmado')});
test('carregar interface sem ação vale no máximo dois em utilidade',()=>assert.equal(scoreSite({mint,url:'https://x.test',text:('Explorer tool network project about '+mint+' ').repeat(20),internalPages:2,utilityLevel:2,mobile:true}).points.utility,2));
