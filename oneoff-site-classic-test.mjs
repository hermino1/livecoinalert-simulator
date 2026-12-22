import {chromium} from 'playwright';
import {auditSimple,auditV3} from './scorer-v3.mjs';
const row={mint:'9Dhqtqn6CbMobNBcEZVDD6MUNJjsxdx4RNrtKWAUSoLC',name:'Solana Classic',site:'https://solanaclassic.io/'};
let result=await auditSimple(row,[]);
let browser;
try {
  if(!result){browser=await chromium.launch({headless:true,args:['--disable-dev-shm-usage','--disable-background-networking','--disable-extensions','--single-process']});result=await auditV3(browser,row,[]);}
  console.log('SITE_CLASSIC_RESULT '+JSON.stringify(result));
} finally { await browser?.close().catch(()=>{}); }
