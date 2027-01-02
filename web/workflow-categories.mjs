const pathOf=skill=>skill.categoryPath?.length?skill.categoryPath:['未分类'];
const order=new Intl.Collator('zh-CN',{numeric:true});
const special=['未分类','插件','外部入口'];
const rank=name=>special.indexOf(name)+1;
const sorted=node=>[...node.children.values()].sort((a,b)=>
  rank(a.name)-rank(b.name)||order.compare(a.name,b.name));

export function createWorkflowCategories(skills){
  const all={name:'全部',path:[],count:skills.length,children:new Map()};
  for(const skill of skills){
    let node=all;
    for(const name of pathOf(skill)){
      if(!node.children.has(name))
        node.children.set(name,{name,path:[...node.path,name],count:0,children:new Map()});
      node=node.children.get(name);
      node.count++;
    }
  }
  const options=[all];
  function collect(node){
    for(const child of sorted(node)){
      options.push(child);
      collect(child);
    }
  }
  collect(all);
  let selected=all;

  function mount(host,onChange){
    host.classList.add('wf-categories');
    host.innerHTML=`
      <div class="wf-category-bar">
        <div class="wf-category-roots" role="group" aria-label="一级分类"></div>
        <span class="wf-category-more">更多<select aria-label="全部分类"></select></span>
      </div>
      <div class="wf-category-children" role="group" aria-label="子分类"></div>`;
    const roots=host.querySelector('.wf-category-roots');
    const children=host.querySelector('.wf-category-children');
    const menu=host.querySelector('select');
    const nodes=new Map();
    for(const node of options){
      const path=node.path.join(' / ');
      nodes.set(path,node);
      menu.add(new Option((path||'全部分类')+' · '+node.count,path));
    }
    function chip(node,pressed){
      const button=document.createElement('button');
      button.type='button';
      button.title=(node.path.join(' / ')||node.name)+' · '+node.count;
      button.setAttribute('aria-label',node.name);
      button.setAttribute('aria-pressed',String(pressed));
      const caption=document.createElement('span'),count=document.createElement('span');
      caption.textContent=node.path.length>2?node.path.slice(1).join(' / '):node.name;
      count.textContent=node.count;
      button.append(caption,count);
      button.onfocus=()=>{
        if(button.matches(':focus-visible'))button.scrollIntoView({block:'nearest',inline:'nearest'});
      };
      button.onclick=()=>choose(node);
      return button;
    }
    function render(){
      const root=selected.path[0];
      const primary=options.filter(node=>node.path.length<=1);
      const secondary=options.filter(node=>node.path.length>1&&node.path[0]===root);
      roots.replaceChildren(...primary.map(node=>chip(node,node.path[0]===root)));
      children.hidden=!secondary.length;
      children.replaceChildren(...secondary.map(node=>chip(node,node===selected)));
      menu.value=selected.path.join(' / ');
      menu.title='全部分类';
      for(const row of [roots,children]){
        const active=row.querySelector('[aria-pressed=true]');
        row.scrollLeft=active?active.offsetLeft+(active.offsetWidth-row.clientWidth)/2:0;
      }
    }
    function choose(node,fromMenu=false){
      if(node===selected)return;
      selected=node;
      render();
      if(!fromMenu){
        const row=node.path.length>1?children:roots;
        row.querySelector('[aria-pressed=true]').focus({preventScroll:true});
      }
      onChange();
    }
    menu.onchange=()=>choose(nodes.get(menu.value),true);
    render();
  }
  return {
    mount,
    matches:skill=>selected.path.every((part,i)=>pathOf(skill)[i]===part),
    label:skill=>pathOf(skill).at(-1)
  };
}
