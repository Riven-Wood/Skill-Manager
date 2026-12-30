import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {extname} from 'node:path';

const resources = new Map([
  'app.js', 'category-picker.css', 'category-picker.mjs', 'copy.mjs',
  'detach.css', 'detach.mjs', 'editor.css', 'editor.mjs',
  'features.mjs', 'health-check.css', 'health-check.mjs', 'history.css', 'history.mjs',
  'icon.png', 'library.mjs', 'menu.js', 'repositories.css',
  'repositories.mjs', 'review-calls.mjs', 'review-cases.mjs', 'review-results.mjs',
  'review.css', 'review.js', 'scan-results.mjs', 'selection.mjs',
  'settings.mjs', 'sidebar-actions.css', 'sidebar-actions.mjs', 'structure-references.mjs',
  'skill-index.mjs', 'skill-index.css', 'style.css', 'workflow-categories.css', 'workflow-categories.mjs', 'workflow-editor.css',
  'workflow-editor.mjs', 'workflow-integration.css', 'workflow-integration.mjs', 'workflows.css',
  'workflows.mjs', 'workflow-runs.mjs'
].map(name=>['/'+name, new URL('../web/'+name,import.meta.url)]));
resources.set('/',new URL('../web/index.html',import.meta.url));
resources.set('/menu-order.mjs',new URL('./menu-order.mjs',import.meta.url));

const script='application/javascript; charset=utf-8';
const types={'.js':script,'.mjs':script,'.png':'image/png','.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8'};
const policy="default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

async function readAsset(file){
  const body=await readFile(file);
  const headers={'Content-Type':types[extname(file.pathname)],'X-Content-Type-Options':'nosniff',
    'Content-Security-Policy':policy,'Cache-Control':'no-store'};
  if(!file.pathname.endsWith('.html')){
    headers['Cache-Control']='private, no-cache';
    headers.ETag='"'+createHash('sha256').update(body).digest('hex')+'"';
  }
  return {body,headers};
}

export function createAssetHandler(){
  const assets=new Map();
  return async (pathname,req,res)=>{
    const file=resources.get(pathname);
    if(!file)return false;
    if(!assets.has(file)){
      assets.set(file,readAsset(file).catch(error=>{assets.delete(file);throw error}));
    }
    const {body,headers}=await assets.get(file);
    if(headers.ETag && req.headers['if-none-match']===headers.ETag){
      res.writeHead(304,headers);
      res.end();
    }else{
      res.writeHead(200,headers);
      res.end(body);
    }
    return true;
  };
}
