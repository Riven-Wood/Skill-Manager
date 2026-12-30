import {isDeepStrictEqual} from 'node:util';
import {createHistory} from './history.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

function records(state) {
  const trash=state.trash??[];
  return [...state.skills,...(state.catalog?.items??[]),...trash,...trash.flatMap(s=>s.nestedEntries??[])];
}

export function migrate(db,root) {
  const version=db.prepare('PRAGMA user_version').get().user_version;
  if(version===16)return;
  if(version>16)throw Error('数据由更新版本的 Skill Manager 创建，请使用新版打开');
  const row=db.prepare('SELECT json FROM state WHERE id=1').get();
  if(row){
    const folder=path.join(root,'backups');
    fs.mkdirSync(folder,{recursive:true,mode:0o700});
    if(!fs.lstatSync(folder).isDirectory())throw Error('数据库备份目录不可用');
    const backup=path.join(folder,'before-0.16.0-'+randomUUID()+'.sqlite');
    db.prepare('VACUUM INTO ?').run(backup);
    fs.chmodSync(backup,0o600);
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    if(version<14)db.exec(`
      CREATE TABLE personal (
        id TEXT PRIMARY KEY, favorite INTEGER, lastUsedAt INTEGER, useCount INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE drafts (
        id TEXT PRIMARY KEY, skillId TEXT NOT NULL, original TEXT NOT NULL, version TEXT NOT NULL,
        body TEXT NOT NULL, revision INTEGER NOT NULL, updatedAt INTEGER NOT NULL
      );
      CREATE INDEX drafts_by_skill ON drafts(skillId,updatedAt DESC);
    `);
    if(version<15){
      db.exec('CREATE TABLE collections (name TEXT PRIMARY KEY, data TEXT NOT NULL)');
      createHistory(db);
    }
    db.exec(`CREATE TABLE review_templates (
      id TEXT PRIMARY KEY, repo TEXT NOT NULL, data TEXT NOT NULL, updatedAt INTEGER NOT NULL
    );
    CREATE INDEX templates_by_repo ON review_templates(repo,updatedAt DESC);`);
    const state=row&&JSON.parse(row.json);
    if(state&&version<14){
      const lastJob=new Map((state.jobs??[]).map(job=>[job.skillId,job]));
      for(const skill of state.skills){
        if(!skill.manual&&!skill.categoryId&&['disabled','missing'].includes(skill.codexStatus)&&
          lastJob.get(skill.id)?.status==='cancelled')skill.awaitingClassification=true;
      }
      const insert=db.prepare('INSERT OR IGNORE INTO personal VALUES(?,?,?,?)');
      for(const item of records(state)){
        if(item.favorite!==undefined||item.lastUsedAt!=null)
          insert.run(item.id,item.favorite==null?null:Number(item.favorite),item.lastUsedAt??null,item.useCount??0);
      }
    }
    if(state&&version<15){
      saveCollections(db,state);
      db.prepare('UPDATE state SET json=? WHERE id=1').run(stateJSON(state));
    }
    db.exec('PRAGMA user_version=16; COMMIT');
  } catch(error) {
    if(db.isTransaction)db.exec('ROLLBACK');
    throw error;
  }
}

const collections=['jobs','batches','organizations','enrollments'];

export function loadCollections(db,state){
  for(const {name,data} of db.prepare('SELECT name,data FROM collections').iterate()){
    if(collections.includes(name))state[name]=JSON.parse(data);
  }
}

export function saveCollections(db,state,before){
  const save=db.prepare('INSERT INTO collections VALUES(?,?) ON CONFLICT(name) DO UPDATE SET data=excluded.data');
  for(const key of collections){
    if(before&&isDeepStrictEqual(before[key],state[key]))continue;
    if(state[key]!==undefined)save.run(key,JSON.stringify(state[key]));
    else if(before?.[key]!==undefined)db.prepare('DELETE FROM collections WHERE name=?').run(key);
  }
}

export function stateJSON(state) {
  const clean=item=>{
    const {favorite,lastUsedAt,useCount,...rest}=item;
    if(rest.nestedEntries)rest.nestedEntries=rest.nestedEntries.map(clean);
    return rest;
  };
  const main={...state};
  for(const key of collections)delete main[key];
  return JSON.stringify({...main,skills:state.skills.map(clean),trash:state.trash?.map(clean),
    catalog:state.catalog&&{...state.catalog,items:state.catalog.items.map(clean)}});
}

export class Personal {
  revision=0;
  constructor(db) {
    this.db=db;
    this.setFavorite=db.prepare('INSERT INTO personal(id,favorite) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET favorite=excluded.favorite');
    this.used=db.prepare(`INSERT INTO personal(id,lastUsedAt,useCount) VALUES(?,?,1)
      ON CONFLICT(id) DO UPDATE SET lastUsedAt=excluded.lastUsedAt,useCount=personal.useCount+1 RETURNING useCount`);
  }
  restore(items) {
    if(!items.length)return;
    const byId=new Map(items.map(item=>[item.id,item]));
    for(const row of this.db.prepare('SELECT * FROM personal').iterate()){
      const item=byId.get(row.id);
      if(!item)continue;
      if(row.favorite!=null)item.favorite=!!row.favorite;
      if(row.lastUsedAt!=null)Object.assign(item,{lastUsedAt:row.lastUsedAt,useCount:row.useCount});
    }
  }
  load(state){this.restore(records(state))}
  favorite(id,value){
    this.setFavorite.run(id,Number(value));
    this.revision++;
  }
  record(items) {
    const time=Date.now();
    this.db.exec('BEGIN IMMEDIATE');
    let counts;
    try {
      counts=items.map(item=>this.used.get(item.id,time).useCount);
      this.db.exec('COMMIT');
    }catch(error){
      if(this.db.isTransaction)this.db.exec('ROLLBACK');
      throw error;
    }
    items.forEach((item,i)=>Object.assign(item,{lastUsedAt:time,useCount:counts[i]}));
    this.revision++;
    return time;
  }
}
