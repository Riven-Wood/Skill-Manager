import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

const args=process.argv.slice(2);
const requested=args.filter(arg=>arg!=='--bundle');
const bundle=args.includes('--bundle')?['--bundle']:[];
for(const engine of requested.length?requested:['webkit','chromium']){
  assert.ok(['webkit','chromium'].includes(engine),'请选择 webkit 或 chromium');
  for(const name of ['startup','navigation','selection','library','editor','review-history','review-page','management','review-suite',
    'suites','workflows','workflow-runs','integration','skill-index']){
    const script=fileURLToPath(new URL('./ui-'+name+'.mjs',import.meta.url));
    execFileSync(process.execPath,[script,engine,...bundle],{stdio:'inherit'});
  }
}
