const styles=new Map();
function stylesheet(name){
  if(!styles.has(name)){
    const link=document.createElement('link');
    link.rel='stylesheet';
    link.href='/'+name+'.css';
    styles.set(name,new Promise((resolve,reject)=>{
      link.onload=()=>resolve();
      link.onerror=()=>{
        styles.delete(name);
        link.remove();
        reject(Error('无法读取界面样式 '+name+'.css'));
      };
    }));
    document.head.append(link);
  }
  return styles.get(name);
}

export async function loadFeature(name){
  const sheets=name==='workflows'?['workflows','workflow-editor','workflow-categories','workflow-integration']:[name];
  const [feature]=await Promise.all([import('/'+name+(name==='review'?'.js':'.mjs')),...sheets.map(stylesheet)]);
  return feature;
}

export async function mountPage(host,name,label,mount){
  host.innerHTML='<p class="loading" role="status"></p>';
  host.firstElementChild.textContent='正在打开'+label+'…';
  try{
    const feature=await loadFeature(name);
    if(host.isConnected)mount(feature);
  }catch(error){
    if(!host.isConnected)return;
    host.innerHTML='<section class="loading" role="alert"><h2></h2><p></p><button data-do="library">返回技能库</button></section>';
    host.querySelector('h2').textContent='未能打开'+label;
    host.querySelector('p').textContent=error.message;
  }
}
